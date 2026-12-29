import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DependencyEdgeKind,
  DiffFileChangeItem,
  DiffHistoryEntry,
  FileNode,
  FunctionalDomain,
  LLMConfig,
  LogicFlow,
  ProjectGraph,
} from '../../shared/types.js';
import { callOpenAICompatible, getConfiguredTimeoutMs } from './auditAgent.js';
import type { RawGitDiffResult } from './gitService.js';
import {
  saveRepoStore,
  type AgentEdgeCache,
  type AgentGraphCache,
  type RepoStore,
} from './storageService.js';

export const PLAIN_SPEAK_STYLE = `语言风格要求：
- 像一位经验丰富、表达清晰的资深工程师在给搭档口头讲代码一样，**尽量通俗易懂、说人话、略详细一些**；
- 少堆砌干巴巴的抽象术语，讲清楚「它具体干什么、处理什么数据、为什么要存在、和前后模块怎么配合」；
- 用中文自然表达，适当举出模块内具体的动作或数据结构，让人不用翻源码就能真正听懂。`;

export function extractJson<T>(raw: string): T {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim()) as T;
    const s = trimmed.indexOf('{');
    const e = trimmed.lastIndexOf('}');
    if (s >= 0 && e > s) return JSON.parse(trimmed.slice(s, e + 1)) as T;
    throw new Error('Agent 输出不是合法的 JSON 图谱数据');
  }
}

export async function readTruncatedFile(
  repoPath: string,
  relPath: string,
  maxChars = 1600
): Promise<string> {
  const abs = path.join(repoPath, relPath);
  const text = await fs.readFile(abs, 'utf8').catch(() => '');
  if (text.length <= maxChars) return text;
  const head = text.slice(0, Math.floor(maxChars * 0.72));
  const tail = text.slice(-Math.floor(maxChars * 0.25));
  return `${head}\n... [已省略中间 ${text.length - head.length - tail.length} 字符] ...\n${tail}`;
}

export function normalizeEdgeKind(kind?: string): DependencyEdgeKind {
  const allowed: DependencyEdgeKind[] = ['import', 'api_call', 'data_flow', 'event', 'config', 'logic'];
  return allowed.includes(kind as DependencyEdgeKind) ? (kind as DependencyEdgeKind) : 'logic';
}

export function prioritizeCodeFiles(files: FileNode[]): FileNode[] {
  return [...files].sort((a, b) => {
    const aIsCfg = a.language === 'config' || a.language === 'markup' ? 1 : 0;
    const bIsCfg = b.language === 'config' || b.language === 'markup' ? 1 : 0;
    if (aIsCfg !== bIsCfg) return aIsCfg - bIsCfg;
    const aDiff = a.diffStatus !== 'unchanged' ? 0 : 1;
    const bDiff = b.diffStatus !== 'unchanged' ? 0 : 1;
    if (aDiff !== bDiff) return aDiff - bDiff;
    const aDeg = a.metrics.fanIn + a.metrics.fanOut;
    const bDeg = b.metrics.fanIn + b.metrics.fanOut;
    if (bDeg !== aDeg) return bDeg - aDeg;
    return b.metrics.loc - a.metrics.loc;
  });
}

export function getPendingCodeFiles(targetPool: FileNode[], existing?: AgentGraphCache): {
  staleFiles: FileNode[];
  unanalyzedFiles: FileNode[];
  pendingFiles: FileNode[];
} {
  const staleFiles: FileNode[] = [];
  const unanalyzedFiles: FileNode[] = [];
  for (const f of targetPool) {
    const cachedMeta = existing?.files[f.id];
    if (!cachedMeta) {
      unanalyzedFiles.push(f);
    } else if (cachedMeta.contentHash !== f.contentHash) {
      staleFiles.push(f);
    }
  }
  const sortWithDiffFirst = (arr: FileNode[]) => prioritizeCodeFiles(arr);
  const sortedStale = sortWithDiffFirst(staleFiles);
  const sortedUnanalyzed = sortWithDiffFirst(unanalyzedFiles);
  return {
    staleFiles: sortedStale,
    unanalyzedFiles: sortedUnanalyzed,
    pendingFiles: [...sortedStale, ...sortedUnanalyzed],
  };
}

export interface BatchResult {
  updatedFileCount: number;
  remainingCount: number;
  edgeCount: number;
  aiDeltaSummary: string;
}

/**
 * First-pass fast skeleton build: ONE LLM call covering the top core code files,
 * producing architectureSummary, domains, logicFlows, and initial edges immediately.
 * Remaining files stay tracked in unanalyzedFileCount for resumable `继续解读`.
 */
export async function runInitialSkeletonBuild(params: {
  llm: LLMConfig;
  repoPath: string;
  activeFiles: FileNode[];
  targetPool: FileNode[];
  validFileSet: Set<string>;
  existing?: AgentGraphCache;
  store: RepoStore;
  batchSize: number;
  maxCharsPerFile: number;
}): Promise<BatchResult> {
  const {
    llm,
    repoPath,
    activeFiles,
    targetPool,
    validFileSet,
    existing,
    store,
    batchSize,
    maxCharsPerFile,
  } = params;

  const sortedCodeFiles = prioritizeCodeFiles(targetPool);
  const skeletonCount = Math.min(12, Math.max(6, batchSize * 2));
  const targetFiles = sortedCodeFiles.slice(0, skeletonCount);
  const perFileBudget = Math.min(maxCharsPerFile, 1200);

  const codeBundle: Array<{ path: string; language: string; loc: number; code: string }> = [];
  for (const f of targetFiles) {
    codeBundle.push({
      path: f.id,
      language: f.language,
      loc: f.metrics.loc,
      code: await readTruncatedFile(repoPath, f.id, perFileBudget),
    });
  }

  const prompt = `你是 VibeCheck 全语言只读架构建图 Agent。请直接阅读下面的项目核心真实源码（可能包含 Python / GDScript / Go / Rust / TS / Java / C++ / SQL / 配置等任意语言），构建一张准确、一眼可读的项目架构星图骨架。

严格要求：
1. 所有文件 ID 必须严格等于输入中的 path，严禁编造文件路径。
2. 为每个文件给出简洁的中文架构角色 (role)、一句话职责 (summary)，并客观评估其复杂度/耦合/代码异味给出 shishanScore (0-100) 与原因。
3. 找出文件之间的所有真实依赖与逻辑关系 (edges)：包括 import/preload、HTTP API 调用、数据流、共享表/模型、事件订阅、配置驱动等隐式关系！
4. 用 3~5 句通俗顺口的白话讲清楚整个项目是怎么运转的 (architectureSummary)，把输入文件归纳为 **3~7 个清晰的功能域大圈 (domains)**，并提炼 **2~4 条核心逻辑主线 (logicFlows)**！

${PLAIN_SPEAK_STYLE}

严格返回 JSON：
{
  "architectureSummary": "3~5句通俗详细的白话总览：从用户操作或程序入口出发，讲清数据怎么流经各个核心模块并最终产出结果...",
  "deltaSummary": "本轮架构或核心数据流详细解读...",
  "domains": [
    {
      "name": "功能域中文名（4~10字）",
      "summary": "30~65字通俗详细的中文说明",
      "category": "ui|api|ai|data|engine|infra|shared|feature",
      "fileIds": ["属于该功能圈的文件相对路径列表"]
    }
  ],
  "logicFlows": [
    {
      "name": "主线标题",
      "description": "20~50字通俗说明",
      "steps": [
        { "fileId": "必须来自输入中的 path", "title": "简短步骤名", "action": "25~65字通俗详细说明" }
      ]
    }
  ],
  "files": {
    "相对路径": {
      "role": "2~6字角色标签",
      "summary": "35~70字通俗详细的中文说明",
      "shishanScore": 0到100整数,
      "shishanReasons": ["如有问题写白话原因，否则空数组"]
    }
  },
  "edges": [
    { "source": "源文件路径", "target": "目标文件路径", "relation": "4~14字直白关系说明", "kind": "import|api_call|data_flow|event|config|logic" }
  ]
}

=== 项目核心源码（共 ${targetFiles.length} 个文件，仓库总代码文件 ${targetPool.length} 个） ===
${JSON.stringify(codeBundle, null, 2)}`;

  const rawText = await callOpenAICompatible(
    llm,
    [
      {
        role: 'system',
        content:
          '你是 VibeCheck 只读架构分析 Agent。直接通读多语言代码并构建严格符合事实的架构星图 JSON，绝不编造不存在的文件或调用。',
      },
      { role: 'user', content: prompt },
    ],
    true,
    { timeoutMs: getConfiguredTimeoutMs(llm, 120), maxTokens: 5120 }
  );

  const built = extractJson<{
    architectureSummary?: string;
    deltaSummary?: string;
    domains?: Array<{
      name?: string;
      summary?: string;
      category?: FunctionalDomain['category'];
      fileIds?: string[];
    }>;
    logicFlows?: Array<{
      name?: string;
      description?: string;
      steps?: Array<{ fileId?: string; title?: string; action?: string }>;
    }>;
    files?: Record<
      string,
      { role?: string; summary?: string; shishanScore?: number; shishanReasons?: string[] }
    >;
    edges?: Array<{ source: string; target: string; relation?: string; kind?: string }>;
  }>(rawText);

  const nextFiles: AgentGraphCache['files'] = {};
  let updatedCount = 0;

  for (const f of targetFiles) {
    const ai = built.files?.[f.id];
    nextFiles[f.id] = {
      contentHash: f.contentHash,
      summary: ai?.summary?.trim() || f.summary,
      role: ai?.role?.trim() || f.role,
      shishanScore:
        typeof ai?.shishanScore === 'number'
          ? Math.max(0, Math.min(100, Math.round(ai.shishanScore)))
          : undefined,
      shishanReasons: Array.isArray(ai?.shishanReasons) ? ai.shishanReasons.slice(0, 4) : undefined,
    };
    if (store.files[f.id]) {
      store.files[f.id].aiSummary = nextFiles[f.id].summary;
      store.files[f.id].role = nextFiles[f.id].role;
    }
    if (ai) updatedCount++;
  }

  for (const f of activeFiles) {
    const ai = built.files?.[f.id];
    if (!ai || nextFiles[f.id]) continue;
    nextFiles[f.id] = {
      contentHash: f.contentHash,
      summary: ai.summary?.trim() || f.summary,
      role: ai.role?.trim(),
      shishanScore:
        typeof ai.shishanScore === 'number'
          ? Math.max(0, Math.min(100, Math.round(ai.shishanScore)))
          : undefined,
      shishanReasons: Array.isArray(ai.shishanReasons) ? ai.shishanReasons.slice(0, 4) : undefined,
    };
    if (store.files[f.id]) {
      store.files[f.id].aiSummary = nextFiles[f.id].summary;
      store.files[f.id].role = nextFiles[f.id].role;
    }
    updatedCount++;
  }

  const edgeMap = new Map<string, AgentEdgeCache>();
  for (const e of built.edges || []) {
    if (validFileSet.has(e.source) && validFileSet.has(e.target) && e.source !== e.target) {
      edgeMap.set(`${e.source}->${e.target}`, {
        source: e.source,
        target: e.target,
        relation: (e.relation || '依赖').slice(0, 24),
        kind: normalizeEdgeKind(e.kind),
      });
    }
  }

  const validatedFlows: LogicFlow[] = [];
  for (const [idx, fl] of (built.logicFlows || []).entries()) {
    const validSteps = (fl.steps || [])
      .filter((st) => st.fileId && validFileSet.has(st.fileId))
      .map((st) => ({
        fileId: st.fileId!,
        title: (st.title || path.posix.basename(st.fileId!)).slice(0, 36),
        action: (st.action || '处理模块逻辑').slice(0, 180),
      }));
    if (validSteps.length >= 2) {
      validatedFlows.push({
        id: `agent-flow-${idx + 1}`,
        name: (fl.name || `核心主线 ${idx + 1}`).slice(0, 48),
        description: (fl.description || '').slice(0, 180),
        source: 'agent',
        steps: validSteps,
      });
    }
  }

  const validatedDomains = (built.domains || [])
    .map((d, idx) => ({
      id: `agent-domain-${idx + 1}`,
      name: (d.name || `功能域 ${idx + 1}`).slice(0, 28),
      summary: (d.summary || '').slice(0, 180),
      category: d.category || ('feature' as const),
      fileIds: (d.fileIds || []).filter((fid) => validFileSet.has(fid)),
    }))
    .filter((d) => d.fileIds.length > 0);

  const nextAgentGraph: AgentGraphCache = {
    builtAt: new Date().toISOString(),
    modelUsed: llm.model,
    architectureSummary: built.architectureSummary?.trim() || built.deltaSummary?.trim(),
    aiDeltaSummary: built.deltaSummary?.trim() || 'Agent 已完成核心骨架建图。',
    domains: validatedDomains.length >= 2 ? validatedDomains : existing?.domains,
    logicFlows: validatedFlows.length > 0 ? validatedFlows : existing?.logicFlows,
    files: nextFiles,
    edges: Array.from(edgeMap.values()),
    fileDetails: existing?.fileDetails || {},
  };

  store.agentGraph = nextAgentGraph;
  await saveRepoStore(store);

  const remainingCount = targetPool.filter((f) => !nextFiles[f.id]).length;
  return {
    updatedFileCount: Math.max(updatedCount, targetFiles.length),
    remainingCount,
    edgeCount: nextAgentGraph.edges.length,
    aiDeltaSummary: nextAgentGraph.aiDeltaSummary || '',
  };
}

/**
 * Single fast incremental batch (works for both Git-Diff patches AND `继续解读` continuation).
 * Always performs EXACTLY ONE LLM call, saves immediately, and returns exact remainingCount.
 */
export async function runSingleIncrementalBatch(params: {
  llm: LLMConfig;
  repoPath: string;
  graph: ProjectGraph;
  activeFiles: FileNode[];
  targetPool: FileNode[];
  pendingFiles: FileNode[];
  validFileSet: Set<string>;
  existing: AgentGraphCache;
  store: RepoStore;
  rawDiff?: RawGitDiffResult;
  batchSize: number;
  maxCharsPerFile: number;
  recordDiffHistory: boolean;
}): Promise<BatchResult> {
  const {
    llm,
    repoPath,
    graph,
    activeFiles,
    targetPool,
    pendingFiles,
    validFileSet,
    existing,
    store,
    rawDiff,
    batchSize,
    maxCharsPerFile,
    recordDiffHistory,
  } = params;

  const batch = pendingFiles.slice(0, batchSize);
  const batchIdSet = new Set(batch.map((f) => f.id));

  const nextFiles = { ...existing.files };
  for (const key of Object.keys(nextFiles)) {
    if (!validFileSet.has(key)) delete nextFiles[key];
  }

  const edgeMap = new Map<string, AgentEdgeCache>();
  for (const e of existing.edges) {
    if (validFileSet.has(e.source) && validFileSet.has(e.target)) {
      edgeMap.set(`${e.source}->${e.target}`, e);
    }
  }

  const nextDomains = (existing.domains || []).map((d) => ({
    ...d,
    fileIds: d.fileIds.filter((fid) => validFileSet.has(fid)),
  }));
  const domainById = new Map(nextDomains.map((d) => [d.id, d]));
  const domainByName = new Map(nextDomains.map((d) => [d.name, d]));
  const existingDomainsBrief = nextDomains.map((d) => ({
    id: d.id,
    name: d.name,
    summary: d.summary.slice(0, 48),
    category: d.category,
  }));

  const hubIds = [...targetPool]
    .sort((a, b) => b.metrics.fanIn + b.metrics.fanOut - (a.metrics.fanIn + a.metrics.fanOut))
    .slice(0, 12)
    .map((f) => f.id);

  const changedSources: Record<string, string> = {};
  for (const f of batch) {
    changedSources[f.id] = await readTruncatedFile(repoPath, f.id, maxCharsPerFile);
  }

  // Compact <=45-node context: current batch + direct neighbors + top hubs
  const contextIds = new Set<string>(batch.map((f) => f.id));
  for (const e of edgeMap.values()) {
    if (batchIdSet.has(e.source)) contextIds.add(e.target);
    if (batchIdSet.has(e.target)) contextIds.add(e.source);
    if (contextIds.size >= 36) break;
  }
  for (const hid of hubIds) {
    if (contextIds.size >= 45) break;
    contextIds.add(hid);
  }

  const compactExistingNodes = activeFiles
    .filter((f) => contextIds.has(f.id))
    .slice(0, 45)
    .map((f) => ({
      id: f.id,
      role: nextFiles[f.id]?.role || f.role || '',
      summary: (nextFiles[f.id]?.summary || f.aiSummary || f.summary).slice(0, 45),
    }));

  const relevantEdges = Array.from(edgeMap.values())
    .filter((e) => contextIds.has(e.source) && contextIds.has(e.target))
    .slice(0, 45);

  const assignedInDomains = new Set(nextDomains.flatMap((d) => d.fileIds));
  const batchUnassigned = batch.map((f) => f.id).filter((fid) => !assignedInDomains.has(fid));

  const diffPreview = (rawDiff?.unifiedDiff || graph.diff?.rawDiffPreview || '').slice(0, 4000);
  const prompt = `你是 VibeCheck 只读架构图谱维护 Agent。请根据本批代码文件（及可选 Git Diff），在「已有项目星图」上输出**增量补丁**。

重要规则：
1. 任何语言的代码（Python/GDScript/Go/Rust/TS/Java/C++/SQL/配置等）都要直接通读语义。
2. 所有文件 ID 必须严格来自输入，严禁编造不存在的路径。
3. 边（edges）包括 import、preload/load、api_call、data_flow、event、config、logic。
4. 评估本批文件复杂度/耦合/史山化，给出 0-100 的 shishanScore 与原因。
5. 为「尚未归类的本批文件」分配最贴合的既有功能域 id（放入 domainAssignments），必要时用 "new:新功能域名称"。

严格输出 JSON：
{
  "deltaSummary": "1~3句通俗易懂的中文讲清楚本批文件的作用或本轮改动核心逻辑",
  "updatedFiles": {
    "相对路径": {
      "role": "2~6字角色标签",
      "summary": "30~65字通俗详细的中文说明",
      "changeSummary": "如属本轮 diff 改动，20~50字白话说明具体改动；否则可省略",
      "shishanScore": 0到100整数,
      "shishanReasons": ["如有问题写白话原因"]
    }
  },
  "domainAssignments": {
    "尚未归类文件路径": "既有功能域 id（或 new:新功能域名称）"
  },
  "addedEdges": [
    { "source": "源文件路径", "target": "目标文件路径", "relation": "4~12字直白关系说明", "kind": "import|api_call|data_flow|event|config|logic" }
  ],
  "removedEdges": ["源文件路径->目标文件路径"]
}

${PLAIN_SPEAK_STYLE}

=== 既有功能域列表 ===
${JSON.stringify(existingDomainsBrief, null, 2)}

=== 尚未归类的本批文件 ===
${JSON.stringify(batchUnassigned, null, 2)}

=== 相关已有节点 ===
${JSON.stringify(compactExistingNodes, null, 2)}

=== 相关已有边 ===
${JSON.stringify(relevantEdges, null, 2)}
${diffPreview ? `\n=== 本轮 Git Diff (节选) ===\n${diffPreview}\n` : ''}
=== 本批文件最新源码 ===
${JSON.stringify(changedSources, null, 2)}`;

  const rawText = await callOpenAICompatible(
    llm,
    [
      {
        role: 'system',
        content: '你是严谨的只读代码架构师。直接阅读多语言代码与 Git Diff，输出事实准确的 JSON 图谱补丁。',
      },
      { role: 'user', content: prompt },
    ],
    true,
    { timeoutMs: getConfiguredTimeoutMs(llm, 120), maxTokens: 4096 }
  );

  const patch = extractJson<{
    deltaSummary?: string;
    updatedFiles?: Record<
      string,
      {
        role?: string;
        summary?: string;
        changeSummary?: string;
        shishanScore?: number;
        shishanReasons?: string[];
      }
    >;
    domainAssignments?: Record<string, string>;
    addedEdges?: Array<{ source: string; target: string; relation?: string; kind?: string }>;
    removedEdges?: string[];
  }>(rawText);

  const allUpdatedFileIds = new Set<string>();
  const changeSummariesByFile: Record<string, string> = {};
  let updatedCount = 0;

  for (const fNode of batch) {
    const info = patch.updatedFiles?.[fNode.id];
    if (info) {
      nextFiles[fNode.id] = {
        contentHash: fNode.contentHash,
        summary: info.summary?.trim() || nextFiles[fNode.id]?.summary || fNode.summary,
        role: info.role?.trim() || nextFiles[fNode.id]?.role || fNode.role,
        changeSummary: info.changeSummary?.trim() || nextFiles[fNode.id]?.changeSummary,
        shishanScore:
          typeof info.shishanScore === 'number'
            ? Math.max(0, Math.min(100, Math.round(info.shishanScore)))
            : nextFiles[fNode.id]?.shishanScore,
        shishanReasons: Array.isArray(info.shishanReasons)
          ? info.shishanReasons.slice(0, 4)
          : nextFiles[fNode.id]?.shishanReasons,
      };
    } else {
      // Ensure inspected file gets a valid entry & synced hash so `继续解读` always makes forward progress!
      nextFiles[fNode.id] = {
        contentHash: fNode.contentHash,
        summary: nextFiles[fNode.id]?.summary || fNode.summary,
        role: nextFiles[fNode.id]?.role || fNode.role,
        shishanScore: nextFiles[fNode.id]?.shishanScore,
        shishanReasons: nextFiles[fNode.id]?.shishanReasons,
      };
    }
    if (store.files[fNode.id]) {
      store.files[fNode.id].aiSummary = nextFiles[fNode.id].summary;
      store.files[fNode.id].role = nextFiles[fNode.id].role;
    }
    if (info?.changeSummary?.trim()) changeSummariesByFile[fNode.id] = info.changeSummary.trim();
    allUpdatedFileIds.add(fNode.id);
    updatedCount++;
  }

  if (patch.updatedFiles) {
    for (const [fid, info] of Object.entries(patch.updatedFiles)) {
      if (!validFileSet.has(fid) || batchIdSet.has(fid)) continue;
      const fNode = activeFiles.find((x) => x.id === fid)!;
      nextFiles[fid] = {
        contentHash: fNode.contentHash,
        summary: info.summary?.trim() || fNode.summary,
        role: info.role?.trim(),
        changeSummary: info.changeSummary?.trim(),
        shishanScore:
          typeof info.shishanScore === 'number'
            ? Math.max(0, Math.min(100, Math.round(info.shishanScore)))
            : undefined,
        shishanReasons: Array.isArray(info.shishanReasons) ? info.shishanReasons.slice(0, 4) : undefined,
      };
      if (store.files[fid]) {
        store.files[fid].aiSummary = nextFiles[fid].summary;
        store.files[fid].role = nextFiles[fid].role;
      }
      if (info.changeSummary?.trim()) changeSummariesByFile[fid] = info.changeSummary.trim();
      allUpdatedFileIds.add(fid);
      updatedCount++;
    }
  }

  const removedSet = new Set(patch.removedEdges || []);
  for (const rem of removedSet) edgeMap.delete(rem);
  for (const ae of patch.addedEdges || []) {
    if (validFileSet.has(ae.source) && validFileSet.has(ae.target) && ae.source !== ae.target) {
      edgeMap.set(`${ae.source}->${ae.target}`, {
        source: ae.source,
        target: ae.target,
        relation: (ae.relation || '依赖').slice(0, 24),
        kind: normalizeEdgeKind(ae.kind),
      });
    }
  }

  if (patch.domainAssignments) {
    for (const [fid, targetDom] of Object.entries(patch.domainAssignments)) {
      if (!validFileSet.has(fid) || !targetDom) continue;
      for (const d of nextDomains) {
        d.fileIds = d.fileIds.filter((x) => x !== fid);
      }
      if (targetDom.startsWith('new:')) {
        const newName = targetDom.slice(4).trim() || '新功能模块';
        let created = domainByName.get(newName);
        if (!created) {
          created = {
            id: `agent-domain-${nextDomains.length + 1}`,
            name: newName,
            summary: nextFiles[fid]?.summary || `${newName}相关文件`,
            category: 'feature',
            fileIds: [],
          };
          nextDomains.push(created);
          domainById.set(created.id, created);
          domainByName.set(created.name, created);
        }
        created.fileIds.push(fid);
      } else {
        const existingDom = domainById.get(targetDom) || domainByName.get(targetDom);
        if (existingDom) existingDom.fileIds.push(fid);
      }
    }
  }

  const nextDeltaSummary =
    patch.deltaSummary?.trim() || existing.aiDeltaSummary || '已完成本批文件解读并写入星图。';

  store.agentGraph = {
    builtAt: new Date().toISOString(),
    modelUsed: llm.model,
    architectureSummary: existing.architectureSummary,
    aiDeltaSummary: nextDeltaSummary,
    domains: nextDomains.filter((d) => d.fileIds.length > 0),
    logicFlows: existing.logicFlows,
    files: nextFiles,
    edges: Array.from(edgeMap.values()),
    fileDetails: existing.fileDetails || {},
  };

  // Append or merge diffHistory entry (never spam duplicates across rapid multi-batch continuations!)
  if (recordDiffHistory) {
    const diffItems: DiffFileChangeItem[] = graph.files
      .filter((f) => f.diffStatus !== 'unchanged' || allUpdatedFileIds.has(f.id))
      .map((f) => {
        const deg = graph.healthDelta?.degradedFiles.find((d) => d.filePath === f.id);
        const imp = graph.healthDelta?.improvedFiles.find((d) => d.filePath === f.id);
        return {
          filePath: f.id,
          status: f.diffStatus === 'unchanged' ? 'modified' : f.diffStatus,
          linesAdded: f.linesAdded,
          linesDeleted: f.linesDeleted,
          changeSummary: changeSummariesByFile[f.id] || f.changeSummary,
          changedSymbols: f.symbols
            .filter((s) => s.diffStatus !== 'unchanged')
            .slice(0, 12)
            .map((s) => ({ name: s.qualifiedName, kind: s.kind, status: s.diffStatus })),
          shishanScore: f.metrics.shishanScore,
          shishanDelta: deg ? deg.delta : imp ? imp.delta : undefined,
        };
      });

    if (diffItems.length > 0) {
      const commitHash = graph.diff?.headCommit || 'working';
      const diffMode = graph.diff?.mode || 'working';
      const latest = store.diffHistory?.[0];
      const canMerge =
        Boolean(latest) &&
        latest!.source === 'agent_diff' &&
        latest!.commitHash === commitHash &&
        latest!.diffMode === diffMode &&
        Date.now() - new Date(latest!.createdAt).getTime() < 10 * 60 * 1000;

      if (canMerge && latest) {
        const byPath = new Map(latest.files.map((item) => [item.filePath, item]));
        for (const item of diffItems) {
          const prev = byPath.get(item.filePath);
          byPath.set(item.filePath, {
            ...item,
            changeSummary: item.changeSummary || prev?.changeSummary,
          });
        }
        latest.files = Array.from(byPath.values());
        latest.aiDeltaSummary = nextDeltaSummary;
        latest.health = graph.health;
        latest.healthDelta = graph.healthDelta;
      } else {
        const roundIdx = (store.diffHistory?.length || 0) + 1;
        const entry: DiffHistoryEntry = {
          id: crypto.randomUUID(),
          label: `第 ${roundIdx} 轮 · ${commitHash}`,
          createdAt: new Date().toISOString(),
          branch: graph.diff?.branch || 'local',
          commitHash,
          diffMode,
          baseRef: graph.diff?.baseRef || 'HEAD',
          targetRef: graph.diff?.targetRef || 'WORKING',
          source: 'agent_diff',
          aiDeltaSummary: nextDeltaSummary,
          totalLinesAdded: graph.diff?.totalLinesAdded || 0,
          totalLinesDeleted: graph.diff?.totalLinesDeleted || 0,
          files: diffItems,
          addedEdges: graph.diff?.addedEdges || [],
          removedEdges: graph.diff?.removedEdges || [],
          health: graph.health,
          healthDelta: graph.healthDelta,
          auditVerdict: store.audits[0]?.verdict,
          auditTrustScore: store.audits[0]?.trustScore,
        };
        store.diffHistory = [entry, ...(store.diffHistory || [])].slice(0, 40);
      }
    }
  }

  await saveRepoStore(store);

  const remainingCount = targetPool.filter((f) => {
    const m = nextFiles[f.id];
    return !m || m.contentHash !== f.contentHash;
  }).length;

  return {
    updatedFileCount: updatedCount,
    remainingCount,
    edgeCount: store.agentGraph.edges.length,
    aiDeltaSummary: nextDeltaSummary,
  };
}
