import path from 'node:path';
import type {
  ArchitectureLayer,
  DependencyEdge,
  FileNode,
  LogicFlow,
  LogicFlowStep,
} from '../../shared/types.js';

const ENTRY_NAME_RE = /^(main|index|app|server|cli|entry|start|bootstrap|run|manage)\./i;
const UI_DIR_RE = /(^|\/)(src|ui|web|client|frontend|pages|views|components)(\/|$)/i;
const API_DIR_RE = /(^|\/)(api|routes|router|controllers|endpoints|handlers|server)(\/|$)/i;
const SERVICE_DIR_RE = /(^|\/)(services|service|core|domain|engine|usecases|logic|analyzers)(\/|$)/i;
const DATA_DIR_RE = /(^|\/)(models|model|repo|repos|repositories|db|database|storage|store|schema|schemas)(\/|$)/i;

function classifyFileLayer(f: FileNode): 'entry' | 'orchestration' | 'core' | 'foundation' {
  const lowerPath = f.id.toLowerCase();
  const base = path.posix.basename(lowerPath);

  if (ENTRY_NAME_RE.test(base) || (f.metrics.fanIn === 0 && f.metrics.fanOut > 0)) {
    return 'entry';
  }
  if (API_DIR_RE.test(lowerPath) || UI_DIR_RE.test(lowerPath)) {
    return f.metrics.fanOut >= f.metrics.fanIn ? 'entry' : 'orchestration';
  }
  if (SERVICE_DIR_RE.test(lowerPath)) {
    return 'orchestration';
  }
  if (DATA_DIR_RE.test(lowerPath)) {
    return 'core';
  }
  if (f.metrics.fanOut === 0 && f.metrics.fanIn > 0) {
    return 'foundation';
  }
  if (f.metrics.fanOut > f.metrics.fanIn) {
    return 'orchestration';
  }
  return 'core';
}

function buildStepAction(f: FileNode, idx: number, total: number): string {
  const desc = (f.aiSummary || f.summary || '').trim();
  if (desc && !desc.endsWith('模块文件')) {
    return desc;
  }
  if (idx === 0) return `入口模块，触发流程并调度下游组件（${f.metrics.symbolCount} 个定义）`;
  if (idx === total - 1) return `底层支撑/数据落点（被 ${f.metrics.fanIn} 处引用）`;
  return `中间编排处理（依赖 ${f.metrics.fanOut} 个下游模块）`;
}

function inferFlowTitle(steps: FileNode[]): string {
  if (steps.length === 0) return '核心调用主线';
  const start = steps[0].name.replace(/\.[^.]+$/, '');
  const mid = steps.length >= 3 ? steps[Math.floor(steps.length / 2)].name.replace(/\.[^.]+$/, '') : '';
  const end = steps[steps.length - 1].name.replace(/\.[^.]+$/, '');
  if (mid && mid !== start && mid !== end) {
    return `${start} → ${mid} → ${end}`;
  }
  return `${start} → ${end}`;
}

/**
 * Deterministically distill a repository into:
 * 1. Clean 4-layer architecture breakdown (Entry -> Orchestration -> Core -> Foundation)
 * 2. 3 to 5 non-redundant Core Logic Flows traced from real entry points through key hubs
 * So humans can immediately understand how ANY project runs even before configuring an LLM!
 */
export function buildStaticLayersAndFlows(
  files: FileNode[],
  edges: DependencyEdge[]
): {
  architectureSummary: string;
  layers: ArchitectureLayer[];
  logicFlows: LogicFlow[];
} {
  const activeFiles = files.filter((f) => f.diffStatus !== 'deleted');
  const fileMap = new Map<string, FileNode>(activeFiles.map((f) => [f.id, f]));

  // 1. Build 4 clean architectural layers
  const layerBuckets: Record<'entry' | 'orchestration' | 'core' | 'foundation', string[]> = {
    entry: [],
    orchestration: [],
    core: [],
    foundation: [],
  };

  for (const f of activeFiles) {
    layerBuckets[classifyFileLayer(f)].push(f.id);
  }

  const layers: ArchitectureLayer[] = [
    {
      id: 'entry',
      name: '入口与交互层',
      description: '程序启动入口、界面视图或对外请求接入点',
      fileIds: layerBuckets.entry,
    },
    {
      id: 'orchestration',
      name: '业务编排层',
      description: '核心业务逻辑、服务协调与流程控制',
      fileIds: layerBuckets.orchestration,
    },
    {
      id: 'core',
      name: '核心能力与数据层',
      description: '底层算法、持久化存储、外部集成与领域模型',
      fileIds: layerBuckets.core,
    },
    {
      id: 'foundation',
      name: '基础支撑与共享层',
      description: '共享类型定义、通用工具函数与配置',
      fileIds: layerBuckets.foundation,
    },
  ].filter((l) => l.fileIds.length > 0);

  // 2. Build directed adjacency list of active edges
  const adj = new Map<string, string[]>();
  for (const f of activeFiles) adj.set(f.id, []);
  for (const e of edges) {
    if (e.diffStatus === 'deleted') continue;
    if (fileMap.has(e.source) && fileMap.has(e.target) && e.source !== e.target) {
      adj.get(e.source)!.push(e.target);
    }
  }

  // Sort neighbors by structural importance (prefer meaningful hubs over trivial leaves, while allowing chains to reach data layer)
  for (const [src, list] of adj.entries()) {
    list.sort((a, b) => {
      const fa = fileMap.get(a)!;
      const fb = fileMap.get(b)!;
      const scoreA = fa.metrics.fanOut * 2 + fa.metrics.fanIn + Math.min(8, fa.metrics.symbolCount);
      const scoreB = fb.metrics.fanOut * 2 + fb.metrics.fanIn + Math.min(8, fb.metrics.symbolCount);
      return scoreB - scoreA;
    });
    adj.set(src, list);
  }

  // 3. Pick candidate entry points (fanIn == 0 & fanOut > 0, or entry-named files with fanOut > 0)
  const candidates = activeFiles
    .filter((f) => (adj.get(f.id)?.length || 0) > 0)
    .sort((a, b) => {
      const aEntry = ENTRY_NAME_RE.test(a.name) ? 30 : 0;
      const bEntry = ENTRY_NAME_RE.test(b.name) ? 30 : 0;
      const aRoot = a.metrics.fanIn === 0 ? 20 : -a.metrics.fanIn * 3;
      const bRoot = b.metrics.fanIn === 0 ? 20 : -b.metrics.fanIn * 3;
      return bEntry + bRoot + b.metrics.fanOut * 2 - (aEntry + aRoot + a.metrics.fanOut * 2);
    });

  // Trace diverse, high-signal paths (length 3..6) via bounded DFS
  const discoveredPaths: string[][] = [];

  function dfs(curr: string, pathSoFar: string[], visited: Set<string>) {
    const nexts = (adj.get(curr) || []).filter((n) => !visited.has(n));
    if (nexts.length === 0 || pathSoFar.length >= 6) {
      if (pathSoFar.length >= 2) {
        discoveredPaths.push([...pathSoFar]);
      }
      return;
    }
    // Explore top 2 distinct branches at each node to keep diversity high and runtime instant
    for (const nxt of nexts.slice(0, 2)) {
      visited.add(nxt);
      pathSoFar.push(nxt);
      dfs(nxt, pathSoFar, visited);
      pathSoFar.pop();
      visited.delete(nxt);
      if (discoveredPaths.length >= 40) return;
    }
  }

  for (const root of candidates.slice(0, 6)) {
    const visited = new Set<string>([root.id]);
    dfs(root.id, [root.id], visited);
    if (discoveredPaths.length >= 40) break;
  }

  // Score and deduplicate paths so we pick 3~5 genuinely distinct core logic flows
  const scoredPaths = discoveredPaths
    .map((p) => {
      const lengthScore = p.length >= 3 && p.length <= 6 ? p.length * 10 : p.length * 4;
      const importance = p.reduce((acc, fid) => {
        const fn = fileMap.get(fid)!;
        return acc + fn.metrics.fanIn + fn.metrics.fanOut + (fn.diffStatus !== 'unchanged' ? 6 : 0);
      }, 0);
      return { path: p, score: lengthScore + importance };
    })
    .sort((a, b) => b.score - a.score);

  const selectedPaths: string[][] = [];
  for (const item of scoredPaths) {
    if (selectedPaths.length >= 5) break;
    // Ensure meaningful diversity (at least 40% different nodes from already chosen paths)
    const tooSimilar = selectedPaths.some((existing) => {
      const setA = new Set(existing);
      const overlap = item.path.filter((x) => setA.has(x)).length;
      return overlap / Math.max(existing.length, item.path.length) >= 0.65;
    });
    if (!tooSimilar) {
      selectedPaths.push(item.path);
    }
  }

  const logicFlows: LogicFlow[] = selectedPaths.map((p, idx) => {
    const stepFiles = p.map((fid) => fileMap.get(fid)!);
    const steps: LogicFlowStep[] = stepFiles.map((f, sIdx) => ({
      fileId: f.id,
      title: f.name,
      action: buildStepAction(f, sIdx, stepFiles.length),
    }));
    const hasChanges = stepFiles.some((f) => f.diffStatus !== 'unchanged');
    return {
      id: `static-flow-${idx + 1}`,
      name: inferFlowTitle(stepFiles),
      description: hasChanges
        ? `核心调用链路（共 ${steps.length} 步，包含本轮改动节点）`
        : `从 ${stepFiles[0].name} 出发，经 ${steps.length} 个模块完成的执行链路`,
      source: 'static',
      steps,
    };
  });

  // Build crisp 1-paragraph architecture overview
  const topHubs = [...activeFiles]
    .sort((a, b) => b.metrics.fanIn + b.metrics.fanOut - (a.metrics.fanIn + a.metrics.fanOut))
    .slice(0, 3)
    .map((f) => f.name);
  const topEntries = layerBuckets.entry
    .slice(0, 2)
    .map((id) => fileMap.get(id)?.name)
    .filter(Boolean);

  const architectureSummary =
    `该项目包含 ${activeFiles.length} 个源码文件、${layers.length} 个架构层级。` +
    (topEntries.length ? `主要入口为 ${topEntries.join('、')}，` : '') +
    (topHubs.length ? `核心枢纽模块集中在 ${topHubs.join('、')}。` : '') +
    `点击下方任意一条主线，可在星图中按顺序聚光点亮其完整流转路径。`;

  return { architectureSummary, layers, logicFlows };
}
