import dagre from 'dagre';
import type {
  CfgEdge,
  CfgNode,
  FileLogicGraph,
  FileNode,
  FunctionalDomain,
  FunctionLogicFlow,
  LogicFlow,
  ProjectGraph,
} from '../../shared/types';
import { getClusterColor } from './palette';
import { computeSubDomainsForDomain, DOMAIN_CATEGORY_COLORS } from './starMapData';

export type LogicLevel = 'project' | 'file' | 'function';
export type LogicDirection = 'LR' | 'TB';
export type ProjectDirection = 'AUTO' | LogicDirection;

export interface LgNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind:
    | 'file'
    | 'step'
    | 'module_card'
    | 'submodule_card'
    | 'fn_card'
    | CfgNode['kind'];
  label: string;
  sublabel?: string;
  summary?: string;
  code?: string;
  color: string;
  fileId?: string;
  domainId?: string;
  subDomainId?: string;
  domainName?: string;
  functionId?: string;
  line?: number;
  calleeName?: string;
  hasLocalCallee?: boolean;
  stepIndex?: number;
  fileCount?: number;
  modifiedCount?: number;
  branchCount?: number;
  loopCount?: number;
  isExpandedInline?: boolean;
  hasInternal?: boolean;
  file?: FileNode;
  domain?: FunctionalDomain;
  fn?: FunctionLogicFlow;
  zoneId?: string;
}

export interface LgEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  kind:
    | 'main'
    | 'module'
    | 'file'
    | 'fn_call'
    | CfgEdge['kind'];
  isCircular?: boolean;
  points?: Array<{ x: number; y: number }>;
  stepOrder?: number;
}

export interface LgZone {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  subtitle?: string;
  color: string;
  collapsible: boolean;
  collapsed?: boolean;
  isOuterDomain?: boolean;
  domainId?: string;
  subDomainId?: string;
  functionId?: string;
  pillRect?: { x: number; y: number; w: number; h: number };
}

export interface LgLayout {
  nodes: LgNode[];
  edges: LgEdge[];
  zones: LgZone[];
}

function getDomainColor(d: FunctionalDomain, fallbackIdx: number): string {
  return d.color || DOMAIN_CATEGORY_COLORS[d.category] || getClusterColor(d.id, [String(fallbackIdx)]);
}

function buildDagreGraph(direction: LogicDirection, nodesep = 26, ranksep = 60): dagre.graphlib.Graph {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: direction, nodesep, ranksep, marginx: 24, marginy: 24 });
  g.setDefaultEdgeLabel(() => ({}));
  return g;
}

function estimateCardWidth(label: string, minW = 148, maxW = 236): number {
  let px = 0;
  for (const ch of label) {
    px += ch.charCodeAt(0) > 127 ? 12 : 7;
  }
  return Math.max(minW, Math.min(maxW, px + 42));
}

function cfgNodeSize(n: CfgNode): { w: number; h: number } {
  if (n.kind === 'branch') return { w: estimateCardWidth(n.label, 160, 238), h: 64 };
  if (n.kind === 'loop') return { w: estimateCardWidth(n.label, 166, 240), h: 60 };
  if (n.kind === 'entry' || n.kind === 'return' || n.kind === 'throw') {
    return { w: estimateCardWidth(n.label, 136, 224), h: 42 };
  }
  if (n.kind === 'try' || n.kind === 'catch') {
    return { w: estimateCardWidth(n.label, 144, 220), h: 46 };
  }
  return { w: estimateCardWidth(n.label, 152, 236), h: 48 };
}

function computeBounds(nodes: LgNode[], zones: LgZone[] = []): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.w / 2);
    maxX = Math.max(maxX, n.x + n.w / 2);
    minY = Math.min(minY, n.y - n.h / 2);
    maxY = Math.max(maxY, n.y + n.h / 2);
  }
  for (const z of zones) {
    minX = Math.min(minX, z.x);
    maxX = Math.max(maxX, z.x + z.w);
    minY = Math.min(minY, z.y);
    maxY = Math.max(maxY, z.y + z.h);
  }
  if (!Number.isFinite(minX)) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  return { minX, maxX, minY, maxY };
}

/**
 * Level 3: Focused Control-Flow Graph for a single function (`if/else/for/while/try/return`).
 */
export function buildFunctionCfgLayout(
  fn: FunctionLogicFlow,
  direction: LogicDirection,
  localFnNames: Set<string>,
  accentColor = '#60a5fa'
): LgLayout {
  const g = buildDagreGraph(direction, direction === 'LR' ? 38 : 42, direction === 'LR' ? 74 : 52);
  const sizeById = new Map<string, { w: number; h: number }>();

  for (const n of fn.nodes) {
    const sz = cfgNodeSize(n);
    sizeById.set(n.id, sz);
    g.setNode(n.id, { width: sz.w, height: sz.h });
  }

  for (const e of fn.edges) {
    if (e.kind === 'loop_back') continue;
    if (sizeById.has(e.source) && sizeById.has(e.target)) {
      g.setEdge(e.source, e.target);
    }
  }

  dagre.layout(g);

  const nodes: LgNode[] = fn.nodes.map((n) => {
    const pos = g.node(n.id);
    const sz = sizeById.get(n.id)!;
    const isLocal = Boolean(n.calleeName && localFnNames.has(n.calleeName) && n.calleeName !== fn.name);
    return {
      id: n.id,
      x: pos?.x ?? 0,
      y: pos?.y ?? 0,
      w: sz.w,
      h: sz.h,
      kind: n.kind,
      label: n.label,
      sublabel: n.line ? `L${n.line}` : undefined,
      code: n.code,
      color: accentColor,
      fileId: fn.filePath,
      functionId: fn.id,
      line: n.line,
      calleeName: n.calleeName,
      hasLocalCallee: isLocal,
      fn,
    };
  });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges: LgEdge[] = fn.edges
    .filter((e) => nodeById.has(e.source) && nodeById.has(e.target))
    .map((e) => {
      const dgEdge = e.kind === 'loop_back' ? undefined : g.edge(e.source, e.target);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label,
        kind: e.kind,
        points: dgEdge?.points,
      };
    });

  return { nodes, edges, zones: [] };
}

/**
 * Level 2: File-level modular function call graph with INLINE expandable `if/else/for` zones!
 */
export function buildFileLogicLayout(
  fileLogic: FileLogicGraph,
  expandedFunctionIds: Set<string>,
  accentColor = '#5a9be6'
): LgLayout {
  const localFnNames = new Set(fileLogic.functions.map((f) => f.name));
  const g = buildDagreGraph('LR', 38, 72);

  const inlineLayouts = new Map<string, LgLayout>();
  const cardSizes = new Map<string, { w: number; h: number }>();

  for (const fn of fileLogic.functions) {
    if (expandedFunctionIds.has(fn.id) && fn.nodes.length >= 2) {
      const sub = buildFunctionCfgLayout(fn, 'LR', localFnNames, accentColor);
      const b = computeBounds(sub.nodes);
      const w = Math.max(240, b.maxX - b.minX + 44);
      const h = Math.max(136, b.maxY - b.minY + 68);
      inlineLayouts.set(fn.id, sub);
      cardSizes.set(fn.id, { w, h });
      g.setNode(fn.id, { width: w, height: h });
    } else {
      const w = 188;
      const h = 64;
      cardSizes.set(fn.id, { w, h });
      g.setNode(fn.id, { width: w, height: h });
    }
  }

  for (const c of fileLogic.functionCalls) {
    if (cardSizes.has(c.source) && cardSizes.has(c.target)) {
      g.setEdge(c.source, c.target);
    }
  }

  dagre.layout(g);

  const nodes: LgNode[] = [];
  const edges: LgEdge[] = [];
  const zones: LgZone[] = [];

  for (const fn of fileLogic.functions) {
    const pos = g.node(fn.id);
    const sz = cardSizes.get(fn.id)!;
    const sub = inlineLayouts.get(fn.id);

    if (sub && pos) {
      const b = computeBounds(sub.nodes);
      const zLeft = pos.x - sz.w / 2;
      const zTop = pos.y - sz.h / 2;
      const ox = zLeft + 22 - b.minX;
      const oy = zTop + 44 - b.minY;

      zones.push({
        id: `fnzone::${fn.id}`,
        x: zLeft,
        y: zTop,
        w: sz.w,
        h: sz.h,
        title: `${fn.qualifiedName}()`,
        subtitle: `${fn.branchCount} 分支 · ${fn.loopCount} 循环 · 收起`,
        color: accentColor,
        collapsible: true,
        functionId: fn.id,
      });

      for (const sn of sub.nodes) {
        nodes.push({
          ...sn,
          x: sn.x + ox,
          y: sn.y + oy,
          zoneId: `fnzone::${fn.id}`,
        });
      }
      for (const se of sub.edges) {
        edges.push({
          ...se,
          points: se.points?.map((p) => ({ x: p.x + ox, y: p.y + oy })),
        });
      }
    } else if (pos) {
      nodes.push({
        id: fn.id,
        x: pos.x,
        y: pos.y,
        w: sz.w,
        h: sz.h,
        kind: 'fn_card',
        label: `${fn.qualifiedName}()`,
        sublabel: fn.summary,
        summary: fn.summary,
        color: accentColor,
        fileId: fileLogic.filePath,
        functionId: fn.id,
        line: fn.startLine,
        branchCount: fn.branchCount,
        loopCount: fn.loopCount,
        isExpandedInline: false,
        fn,
      });
    }
  }

  for (const [idx, c] of fileLogic.functionCalls.entries()) {
    const srcSub = inlineLayouts.get(c.source);
    const tgtSub = inlineLayouts.get(c.target);
    const srcId = srcSub ? srcSub.nodes[srcSub.nodes.length - 1]?.id || c.source : c.source;
    const tgtId = tgtSub ? tgtSub.nodes[0]?.id || c.target : c.target;
    const dgEdge = g.edge(c.source, c.target);
    edges.push({
      id: `fncall::${idx}::${c.source}->${c.target}`,
      source: srcId,
      target: tgtId,
      label: c.label,
      kind: 'fn_call',
      points: srcSub || tgtSub ? undefined : dgEdge?.points,
    });
  }

  return { nodes, edges, zones };
}

/**
 * Compact 2D Topological Grid for files inside an expanded module / sub-module.
 * Eliminates long skinny horizontal ribbons so expanded containers stay crisp & square-ish!
 */
function layoutFileGroup(
  files: FileNode[],
  allEdges: ProjectGraph['edges'],
  color: string,
  domainId: string,
  domainName: string,
  subDomainId?: string
): LgLayout {
  const fileSet = new Set(files.map((f) => f.id));
  const inDeg = new Map<string, number>();
  const outList = new Map<string, string[]>();
  const deg = new Map<string, number>();
  const seenEdge = new Set<string>();
  const edges: LgEdge[] = [];

  for (const e of allEdges) {
    if (e.diffStatus === 'deleted') continue;
    if (!fileSet.has(e.source) || !fileSet.has(e.target) || e.source === e.target) continue;
    const key = `${e.source}->${e.target}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    inDeg.set(e.target, (inDeg.get(e.target) || 0) + 1);
    const ol = outList.get(e.source) || [];
    ol.push(e.target);
    outList.set(e.source, ol);
    deg.set(e.source, (deg.get(e.source) || 0) + 1);
    deg.set(e.target, (deg.get(e.target) || 0) + 1);
    edges.push({
      id: `in::${key}`,
      source: e.source,
      target: e.target,
      label: e.relation,
      kind: 'file',
      isCircular: e.isCircular,
    });
  }

  // Approximate topological depth (safe against cycles via capped iterations)
  const depth = new Map<string, number>();
  files.forEach((f) => depth.set(f.id, 0));
  for (let pass = 0; pass < Math.min(6, files.length); pass++) {
    let changed = false;
    for (const f of files) {
      const d = depth.get(f.id) || 0;
      for (const nxt of outList.get(f.id) || []) {
        if ((depth.get(nxt) || 0) < d + 1 && d + 1 < 6) {
          depth.set(nxt, d + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  const ordered = [...files].sort((a, b) => {
    const da = depth.get(a.id) || 0;
    const db = depth.get(b.id) || 0;
    if (da !== db) return da - db;
    const ga = (deg.get(a.id) || 0);
    const gb = (deg.get(b.id) || 0);
    if (gb !== ga) return gb - ga;
    return a.name.localeCompare(b.name);
  });

  const cols = ordered.length <= 2 ? ordered.length : ordered.length <= 6 ? 2 : 3;
  const rows = Math.ceil(ordered.length / Math.max(1, cols));
  const cardW = 158;
  const cardH = 46;
  const colGap = 20;
  const rowGap = 16;

  const nodes: LgNode[] = ordered.map((f, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const itemsInRow = r === rows - 1 ? ordered.length - r * cols : cols;
    const rowWidth = itemsInRow * cardW + (itemsInRow - 1) * colGap;
    const fullWidth = cols * cardW + (cols - 1) * colGap;
    const rowOffset = (fullWidth - rowWidth) / 2;

    return {
      id: f.id,
      x: rowOffset + c * (cardW + colGap) + cardW / 2,
      y: r * (cardH + rowGap) + cardH / 2,
      w: cardW,
      h: cardH,
      kind: 'file',
      label: f.name,
      sublabel: f.symbols.length > 0 ? `${f.symbols.length} 结构 · 双击展开` : f.role || f.language,
      summary: f.aiSummary || f.summary,
      color,
      fileId: f.id,
      domainId,
      subDomainId,
      domainName,
      hasInternal: f.symbols.length > 0,
      file: f,
    };
  });

  void inDeg;
  return { nodes, edges, zones: [] };
}

/**
 * Compact expanded domain container with automatic 2nd-level sub-module cards (>8 files).
 */
function layoutExpandedDomainContent(
  d: FunctionalDomain,
  validFiles: FileNode[],
  graph: ProjectGraph,
  color: string,
  expandedIds: Set<string>
): LgLayout {
  if (validFiles.length <= 8) {
    return layoutFileGroup(validFiles, graph.edges, color, d.id, d.name);
  }

  const { hubFile, subGroups } = computeSubDomainsForDomain(d, validFiles, graph.edges);
  if (subGroups.length === 0) {
    return layoutFileGroup(validFiles.slice(0, 12), graph.edges, color, d.id, d.name);
  }

  const innerG = buildDagreGraph('LR', 20, 42);
  const nodes: LgNode[] = [];
  const zones: LgZone[] = [];
  const edges: LgEdge[] = [];
  const subLayouts = new Map<string, { layout: LgLayout; w: number; h: number }>();
  const repByFile = new Map<string, string>();

  if (hubFile) {
    const w = 166;
    const h = 48;
    innerG.setNode(hubFile.id, { width: w, height: h });
    nodes.push({
      id: hubFile.id,
      x: 0,
      y: 0,
      w,
      h,
      kind: 'file',
      label: hubFile.name,
      sublabel: hubFile.symbols.length > 0 ? `核心 · ${hubFile.symbols.length} 结构` : hubFile.role || '核心',
      summary: hubFile.aiSummary || hubFile.summary,
      color,
      fileId: hubFile.id,
      domainId: d.id,
      domainName: d.name,
      hasInternal: hubFile.symbols.length > 0,
      file: hubFile,
    });
    repByFile.set(hubFile.id, hubFile.id);
  }

  for (const sub of subGroups) {
    if (expandedIds.has(sub.id)) {
      const subL = layoutFileGroup(sub.members, graph.edges, color, d.id, d.name, sub.id);
      const b = computeBounds(subL.nodes);
      const w = Math.max(200, b.maxX - b.minX + 28);
      const h = Math.max(96, b.maxY - b.minY + 46);
      subLayouts.set(sub.id, { layout: subL, w, h });
      innerG.setNode(sub.id, { width: w, height: h });
      sub.members.forEach((m) => repByFile.set(m.id, m.id));
    } else {
      const w = 172;
      const h = 62;
      innerG.setNode(sub.id, { width: w, height: h });
      nodes.push({
        id: sub.id,
        x: 0,
        y: 0,
        w,
        h,
        kind: 'submodule_card',
        label: sub.name,
        summary: sub.summary,
        fileCount: sub.members.length,
        modifiedCount: sub.members.filter((m) => m.diffStatus !== 'unchanged').length,
        color,
        domainId: d.id,
        subDomainId: sub.id,
        domainName: d.name,
      });
      sub.members.forEach((m) => repByFile.set(m.id, sub.id));
    }
  }

  const seenInner = new Set<string>();
  for (const e of graph.edges) {
    if (e.diffStatus === 'deleted') continue;
    const vs = repByFile.get(e.source);
    const vt = repByFile.get(e.target);
    if (!vs || !vt || vs === vt) continue;
    const key = `${vs}->${vt}`;
    if (seenInner.has(key)) continue;
    seenInner.add(key);
    if (!seenInner.has(`${vt}->${vs}`)) innerG.setEdge(vs, vt);
    edges.push({
      id: `sub::${key}`,
      source: vs,
      target: vt,
      label: e.relation,
      kind: vs.includes('::sub-') || vt.includes('::sub-') ? 'module' : 'file',
      isCircular: e.isCircular,
    });
  }

  dagre.layout(innerG);

  for (const n of nodes) {
    const pos = innerG.node(n.id);
    if (pos) {
      n.x = pos.x;
      n.y = pos.y;
    }
  }

  for (const sub of subGroups) {
    const pack = subLayouts.get(sub.id);
    if (!pack) continue;
    const pos = innerG.node(sub.id);
    if (!pos) continue;
    const b = computeBounds(pack.layout.nodes);
    const zLeft = pos.x - pack.w / 2;
    const zTop = pos.y - pack.h / 2;
    const ox = zLeft + 14 - b.minX;
    const oy = zTop + 32 - b.minY;

    zones.push({
      id: `subzone::${sub.id}`,
      x: zLeft,
      y: zTop,
      w: pack.w,
      h: pack.h,
      title: sub.name,
      subtitle: '收起',
      color,
      collapsible: true,
      domainId: d.id,
      subDomainId: sub.id,
    });

    for (const sn of pack.layout.nodes) {
      nodes.push({ ...sn, x: sn.x + ox, y: sn.y + oy, zoneId: `subzone::${sub.id}` });
    }
    for (const se of pack.layout.edges) {
      edges.push({
        ...se,
        points: se.points?.map((p) => ({ x: p.x + ox, y: p.y + oy })),
      });
    }
  }

  return { nodes, edges, zones };
}

function runOuterDagre(
  direction: LogicDirection,
  outerItems: Array<{ id: string; w: number; h: number }>,
  outerPairs: Array<[string, string]>,
  edgeCount: number = outerPairs.length
): dagre.graphlib.Graph {
  const edgeExcess = Math.max(0, edgeCount - 6);
  const nodesep = Math.round(26 + Math.min(44, edgeExcess * 3.2));
  const ranksep = Math.round(60 + Math.min(84, edgeExcess * 5.8));
  const g = buildDagreGraph(direction, nodesep, ranksep);
  for (const item of outerItems) {
    g.setNode(item.id, { width: item.w, height: item.h });
  }
  for (const [s, t] of outerPairs) {
    g.setEdge(s, t);
  }
  dagre.layout(g);
  return g;
}

/**
 * Level 1: TRUE Hierarchical Abstracted Project Logic Graph (`expandedDomainIds` starts EMPTY).
 * Auto-evaluates LR vs TB to maximize 16:9 screen space utilization and guarantees ZERO overlaps!
 */
export function buildProjectLogicLayout(
  graph: ProjectGraph,
  activeFlow: LogicFlow | null,
  expandedDomainIds: Set<string>,
  projectDirection: ProjectDirection = 'AUTO'
): LgLayout {
  const fileById = new Map(graph.files.map((f) => [f.id, f]));
  const activeFiles = graph.files.filter((f) => f.diffStatus !== 'deleted');
  const activeFileSet = new Set(activeFiles.map((f) => f.id));

  // === Scenario Logic Mode (compact serpentine wrapping for long chains >= 6 steps) ===
  if (activeFlow) {
    const validSteps = activeFlow.steps.filter((s) => activeFileSet.has(s.fileId));
    const domainByFile = new Map<string, { d: FunctionalDomain; color: string }>();
    graph.domains.forEach((d, idx) => {
      const col = getDomainColor(d, idx);
      d.fileIds.forEach((fid) => domainByFile.set(fid, { d, color: col }));
    });

    const nodes: LgNode[] = [];
    const edges: LgEdge[] = [];
    const seenStepFile = new Set<string>();
    const uniqueSteps = validSteps.filter((st) => {
      if (seenStepFile.has(st.fileId)) return false;
      seenStepFile.add(st.fileId);
      return true;
    });

    const cardW = 216;
    const cardH = 80;
    if (uniqueSteps.length >= 6) {
      // Crisp 2-row S-curve serpentine flow for long scenarios so every card stays large & readable
      const cols = Math.ceil(uniqueSteps.length / 2);
      const colGap = 56;
      const rowGap = 62;
      uniqueSteps.forEach((st, idx) => {
        const f = fileById.get(st.fileId);
        if (!f) return;
        const info = domainByFile.get(st.fileId);
        const row = Math.floor(idx / cols);
        const colInRow = idx % cols;
        const col = row % 2 === 0 ? colInRow : cols - 1 - colInRow;
        nodes.push({
          id: st.fileId,
          x: col * (cardW + colGap) + cardW / 2,
          y: row * (cardH + rowGap) + cardH / 2,
          w: cardW,
          h: cardH,
          kind: 'step',
          label: f.name,
          sublabel: st.action || st.title,
          summary: f.aiSummary || f.summary,
          color: info?.color || '#60a5fa',
          fileId: st.fileId,
          domainId: info?.d.id,
          domainName: info?.d.name,
          stepIndex: idx + 1,
          hasInternal: f.symbols.length > 0,
          file: f,
        });
      });

      for (let i = 0; i < uniqueSteps.length - 1; i++) {
        const s = uniqueSteps[i].fileId;
        const t = uniqueSteps[i + 1].fileId;
        const match = graph.edges.find((e) => e.source === s && e.target === t);
        edges.push({
          id: `main::${i}::${s}->${t}`,
          source: s,
          target: t,
          label: match?.relation || uniqueSteps[i].title,
          kind: 'main',
          stepOrder: i,
        });
      }
      return { nodes, edges, zones: [] };
    }

    // Short scenario (<= 5 steps): compact LR dagre with up to 4 branching neighbors
    const stepFileSet = new Set(uniqueSteps.map((s) => s.fileId));
    const g = buildDagreGraph('LR', 28, 64);
    const nodeById = new Map<string, LgNode>();

    const addNode = (
      fid: string,
      isStep: boolean,
      stepIdx?: number,
      title?: string,
      action?: string
    ) => {
      if (nodeById.has(fid)) return;
      const f = fileById.get(fid);
      if (!f) return;
      const info = domainByFile.get(fid);
      const col = info?.color || '#60a5fa';
      const w = isStep ? cardW : 168;
      const h = isStep ? cardH : 50;
      g.setNode(fid, { width: w, height: h });
      const n: LgNode = {
        id: fid,
        x: 0,
        y: 0,
        w,
        h,
        kind: isStep ? 'step' : 'file',
        label: f.name,
        sublabel: isStep ? action || title : f.role || f.language,
        summary: f.aiSummary || f.summary,
        color: col,
        fileId: fid,
        domainId: info?.d.id,
        domainName: info?.d.name,
        stepIndex: stepIdx,
        hasInternal: f.symbols.length > 0,
        file: f,
      };
      nodeById.set(fid, n);
      nodes.push(n);
    };

    uniqueSteps.forEach((st, idx) => addNode(st.fileId, true, idx + 1, st.title, st.action));

    let satCount = 0;
    for (const e of graph.edges) {
      if (e.diffStatus === 'deleted' || satCount >= 4) continue;
      if (stepFileSet.has(e.source) && !stepFileSet.has(e.target) && !nodeById.has(e.target)) {
        addNode(e.target, false);
        satCount++;
      } else if (stepFileSet.has(e.target) && !stepFileSet.has(e.source) && !nodeById.has(e.source)) {
        addNode(e.source, false);
        satCount++;
      }
    }

    for (let i = 0; i < uniqueSteps.length - 1; i++) {
      const s = uniqueSteps[i].fileId;
      const t = uniqueSteps[i + 1].fileId;
      if (s === t) continue;
      g.setEdge(s, t);
      const match = graph.edges.find((e) => e.source === s && e.target === t);
      edges.push({
        id: `main::${i}::${s}->${t}`,
        source: s,
        target: t,
        label: match?.relation || uniqueSteps[i].title,
        kind: 'main',
        stepOrder: i,
      });
    }

    for (const e of graph.edges) {
      if (e.diffStatus === 'deleted') continue;
      if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
      if (edges.some((x) => x.source === e.source && x.target === e.target)) continue;
      g.setEdge(e.source, e.target);
      edges.push({
        id: `ctx::${e.id}`,
        source: e.source,
        target: e.target,
        label: e.relation,
        kind: 'file',
        isCircular: e.isCircular,
      });
    }

    dagre.layout(g);
    for (const n of nodes) {
      const pos = g.node(n.id);
      if (pos) {
        n.x = pos.x;
        n.y = pos.y;
      }
    }
    for (const e of edges) {
      const dgE = g.edge(e.source, e.target);
      if (dgE) e.points = dgE.points;
    }

    return { nodes, edges, zones: [] };
  }

  // === Global Hierarchical Module Flow (ALL multi-file modules collapsed by default!) ===
  const domains = graph.domains.filter((d) => d.fileIds.some((fid) => activeFileSet.has(fid)));
  const outerItems: Array<{ id: string; w: number; h: number }> = [];

  const nodes: LgNode[] = [];
  const zones: LgZone[] = [];
  const edges: LgEdge[] = [];

  const expandedPacks = new Map<
    string,
    { d: FunctionalDomain; col: string; layout: LgLayout; w: number; h: number }
  >();
  const outerRepNodeId = new Map<string, string>();

  domains.forEach((d, dIdx) => {
    const col = getDomainColor(d, dIdx);
    const validFiles = d.fileIds
      .map((fid) => fileById.get(fid))
      .filter((f): f is FileNode => Boolean(f && f.diffStatus !== 'deleted'));

    if (validFiles.length === 1) {
      const f = validFiles[0];
      const w = 180;
      const h = 56;
      outerItems.push({ id: d.id, w, h });
      nodes.push({
        id: f.id,
        x: 0,
        y: 0,
        w,
        h,
        kind: 'file',
        label: f.name,
        sublabel: f.role || f.language,
        summary: f.aiSummary || f.summary,
        color: col,
        fileId: f.id,
        domainId: d.id,
        domainName: d.name,
        hasInternal: f.symbols.length > 0,
        file: f,
      });
      outerRepNodeId.set(d.id, f.id);
      return;
    }

    if (expandedDomainIds.has(d.id)) {
      const innerLayout = layoutExpandedDomainContent(d, validFiles, graph, col, expandedDomainIds);
      const b = computeBounds(innerLayout.nodes, innerLayout.zones);
      const padX = 18;
      const padTop = 36;
      const padBottom = 18;
      const w = Math.max(210, b.maxX - b.minX + padX * 2);
      const h = Math.max(106, b.maxY - b.minY + padTop + padBottom);
      expandedPacks.set(d.id, { d, col, layout: innerLayout, w, h });
      outerItems.push({ id: d.id, w, h });
      outerRepNodeId.set(d.id, innerLayout.nodes[0]?.id || d.id);
      return;
    }

    // Compact big-title module card (Semantic Zoom shows title big at overview, details on zoom/hover!)
    const w = 192;
    const h = 78;
    outerItems.push({ id: d.id, w, h });
    const cardId = `modcard::${d.id}`;
    nodes.push({
      id: cardId,
      x: 0,
      y: 0,
      w,
      h,
      kind: 'module_card',
      label: d.name,
      summary: d.summary,
      fileCount: validFiles.length,
      modifiedCount: d.modifiedCount,
      color: col,
      domainId: d.id,
      domainName: d.name,
      domain: d,
    });
    outerRepNodeId.set(d.id, cardId);
  });

  const seenOuterPair = new Set<string>();
  const outerPairs: Array<[string, string]> = [];
  const domainEdgesToRender: typeof graph.domainEdges = [];
  for (const de of graph.domainEdges) {
    if (!outerRepNodeId.has(de.source) || !outerRepNodeId.has(de.target) || de.source === de.target) {
      continue;
    }
    const key = `${de.source}->${de.target}`;
    if (seenOuterPair.has(key)) continue;
    seenOuterPair.add(key);
    if (!seenOuterPair.has(`${de.target}->${de.source}`)) {
      outerPairs.push([de.source, de.target]);
    }
    domainEdgesToRender.push(de);
  }

  let outerG: dagre.graphlib.Graph;
  if (projectDirection === 'AUTO') {
    // Lock AUTO orientation using the all-collapsed skeleton sizes so expanding a module
    // NEVER flips the entire graph between LR and TB!
    const skelItems = domains.map((d) => {
      const count = d.fileIds.filter((fid) => activeFileSet.has(fid)).length;
      return count <= 1 ? { id: d.id, w: 180, h: 56 } : { id: d.id, w: 192, h: 78 };
    });
    const gLR = runOuterDagre('LR', skelItems, outerPairs, domainEdgesToRender.length);
    const gTB = runOuterDagre('TB', skelItems, outerPairs, domainEdgesToRender.length);
    const score = (g: dagre.graphlib.Graph) => {
      const info = g.graph();
      const gw = Math.max(100, info.width || 100);
      const gh = Math.max(100, info.height || 100);
      return Math.min(1200 / gw, 720 / gh);
    };
    const chosenDir: LogicDirection = score(gTB) >= score(gLR) ? 'TB' : 'LR';
    outerG = runOuterDagre(chosenDir, outerItems, outerPairs, domainEdgesToRender.length);
  } else {
    outerG = runOuterDagre(projectDirection, outerItems, outerPairs, domainEdgesToRender.length);
  }

  // Position top-level collapsed cards & 1-file nodes
  for (const n of nodes) {
    if (!n.domainId) continue;
    const pos = outerG.node(n.domainId);
    if (pos) {
      n.x = pos.x;
      n.y = pos.y;
    }
  }

  // Position expanded domain containers strictly inside their non-overlapping outer dagre boxes
  for (const pack of expandedPacks.values()) {
    const pos = outerG.node(pack.d.id);
    if (!pos) continue;
    const b = computeBounds(pack.layout.nodes, pack.layout.zones);
    const zLeft = pos.x - pack.w / 2;
    const zTop = pos.y - pack.h / 2;
    const ox = zLeft + 18 - b.minX;
    const oy = zTop + 36 - b.minY;

    zones.push({
      id: `dzone::${pack.d.id}`,
      x: zLeft,
      y: zTop,
      w: pack.w,
      h: pack.h,
      title: pack.d.name,
      subtitle: `${pack.d.fileIds.length} 文件 · 收起`,
      color: pack.col,
      collapsible: true,
      isOuterDomain: true,
      domainId: pack.d.id,
    });

    for (const sn of pack.layout.nodes) {
      nodes.push({
        ...sn,
        x: sn.x + ox,
        y: sn.y + oy,
        zoneId: sn.zoneId || `dzone::${pack.d.id}`,
      });
    }
    for (const sz of pack.layout.zones) {
      zones.push({ ...sz, x: sz.x + ox, y: sz.y + oy });
    }
    for (const se of pack.layout.edges) {
      edges.push({
        ...se,
        points: se.points?.map((p) => ({ x: p.x + ox, y: p.y + oy })),
      });
    }
  }

  // Render clean cross-module aggregated edges
  for (const de of domainEdgesToRender) {
    const srcId = outerRepNodeId.get(de.source);
    const tgtId = outerRepNodeId.get(de.target);
    if (!srcId || !tgtId || srcId === tgtId) continue;
    const bothCollapsed = !expandedPacks.has(de.source) && !expandedPacks.has(de.target);
    const dgE = bothCollapsed ? outerG.edge(de.source, de.target) : undefined;
    edges.push({
      id: `domedge::${de.id}`,
      source: srcId,
      target: tgtId,
      label: de.weight > 1 ? `${de.label} ×${de.weight}` : de.label,
      kind: 'module',
      isCircular: de.isCircular,
      points: dgE?.points,
    });
  }

  return { nodes, edges, zones };
}
