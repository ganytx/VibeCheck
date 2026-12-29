import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentAskRequest,
  AgentAskResponse,
  AgentToolTrace,
  DiffMode,
  FileLogicGraph,
  FileNode,
  InternalCallEdge,
  InternalEdgeKind,
  ProjectGraph,
  SymbolGroup,
  SymbolKind,
  SymbolNode,
} from '../../shared/types.js';
import { isNonCodeFile } from '../analyzers/universalAnalyzer.js';
import {
  extractJson,
  getPendingCodeFiles,
  PLAIN_SPEAK_STYLE,
  readTruncatedFile,
  runInitialSkeletonBuild,
  runSingleIncrementalBatch,
} from './agentGraphBatch.js';
import { callOpenAICompatible, getConfiguredTimeoutMs } from './llmCompat.js';
import { runReadOnlyToolAgent } from './readOnlyAgent.js';
import { buildSymbolGroups } from './domainService.js';
import type { RawGitDiffResult } from './gitService.js';
import {
  hashContent,
  loadGlobalConfig,
  saveRepoStore,
  type RepoStore,
} from './storageService.js';

async function requireConfiguredLLM() {
  const { llm } = await loadGlobalConfig();
  const ready =
    llm.enabled &&
    (Boolean(llm.apiKey.trim()) ||
      llm.baseUrl.includes('localhost') ||
      llm.baseUrl.includes('127.0.0.1'));
  if (!ready) {
    throw new Error(
      '请先在右上角「审查模型设置」中启用并配置 OpenAI 兼容模型（如 DeepSeek / Gemini Flash / GPT-4o-mini / 本地 Ollama），即可让 Agent 直接通读任意语言代码并建图。'
    );
  }
  return llm;
}

/**
 * Level 1: Universal All-Language Agent Graph Builder & Resumable Single-Batch Patcher.
 * Every HTTP call runs AT MOST 1 fast LLM batch, saves immediately to disk, and returns remainingCount.
 */
export async function buildOrPatchAgentGraph(params: {
  repoPath: string;
  graph: ProjectGraph;
  store: RepoStore;
  rawDiff?: RawGitDiffResult;
  mode?: 'auto' | 'full' | 'continue';
}): Promise<{
  action: 'full_build' | 'incremental_patch' | 'continue_batch' | 'up_to_date';
  updatedFileCount: number;
  remainingCount: number;
  edgeCount: number;
  aiDeltaSummary: string;
}> {
  const llm = await requireConfiguredLLM();
  const { repoPath, graph, store, rawDiff, mode = 'auto' } = params;

  const batchSize = Math.max(2, Math.min(20, Math.round(llm.batchSize || 6)));
  const maxCharsPerFile = Math.max(600, Math.min(4000, Math.round(llm.maxCharsPerFile || 1600)));

  const activeFiles = graph.files.filter((f) => f.diffStatus !== 'deleted');
  const codeOnlyFiles = activeFiles.filter((f) => !isNonCodeFile(f.id));
  const targetPool = codeOnlyFiles.length > 0 ? codeOnlyFiles : activeFiles;
  const validFileSet = new Set(activeFiles.map((f) => f.id));
  const existing = store.agentGraph;

  if (mode === 'full' || !existing || Object.keys(existing.files).length === 0) {
    const res = await runInitialSkeletonBuild({
      llm,
      repoPath,
      activeFiles,
      targetPool,
      validFileSet,
      existing,
      store,
      batchSize,
      maxCharsPerFile,
    });
    return { action: 'full_build', ...res };
  }

  const { pendingFiles, staleFiles } = getPendingCodeFiles(targetPool, existing);
  if (pendingFiles.length === 0) {
    return {
      action: 'up_to_date',
      updatedFileCount: 0,
      remainingCount: 0,
      edgeCount: existing.edges.length,
      aiDeltaSummary: existing.aiDeltaSummary || '当前全部代码文件均已完成解读，星图已是最新状态。',
    };
  }

  const res = await runSingleIncrementalBatch({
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
    recordDiffHistory: mode === 'auto' && staleFiles.length > 0,
  });

  return {
    action: mode === 'continue' ? 'continue_batch' : 'incremental_patch',
    ...res,
  };
}

/**
 * Targeted Domain-Scoped AI Interpretation: reads ONLY the files inside one Functional Domain
 * and updates their plain-Chinese explanations, roles, domain summary & internal relationships.
 */
export async function interpretDomainWithAgent(params: {
  repoPath: string;
  domainId: string;
  graph: ProjectGraph;
  store: RepoStore;
}): Promise<{ updatedFileCount: number; domainSummary: string }> {
  const llm = await requireConfiguredLLM();
  const { repoPath, domainId, graph, store } = params;
  const domain = graph.domains.find((d) => d.id === domainId);
  if (!domain) {
    throw new Error(`找不到功能域: ${domainId}`);
  }

  const targetFiles = domain.fileIds.slice(0, 18);
  const codeBundle: Array<{ path: string; code: string }> = [];
  for (const fid of targetFiles) {
    codeBundle.push({ path: fid, code: await readTruncatedFile(repoPath, fid, 3600) });
  }

  const prompt = `你是 VibeCheck 只读代码讲解专家。用户正在查看项目的「${domain.name}」功能圈，请你通读这个圈内的全部文件源码，用通俗详细、说人话的中文给出深度解读。

${PLAIN_SPEAK_STYLE}

严格返回 JSON：
{
  "domainSummary": "45~95字通俗详细的中文说明：这个功能圈整体负责什么、内部各个文件是怎么分工协作的",
  "files": {
    "相对路径": {
      "role": "2~6字角色标签",
      "summary": "40~80字通俗详细的中文说明：这个文件干什么、核心逻辑与关键数据是什么",
      "shishanScore": 0到100整数,
      "shishanReasons": ["如有复杂度/耦合/隐患列出白话原因"]
    }
  }
}

=== 「${domain.name}」功能圈源码 ===
${JSON.stringify(codeBundle, null, 2)}`;

  const rawText = await callOpenAICompatible(
    llm,
    [
      { role: 'system', content: '你是善于用通俗白话讲透代码的只读架构师。严格输出合法 JSON。' },
      { role: 'user', content: prompt },
    ],
    true,
    { timeoutMs: getConfiguredTimeoutMs(llm, 120), maxTokens: 8192 }
  );

  const parsed = extractJson<{
    domainSummary?: string;
    files?: Record<
      string,
      { role?: string; summary?: string; shishanScore?: number; shishanReasons?: string[] }
    >;
  }>(rawText);

  if (!store.agentGraph) {
    store.agentGraph = {
      builtAt: new Date().toISOString(),
      modelUsed: llm.model,
      files: {},
      edges: [],
      fileDetails: {},
    };
  }

  let updatedCount = 0;
  for (const fid of targetFiles) {
    const info = parsed.files?.[fid];
    if (!info) continue;
    const fNode = graph.files.find((f) => f.id === fid);
    store.agentGraph.files[fid] = {
      contentHash: fNode?.contentHash || '',
      summary: info.summary?.trim() || fNode?.summary || fid,
      role: info.role?.trim(),
      shishanScore:
        typeof info.shishanScore === 'number'
          ? Math.max(0, Math.min(100, Math.round(info.shishanScore)))
          : undefined,
      shishanReasons: Array.isArray(info.shishanReasons) ? info.shishanReasons.slice(0, 4) : undefined,
    };
    if (store.files[fid]) {
      store.files[fid].aiSummary = store.agentGraph.files[fid].summary;
      store.files[fid].role = store.agentGraph.files[fid].role;
    }
    updatedCount++;
  }

  if (parsed.domainSummary?.trim()) {
    const existingDomains = store.agentGraph.domains || graph.domains.map((d) => ({
      id: d.id,
      name: d.name,
      summary: d.summary,
      category: d.category,
      fileIds: d.fileIds,
    }));
    store.agentGraph.domains = existingDomains.map((d) =>
      d.id === domainId ? { ...d, summary: parsed.domainSummary!.trim().slice(0, 200) } : d
    );
  }

  await saveRepoStore(store);
  return {
    updatedFileCount: updatedCount,
    domainSummary: parsed.domainSummary?.trim() || domain.summary,
  };
}

/**
 * Level 2: On-Demand Deep-Dive Agent Analysis for a Single File (ANY language!).
 * Reads the file's real source with line numbers and extracts:
 *   - Classes / Structs
 *   - Functions / Methods
 *   - Key Variables / State / Constants (with dataType, scope, mutability, business purpose!)
 *   - Internal Edges: contains, calls, reads (variable), writes (variable), external calls
 * Cached strictly by file contentHash so unchanged files open instantly with 0 tokens!
 */
export async function analyzeFileDetailWithAgent(params: {
  repoPath: string;
  filePath: string;
  graph: ProjectGraph;
  store: RepoStore;
  forceRefresh?: boolean;
}): Promise<{
  cached: boolean;
  file: FileNode;
}> {
  const { repoPath, filePath, graph, store, forceRefresh } = params;
  const targetFile = graph.files.find((f) => f.id === filePath);
  if (!targetFile) {
    throw new Error(`找不到文件: ${filePath}`);
  }

  const absPath = path.join(repoPath, filePath);
  const source = await fs.readFile(absPath, 'utf8');
  const currentHash = hashContent(source);

  const cachedDetail = store.agentGraph?.fileDetails?.[filePath];
  if (!forceRefresh && cachedDetail && cachedDetail.contentHash === currentHash) {
    const { symbolGroups, symbolGroupEdges } = buildSymbolGroups(
      cachedDetail.symbols,
      cachedDetail.internalEdges,
      cachedDetail.symbolGroups
    );
    return {
      cached: true,
      file: {
        ...targetFile,
        aiSummary: cachedDetail.summary || targetFile.aiSummary,
        role: cachedDetail.role || targetFile.role,
        symbols: cachedDetail.symbols,
        internalEdges: cachedDetail.internalEdges,
        symbolGroups,
        symbolGroupEdges,
        detailSource: 'agent',
        detailAnalyzedAt: cachedDetail.analyzedAt,
      },
    };
  }

  const llm = await requireConfiguredLLM();

  const lines = source.split(/\r?\n/);
  const numberedCode = lines
    .slice(0, 600)
    .map((ln, idx) => `${idx + 1}: ${ln}`)
    .join('\n');

  const neighborFiles = graph.files
    .filter((f) => f.id !== filePath && f.diffStatus !== 'deleted')
    .map((f) => f.id)
    .slice(0, 60);

  const prompt = `你是 VibeCheck 文件级深度逻辑与变量数据流分析 Agent。请通读下面这份 ${targetFile.language} 源码（带行号），把该文件拆解为一张人类一眼就能看懂的「内部类 + 函数 + 关键变量 + 数据流」细粒度逻辑图。

要求：
1. 识别所有核心类/结构体 (class)、核心函数/方法 (function / method / async_function / async_method)，以及**关键变量/常量/状态字段 (variable)**（例如全局配置、缓存字典、状态属性、关键上下文变量、重要临时汇总变量，不用把循环下标 i 这种无关变量放进来）。
2. 为**每一个节点（特别是每个关键变量）**写一段通俗易懂、略详细一点的中文说明 (summary，约 30~65 字)：
   - 对函数/方法：说清楚它「接收什么输入 → 做了什么核心事情 → 返回或改变了什么」；
   - 对关键变量：说清楚它「里面具体存着什么数据、为什么需要存它、主要被谁读写」，并注明类型 (dataType)、作用域 (scope) 与可变性 (mutability: constant|mutable|state)。

${PLAIN_SPEAK_STYLE}
3. 画出节点之间的真实连线 (edges)：
   - contains: 类包含方法或状态变量
   - calls: 函数/方法调用另一个函数/方法
   - reads: 函数/方法**读取**某个关键变量
   - writes: 函数/方法**修改/写入**某个关键变量
   - external: 函数/方法调用了外部项目文件（externalFile 必须从「项目其他文件列表」中精确选取）
4. 把上面提取的所有类、函数、方法和关键变量，按**功能职责归纳为 2~5 个内部功能圈 (symbolGroups)**（例如「状态与配置变量」「输入校验与风控」「核心业务计算」「数据读写与外部调用」），让人类打开文件先看 2~5 个功能圈就能一眼懂整个文件的结构！
5. 对复杂、嵌套深、偷懒占位或高风险的函数给出 shishanScore (0-100) 和 reasons。
6. 控制输出体积：最多提取 28 个最核心的类/函数/关键变量与 40 条核心连线，确保 JSON 简洁完整不被截断。

严格返回 JSON：
{
  "fileRole": "2~6字角色标签",
  "fileSummary": "35~75字通俗详细的中文总结",
  "symbolGroups": [
    {
      "name": "内部功能组中文名（4~10字）",
      "summary": "25~55字白话说明这组函数和变量一起完成什么功能",
      "symbolNames": ["属于该组的 qualifiedName 列表"]
    }
  ],
  "symbols": [
    {
      "qualifiedName": "如 OrderService 或 OrderService.process_order 或 API_SECRET_KEY",
      "name": "短名称",
      "kind": "class|function|method|async_function|async_method|variable",
      "parentClass": "如果属于某个类填类名，否则省略",
      "startLine": 起始行号整数,
      "endLine": 结束行号整数,
      "signature": "简短声明或赋值签名",
      "summary": "清晰说明它的业务作用/保存了什么数据",
      "dataType": "仅 variable 填写，如 dict[str, Order] / str / float",
      "scope": "global|module|class|local|config",
      "mutability": "constant|mutable|state",
      "cyclomatic": 估计分支复杂度整数(变量填1),
      "maxNesting": 估计最大嵌套层数(变量填0),
      "shishanScore": 0到100整数,
      "reasons": ["如有复杂度高/偷懒/安全隐患写明原因"]
    }
  ],
  "edges": [
    {
      "source": "源节点 qualifiedName",
      "target": "目标节点 qualifiedName（如果是 external 填外部符号名如 OrderRepository.save）",
      "edgeKind": "contains|calls|reads|writes|external",
      "label": "简短关系标签，如 读取黑名单/写入订单状态/调用扣款",
      "externalFile": "仅 external 时填写，必须来自项目其他文件列表"
    }
  ]
}

=== 目标文件路径 ===
${filePath}

=== 项目其他文件列表（供 externalFile 匹配） ===
${JSON.stringify(neighborFiles)}

=== 带行号的源码 ===
${numberedCode}`;

  const rawText = await callOpenAICompatible(
    llm,
    [
      {
        role: 'system',
        content:
          '你是精通全编程语言的只读代码逻辑与数据流审查 Agent。你必须严格依据提供的带行号源码输出真实、准确的 JSON 图谱，绝不捏造不存在的变量或函数。',
      },
      { role: 'user', content: prompt },
    ],
    true,
    { timeoutMs: getConfiguredTimeoutMs(llm, 120), maxTokens: 8192 }
  );

  const parsed = extractJson<{
    fileRole?: string;
    fileSummary?: string;
    symbolGroups?: Array<{
      name?: string;
      summary?: string;
      symbolNames?: string[];
    }>;
    symbols?: Array<{
      qualifiedName: string;
      name?: string;
      kind?: string;
      parentClass?: string;
      startLine?: number;
      endLine?: number;
      signature?: string;
      summary?: string;
      dataType?: string;
      scope?: SymbolNode['scope'];
      mutability?: SymbolNode['mutability'];
      cyclomatic?: number;
      maxNesting?: number;
      shishanScore?: number;
      reasons?: string[];
    }>;
    edges?: Array<{
      source: string;
      target: string;
      edgeKind?: string;
      label?: string;
      externalFile?: string;
    }>;
  }>(rawText);

  const allowedKinds = new Set<SymbolKind>([
    'class',
    'function',
    'method',
    'async_function',
    'async_method',
    'variable',
  ]);
  const validNeighborSet = new Set(neighborFiles);

  // Preserve static diff status by matching qualifiedName if available
  const staticDiffByQName = new Map<string, SymbolNode['diffStatus']>();
  for (const s of targetFile.symbols) {
    staticDiffByQName.set(s.qualifiedName, s.diffStatus);
  }

  const symByQName = new Map<string, SymbolNode>();
  const symbols: SymbolNode[] = [];

  for (const rawSym of parsed.symbols || []) {
    if (!rawSym.qualifiedName) continue;
    const qname = rawSym.qualifiedName.trim();
    if (symByQName.has(qname)) continue;

    const kind: SymbolKind = allowedKinds.has(rawSym.kind as SymbolKind)
      ? (rawSym.kind as SymbolKind)
      : 'function';
    const startLine = Math.max(1, Math.min(lines.length, Math.round(rawSym.startLine || 1)));
    const endLine = Math.max(startLine, Math.min(lines.length, Math.round(rawSym.endLine || startLine)));

    const symFindings = targetFile.findings.filter(
      (fd) => fd.line >= startLine && fd.line <= endLine
    );

    const sym: SymbolNode = {
      id: `${filePath}::${kind === 'variable' ? 'var:' : ''}${qname}`,
      name: rawSym.name?.trim() || qname.split('.').pop() || qname,
      qualifiedName: qname,
      kind,
      parentClass: rawSym.parentClass?.trim() || undefined,
      filePath,
      startLine,
      endLine,
      signature: (rawSym.signature || qname).slice(0, 120),
      summary: rawSym.summary?.trim() || qname,
      aiSummary: rawSym.summary?.trim(),
      dataType: rawSym.dataType?.trim(),
      scope: rawSym.scope,
      mutability: rawSym.mutability,
      decorators: [],
      calls: [],
      metrics: {
        loc: Math.max(1, endLine - startLine + 1),
        cyclomatic: Math.max(1, Math.round(rawSym.cyclomatic || 1)),
        maxNesting: Math.max(0, Math.round(rawSym.maxNesting || 0)),
        paramCount: 0,
        shishanScore: Math.max(0, Math.min(100, Math.round(rawSym.shishanScore || 0))),
        reasons: Array.isArray(rawSym.reasons) ? rawSym.reasons.slice(0, 4) : [],
      },
      diffStatus:
        targetFile.diffStatus === 'added'
          ? 'added'
          : staticDiffByQName.get(qname) || 'unchanged',
      findings: symFindings,
    };

    symByQName.set(qname, sym);
    symbols.push(sym);
  }

  const allowedEdgeKinds = new Set<InternalEdgeKind>([
    'contains',
    'calls',
    'reads',
    'writes',
    'external',
  ]);
  const internalEdges: InternalCallEdge[] = [];
  const seenEdge = new Set<string>();

  for (const e of parsed.edges || []) {
    const srcSym = symByQName.get(e.source?.trim() || '');
    if (!srcSym) continue;
    const edgeKind: InternalEdgeKind = allowedEdgeKinds.has(e.edgeKind as InternalEdgeKind)
      ? (e.edgeKind as InternalEdgeKind)
      : 'calls';

    if (edgeKind === 'external' && e.externalFile && validNeighborSet.has(e.externalFile)) {
      const targetId = `external::${e.externalFile}::${e.target}`;
      const eid = `${srcSym.id}->${targetId}`;
      if (!seenEdge.has(eid)) {
        seenEdge.add(eid);
        internalEdges.push({
          id: eid,
          source: srcSym.id,
          target: targetId,
          targetLabel: (e.label || e.target || '外部调用').slice(0, 28),
          edgeKind: 'external',
          isExternal: true,
          externalFile: e.externalFile,
          diffStatus: 'unchanged',
        });
      }
      continue;
    }

    const tgtSym = symByQName.get(e.target?.trim() || '');
    if (!tgtSym || tgtSym.id === srcSym.id) continue;

    const eid = `${srcSym.id}:${edgeKind}:${tgtSym.id}`;
    if (!seenEdge.has(eid)) {
      seenEdge.add(eid);
      internalEdges.push({
        id: eid,
        source: srcSym.id,
        target: tgtSym.id,
        targetLabel:
          e.label?.trim().slice(0, 20) ||
          (edgeKind === 'reads'
            ? '读取'
            : edgeKind === 'writes'
              ? '写入'
              : edgeKind === 'contains'
                ? '包含'
                : '调用'),
        edgeKind,
        isExternal: false,
        diffStatus: 'unchanged',
      });
    }
  }

  // Build validated Agent internal functional groups (falling back cleanly to static grouping)
  const rawAgentGroups: SymbolGroup[] = (parsed.symbolGroups || [])
    .map((g, idx) => ({
      id: `agent-sg-${idx + 1}`,
      name: (g.name || `功能模块 ${idx + 1}`).slice(0, 26),
      summary: (g.summary || '').slice(0, 160),
      symbolIds: (g.symbolNames || [])
        .map((qn) => symByQName.get(qn.trim())?.id)
        .filter((id): id is string => Boolean(id)),
      source: 'agent' as const,
    }))
    .filter((g) => g.symbolIds.length > 0);

  const { symbolGroups, symbolGroupEdges } = buildSymbolGroups(
    symbols,
    internalEdges,
    rawAgentGroups.length >= 2 ? rawAgentGroups : undefined
  );

  // Persist into store.agentGraph.fileDetails keyed by contentHash
  if (!store.agentGraph) {
    store.agentGraph = {
      builtAt: new Date().toISOString(),
      modelUsed: llm.model,
      files: {},
      edges: [],
      fileDetails: {},
    };
  }
  const analyzedAt = new Date().toISOString();
  store.agentGraph.fileDetails[filePath] = {
    contentHash: currentHash,
    analyzedAt,
    modelUsed: llm.model,
    summary: parsed.fileSummary?.trim(),
    role: parsed.fileRole?.trim(),
    symbols,
    internalEdges,
    symbolGroups,
    symbolGroupEdges,
  };
  if (parsed.fileSummary?.trim() && store.files[filePath]) {
    store.files[filePath].aiSummary = parsed.fileSummary.trim();
    store.files[filePath].role = parsed.fileRole?.trim();
  }
  await saveRepoStore(store);

  return {
    cached: false,
    file: {
      ...targetFile,
      aiSummary: parsed.fileSummary?.trim() || targetFile.aiSummary,
      role: parsed.fileRole?.trim() || targetFile.role,
      symbols,
      internalEdges,
      symbolGroups,
      symbolGroupEdges,
      detailSource: 'agent',
      detailAnalyzedAt: analyzedAt,
    },
  };
}

/**
 * Context-Aware Star Map Floating Q&A Agent.
 * Answers questions about the current view, where a feature is implemented,
 * or what changed in the current diff, AND returns exact file/domain IDs
 * so the Star Map immediately spotlights them!
 */
export async function askStarMapAgent(params: {
  repoPath: string;
  question: string;
  graph: ProjectGraph;
  context?: AgentAskRequest['context'];
  history?: AgentAskRequest['history'];
  diffMode?: DiffMode;
  baseRef?: string;
  targetRef?: string;
  rawUnifiedDiff?: string;
  onStep?: (trace: AgentToolTrace) => void;
}): Promise<AgentAskResponse> {
  const {
    repoPath,
    question,
    graph,
    context,
    history = [],
    diffMode = 'working',
    baseRef,
    targetRef,
    rawUnifiedDiff = '',
    onStep,
  } = params;
  const activeFiles = graph.files.filter((f) => f.diffStatus !== 'deleted');
  const validFileSet = new Set(activeFiles.map((f) => f.id));
  const validDomainSet = new Set(graph.domains.map((d) => d.id));

  const { llm } = await loadGlobalConfig();
  const canUseLLM =
    llm.enabled &&
    (Boolean(llm.apiKey.trim()) ||
      llm.baseUrl.includes('localhost') ||
      llm.baseUrl.includes('127.0.0.1'));

  if (!canUseLLM) {
    // Smart offline semantic keyword locator so floating Q&A works even without an API key!
    const qLower = question.toLowerCase();
    const tokens = (question.match(/[\u4e00-\u9fa5]{2,}|[a-zA-Z0-9_]{2,}/g) || []).map((t) =>
      t.toLowerCase()
    );

    const synonymMap: Array<[RegExp, RegExp]> = [
      [/前端|渲染|星图|画布|界面|ui|样式|点击/, /(canvas|app\.tsx|panel|modal|css|palette|react)/i],
      [/llm|大模型|ai|agent|审查|核验|防糊弄|提示词|prompt/, /(agent|audit|llm|prompt)/i],
      [/历史|存储|缓存|快照|持久化|数据库|保存/, /(storage|store|repo|snapshot|cache|db)/i],
      [/解析|ast|python|复杂度|史山|耦合|评分/, /(python_ast|analyzer|scoring|metric)/i],
      [/git|diff|改动|提交|分支/, /(gitservice|diff)/i],
      [/桌面|窗口|electron|文件夹/, /(electron|main\.cjs|preload)/i],
      [/主线|流程|逻辑|架构/, /(logicflow|domain|graphservice)/i],
    ];

    const scoredFiles = activeFiles
      .map((f) => {
        let score = 0;
        const hay = `${f.id} ${f.aiSummary || f.summary} ${f.role || ''} ${f.symbols
          .map((s) => `${s.qualifiedName} ${s.summary}`)
          .join(' ')}`.toLowerCase();

        for (const tok of tokens) {
          if (hay.includes(tok)) score += 3;
        }
        for (const [cnRe, codeRe] of synonymMap) {
          if (cnRe.test(qLower) && codeRe.test(f.id)) score += 6;
        }
        if (context?.selectedFileId === f.id || context?.drillFileId === f.id) score += 2;
        return { file: f, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    const matchedDomains = graph.domains
      .filter((d) => {
        if (scoredFiles.some((sf) => d.fileIds.includes(sf.file.id))) return true;
        const dh = `${d.name} ${d.summary}`.toLowerCase();
        return tokens.some((t) => dh.includes(t));
      })
      .map((d) => d.id);

    if (scoredFiles.length === 0) {
      return {
        mode: 'static',
        answer:
          '离线关键词模式下未直接匹配到相关文件。你可以尝试包含具体模块名/文件名（如「存储」「LLM」「星图」「diff」），或在右上角配置模型 Key 启用只读 Agent 自由问答。',
        referencedFiles: [],
        referencedDomainIds: [],
      };
    }

    const lines = scoredFiles.map(
      (s, i) => `${i + 1}. **${s.file.id}**：${s.file.aiSummary || s.file.summary}`
    );
    return {
      mode: 'static',
      answer: `离线检索定位到以下最相关的实现位置（已在星图上高亮，点击下方文件可直接定位）：\n${lines.join('\n')}`,
      referencedFiles: scoredFiles.map((s) => ({
        fileId: s.file.id,
        reason: s.file.aiSummary || s.file.summary,
      })),
      referencedDomainIds: matchedDomains.slice(0, 3),
    };
  }

  // LLM Mode: Real Read-Only Tool-Calling Agent with sandboxed source & diff inspection
  const focusedFileId = context?.drillFileId || context?.selectedFileId || null;
  let focusedFileSource = '';
  if (focusedFileId && validFileSet.has(focusedFileId)) {
    focusedFileSource = await readTruncatedFile(repoPath, focusedFileId, 2500);
  }

  const domainBriefs = graph.domains.map((d) => ({
    id: d.id,
    name: d.name,
    summary: d.summary,
    files: d.fileIds,
  }));

  // Compact orientation index (Agent can query full list / source / diff via tools!)
  const fileIndex = activeFiles
    .slice(0, 45)
    .map(
      (f) =>
        `${f.id} | ${f.role || f.language} | ${f.aiSummary || f.summary}${f.diffStatus !== 'unchanged' ? ` [${f.diffStatus}]` : ''}`
    );

  const changedFilesBrief = graph.files
    .filter((f) => f.diffStatus !== 'unchanged')
    .slice(0, 40)
    .map((f) => `${f.id} (${f.diffStatus}, +${f.linesAdded}/-${f.linesDeleted})`);

  const recentHistory = history.slice(-6).map((m) => ({
    role: m.role,
    content: m.content.slice(0, 600),
  }));

  const systemPrompt = `你是 VibeCheck 星图随行「只读 Tool-Calling 源码问答 Agent」。你拥有 5 个沙箱内只读工具，可以自主翻阅真实源码和真实 Git Diff：
- read_file(path, startLine, endLine)：读取任意文件真实源码
- search_code(query, pathPrefix?)：全仓检索函数、变量、调用点、路由或报错
- get_file_diff(path?)：获取指定文件或全仓的真实行级 Git Diff
- get_neighbors(path)：查文件的上下游依赖、符号清单、史山评分与静态告警
- list_files(pathPrefix?, keyword?)：列出匹配的文件

${PLAIN_SPEAK_STYLE}

核心原则（**严禁只看 1 行摘要瞎猜！**）：
1. 只要用户问到具体实现机制、为什么这样写、隐藏 Bug、重构风险、某个功能到底怎么跑、或本轮 Diff 改了什么，**必须先主动调用 read_file / get_file_diff / search_code / get_neighbors 翻看真实代码与真实 Diff**，然后再作答，并尽量注明真实文件名、函数名和行号。
2. 回答要**通俗易懂、略微详细**：分点（1/2/3）讲清运作链条与关键细节，约 150~380 字左右，不啰嗦也不空泛。
3. 严禁编造不存在的文件路径或函数名；把回答中涉及的真实文件路径放进 referencedFiles、功能域放进 referencedDomainIds，前端会自动在星图上聚光高亮它们！

严格返回 JSON 格式：
{
  "answer": "基于真实源码/Diff 的通俗详细中文回答（可用换行和 1. 2. 3. 分点）...",
  "referencedFiles": [
    { "fileId": "真实相对路径", "reason": "15~45字白话说明这个文件具体负责什么" }
  ],
  "referencedDomainIds": ["真实 domain id"]
}`;

  const userPayload = {
    question,
    currentView: context || { viewLevel: 'domains' },
    architectureSummary: graph.architectureSummary || '',
    totalFiles: activeFiles.length,
    domains: domainBriefs,
    filesPreview: fileIndex,
    currentDiff: graph.diff
      ? {
          changedFiles: changedFilesBrief,
          totalLinesAdded: graph.diff.totalLinesAdded,
          totalLinesDeleted: graph.diff.totalLinesDeleted,
          circularChains: graph.health.circularChains,
        }
      : null,
    focusedFileStartSnippet: focusedFileSource
      ? { fileId: focusedFileId, preview: focusedFileSource }
      : undefined,
  };

  const agentResult = await runReadOnlyToolAgent({
    llm,
    repoPath,
    graph,
    diffMode,
    baseRef,
    targetRef,
    rawUnifiedDiff,
    systemPrompt,
    history: recentHistory,
    userPrompt: JSON.stringify(userPayload),
    maxSteps: 6,
    expectJson: true,
    onStep,
  });

  const parsed = extractJson<{
    answer?: string;
    referencedFiles?: Array<{ fileId?: string; reason?: string }>;
    referencedDomainIds?: string[];
  }>(agentResult.content);

  const referencedFiles = (parsed.referencedFiles || [])
    .filter((rf) => rf.fileId && validFileSet.has(rf.fileId))
    .slice(0, 8)
    .map((rf) => ({
      fileId: rf.fileId!,
      reason: (rf.reason || '').slice(0, 120),
    }));

  const domainSet = new Set<string>(
    (parsed.referencedDomainIds || []).filter((id) => validDomainSet.has(id))
  );
  // Also auto-include domains owning the referenced files so Level 0 highlights cleanly!
  for (const rf of referencedFiles) {
    const owner = graph.domains.find((d) => d.fileIds.includes(rf.fileId));
    if (owner) domainSet.add(owner.id);
  }

  return {
    mode: 'llm',
    modelUsed: llm.model,
    answer: parsed.answer?.trim() || '未能生成有效回答，请换一种问法重试。',
    referencedFiles,
    referencedDomainIds: Array.from(domainSet),
    toolTrace: agentResult.toolTrace,
  };
}


/**
 * Optional AI plain-Chinese translator for Control-Flow Graph (if/else/for/call) nodes.
 * Caches translated labels strictly by file contentHash so reopening is instant.
 */
export async function translateFunctionLogicWithAgent(params: {
  repoPath: string;
  filePath: string;
  functionId?: string;
  fileLogic: FileLogicGraph;
  store: RepoStore;
}): Promise<FileLogicGraph> {
  const llm = await requireConfiguredLLM();
  const { filePath, functionId, fileLogic, store } = params;

  const targetFns = functionId
    ? fileLogic.functions.filter((f) => f.id === functionId)
    : fileLogic.functions.slice(0, 6);

  if (targetFns.length === 0) return fileLogic;

  const payload = targetFns.map((fn) => ({
    fnId: fn.id,
    name: fn.qualifiedName,
    nodes: fn.nodes
      .filter((n) => n.kind !== 'entry' && n.kind !== 'merge')
      .slice(0, 48)
      .map((n) => ({
        id: n.id,
        kind: n.kind,
        code: n.code || n.label,
      })),
  }));

  const prompt = `请把下面函数控制流图中的条件判断 (branch)、循环 (loop)、步骤 (step)、调用 (call)、返回 (return) 翻译成**极简通俗的中文标签**，让人不用看代码就能一眼看懂每一步逻辑。

严格要求：
- 每个 node 的中文标签控制在 6~18 个字，说人话（例如「判断是否首次建图」「遍历所有待更新文件」「保存星图到本地」）；
- 每个函数给出 1 句 16~40 字的中文总结 (fnSummaries)；
- 所有 id 必须原样保留输入值。

严格返回 JSON：
{
  "fnSummaries": { "函数 fnId": "一句话中文职责" },
  "nodeLabels": { "节点 id": "6~18字通俗中文标签" }
}

=== 待翻译函数控制流 ===
${JSON.stringify(payload, null, 2)}`;

  const rawText = await callOpenAICompatible(
    llm,
    [
      {
        role: 'system',
        content: '你是善于用极简白话讲透程序控制流的资深工程师。严格输出合法 JSON。',
      },
      { role: 'user', content: prompt },
    ],
    true,
    { timeoutMs: getConfiguredTimeoutMs(llm, 60), maxTokens: 4096 }
  );

  const parsed = extractJson<{
    fnSummaries?: Record<string, string>;
    nodeLabels?: Record<string, string>;
  }>(rawText);

  if (!store.agentGraph) {
    store.agentGraph = {
      builtAt: new Date().toISOString(),
      modelUsed: llm.model,
      files: {},
      edges: [],
      fileDetails: {},
    };
  }
  if (!store.agentGraph.fileLogicLabels) {
    store.agentGraph.fileLogicLabels = {};
  }

  const prev =
    store.agentGraph.fileLogicLabels[filePath]?.contentHash === fileLogic.contentHash
      ? store.agentGraph.fileLogicLabels[filePath]
      : { contentHash: fileLogic.contentHash, nodeLabels: {}, fnSummaries: {} };

  const mergedLabels = { ...prev.nodeLabels, ...(parsed.nodeLabels || {}) };
  const mergedSummaries = { ...(prev.fnSummaries || {}), ...(parsed.fnSummaries || {}) };

  store.agentGraph.fileLogicLabels[filePath] = {
    contentHash: fileLogic.contentHash,
    nodeLabels: mergedLabels,
    fnSummaries: mergedSummaries,
  };
  await saveRepoStore(store);

  return {
    ...fileLogic,
    functions: fileLogic.functions.map((fn) => {
      let touched = false;
      const nextNodes = fn.nodes.map((n) => {
        const aiLbl = mergedLabels[n.id]?.trim();
        if (aiLbl) {
          touched = true;
          return { ...n, label: aiLbl.slice(0, 28) };
        }
        return n;
      });
      return {
        ...fn,
        summary: mergedSummaries[fn.id]?.trim() || fn.summary,
        nodes: nextNodes,
        source: touched ? 'agent' : fn.source,
      };
    }),
  };
}
