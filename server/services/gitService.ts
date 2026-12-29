import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DiffMode, GitCommitInfo } from '../../shared/types.js';

const execFileAsync = promisify(execFile);
const gitPrefixCache = new Map<string, string>();

async function runGit(repoPath: string, args: string[], maxBuffer = 15 * 1024 * 1024): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], {
    maxBuffer,
    windowsHide: true,
    encoding: 'utf8',
  });
  return stdout;
}

export async function getGitPrefix(repoPath: string): Promise<string> {
  const key = repoPath.toLowerCase();
  const cached = gitPrefixCache.get(key);
  if (cached !== undefined) return cached;
  try {
    const out = (await runGit(repoPath, ['rev-parse', '--show-prefix'])).trim().replace(/\\/g, '/');
    const prefix = out ? (out.endsWith('/') ? out : `${out}/`) : '';
    gitPrefixCache.set(key, prefix);
    return prefix;
  } catch {
    return '';
  }
}

export async function isGitRepo(repoPath: string): Promise<boolean> {
  try {
    const out = await runGit(repoPath, ['rev-parse', '--is-inside-work-tree']);
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

export interface RepoGitMeta {
  branch: string;
  headCommit: string;
  headMessage: string;
  isDirty: boolean;
  hasCommits: boolean;
}

export async function getRepoMeta(repoPath: string): Promise<RepoGitMeta> {
  let branch = 'HEAD';
  let headCommit = '';
  let headMessage = '';
  let hasCommits = false;
  let isDirty = false;

  try {
    branch = (await runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim() || 'HEAD';
  } catch {
    branch = 'main';
  }

  try {
    headCommit = (await runGit(repoPath, ['rev-parse', '--short', 'HEAD'])).trim();
    headMessage = (await runGit(repoPath, ['log', '-1', '--pretty=%s'])).trim();
    hasCommits = Boolean(headCommit);
  } catch {
    hasCommits = false;
  }

  try {
    const status = (await runGit(repoPath, ['status', '--porcelain', '--', '.'])).trim();
    isDirty = status.length > 0;
  } catch {
    isDirty = false;
  }

  return { branch, headCommit, headMessage, isDirty, hasCommits };
}

export async function getRecentCommits(repoPath: string, limit = 20): Promise<GitCommitInfo[]> {
  try {
    const out = await runGit(repoPath, [
      'log',
      `-${limit}`,
      '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ai',
    ]);
    if (!out.trim()) return [];
    return out
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const [hash, shortHash, message, author, date] = line.split('\x1f');
        return { hash, shortHash, message, author, date };
      });
  } catch {
    return [];
  }
}

export interface FileDiffStats {
  added: number;
  deleted: number;
  status: 'added' | 'modified' | 'deleted';
}

export interface RawGitDiffResult {
  mode: DiffMode;
  baseRef: string;
  targetRef: string;
  fileStats: Map<string, FileDiffStats>;
  addedFiles: string[];
  modifiedFiles: string[];
  deletedFiles: string[];
  totalLinesAdded: number;
  totalLinesDeleted: number;
  unifiedDiff: string;
}

function normalizeGitPath(p: string): string {
  return p.trim().replace(/^"|"$/g, '').replace(/\\/g, '/');
}

export async function getDiffDetails(
  repoPath: string,
  mode: DiffMode = 'working',
  baseRef?: string,
  targetRef?: string
): Promise<RawGitDiffResult> {
  const fileStats = new Map<string, FileDiffStats>();
  let resolvedBase = 'HEAD';
  let resolvedTarget = 'WORKING';
  let diffArgs: string[] = [];

  if (mode === 'staged') {
    resolvedBase = 'HEAD';
    resolvedTarget = 'INDEX';
    diffArgs = ['diff', '--cached'];
  } else if (mode === 'last_commit') {
    // Check if HEAD~1 exists
    try {
      await runGit(repoPath, ['rev-parse', '--verify', 'HEAD~1']);
      resolvedBase = 'HEAD~1';
    } catch {
      // Single commit repo: compare against empty tree
      resolvedBase = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    }
    resolvedTarget = 'HEAD';
    diffArgs = ['diff', resolvedBase, resolvedTarget];
  } else if (mode === 'custom' && baseRef) {
    resolvedBase = baseRef;
    resolvedTarget = targetRef || 'HEAD';
    diffArgs = ['diff', resolvedBase, resolvedTarget];
  } else {
    // Default 'working': compare working tree against HEAD
    resolvedBase = 'HEAD';
    resolvedTarget = 'WORKING';
    diffArgs = ['diff', 'HEAD'];
  }

  // Verify baseRef exists (handle brand-new repo with no commits yet)
  let baseExists = true;
  if (resolvedBase !== '4b825dc642cb6eb9a060e54bf8d69288fbee4904') {
    try {
      await runGit(repoPath, ['rev-parse', '--verify', resolvedBase]);
    } catch {
      baseExists = false;
    }
  }

  let unifiedDiff = '';
  if (baseExists) {
    try {
      const nameStatus = await runGit(repoPath, [...diffArgs, '--relative', '--name-status', '--', '.']);
      for (const line of nameStatus.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        const code = parts[0]?.trim() || '';
        let filePath = '';
        let status: 'added' | 'modified' | 'deleted' = 'modified';
        if (code.startsWith('R') && parts[2]) {
          // Rename: old deleted, new added/modified
          const oldPath = normalizeGitPath(parts[1]);
          const newPath = normalizeGitPath(parts[2]);
          fileStats.set(oldPath, { added: 0, deleted: 0, status: 'deleted' });
          fileStats.set(newPath, { added: 0, deleted: 0, status: 'added' });
          continue;
        } else if (code.startsWith('A')) {
          status = 'added';
          filePath = normalizeGitPath(parts[1] || '');
        } else if (code.startsWith('D')) {
          status = 'deleted';
          filePath = normalizeGitPath(parts[1] || '');
        } else {
          status = 'modified';
          filePath = normalizeGitPath(parts[1] || '');
        }
        if (filePath) {
          fileStats.set(filePath, { added: 0, deleted: 0, status });
        }
      }

      const numstat = await runGit(repoPath, [...diffArgs, '--relative', '--numstat', '--', '.']);
      for (const line of numstat.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const added = parts[0] === '-' ? 0 : parseInt(parts[0], 10) || 0;
        const deleted = parts[1] === '-' ? 0 : parseInt(parts[1], 10) || 0;
        const filePath = normalizeGitPath(parts[parts.length - 1]);
        const existing = fileStats.get(filePath);
        if (existing) {
          existing.added = added;
          existing.deleted = deleted;
        } else {
          fileStats.set(filePath, { added, deleted, status: 'modified' });
        }
      }

      if (fileStats.size <= 300) {
        unifiedDiff = await runGit(repoPath, [...diffArgs, '--relative', '--unified=3', '--', '.']);
      } else {
        unifiedDiff = await runGit(repoPath, [...diffArgs, '--relative', '--stat', '--', '.']);
      }
    } catch {
      unifiedDiff = '';
    }
  }

  // Include untracked files in working mode (scoped to repoPath)
  if (mode === 'working') {
    try {
      const untracked = await runGit(repoPath, ['ls-files', '--others', '--exclude-standard', '--', '.']);
      for (const rawPath of untracked.split(/\r?\n/)) {
        const filePath = normalizeGitPath(rawPath);
        if (!filePath) continue;
        if (!fileStats.has(filePath)) {
          fileStats.set(filePath, { added: 0, deleted: 0, status: 'added' });
        }
      }
    } catch {
      // ignore
    }
  }

  const addedFiles: string[] = [];
  const modifiedFiles: string[] = [];
  const deletedFiles: string[] = [];
  let totalLinesAdded = 0;
  let totalLinesDeleted = 0;

  for (const [filePath, stat] of fileStats.entries()) {
    totalLinesAdded += stat.added;
    totalLinesDeleted += stat.deleted;
    if (stat.status === 'added') addedFiles.push(filePath);
    else if (stat.status === 'deleted') deletedFiles.push(filePath);
    else modifiedFiles.push(filePath);
  }

  return {
    mode,
    baseRef: resolvedBase,
    targetRef: resolvedTarget,
    fileStats,
    addedFiles,
    modifiedFiles,
    deletedFiles,
    totalLinesAdded,
    totalLinesDeleted,
    unifiedDiff,
  };
}

export async function getFileAtRef(
  repoPath: string,
  ref: string,
  filePath: string
): Promise<string | null> {
  if (!ref || ref === '4b825dc642cb6eb9a060e54bf8d69288fbee4904') return null;
  try {
    const prefix = await getGitPrefix(repoPath);
    return await runGit(repoPath, ['show', `${ref}:${prefix}${filePath}`]);
  } catch {
    return null;
  }
}

export async function getFileUnifiedDiff(
  repoPath: string,
  filePath: string,
  mode: DiffMode = 'working',
  baseRef?: string,
  targetRef?: string
): Promise<string> {
  let diffArgs: string[];
  if (mode === 'staged') {
    diffArgs = ['diff', '--cached', '--relative', '--unified=3', '--', filePath];
  } else if (mode === 'last_commit') {
    let base = 'HEAD~1';
    try {
      await runGit(repoPath, ['rev-parse', '--verify', 'HEAD~1']);
    } catch {
      base = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    }
    diffArgs = ['diff', base, 'HEAD', '--relative', '--unified=3', '--', filePath];
  } else if (mode === 'custom' && baseRef) {
    diffArgs = ['diff', baseRef, targetRef || 'HEAD', '--relative', '--unified=3', '--', filePath];
  } else {
    diffArgs = ['diff', 'HEAD', '--relative', '--unified=3', '--', filePath];
  }

  try {
    const out = await runGit(repoPath, diffArgs);
    if (out.trim()) return out;
  } catch {
    // fall through for untracked or brand-new repo
  }
  return '';
}
