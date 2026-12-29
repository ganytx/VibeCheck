import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DiffStatus, SupportedLanguage } from '../../shared/types.js';
import { analyzeJsTsFile, type RawFileAnalysis } from '../analyzers/jsAnalyzer.js';
import {
  analyzeUniversalFile,
  detectUniversalLanguage,
  isNonCodeFile,
} from '../analyzers/universalAnalyzer.js';
import { getFileAtRef, type RawGitDiffResult } from './gitService.js';

export const IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  'dist',
  'dist-server',
  'release',
  'build',
  'target',
  'bin',
  'obj',
  'out',
  '.next',
  '.nuxt',
  '.idea',
  '.vscode',
  '.vibecheck-data',
  'demo-repo',
  'coverage',
  'htmlcov',
  '.tox',
  'site-packages',
  'vendor',
  'Library',
  'Temp',
  'Intermediate',
  'Saved',
  'DerivedDataCache',
]);

export function detectLanguage(filePath: string): SupportedLanguage {
  return detectUniversalLanguage(filePath) || 'other';
}

export function isPathInIgnoredDir(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, '/').split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (seg.startsWith('.') || IGNORE_DIRS.has(seg)) {
      return true;
    }
  }
  return false;
}

async function isLikelyTextFile(absPath: string): Promise<boolean> {
  try {
    const st = await fs.stat(absPath);
    if (st.size > 512 * 1024) return false;
    if (st.size === 0) return true;
    const fh = await fs.open(absPath, 'r');
    try {
      const sampleLen = Math.min(512, st.size);
      const buf = Buffer.alloc(sampleLen);
      await fh.read(buf, 0, sampleLen, 0);
      for (let i = 0; i < sampleLen; i++) {
        if (buf[i] === 0) return false;
      }
      return true;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

export async function scanSourceFiles(repoPath: string): Promise<string[]> {
  const collected: string[] = [];
  const MAX_FILES = 320;

  async function walk(currentAbs: string, relPrefix: string) {
    if (collected.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await fs.readdir(currentAbs, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (collected.length >= MAX_FILES) break;
      if (entry.name.startsWith('.') && entry.isDirectory()) continue;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        await walk(path.join(currentAbs, entry.name), nextRel);
      } else if (entry.isFile()) {
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const normRel = rel.replace(/\\/g, '/');
        const lang = detectUniversalLanguage(normRel);
        if (!lang) continue;
        if (lang === 'other' && !(await isLikelyTextFile(path.join(currentAbs, entry.name)))) {
          continue;
        }
        collected.push(normRel);
      }
    }
  }

  await walk(repoPath, '');
  return collected.sort();
}

/**
 * Invoke server/analyzers/python_ast.py in batch via stdin/stdout.
 */
export async function runPythonAstBatch(
  repoPath: string,
  files: string[],
  inlineFiles: Record<string, string> = {}
): Promise<Map<string, RawFileAnalysis>> {
  const map = new Map<string, RawFileAnalysis>();
  if (files.length === 0 && Object.keys(inlineFiles).length === 0) return map;

  const scriptPath = path.resolve(
    process.env.VIBECHECK_RESOURCES_DIR || process.cwd(),
    'server',
    'analyzers',
    'python_ast.py'
  );
  const payload = JSON.stringify({ root: repoPath, files, inlineFiles });

  const stdout = await new Promise<string>((resolve, reject) => {
    const proc = spawn('python', [scriptPath], {
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let out = '';
    let err = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    proc.on('error', (e) => reject(e));
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`python_ast.py exited with code ${code}: ${err}`));
      } else {
        resolve(out);
      }
    });
    proc.stdin.write(payload);
    proc.stdin.end();
  });

  const parsed = JSON.parse(stdout) as { results: Array<RawFileAnalysis & { error?: string }> };
  for (const item of parsed.results) {
    if (!item.error) {
      map.set(item.filePath, item);
    }
  }
  return map;
}

/**
 * Fetch and parse base-ref code files in bounded parallel batches (prevents serial git-show storms).
 */
export async function fetchBaseRawFiles(params: {
  repoPath: string;
  rawDiff: RawGitDiffResult;
  currentRawMap: Map<string, RawFileAnalysis>;
  fileDiffStatuses: Map<string, { status: DiffStatus; added: number; deleted: number }>;
}): Promise<{
  baseRawMap: Map<string, RawFileAnalysis>;
  deletedRawMap: Map<string, RawFileAnalysis>;
}> {
  const { repoPath, rawDiff, currentRawMap, fileDiffStatuses } = params;
  const baseRawMap = new Map<string, RawFileAnalysis>();
  const deletedRawMap = new Map<string, RawFileAnalysis>();

  for (const [fpath, raw] of currentRawMap.entries()) {
    const st = fileDiffStatuses.get(fpath);
    if (!st || st.status === 'unchanged') {
      baseRawMap.set(fpath, raw);
    }
  }

  const isEligible = (f: string) =>
    !isPathInIgnoredDir(f) && !isNonCodeFile(f) && Boolean(detectUniversalLanguage(f));

  const modifiedTargets = rawDiff.modifiedFiles.filter(isEligible).slice(0, 40);
  const deletedTargets = rawDiff.deletedFiles.filter(isEligible).slice(0, 20);
  const filesNeedingBase = [...modifiedTargets, ...deletedTargets].slice(0, 60);

  const basePyInline: Record<string, string> = {};
  const BATCH_SIZE = 8;
  for (let i = 0; i < filesNeedingBase.length; i += BATCH_SIZE) {
    const chunk = filesNeedingBase.slice(i, i + BATCH_SIZE);
    const fetched = await Promise.all(
      chunk.map(async (fpath) => ({
        fpath,
        baseSrc: await getFileAtRef(repoPath, rawDiff.baseRef, fpath),
      }))
    );

    for (const { fpath, baseSrc } of fetched) {
      if (baseSrc === null) continue;
      const lang = detectLanguage(fpath);
      if (lang === 'python') {
        basePyInline[fpath] = baseSrc;
      } else {
        const parsed =
          lang === 'typescript' || lang === 'javascript'
            ? analyzeJsTsFile(fpath, baseSrc)
            : analyzeUniversalFile(fpath, baseSrc, lang);
        baseRawMap.set(fpath, parsed);
        if (fileDiffStatuses.get(fpath)?.status === 'deleted') {
          deletedRawMap.set(fpath, parsed);
        }
      }
    }
  }

  if (Object.keys(basePyInline).length > 0) {
    const parsedBasePy = await runPythonAstBatch(repoPath, [], basePyInline);
    for (const [fpath, raw] of parsedBasePy.entries()) {
      baseRawMap.set(fpath, raw);
      if (fileDiffStatuses.get(fpath)?.status === 'deleted') {
        deletedRawMap.set(fpath, raw);
      }
    }
  }

  return { baseRawMap, deletedRawMap };
}
