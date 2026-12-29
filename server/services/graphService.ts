import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DependencyEdge,
  DiffMode,
  DiffStatus,
  FileNode,
  GitDiffSummary,
  HealthDelta,
  ProjectGraph,
  SupportedLanguage,
  SymbolNode,
} from '../../shared/types.js';
import { analyzeJsTsFile, type RawFileAnalysis } from '../analyzers/jsAnalyzer.js';
import {
  buildHealthAndClusters,
  buildInternalEdges,
  computeFileMetrics,
  computeHealthDelta,
  findCircularDependencies,
  resolveJsImports,
  resolvePythonImports,
  scoreSymbol,
} from '../analyzers/scoring.js';
import {
  analyzeUniversalFile,
  detectUniversalLanguage,
  isNonCodeFile,
} from '../analyzers/universalAnalyzer.js';
import { buildFunctionalDomains, buildSymbolGroups } from './domainService.js';
import { buildStaticLayersAndFlows } from './logicFlowService.js';
import {
  getDiffDetails,
  getFileAtRef,
  getRepoMeta,
  isGitRepo,
  type RawGitDiffResult,
} from './gitService.js';
import {
  addRecentRepo,
  hashContent,
  loadRepoStore,
  saveRepoStore,
  type RepoStore,
} from './storageService.js';

const STATIC_ANALYZER_VERSION = 6;

const IGNORE_DIRS = new Set([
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

function detectLanguage(filePath: string): SupportedLanguage {
  return detectUniversalLanguage(filePath) || 'other';
}

async function isLikelyTextFile(absPath: string): Promise<boolean> {
  try {
    const st = await fs.stat(absPath);
    if (st.size > 512 * 1024) return false; // skip huge generated/data blobs > 512KB
    if (st.size === 0) return true;
    const fh = await fs.open(absPath, 'r');
    try {
      const sampleLen = Math.min(512, st.size);
      const buf = Buffer.alloc(sampleLen);
      await fh.read(buf, 0, sampleLen, 0);
      for (let i = 0; i < sampleLen; i++) {
        if (buf[i] === 0) return false; // null byte -> binary file
      }
      return true;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

async function scanSourceFiles(repoPath: string): Promise<string[]> {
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

function buildDefaultSummary(filePath: string, raw: RawFileAnalysis): string {
  if (raw.summary && raw.summary.trim()) return raw.summary.trim();
  const classes = raw.symbols.filter((s) => s.kind === 'class').map((s) => s.name);
  const topFuncs = raw.symbols
    .filter((s) => s.kind === 'function' || s.kind === 'async_function')
    .map((s) => s.name);

  const parts: string[] = [];
  if (classes.length > 0) parts.push(`类 ${classes.slice(0, 2).join(', ')}`);
  if (topFuncs.length > 0) parts.push(`函数 ${topFuncs.slice(0, 3).join(', ')}`);
  if (parts.length > 0) return `定义 ${parts.join('；')}`;

  if (path.posix.basename(filePath) === '__init__.py') return 'Python 包初始化入口';
  return `${raw.loc} 行模块文件`;
}

/**
 * Assemble complete FileNodes & DependencyEdges from RawFileAnalysis + cached Agent semantic graph.
 */
function assembleGraphFromRaw(
  rawMap: Map<string, RawFileAnalysis>,
  options: {
    store?: RepoStore;
    fileDiffStatuses?: Map<string, { status: DiffStatus; added: number; deleted: number }>;
    baseSymbolsByFile?: Map<string, Map<string, { signature: string; loc: number; cyclomatic: number }>>;
    baseEdgeSet?: Set<string>;
    deletedRawMap?: Map<string, RawFileAnalysis>;
  }
): {
  files: FileNode[];
  edges: DependencyEdge[];
  circularChains: string[][];
  usedAgentGraph: boolean;
} {
  const activeFileIds = Array.from(rawMap.keys()).sort();
  const activeFileSet = new Set(activeFileIds);
  const agentGraph = options.store?.agentGraph;

  // 1. Collect static imports + Agent-discovered semantic/logical edges (fact-checked against real files!)
  const resolvedMap = new Map<string, string[]>();
  const edgeMetaMap = new Map<
    string,
    { source: string; target: string; relation?: string; kind?: DependencyEdge['kind']; sourceEngine: 'agent' | 'static' }
  >();

  for (const fileId of activeFileIds) {
    const raw = rawMap.get(fileId)!;
    const lang = detectLanguage(fileId);
    let targets: string[] = [];
    if (lang === 'python') {
      targets = resolvePythonImports(fileId, raw.imports || [], activeFileSet);
    } else if (lang === 'typescript' || lang === 'javascript') {
      targets = resolveJsImports(fileId, raw.imports || [], activeFileSet);
    } else if ((raw.imports || []).length > 0) {
      const resolved = new Set<string>();
      for (const imp of raw.imports || []) {
        const mod = (imp.module || '').trim();
        if (!mod) continue;
        const normalized = mod.startsWith('res://')
          ? mod.slice(6).replace(/^\/+/, '').replace(/\\/g, '/')
          : mod.replace(/\\/g, '/');
        if (activeFileSet.has(normalized) && normalized !== fileId) {
          resolved.add(normalized);
        }
      }
      targets = Array.from(resolved);
    }
    resolvedMap.set(fileId, targets);
    for (const t of targets) {
      const id = `${fileId}->${t}`;
      edgeMetaMap.set(id, { source: fileId, target: t, kind: 'import', sourceEngine: 'static' });
    }
  }

  let usedAgentGraph = false;
  if (agentGraph) {
    if (Object.keys(agentGraph.files).length > 0 || agentGraph.edges.length > 0) {
      usedAgentGraph = true;
    }
    for (const ae of agentGraph.edges) {
      if (activeFileSet.has(ae.source) && activeFileSet.has(ae.target) && ae.source !== ae.target) {
        const id = `${ae.source}->${ae.target}`;
        edgeMetaMap.set(id, {
          source: ae.source,
          target: ae.target,
          relation: ae.relation,
          kind: ae.kind,
          sourceEngine: 'agent',
        });
        const list = resolvedMap.get(ae.source) || [];
        if (!list.includes(ae.target)) {
          list.push(ae.target);
          resolvedMap.set(ae.source, list);
        }
      }
    }
  }

  const combinedRawEdges = Array.from(edgeMetaMap.values());
  const fanInCount = new Map<string, number>();
  for (const e of combinedRawEdges) {
    fanInCount.set(e.target, (fanInCount.get(e.target) || 0) + 1);
  }

  // 2. Detect circular dependencies via Tarjan SCC
  const { chains, nodesInCycles, cycleEdgeIds } = findCircularDependencies(
    activeFileIds,
    combinedRawEdges
  );

  // 3. Build DependencyEdges with diff status & semantic labels
  const edges: DependencyEdge[] = [];
  const currentEdgeSet = new Set<string>();
  for (const e of combinedRawEdges) {
    const id = `${e.source}->${e.target}`;
    currentEdgeSet.add(id);
    const diffStatus: DiffStatus =
      options.baseEdgeSet && !options.baseEdgeSet.has(id) ? 'added' : 'unchanged';
    edges.push({
      id,
      source: e.source,
      target: e.target,
      relation: e.relation,
      kind: e.kind,
      sourceEngine: e.sourceEngine,
      isCircular: cycleEdgeIds.has(id),
      diffStatus,
    });
  }

  if (options.baseEdgeSet) {
    for (const baseEid of options.baseEdgeSet) {
      if (!currentEdgeSet.has(baseEid)) {
        const [source, target] = baseEid.split('->');
        if (source && target) {
          edges.push({
            id: baseEid,
            source,
            target,
            isCircular: false,
            diffStatus: 'deleted',
          });
        }
      }
    }
  }

  // 4. Build active FileNodes (merging cached Agent summaries, roles & Level 2 Agent variable graphs!)
  const files: FileNode[] = [];
  for (const fileId of activeFileIds) {
    const raw = rawMap.get(fileId)!;
    const lang = detectLanguage(fileId);
    const resolvedImports = resolvedMap.get(fileId) || [];
    const diffMeta = options.fileDiffStatuses?.get(fileId);
    const diffStatus: DiffStatus = diffMeta?.status || 'unchanged';
    const baseSyms = options.baseSymbolsByFile?.get(fileId);
    const cached = options.store?.files[fileId];
    const agentFileMeta = agentGraph?.files?.[fileId];
    const agentDetail = agentGraph?.fileDetails?.[fileId];
    const hasFreshAgentDetail =
      Boolean(agentDetail) && Boolean(cached?.contentHash) && agentDetail!.contentHash === cached!.contentHash;

    let symbols: SymbolNode[];
    let internalEdges = buildInternalEdges(raw, [], resolvedImports);

    if (hasFreshAgentDetail && agentDetail && agentDetail.symbols.length > 0) {
      symbols = agentDetail.symbols;
      internalEdges = agentDetail.internalEdges;
    } else {
      symbols = (raw.symbols || []).map((s) => {
        let symDiff: DiffStatus = 'unchanged';
        if (diffStatus === 'added') {
          symDiff = 'added';
        } else if (diffStatus === 'modified' && baseSyms) {
          const prev = baseSyms.get(s.qualifiedName);
          if (!prev) {
            symDiff = 'added';
          } else if (
            prev.signature !== s.signature ||
            prev.loc !== s.loc ||
            prev.cyclomatic !== s.cyclomatic
          ) {
            symDiff = 'modified';
          }
        }
        return {
          id: s.id,
          name: s.name,
          qualifiedName: s.qualifiedName,
          kind: s.kind,
          parentClass: s.parentClass,
          filePath: fileId,
          startLine: s.startLine,
          endLine: s.endLine,
          signature: s.signature,
          docstring: s.docstring,
          summary: s.summary,
          aiSummary: cached?.symbolAiSummaries?.[s.qualifiedName],
          dataType: s.dataType,
          scope: s.scope,
          mutability: s.mutability,
          decorators: s.decorators || [],
          bases: s.bases,
          calls: s.calls || [],
          metrics: scoreSymbol(s),
          diffStatus: symDiff,
          findings: s.findings || [],
        };
      });
      internalEdges = buildInternalEdges(raw, symbols, resolvedImports);
    }

    const metrics = computeFileMetrics(
      raw,
      symbols,
      fanInCount.get(fileId) || 0,
      resolvedImports.length,
      nodesInCycles.has(fileId)
    );

    // If Agent evaluated a non-Python/JS file (where static complexity is minimal), blend Agent's Shishan score!
    if (agentFileMeta && typeof agentFileMeta.shishanScore === 'number') {
      if (lang !== 'python' || agentFileMeta.shishanScore > metrics.shishanScore) {
        const blended =
          lang === 'python'
            ? Math.round(metrics.shishanScore * 0.65 + agentFileMeta.shishanScore * 0.35)
            : Math.max(metrics.shishanScore, agentFileMeta.shishanScore);
        metrics.shishanScore = Math.min(100, blended);
        metrics.shishanLevel =
          metrics.shishanScore >= 60 ? 'danger' : metrics.shishanScore >= 32 ? 'warning' : 'healthy';
      }
      if (agentFileMeta.shishanReasons?.length) {
        const merged = new Set([...metrics.shishanReasons, ...agentFileMeta.shishanReasons]);
        metrics.shishanReasons = Array.from(merged).slice(0, 5);
      }
    }

    const dir = path.posix.dirname(fileId);
    const { symbolGroups, symbolGroupEdges } = buildSymbolGroups(
      symbols,
      internalEdges,
      hasFreshAgentDetail ? agentDetail?.symbolGroups : undefined
    );

    const currentHash = cached?.contentHash || '';
    const aiStale =
      !isNonCodeFile(fileId) &&
      Boolean(
        agentFileMeta &&
          agentFileMeta.contentHash &&
          currentHash &&
          agentFileMeta.contentHash !== currentHash
      );
    const detailStale = Boolean(
      agentDetail &&
        agentDetail.contentHash &&
        currentHash &&
        agentDetail.contentHash !== currentHash
    );

    files.push({
      id: fileId,
      name: path.posix.basename(fileId),
      directory: dir === '.' ? '(root)' : dir,
      language: lang,
      role: agentFileMeta?.role || cached?.role,
      summary: buildDefaultSummary(fileId, raw),
      aiSummary: agentFileMeta?.summary || cached?.aiSummary,
      aiStale,
      aiAnalyzedHash: agentFileMeta?.contentHash,
      changeSummary: diffStatus !== 'unchanged' ? agentFileMeta?.changeSummary : undefined,
      docstring: raw.docstring,
      imports: (raw.imports || []).map((i) => i.module).filter(Boolean),
      resolvedImports,
      symbols,
      internalEdges,
      symbolGroups,
      symbolGroupEdges,
      detailSource: hasFreshAgentDetail ? 'agent' : 'static',
      detailStale,
      detailAnalyzedAt: hasFreshAgentDetail ? agentDetail?.analyzedAt : agentDetail?.analyzedAt,
      metrics,
      findings: raw.findings || [],
      diffStatus,
      linesAdded: diffMeta?.added || (diffStatus === 'added' ? raw.loc : 0),
      linesDeleted: diffMeta?.deleted || 0,
      contentHash: currentHash,
    });
  }

  // 5. Append deleted files as ghost nodes
  if (options.deletedRawMap) {
    for (const [fileId, raw] of options.deletedRawMap.entries()) {
      if (activeFileSet.has(fileId)) continue;
      const lang = detectLanguage(fileId);
      const dir = path.posix.dirname(fileId);
      const symbols: SymbolNode[] = (raw.symbols || []).map((s) => ({
        id: s.id,
        name: s.name,
        qualifiedName: s.qualifiedName,
        kind: s.kind,
        parentClass: s.parentClass,
        filePath: fileId,
        startLine: s.startLine,
        endLine: s.endLine,
        signature: s.signature,
        docstring: s.docstring,
        summary: s.summary,
        decorators: s.decorators || [],
        bases: s.bases,
        calls: s.calls || [],
        metrics: scoreSymbol(s),
        diffStatus: 'deleted',
        findings: [],
      }));
      files.push({
        id: fileId,
        name: path.posix.basename(fileId),
        directory: dir === '.' ? '(root)' : dir,
        language: lang,
        summary: `已删除 — ${buildDefaultSummary(fileId, raw)}`,
        docstring: raw.docstring,
        imports: [],
        resolvedImports: [],
        symbols,
        internalEdges: [],
        detailSource: 'static',
        metrics: computeFileMetrics(raw, symbols, 0, 0, false),
        findings: [],
        diffStatus: 'deleted',
        linesAdded: 0,
        linesDeleted: raw.loc,
        contentHash: 'deleted',
      });
    }
  }

  return { files, edges, circularChains: chains, usedAgentGraph };
}

export interface AnalyzeRepoOptions {
  repoPath: string;
  diffMode?: DiffMode;
  baseRef?: string;
  targetRef?: string;
  forceRefresh?: boolean;
}

export async function analyzeRepository(opts: AnalyzeRepoOptions): Promise<{
  graph: ProjectGraph;
  rawDiff?: RawGitDiffResult;
  store: RepoStore;
}> {
  const repoPath = path.resolve(opts.repoPath);
  const stat = await fs.stat(repoPath).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error(`路径不存在或不是有效目录: ${repoPath}`);
  }

  await addRecentRepo(repoPath);
  const store = await loadRepoStore(repoPath);

  const sourceFiles = await scanSourceFiles(repoPath);
  const currentRawMap = new Map<string, RawFileAnalysis>();

  const pyFilesToParse: string[] = [];
  const fileContents = new Map<string, string>();
  const fileHashes = new Map<string, string>();

  for (const relPath of sourceFiles) {
    const absPath = path.join(repoPath, relPath);
    const content = await fs.readFile(absPath, 'utf8').catch(() => '');
    const cHash = hashContent(content);
    fileContents.set(relPath, content);
    fileHashes.set(relPath, cHash);

    const cached = store.files[relPath];
    if (
      !opts.forceRefresh &&
      cached &&
      cached.contentHash === cHash &&
      cached.analyzerVersion === STATIC_ANALYZER_VERSION &&
      cached.raw
    ) {
      currentRawMap.set(relPath, cached.raw);
    } else {
      const lang = detectLanguage(relPath);
      if (lang === 'python') {
        pyFilesToParse.push(relPath);
      } else {
        const raw =
          lang === 'typescript' || lang === 'javascript'
            ? analyzeJsTsFile(relPath, content)
            : analyzeUniversalFile(relPath, content, lang);
        currentRawMap.set(relPath, raw);
        store.files[relPath] = {
          contentHash: cHash,
          analyzerVersion: STATIC_ANALYZER_VERSION,
          raw,
          aiSummary: cached?.contentHash === cHash ? cached.aiSummary : undefined,
          role: cached?.contentHash === cHash ? cached.role : undefined,
          symbolAiSummaries: cached?.contentHash === cHash ? cached.symbolAiSummaries : undefined,
        };
      }
    }
  }

  if (pyFilesToParse.length > 0) {
    const inlinePy: Record<string, string> = {};
    for (const f of pyFilesToParse) {
      inlinePy[f] = fileContents.get(f) || '';
    }
    const parsedPy = await runPythonAstBatch(repoPath, [], inlinePy);
    for (const [relPath, raw] of parsedPy.entries()) {
      currentRawMap.set(relPath, raw);
      const prev = store.files[relPath];
      const cHash = fileHashes.get(relPath) || '';
      store.files[relPath] = {
        contentHash: cHash,
        analyzerVersion: STATIC_ANALYZER_VERSION,
        raw,
        aiSummary: prev?.contentHash === cHash ? prev.aiSummary : prev?.aiSummary,
        role: prev?.contentHash === cHash ? prev.role : prev?.role,
        symbolAiSummaries: prev?.contentHash === cHash ? prev.symbolAiSummaries : undefined,
      };
    }
  }

  const sourceSet = new Set(sourceFiles);
  for (const cachedPath of Object.keys(store.files)) {
    if (!sourceSet.has(cachedPath)) {
      delete store.files[cachedPath];
    }
  }

  const languages = Array.from(
    new Set(sourceFiles.map((f) => detectLanguage(f)).filter((l) => l !== 'other'))
  );

  const gitOk = await isGitRepo(repoPath);
  const diffMode: DiffMode = opts.diffMode || 'working';
  let rawDiff: RawGitDiffResult | undefined;
  let gitDiffSummary: GitDiffSummary | undefined;
  let healthDelta: HealthDelta | undefined;

  const fileDiffStatuses = new Map<string, { status: DiffStatus; added: number; deleted: number }>();
  const baseSymbolsByFile = new Map<
    string,
    Map<string, { signature: string; loc: number; cyclomatic: number }>
  >();
  let baseEdgeSet: Set<string> | undefined;
  const deletedRawMap = new Map<string, RawFileAnalysis>();

  if (gitOk) {
    const meta = await getRepoMeta(repoPath);
    rawDiff = await getDiffDetails(repoPath, diffMode, opts.baseRef, opts.targetRef);

    for (const [fpath, st] of rawDiff.fileStats.entries()) {
      fileDiffStatuses.set(fpath, {
        status: st.status,
        added: st.added,
        deleted: st.deleted,
      });
    }

    const hasChanges =
      rawDiff.addedFiles.length > 0 ||
      rawDiff.modifiedFiles.length > 0 ||
      rawDiff.deletedFiles.length > 0;

    if (hasChanges && meta.hasCommits) {
      const baseRawMap = new Map<string, RawFileAnalysis>();
      for (const [fpath, raw] of currentRawMap.entries()) {
        const st = fileDiffStatuses.get(fpath);
        if (!st || st.status === 'unchanged') {
          baseRawMap.set(fpath, raw);
        }
      }

      const filesNeedingBase = [...rawDiff.modifiedFiles, ...rawDiff.deletedFiles].filter((f) =>
        Boolean(detectUniversalLanguage(f))
      );

      const basePyInline: Record<string, string> = {};
      for (const fpath of filesNeedingBase) {
        const baseSrc = await getFileAtRef(repoPath, rawDiff.baseRef, fpath);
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

      if (Object.keys(basePyInline).length > 0) {
        const parsedBasePy = await runPythonAstBatch(repoPath, [], basePyInline);
        for (const [fpath, raw] of parsedBasePy.entries()) {
          baseRawMap.set(fpath, raw);
          if (fileDiffStatuses.get(fpath)?.status === 'deleted') {
            deletedRawMap.set(fpath, raw);
          }
        }
      }

      for (const fpath of rawDiff.modifiedFiles) {
        const baseRaw = baseRawMap.get(fpath);
        if (!baseRaw) continue;
        const symMap = new Map<string, { signature: string; loc: number; cyclomatic: number }>();
        for (const s of baseRaw.symbols) {
          symMap.set(s.qualifiedName, {
            signature: s.signature,
            loc: s.loc,
            cyclomatic: s.cyclomatic,
          });
        }
        baseSymbolsByFile.set(fpath, symMap);
      }

      const baseAssembled = assembleGraphFromRaw(baseRawMap, {});
      baseEdgeSet = new Set(baseAssembled.edges.map((e) => e.id));
      const { health: baseHealth } = buildHealthAndClusters(
        baseAssembled.files,
        baseAssembled.edges,
        baseAssembled.circularChains
      );
      const baseFileScores = new Map<string, { shishanScore: number }>();
      for (const bf of baseAssembled.files) {
        baseFileScores.set(bf.id, { shishanScore: bf.metrics.shishanScore });
      }

      const currAssembled = assembleGraphFromRaw(currentRawMap, {
        store,
        fileDiffStatuses,
        baseSymbolsByFile,
        baseEdgeSet,
        deletedRawMap,
      });

      const { health: currHealth, clusters } = buildHealthAndClusters(
        currAssembled.files,
        currAssembled.edges,
        currAssembled.circularChains
      );

      healthDelta = computeHealthDelta(baseHealth, currHealth, baseFileScores, currAssembled.files);

      const addedEdges = currAssembled.edges.filter((e) => e.diffStatus === 'added').map((e) => e.id);
      const removedEdges = currAssembled.edges
        .filter((e) => e.diffStatus === 'deleted')
        .map((e) => e.id);

      gitDiffSummary = {
        mode: rawDiff.mode,
        baseRef: rawDiff.baseRef,
        targetRef: rawDiff.targetRef,
        branch: meta.branch,
        headCommit: meta.headCommit,
        headMessage: meta.headMessage,
        isDirty: meta.isDirty,
        addedFiles: rawDiff.addedFiles,
        modifiedFiles: rawDiff.modifiedFiles,
        deletedFiles: rawDiff.deletedFiles,
        addedEdges,
        removedEdges,
        totalLinesAdded: rawDiff.totalLinesAdded,
        totalLinesDeleted: rawDiff.totalLinesDeleted,
        rawDiffPreview: rawDiff.unifiedDiff.slice(0, 18000),
      };

      await saveRepoStore(store);

      const staticFlowInfo = buildStaticLayersAndFlows(currAssembled.files, currAssembled.edges);
      const cachedAgentFlows = (store.agentGraph?.logicFlows || []).filter((fl) =>
        fl.steps.every((st) => currAssembled.files.some((f) => f.id === st.fileId && f.diffStatus !== 'deleted'))
      );
      const { domains, domainEdges } = buildFunctionalDomains(
        currAssembled.files,
        currAssembled.edges,
        store.agentGraph?.domains
      );

      const staleFileCount = currAssembled.files.filter(
        (f) => f.diffStatus !== 'deleted' && Boolean(f.aiStale)
      ).length;
      const activeCodeFiles = currAssembled.files.filter(
        (f) => f.diffStatus !== 'deleted' && !isNonCodeFile(f.id)
      );
      const totalCodeFileCount = activeCodeFiles.length;
      const analyzedCodeFileCount = activeCodeFiles.filter((f) =>
        Boolean(store.agentGraph?.files[f.id])
      ).length;
      const unanalyzedFileCount = Math.max(0, totalCodeFileCount - analyzedCodeFileCount);

      const graph: ProjectGraph = {
        repoPath,
        repoName: path.basename(repoPath),
        analyzedAt: new Date().toISOString(),
        isGitRepo: true,
        graphEngine: currAssembled.usedAgentGraph ? 'hybrid' : 'static',
        languages,
        staleFileCount,
        unanalyzedFileCount,
        analyzedCodeFileCount,
        totalCodeFileCount,
        architectureSummary: store.agentGraph?.architectureSummary || staticFlowInfo.architectureSummary,
        layers: staticFlowInfo.layers,
        logicFlows: cachedAgentFlows.length > 0 ? cachedAgentFlows : staticFlowInfo.logicFlows,
        domains,
        domainEdges,
        files: currAssembled.files,
        edges: currAssembled.edges,
        clusters,
        health: currHealth,
        diff: gitDiffSummary,
        healthDelta,
        aiDeltaSummary: store.agentGraph?.aiDeltaSummary,
        savedPositions: store.savedPositions,
      };

      return { graph, rawDiff, store };
    }

    gitDiffSummary = {
      mode: rawDiff.mode,
      baseRef: rawDiff.baseRef,
      targetRef: rawDiff.targetRef,
      branch: meta.branch,
      headCommit: meta.headCommit,
      headMessage: meta.headMessage,
      isDirty: meta.isDirty,
      addedFiles: [],
      modifiedFiles: [],
      deletedFiles: [],
      addedEdges: [],
      removedEdges: [],
      totalLinesAdded: 0,
      totalLinesDeleted: 0,
      rawDiffPreview: '',
    };
  }

  const assembled = assembleGraphFromRaw(currentRawMap, { store });
  const { health, clusters } = buildHealthAndClusters(
    assembled.files,
    assembled.edges,
    assembled.circularChains
  );

  await saveRepoStore(store);

  const staticFlowInfo = buildStaticLayersAndFlows(assembled.files, assembled.edges);
  const cachedAgentFlows = (store.agentGraph?.logicFlows || []).filter((fl) =>
    fl.steps.every((st) => assembled.files.some((f) => f.id === st.fileId && f.diffStatus !== 'deleted'))
  );
  const { domains, domainEdges } = buildFunctionalDomains(
    assembled.files,
    assembled.edges,
    store.agentGraph?.domains
  );

  const staleFileCount = assembled.files.filter(
    (f) => f.diffStatus !== 'deleted' && Boolean(f.aiStale)
  ).length;
  const activeCodeFiles = assembled.files.filter(
    (f) => f.diffStatus !== 'deleted' && !isNonCodeFile(f.id)
  );
  const totalCodeFileCount = activeCodeFiles.length;
  const analyzedCodeFileCount = activeCodeFiles.filter((f) =>
    Boolean(store.agentGraph?.files[f.id])
  ).length;
  const unanalyzedFileCount = Math.max(0, totalCodeFileCount - analyzedCodeFileCount);

  const graph: ProjectGraph = {
    repoPath,
    repoName: path.basename(repoPath),
    analyzedAt: new Date().toISOString(),
    isGitRepo: gitOk,
    graphEngine: assembled.usedAgentGraph ? 'hybrid' : 'static',
    languages,
    staleFileCount,
    unanalyzedFileCount,
    analyzedCodeFileCount,
    totalCodeFileCount,
    architectureSummary: store.agentGraph?.architectureSummary || staticFlowInfo.architectureSummary,
    layers: staticFlowInfo.layers,
    logicFlows: cachedAgentFlows.length > 0 ? cachedAgentFlows : staticFlowInfo.logicFlows,
    domains,
    domainEdges,
    files: assembled.files,
    edges: assembled.edges,
    clusters,
    health,
    diff: gitDiffSummary,
    aiDeltaSummary: store.agentGraph?.aiDeltaSummary,
    savedPositions: store.savedPositions,
  };

  return { graph, rawDiff, store };
}

export async function readFileSnippet(
  repoPath: string,
  filePath: string,
  startLine = 1,
  endLine = 120
): Promise<{ content: string; totalLines: number; startLine: number; endLine: number }> {
  const resolvedRoot = path.resolve(repoPath);
  const absTarget = path.resolve(resolvedRoot, filePath);
  if (!absTarget.startsWith(resolvedRoot + path.sep) && absTarget !== resolvedRoot) {
    throw new Error('不允许访问目标仓库之外的路径');
  }
  const raw = await fs.readFile(absTarget, 'utf8');
  const lines = raw.split(/\r?\n/);
  const s = Math.max(1, startLine);
  const e = Math.min(lines.length, endLine);
  return {
    content: lines.slice(s - 1, e).join('\n'),
    totalLines: lines.length,
    startLine: s,
    endLine: e,
  };
}
