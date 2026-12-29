import type { SimulationLinkDatum, SimulationNodeDatum } from 'd3-force';
import type {
  DependencyEdge,
  DiffHistoryEntry,
  FileNode,
  FunctionalDomain,
  LogicFlow,
  ProjectGraph,
  SymbolGroup,
  SymbolNode,
} from '../../shared/types';
import { getClusterColor } from './palette';

export type StarColorMode = 'cluster' | 'diff' | 'shishan';
export type StarViewLevel = 'domains' | 'files' | 'drilldown';

export interface MemberDot {
  id: string;
  name: string;
  diffStatus: string;
  shishanScore: number;
  angle: number;
  distRatio: number;
}

export interface SubDomainGroup {
  id: string;
  name: string;
  summary: string;
  fileIds: string[];
  members: FileNode[];
}

export interface SimNode extends SimulationNodeDatum {
  id: string;
  label: string;
  sublabel: string;
  clusterId: string;
  radius: number;
  baseColor: string;
  kind: 'domain' | 'symgroup' | 'file' | 'class' | 'function' | 'variable' | 'external';
  diffStatus: string;
  linesAdded?: number;
  linesDeleted?: number;
  aiStale?: boolean;
  changeSummary?: string;
  shishanScore: number;
  inCycle: boolean;
  degree: number;
  summary: string;
  externalFile?: string;
  memberDots?: MemberDot[];
  /** Outer expanded dashed circle group ID (e.g. "domain-ui") */
  expandedGroupId?: string;
  expandedGroupName?: string;
  expandedGroupColor?: string;
  /** Inner nested 2nd-level expanded dashed circle group ID (e.g. "domain-ui::sub-0") */
  expandedSubGroupId?: string;
  expandedSubGroupName?: string;
  expandedSubGroupColor?: string;
  /** True for collapsed 2nd-level sub-module bubbles inside an expanded outer domain */
  isSubCircle?: boolean;
  parentDomainId?: string;
  /** Concentric radial rank inside an expanded circle: 0=hub center, 1=inner ring, 2=outer leaf ring */
  internalRank?: number;
  /** True when a 1-file domain / 1-symbol group is rendered directly without a circle */
  isStandaloneSingle?: boolean;
  /** Short purpose/role shown beside standalone uncircled single-element nodes */
  roleAnnotation?: string;
  rawDomain?: FunctionalDomain;
  rawSymbolGroup?: SymbolGroup;
  rawFile?: FileNode;
  rawSymbol?: SymbolNode;
}

export interface SimLink extends SimulationLinkDatum<SimNode> {
  id: string;
  source: string | SimNode;
  target: string | SimNode;
  label?: string;
  weight?: number;
  kind: 'domain' | 'import' | 'semantic' | 'circular' | 'calls' | 'reads' | 'writes' | 'contains' | 'external';
  diffStatus: string;
  /** True when both endpoints are collapsed module/group bubbles (persistent relation label shown!) */
  isModuleToModule?: boolean;
  /** Present when edge crosses between an expanded outer circle's interior file and an external node */
  crossBoundaryFromGroup?: string;
  crossBoundaryToExternal?: string;
  /** True when edge connects to a high fan-in broadcast utility/type hub (fanIn >= 8) */
  isBroadcastHubEdge?: boolean;
}

export interface ContextMenuTarget {
  kind: SimNode['kind'];
  id: string;
  label: string;
  filePath?: string;
  line?: number;
  domainId?: string;
  symbolGroupId?: string;
  hasInternalStructure?: boolean;
}

export const DOMAIN_CATEGORY_COLORS: Record<FunctionalDomain['category'], string> = {
  ui: '#5a9be6',
  ai: '#9d7cd8',
  data: '#56b6ae',
  engine: '#d65c5c',
  api: '#6fb37f',
  infra: '#b8b263',
  shared: '#cf7da4',
  feature: '#e09145',
};

const STRIP_CODE_EXT_RE = /\.(tsx|ts|jsx|js|py|mjs|cjs)$/i;

export function formatCompactFileLabel(name: string): string {
  return name;
}

function makeShortAnnotation(primary?: string, fallback?: string): string {
  const raw = (primary || fallback || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  return raw.length > 18 ? `${raw.slice(0, 17)}…` : raw;
}

export function computeConvexHull(
  pts: Array<{ x: number; y: number }>
): Array<{ x: number; y: number }> {
  if (pts.length < 3) return pts;
  const sorted = [...pts].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (
    o: { x: number; y: number },
    a: { x: number; y: number },
    b: { x: number; y: number }
  ) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Array<{ x: number; y: number }> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Array<{ x: number; y: number }> = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function drawHexagon(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 6;
    const px = x + r * Math.cos(angle);
    const py = y + r * Math.sin(angle);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function getPrefixFamily(fileName: string): string {
  const stem = fileName.replace(STRIP_CODE_EXT_RE, '');
  const words = stem.split(/(?=[A-Z])|[_-]/).filter((w) => w.length > 0);
  if (words.length >= 2 && words[0].length >= 2) {
    return words[0].toLowerCase();
  }
  return stem.toLowerCase();
}

function matchUiSemanticSubGroup(f: FileNode): string | null {
  const name = f.name;
  if (/^(StarMap|starMap)|palette|theme/i.test(name)) return '星图画布与渲染';
  if (/(Panel|Sidebar)\.(tsx|jsx|ts|js)$/i.test(name)) return '侧栏与审查面板';
  if (/(Modal|Editor|Highlighter|Chat|TopBar|Bar)\.(tsx|jsx|ts|js)$/i.test(name)) {
    return '编辑弹窗与顶栏';
  }
  if (/\.(css|scss|less|html)$/i.test(name) || /^(main|index)\.(tsx|jsx|ts|js)$/i.test(name)) {
    return '入口与全局样式';
  }
  return null;
}

/**
 * Automatically split any large domain (> 8 files) into 2-4 clean secondary sub-circles
 * plus an optional single central hub node so the user always faces 3-7 clear objects.
 */
export function computeSubDomainsForDomain(
  domain: FunctionalDomain,
  members: FileNode[],
  allEdges: DependencyEdge[]
): { hubFile: FileNode | null; subGroups: SubDomainGroup[] } {
  if (members.length <= 8) {
    return { hubFile: null, subGroups: [] };
  }

  const memberSet = new Set(members.map((m) => m.id));
  const outDeg = new Map<string, number>();
  const inDeg = new Map<string, number>();
  const neighbors = new Map<string, string[]>();

  for (const e of allEdges) {
    if (e.diffStatus === 'deleted') continue;
    if (memberSet.has(e.source) && memberSet.has(e.target) && e.source !== e.target) {
      outDeg.set(e.source, (outDeg.get(e.source) || 0) + 1);
      inDeg.set(e.target, (inDeg.get(e.target) || 0) + 1);
      const sl = neighbors.get(e.source) || [];
      sl.push(e.target);
      neighbors.set(e.source, sl);
      const tl = neighbors.get(e.target) || [];
      tl.push(e.source);
      neighbors.set(e.target, tl);
    }
  }

  // Pick at most 1 super-hub file (e.g. App.tsx) to sit directly at the center of the parent circle
  let hubFile: FileNode | null = null;
  let bestHubScore = 0;
  for (const m of members) {
    const o = outDeg.get(m.id) || 0;
    const total = o + (inDeg.get(m.id) || 0);
    if (o >= 5 && total > bestHubScore) {
      bestHubScore = total;
      hubFile = m;
    }
  }

  const pool = members.filter((m) => m.id !== hubFile?.id);
  const buckets = new Map<string, FileNode[]>();
  const addBucket = (key: string, file: FileNode) => {
    const list = buckets.get(key) || [];
    list.push(file);
    buckets.set(key, list);
  };

  // Strategy 1: Semantic UI/component families (works cleanly for React/Vue/desktop frontends)
  let semanticHits = 0;
  const semanticBuckets = new Map<string, FileNode[]>();
  const semanticUnmatched: FileNode[] = [];
  for (const f of pool) {
    const grp = matchUiSemanticSubGroup(f);
    if (grp) {
      semanticHits++;
      const list = semanticBuckets.get(grp) || [];
      list.push(f);
      semanticBuckets.set(grp, list);
    } else {
      semanticUnmatched.push(f);
    }
  }

  if (semanticHits >= pool.length * 0.65 && semanticBuckets.size >= 2) {
    for (const [k, list] of semanticBuckets.entries()) {
      for (const f of list) addBucket(k, f);
    }
    for (const f of semanticUnmatched) addBucket('其他辅助', f);
  } else {
    // Strategy 2: Subdirectory buckets if >= 2 distinct directories contain >= 2 files
    const dirCounts = new Map<string, number>();
    for (const f of pool) {
      dirCounts.set(f.directory, (dirCounts.get(f.directory) || 0) + 1);
    }
    const multiDirs = Array.from(dirCounts.values()).filter((c) => c >= 2).length;
    if (multiDirs >= 2) {
      for (const f of pool) {
        const dirName =
          f.directory === '(root)' ? '根目录' : f.directory.split('/').pop() || f.directory;
        addBucket(dirName, f);
      }
    } else {
      // Strategy 3: Common filename prefix family
      const prefixCounts = new Map<string, number>();
      for (const f of pool) {
        const p = getPrefixFamily(f.name);
        prefixCounts.set(p, (prefixCounts.get(p) || 0) + 1);
      }
      for (const f of pool) {
        const p = getPrefixFamily(f.name);
        if ((prefixCounts.get(p) || 0) >= 2) {
          addBucket(`${p} 相关`, f);
        } else {
          addBucket('其他模块', f);
        }
      }
    }
  }

  // Merge single-file orphan buckets into the sub-group they import/connect with most
  const fileToBucket = new Map<string, string>();
  for (const [bName, list] of buckets.entries()) {
    for (const f of list) fileToBucket.set(f.id, bName);
  }

  const realMultiBuckets = Array.from(buckets.entries()).filter(([, list]) => list.length >= 2);
  if (realMultiBuckets.length >= 1) {
    for (const [bName, list] of Array.from(buckets.entries())) {
      if (list.length !== 1 && bName !== '其他辅助' && bName !== '其他模块') continue;
      if (bName !== '其他辅助' && bName !== '其他模块' && list.length >= 2) continue;

      for (const orphan of [...list]) {
        const affinity = new Map<string, number>();
        for (const nb of neighbors.get(orphan.id) || []) {
          const targetB = fileToBucket.get(nb);
          if (targetB && targetB !== bName && (buckets.get(targetB)?.length || 0) >= 2) {
            affinity.set(targetB, (affinity.get(targetB) || 0) + 1);
          }
        }
        let bestTarget: string | null = null;
        let bestAff = 0;
        for (const [tb, sc] of affinity.entries()) {
          if (sc > bestAff) {
            bestAff = sc;
            bestTarget = tb;
          }
        }
        if (bestTarget) {
          buckets.get(bestTarget)!.push(orphan);
          fileToBucket.set(orphan.id, bestTarget);
          const remaining = buckets.get(bName)!.filter((x) => x.id !== orphan.id);
          if (remaining.length === 0) buckets.delete(bName);
          else buckets.set(bName, remaining);
        }
      }
    }
  }

  // If still > 4 groups, merge smallest extra groups into "其他辅助"
  let entries = Array.from(buckets.entries()).sort((a, b) => b[1].length - a[1].length);
  if (entries.length > 4) {
    const keep = entries.slice(0, 3);
    const merged = entries.slice(3).flatMap(([, list]) => list);
    keep.push(['其他辅助', merged]);
    entries = keep;
  }

  const subGroups: SubDomainGroup[] = entries.map(([name, list], idx) => ({
    id: `${domain.id}::sub-${idx}`,
    name,
    summary: `${domain.name}下的「${name}」子模块，包含 ${list.length} 个文件`,
    fileIds: list.map((f) => f.id),
    members: list,
  }));

  // Guarantee meaningful split (if all ended up in 1 bucket, don't wrap redundantly)
  if (subGroups.length <= 1) {
    return { hubFile: null, subGroups: [] };
  }

  return { hubFile, subGroups };
}

export function getExpandableDomainAndSubIds(graph: ProjectGraph): string[] {
  const fileMap = new Map(graph.files.map((f) => [f.id, f]));
  const ids: string[] = [];
  for (const d of graph.domains) {
    const members = d.fileIds.map((fid) => fileMap.get(fid)).filter((f): f is FileNode => Boolean(f));
    if (members.length < 2) continue;
    ids.push(d.id);
    if (members.length > 8) {
      const { subGroups } = computeSubDomainsForDomain(d, members, graph.edges);
      for (const sg of subGroups) {
        if (sg.members.length >= 2) ids.push(sg.id);
      }
    }
  }
  return ids;
}

export function findFileOwnerDomainAndSub(
  graph: ProjectGraph,
  fileId: string
): { domainId: string; subId?: string } | null {
  const fileMap = new Map(graph.files.map((f) => [f.id, f]));
  for (const d of graph.domains) {
    if (!d.fileIds.includes(fileId)) continue;
    const members = d.fileIds.map((fid) => fileMap.get(fid)).filter((f): f is FileNode => Boolean(f));
    if (members.length <= 1) return null;
    if (members.length > 8) {
      const { subGroups } = computeSubDomainsForDomain(d, members, graph.edges);
      const sub = subGroups.find((sg) => sg.members.length >= 2 && sg.fileIds.includes(fileId));
      return { domainId: d.id, subId: sub?.id };
    }
    return { domainId: d.id };
  }
  return null;
}

function assignConcentricRanks(groupNodes: SimNode[], allLinks: SimLink[]) {
  const fileNodes = groupNodes.filter((n) => n.kind === 'file');
  if (fileNodes.length <= 2) {
    fileNodes.forEach((n) => (n.internalRank = 0));
    return;
  }
  const idSet = new Set(fileNodes.map((n) => n.id));
  const localDeg = new Map<string, number>();
  for (const l of allLinks) {
    const s = typeof l.source === 'string' ? l.source : l.source.id;
    const t = typeof l.target === 'string' ? l.target : l.target.id;
    if (idSet.has(s) && idSet.has(t)) {
      localDeg.set(s, (localDeg.get(s) || 0) + 1);
      localDeg.set(t, (localDeg.get(t) || 0) + 1);
    }
  }

  const sorted = [...fileNodes].sort((a, b) => {
    const da = (localDeg.get(a.id) || 0) * 10 + (a.rawFile?.metrics.fanOut || 0);
    const db = (localDeg.get(b.id) || 0) * 10 + (b.rawFile?.metrics.fanOut || 0);
    return db - da;
  });

  sorted.forEach((n, idx) => {
    if (n.internalRank === 0) return; // keep explicit hub at center
    if (idx === 0 && sorted.length >= 4) n.internalRank = 0;
    else if (idx <= Math.ceil(sorted.length * 0.45)) n.internalRank = 1;
    else n.internalRank = 2;
  });
}

function makeSymbolNode(
  s: SymbolNode,
  clusterId: string,
  extra?: Partial<SimNode>
): SimNode {
  const isVar = s.kind === 'variable';
  const isCls = s.kind === 'class';
  const radius = isCls
    ? 14
    : isVar
      ? 9.5
      : Math.min(16, Math.max(7.5, 6.8 + Math.sqrt(s.metrics.loc * 0.25 + s.metrics.cyclomatic * 1.4)));
  return {
    id: s.id,
    label: s.name,
    sublabel: isVar
      ? `${s.dataType || 'var'} · ${s.scope || 'module'}`
      : `L${s.startLine}-${s.endLine} · CC:${s.metrics.cyclomatic}`,
    clusterId,
    radius,
    baseColor: isVar ? '#56b6ae' : isCls ? '#9d7cd8' : '#5a9be6',
    kind: isVar ? 'variable' : isCls ? 'class' : 'function',
    diffStatus: s.diffStatus,
    shishanScore: s.metrics.shishanScore,
    inCycle: false,
    degree: 1,
    summary: s.aiSummary || s.summary,
    rawSymbol: s,
    ...extra,
  };
}

/**
 * Unified File Internal Map:
 * - Single-symbol groups render directly without a circle + role annotation beside them.
 * - Multi-symbol groups render as compact circles; clicking expands them into a dashed enclosing circle in place!
 */
function buildFileDrilldownData(
  drillFile: FileNode,
  expandedSymbolGroupIds: string[]
): { initialNodes: SimNode[]; initialLinks: SimLink[] } {
  const groups = drillFile.symbolGroups || [];
  const groupIds = groups.map((g) => g.id);
  const symMap = new Map(drillFile.symbols.map((s) => [s.id, s]));
  const expandedSet = new Set(expandedSymbolGroupIds);

  const nodes: SimNode[] = [];
  const symToVisualId = new Map<string, string>();
  const coveredSyms = new Set<string>();
  const collapsedGroupSet = new Set<string>();

  const hasGroups = groups.filter((g) => g.symbolIds.length >= 2).length >= 1 && groups.length >= 2;

  if (hasGroups) {
    groups.forEach((g, idx) => {
      const members = g.symbolIds
        .map((id) => symMap.get(id))
        .filter((x): x is SymbolNode => Boolean(x));
      if (members.length === 0) return;

      const groupColor = getClusterColor(g.id, groupIds);
      members.forEach((m) => coveredSyms.add(m.id));

      if (members.length === 1) {
        const m = members[0];
        nodes.push(
          makeSymbolNode(m, g.id, {
            isStandaloneSingle: true,
            roleAnnotation: makeShortAnnotation(
              g.name !== m.name ? g.name : undefined,
              m.aiSummary || m.summary
            ),
          })
        );
        symToVisualId.set(m.id, m.id);
      } else if (expandedSet.has(g.id)) {
        for (const m of members) {
          nodes.push(
            makeSymbolNode(m, g.id, {
              expandedGroupId: g.id,
              expandedGroupName: g.name,
              expandedGroupColor: groupColor,
            })
          );
          symToVisualId.set(m.id, m.id);
        }
      } else {
        const maxScore = Math.max(...members.map((m) => m.metrics.shishanScore));
        const modified = members.some((m) => m.diffStatus !== 'unchanged');
        const radius = Math.min(60, Math.max(38, 32 + Math.sqrt(members.length) * 11));
        const dots: MemberDot[] = members.slice(0, 14).map((m, mIdx) => ({
          id: m.id,
          name: m.name,
          diffStatus: m.diffStatus,
          shishanScore: m.metrics.shishanScore,
          angle: mIdx * 2.39996 + idx * 0.8,
          distRatio: 0.28 + 0.45 * Math.sqrt((mIdx + 1) / Math.min(14, members.length)),
        }));
        nodes.push({
          id: g.id,
          label: g.name,
          sublabel: `${members.length} 个内部元素（单击展开）`,
          clusterId: g.id,
          radius,
          baseColor: groupColor,
          kind: 'symgroup',
          diffStatus: modified ? 'modified' : 'unchanged',
          shishanScore: maxScore,
          inCycle: false,
          degree: members.length,
          summary: g.summary,
          memberDots: dots,
          rawSymbolGroup: g,
        });
        collapsedGroupSet.add(g.id);
        for (const m of members) symToVisualId.set(m.id, g.id);
      }
    });
  }

  for (const s of drillFile.symbols) {
    if (coveredSyms.has(s.id)) continue;
    nodes.push(
      makeSymbolNode(s, s.parentClass || (s.kind === 'variable' ? 'variables' : 'module'))
    );
    symToVisualId.set(s.id, s.id);
  }

  const extMap = new Map<string, SimNode>();
  const linkMap = new Map<string, SimLink>();

  for (const ie of drillFile.internalEdges) {
    const vSrc = symToVisualId.get(ie.source);
    if (!vSrc) continue;

    if (ie.isExternal && ie.externalFile) {
      if (collapsedGroupSet.has(vSrc)) continue;
      if (!extMap.has(ie.target)) {
        extMap.set(ie.target, {
          id: ie.target,
          label: ie.targetLabel,
          sublabel: ie.externalFile,
          clusterId: 'external',
          radius: 8.5,
          baseColor: '#8b7cc8',
          kind: 'external',
          diffStatus: 'unchanged',
          shishanScore: 0,
          inCycle: false,
          degree: 1,
          summary: `跨文件调用：${ie.externalFile}（点击查看该文件）`,
          externalFile: ie.externalFile,
        });
      }
      const key = `${vSrc}->${ie.target}`;
      if (!linkMap.has(key)) {
        linkMap.set(key, {
          id: ie.id,
          source: vSrc,
          target: ie.target,
          label: ie.targetLabel,
          kind: 'external',
          diffStatus: ie.diffStatus,
        });
      }
      continue;
    }

    const vTgt = symToVisualId.get(ie.target);
    if (!vTgt || vSrc === vTgt) continue;

    const srcCollapsed = collapsedGroupSet.has(vSrc);
    const tgtCollapsed = collapsedGroupSet.has(vTgt);
    const bothCollapsed = srcCollapsed && tgtCollapsed;
    const key = `${vSrc}->${vTgt}`;
    const existing = linkMap.get(key);
    if (existing) {
      existing.weight = (existing.weight || 1) + 1;
      continue;
    }

    linkMap.set(key, {
      id: key,
      source: vSrc,
      target: vTgt,
      label: ie.targetLabel,
      weight: 1,
      isModuleToModule: bothCollapsed,
      kind: srcCollapsed || tgtCollapsed
        ? 'domain'
        : ie.edgeKind === 'reads'
          ? 'reads'
          : ie.edgeKind === 'writes'
            ? 'writes'
            : ie.edgeKind === 'contains'
              ? 'contains'
              : 'calls',
      diffStatus: ie.diffStatus,
    });
  }

  return {
    initialNodes: [...nodes, ...Array.from(extMap.values())],
    initialLinks: Array.from(linkMap.values()),
  };
}

function makeFileNode(
  f: FileNode,
  color: string,
  replayEntry?: DiffHistoryEntry | null,
  replayMap?: Map<string, DiffHistoryEntry['files'][number]>,
  extra?: Partial<SimNode>
): SimNode {
  const degree = f.metrics.fanIn + f.metrics.fanOut;
  const radius = Math.min(14.5, Math.max(5.5, 4.8 + Math.sqrt(degree * 4.5 + f.metrics.loc * 0.025)));
  const replayItem = replayEntry && replayMap ? replayMap.get(f.id) : undefined;
  return {
    id: f.id,
    label: formatCompactFileLabel(f.name),
    sublabel: f.directory === '(root)' ? f.language : `${f.directory} · ${f.language}`,
    clusterId: f.directory || '(root)',
    radius,
    baseColor: color,
    kind: 'file',
    diffStatus: replayEntry ? replayItem?.status || 'unchanged' : f.diffStatus,
    linesAdded: replayEntry ? replayItem?.linesAdded || 0 : f.linesAdded,
    linesDeleted: replayEntry ? replayItem?.linesDeleted || 0 : f.linesDeleted,
    aiStale: Boolean(f.aiStale),
    changeSummary: replayEntry ? replayItem?.changeSummary : f.changeSummary,
    shishanScore: f.metrics.shishanScore,
    inCycle: f.metrics.inCycle,
    degree,
    summary: f.aiSummary || f.summary,
    rawFile: f,
    ...extra,
  };
}

/**
 * Unified Decluttered Project Star Map Builder:
 * - Single-file modules render directly as standalone stars with their role annotated beside them.
 * - Large domains (> 8 files) automatically decompose into 2-4 crisp secondary sub-circles.
 * - Cross-boundary edges between expanded interior files and external modules carry metadata for bundling.
 * - Module-to-module edges carry `isModuleToModule: true` (labels always shown); file edges show text on hover only.
 */
export function buildStarMapGraphData(params: {
  graph: ProjectGraph;
  viewLevel: StarViewLevel;
  drillFile: FileNode | null;
  expandedDomainIds: string[];
  expandedSymbolGroupIds: string[];
  diffOnly: boolean;
  hideHubEdges?: boolean;
  activeFlow: LogicFlow | null;
  replayEntry?: DiffHistoryEntry | null;
  selectedClusterId: string | null;
  clusterIds: string[];
  domainIds: string[];
}): { initialNodes: SimNode[]; initialLinks: SimLink[] } {
  const {
    graph,
    viewLevel,
    drillFile,
    expandedDomainIds,
    expandedSymbolGroupIds,
    diffOnly,
    activeFlow,
    replayEntry,
    selectedClusterId,
    clusterIds,
    domainIds,
  } = params;

  if (viewLevel === 'drilldown' && drillFile) {
    return buildFileDrilldownData(drillFile, expandedSymbolGroupIds);
  }

  const fileMap = new Map(graph.files.map((f) => [f.id, f]));
  const replayMap = new Map((replayEntry?.files || []).map((item) => [item.filePath, item]));
  const expandedSet = new Set(expandedDomainIds);
  const forceExpandAll = Boolean(activeFlow || replayEntry || selectedClusterId);
  const drawDashedForExpanded = !activeFlow;

  const nodes: SimNode[] = [];
  const fileToVisualId = new Map<string, string>();
  const fileToOuterGroup = new Map<string, string>();
  const coveredFiles = new Set<string>();
  const collapsedBubbleSet = new Set<string>();

  const circularDomainIds = new Set<string>();
  for (const de of graph.domainEdges) {
    if (de.isCircular) {
      circularDomainIds.add(de.source);
      circularDomainIds.add(de.target);
    }
  }

  graph.domains.forEach((d, idx) => {
    const members = d.fileIds
      .map((fid) => fileMap.get(fid))
      .filter((f): f is FileNode => Boolean(f))
      .filter((f) => !diffOnly || f.diffStatus !== 'unchanged');
    if (members.length === 0) return;

    const domainColor = DOMAIN_CATEGORY_COLORS[d.category] || getClusterColor(d.id, domainIds);
    members.forEach((m) => coveredFiles.add(m.id));

    if (members.length === 1) {
      const f = members[0];
      const roleHint = makeShortAnnotation(
        f.role || (d.name !== f.name ? d.name : undefined),
        f.aiSummary || f.summary
      );
      nodes.push(
        makeFileNode(f, domainColor, replayEntry, replayMap, {
          clusterId: d.id,
          isStandaloneSingle: true,
          roleAnnotation: roleHint,
        })
      );
      fileToVisualId.set(f.id, f.id);
    } else if (forceExpandAll || expandedSet.has(d.id)) {
      const { hubFile, subGroups } =
        !forceExpandAll && members.length > 8
          ? computeSubDomainsForDomain(d, members, graph.edges)
          : { hubFile: null, subGroups: [] };

      if (subGroups.length >= 2) {
        // Large domain expanded -> render central hub + 2nd-level sub-circles!
        if (hubFile) {
          nodes.push(
            makeFileNode(hubFile, domainColor, replayEntry, replayMap, {
              clusterId: d.id,
              expandedGroupId: d.id,
              expandedGroupName: d.name,
              expandedGroupColor: domainColor,
              internalRank: 0,
            })
          );
          fileToVisualId.set(hubFile.id, hubFile.id);
          fileToOuterGroup.set(hubFile.id, d.id);
        }

        const subIds = subGroups.map((sg) => sg.id);
        subGroups.forEach((sg, sgIdx) => {
          const subColor = getClusterColor(sg.id, subIds);
          if (sg.members.length === 1) {
            const f = sg.members[0];
            nodes.push(
              makeFileNode(f, domainColor, replayEntry, replayMap, {
                clusterId: d.id,
                expandedGroupId: d.id,
                expandedGroupName: d.name,
                expandedGroupColor: domainColor,
                isStandaloneSingle: true,
                roleAnnotation: makeShortAnnotation(f.role, f.aiSummary || f.summary),
                internalRank: 1,
              })
            );
            fileToVisualId.set(f.id, f.id);
            fileToOuterGroup.set(f.id, d.id);
          } else if (expandedSet.has(sg.id)) {
            for (const f of sg.members) {
              nodes.push(
                makeFileNode(f, subColor, replayEntry, replayMap, {
                  clusterId: sg.id,
                  expandedGroupId: d.id,
                  expandedGroupName: d.name,
                  expandedGroupColor: domainColor,
                  expandedSubGroupId: sg.id,
                  expandedSubGroupName: sg.name,
                  expandedSubGroupColor: subColor,
                })
              );
              fileToVisualId.set(f.id, f.id);
              fileToOuterGroup.set(f.id, d.id);
            }
          } else {
            const maxShishan = Math.max(...sg.members.map((m) => m.metrics.shishanScore));
            const modCount = sg.members.filter((m) => m.diffStatus !== 'unchanged').length;
            const totalLoc = sg.members.reduce((sum, m) => sum + m.metrics.loc, 0);
            const subR = Math.min(46, Math.max(33, 25 + Math.sqrt(sg.members.length) * 8));
            const dots: MemberDot[] = sg.members.slice(0, 10).map((mf, mIdx) => ({
              id: mf.id,
              name: mf.name,
              diffStatus: mf.diffStatus,
              shishanScore: mf.metrics.shishanScore,
              angle: mIdx * 2.39996 + sgIdx * 0.9,
              distRatio: 0.3 + 0.44 * Math.sqrt((mIdx + 1) / Math.min(10, sg.members.length)),
            }));
            const syntheticDomain: FunctionalDomain = {
              id: sg.id,
              name: sg.name,
              summary: sg.summary,
              category: d.category,
              fileIds: sg.fileIds,
              avgShishan: Math.round(
                sg.members.reduce((sum, m) => sum + m.metrics.shishanScore, 0) / sg.members.length
              ),
              maxShishan,
              totalLoc,
              modifiedCount: modCount,
              source: 'static',
            };
            nodes.push({
              id: sg.id,
              label: sg.name,
              sublabel: `${sg.members.length} 个文件 · ${totalLoc} 行${modCount ? ` · ${modCount} 改动` : ''}`,
              clusterId: sg.id,
              radius: subR,
              baseColor: subColor,
              kind: 'domain',
              isSubCircle: true,
              parentDomainId: d.id,
              expandedGroupId: d.id,
              expandedGroupName: d.name,
              expandedGroupColor: domainColor,
              internalRank: 1,
              diffStatus: modCount > 0 ? 'modified' : 'unchanged',
              shishanScore: maxShishan,
              inCycle: false,
              degree: sg.members.length,
              summary: sg.summary,
              memberDots: dots,
              rawDomain: syntheticDomain,
            });
            collapsedBubbleSet.add(sg.id);
            for (const f of sg.members) {
              fileToVisualId.set(f.id, sg.id);
              fileToOuterGroup.set(f.id, d.id);
            }
          }
        });
      } else {
        // Normal-sized domain (<= 8 files) expanded directly
        for (const f of members) {
          nodes.push(
            makeFileNode(f, domainColor, replayEntry, replayMap, {
              clusterId: d.id,
              expandedGroupId: drawDashedForExpanded ? d.id : undefined,
              expandedGroupName: drawDashedForExpanded ? d.name : undefined,
              expandedGroupColor: drawDashedForExpanded ? domainColor : undefined,
            })
          );
          fileToVisualId.set(f.id, f.id);
          if (drawDashedForExpanded) fileToOuterGroup.set(f.id, d.id);
        }
      }
    } else {
      const radius = Math.min(68, Math.max(42, 34 + Math.sqrt(members.length) * 12));
      const dots: MemberDot[] = members.slice(0, 14).map((mf, mIdx) => ({
        id: mf.id,
        name: mf.name,
        diffStatus: mf.diffStatus,
        shishanScore: mf.metrics.shishanScore,
        angle: mIdx * 2.39996 + idx * 0.7,
        distRatio: 0.28 + 0.46 * Math.sqrt((mIdx + 1) / Math.min(14, members.length)),
      }));
      nodes.push({
        id: d.id,
        label: d.name,
        sublabel: `${members.length} 个文件 · ${d.totalLoc} 行${d.modifiedCount ? ` · ${d.modifiedCount} 改动` : ''}`,
        clusterId: d.id,
        radius,
        baseColor: domainColor,
        kind: 'domain',
        diffStatus: d.modifiedCount > 0 ? 'modified' : 'unchanged',
        shishanScore: d.maxShishan,
        inCycle: circularDomainIds.has(d.id),
        degree: members.length,
        summary: d.summary,
        memberDots: dots,
        rawDomain: d,
      });
      collapsedBubbleSet.add(d.id);
      for (const f of members) fileToVisualId.set(f.id, d.id);
    }
  });

  // Render any remaining active files not in a domain directly as standalone stars
  for (const f of graph.files) {
    if (coveredFiles.has(f.id)) continue;
    if (f.diffStatus === 'deleted' && !replayEntry) continue;
    if (diffOnly && f.diffStatus === 'unchanged') continue;
    const col = getClusterColor(f.directory || '(root)', clusterIds);
    nodes.push(
      makeFileNode(f, col, replayEntry, replayMap, {
        isStandaloneSingle: true,
        roleAnnotation: makeShortAnnotation(f.role, f.aiSummary || f.summary),
      })
    );
    fileToVisualId.set(f.id, f.id);
  }

  // Broadcast utility/type hub detection (fanIn >= 8)
  const broadcastHubIds = new Set(
    graph.files.filter((f) => f.metrics.fanIn >= 8).map((f) => f.id)
  );

  // Unified edge aggregation with module-edge vs file-edge classification + cross-boundary metadata
  const linkMap = new Map<string, SimLink>();
  for (const e of graph.edges) {
    if (e.diffStatus === 'deleted' && !replayEntry) continue;
    const vSrc = fileToVisualId.get(e.source);
    const vTgt = fileToVisualId.get(e.target);
    if (!vSrc || !vTgt || vSrc === vTgt) continue;

    const srcCollapsed = collapsedBubbleSet.has(vSrc);
    const tgtCollapsed = collapsedBubbleSet.has(vTgt);
    const bothCollapsed = srcCollapsed && tgtCollapsed;
    const srcOuter = fileToOuterGroup.get(e.source);
    const tgtOuter = fileToOuterGroup.get(e.target);

    // Determine if this link crosses the boundary of an expanded outer circle
    let crossBoundaryFromGroup: string | undefined;
    let crossBoundaryToExternal: string | undefined;
    if (srcOuter && srcOuter !== tgtOuter) {
      crossBoundaryFromGroup = srcOuter;
      crossBoundaryToExternal = vTgt;
    } else if (tgtOuter && tgtOuter !== srcOuter) {
      crossBoundaryFromGroup = tgtOuter;
      crossBoundaryToExternal = vSrc;
    }

    const key = `${vSrc}->${vTgt}`;
    const existing = linkMap.get(key);
    if (existing) {
      existing.weight = (existing.weight || 1) + 1;
      if (e.isCircular) existing.kind = 'circular';
      if (!existing.label && e.relation) existing.label = e.relation;
      if (e.diffStatus === 'added') existing.diffStatus = 'added';
      continue;
    }

    const isBroadcastHubEdge =
      !bothCollapsed &&
      !e.isCircular &&
      (broadcastHubIds.has(e.target) || broadcastHubIds.has(e.source));

    const kind: SimLink['kind'] = e.isCircular
      ? 'circular'
      : bothCollapsed || srcCollapsed || tgtCollapsed
        ? 'domain'
        : e.sourceEngine === 'agent' && e.kind && e.kind !== 'import'
          ? 'semantic'
          : 'import';

    linkMap.set(key, {
      id: key,
      source: vSrc,
      target: vTgt,
      label: e.relation,
      weight: 1,
      kind,
      diffStatus: e.diffStatus,
      isModuleToModule: bothCollapsed,
      crossBoundaryFromGroup,
      crossBoundaryToExternal,
      isBroadcastHubEdge,
    });
  }

  const finalLinks = Array.from(linkMap.values());

  // Assign concentric radial ranks inside each expanded group & sub-group
  const byOuter = new Map<string, SimNode[]>();
  const bySub = new Map<string, SimNode[]>();
  for (const n of nodes) {
    if (n.expandedSubGroupId) {
      const list = bySub.get(n.expandedSubGroupId) || [];
      list.push(n);
      bySub.set(n.expandedSubGroupId, list);
    } else if (n.expandedGroupId) {
      const list = byOuter.get(n.expandedGroupId) || [];
      list.push(n);
      byOuter.set(n.expandedGroupId, list);
    }
  }
  for (const list of bySub.values()) assignConcentricRanks(list, finalLinks);
  for (const list of byOuter.values()) assignConcentricRanks(list, finalLinks);

  return { initialNodes: nodes, initialLinks: finalLinks };
}
