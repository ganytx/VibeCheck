import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Loader2,
  Maximize2,
  Minus,
  Play,
  Plus,
  Sparkles,
} from 'lucide-react';
import type { FileNode, FunctionalDomain, LogicFlow, ProjectGraph } from '../../shared/types';
import { getClusterColor, hexToRgba } from '../utils/palette';
import { DOMAIN_CATEGORY_COLORS, formatCompactFileLabel } from '../utils/starMapData';
import { drawFileIconPath } from '../utils/starMapRenderer';

interface ExecutionFlowViewProps {
  graph: ProjectGraph;
  selectedFlowId: string | null;
  onSelectFlowId: (id: string) => void;
  selectedFileId: string | null;
  hoverDelayMs?: number;
  onSelectFile: (fileId: string) => void;
  onLocateInStarMap: (fileId: string) => void;
  onDrillDownFile: (fileId: string) => void;
  onQuickEditFile: (filePath: string, line: number, label?: string) => void;
  onOpenExternalEditor: (filePath: string, line: number) => void;
  onShowInFolder: (filePath: string) => void;
  onAskAboutStep: (question: string) => void;
  enriching: boolean;
  onAgentBuild: (mode: 'auto' | 'full') => void;
}

const ALL_FLOWS_ID = '__all__';

interface FlowNode {
  id: string;
  fileId: string;
  label: string;
  fullName: string;
  kind: 'step' | 'satellite' | 'file' | 'collapsed_domain';
  x: number;
  y: number;
  radius: number;
  color: string;
  domainId?: string;
  domainName?: string;
  stepIndex?: number; // 1-based for main flow steps
  action?: string;
  inAnyFlow?: boolean;
  file?: FileNode;
  domain?: FunctionalDomain;
  zoneId?: string;
}

interface FlowEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  kind: 'main' | 'satellite' | 'module' | 'file';
  stepOrder?: number; // 0-based segment order along active flow
  isCircular?: boolean;
  isFlowWave?: boolean;
}

interface ModuleZone {
  id: string;
  domainId: string;
  name: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  collapsible?: boolean;
  fileCount?: number;
  memberNodeIds: string[];
  pillRect?: { x: number; y: number; w: number; h: number };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const cr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
  ctx.lineTo(x + cr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
  ctx.lineTo(x, y + cr);
  ctx.quadraticCurveTo(x, y, x + cr, y);
  ctx.closePath();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  endX: number,
  endY: number,
  angle: number,
  len: number,
  color: string,
  alpha: number
) {
  ctx.beginPath();
  ctx.setLineDash([]);
  ctx.moveTo(endX, endY);
  ctx.lineTo(endX - len * Math.cos(angle - Math.PI / 7), endY - len * Math.sin(angle - Math.PI / 7));
  ctx.lineTo(endX - len * Math.cos(angle + Math.PI / 7), endY - len * Math.sin(angle + Math.PI / 7));
  ctx.closePath();
  ctx.fillStyle = hexToRgba(color, Math.min(0.98, alpha + 0.16));
  ctx.fill();
}

function wrapShortText(text: string, maxChars = 14, maxLines = 2): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const lines: string[] = [];
  let i = 0;
  while (i < clean.length && lines.length < maxLines) {
    const end = i + maxChars;
    let slice = clean.slice(i, end);
    if (lines.length === maxLines - 1 && end < clean.length) {
      slice = slice.slice(0, Math.max(1, maxChars - 1)) + '…';
    }
    lines.push(slice);
    i = end;
  }
  return lines;
}

function buildSpecificFlowLayout(
  graph: ProjectGraph,
  flow: LogicFlow
): { nodes: FlowNode[]; edges: FlowEdge[]; zones: ModuleZone[]; mainSegmentCount: number } {
  const fileMap = new Map(graph.files.map((f) => [f.id, f]));
  const domainIds = graph.domains.map((d) => d.id);
  const fileToDomain = new Map<string, { domain: FunctionalDomain; color: string }>();
  for (const d of graph.domains) {
    const color = DOMAIN_CATEGORY_COLORS[d.category] || getClusterColor(d.id, domainIds);
    for (const fid of d.fileIds) fileToDomain.set(fid, { domain: d, color });
  }

  const edgeRelationMap = new Map<string, string>();
  const outgoingMap = new Map<string, Array<{ target: string; relation?: string }>>();
  for (const e of graph.edges) {
    if (e.diffStatus === 'deleted') continue;
    if (e.relation) edgeRelationMap.set(`${e.source}->${e.target}`, e.relation);
    const list = outgoingMap.get(e.source) || [];
    list.push({ target: e.target, relation: e.relation });
    outgoingMap.set(e.source, list);
  }

  const STEP_SPACING = 248;
  const mainStepIds = new Set(flow.steps.map((s) => s.fileId));
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const zones: ModuleZone[] = [];

  const totalW = Math.max(0, (flow.steps.length - 1) * STEP_SPACING);
  const startX = -totalW / 2;

  // Group consecutive steps in the same domain into shared dashed module zones
  let runStart = 0;
  flow.steps.forEach((step, idx) => {
    const f = fileMap.get(step.fileId);
    const domInfo = fileToDomain.get(step.fileId);
    const x = startX + idx * STEP_SPACING;
    const y = 0;
    const nodeId = `step::${idx}::${step.fileId}`;
    const color = domInfo?.color || '#5a9be6';

    nodes.push({
      id: nodeId,
      fileId: step.fileId,
      label: formatCompactFileLabel(f?.name || step.title),
      fullName: f?.name || step.title,
      kind: 'step',
      x,
      y,
      radius: 17,
      color,
      domainId: domInfo?.domain.id,
      domainName: domInfo?.domain.name,
      stepIndex: idx + 1,
      action: step.action,
      inAnyFlow: true,
      file: f,
      domain: domInfo?.domain,
    });

    if (idx > 0) {
      const prevStep = flow.steps[idx - 1];
      const prevNodeId = `step::${idx - 1}::${prevStep.fileId}`;
      const label =
        edgeRelationMap.get(`${prevStep.fileId}->${step.fileId}`) ||
        edgeRelationMap.get(`${step.fileId}->${prevStep.fileId}`) ||
        '流转';
      edges.push({
        id: `main::${idx - 1}`,
        source: prevNodeId,
        target: nodeId,
        label,
        kind: 'main',
        stepOrder: idx - 1,
        isFlowWave: true,
      });
    }

    // Add up to 2 context satellite downstream branches below each step
    const candidates = (outgoingMap.get(step.fileId) || [])
      .filter((o) => !mainStepIds.has(o.target) && fileMap.has(o.target))
      .sort((a, b) => {
        const aSame = fileToDomain.get(a.target)?.domain.id === domInfo?.domain.id ? 0 : 1;
        const bSame = fileToDomain.get(b.target)?.domain.id === domInfo?.domain.id ? 0 : 1;
        return aSame - bSame;
      })
      .slice(0, 2);

    candidates.forEach((sat, sIdx) => {
      const sf = fileMap.get(sat.target)!;
      const sDom = fileToDomain.get(sat.target);
      const sx = x + (candidates.length === 1 ? 0 : sIdx === 0 ? -52 : 52);
      const sy = 152;
      const satId = `sat::${idx}::${sat.target}`;
      nodes.push({
        id: satId,
        fileId: sat.target,
        label: formatCompactFileLabel(sf.name),
        fullName: sf.name,
        kind: 'satellite',
        x: sx,
        y: sy,
        radius: 9,
        color: sDom?.color || '#7b8498',
        domainId: sDom?.domain.id,
        domainName: sDom?.domain.name,
        file: sf,
        domain: sDom?.domain,
      });
      edges.push({
        id: `satEdge::${idx}::${sat.target}`,
        source: nodeId,
        target: satId,
        label: sat.relation || '调用/依赖',
        kind: 'satellite',
      });
    });

    // Check if consecutive domain run closes here
    const nextDomId =
      idx < flow.steps.length - 1 ? fileToDomain.get(flow.steps[idx + 1].fileId)?.domain.id : null;
    if (domInfo && nextDomId !== domInfo.domain.id) {
      const memberNodes = nodes.filter(
        (n) => n.kind === 'step' && n.stepIndex! - 1 >= runStart && n.stepIndex! - 1 <= idx
      );
      if (memberNodes.length > 0) {
        const minX = Math.min(...memberNodes.map((m) => m.x)) - 86;
        const maxX = Math.max(...memberNodes.map((m) => m.x)) + 86;
        zones.push({
          id: `zone::${runStart}::${domInfo.domain.id}`,
          domainId: domInfo.domain.id,
          name: domInfo.domain.name,
          color: domInfo.color,
          x: minX,
          y: -76,
          w: Math.max(176, maxX - minX),
          h: 174,
          memberNodeIds: memberNodes.map((m) => m.id),
        });
      }
      runStart = idx + 1;
    } else if (!domInfo) {
      runStart = idx + 1;
    }
  });

  return { nodes, edges, zones, mainSegmentCount: Math.max(0, flow.steps.length - 1) };
}

function buildAllProjectFlowLayout(
  graph: ProjectGraph,
  collapsedDomainIds: Set<string>
): { nodes: FlowNode[]; edges: FlowEdge[]; zones: ModuleZone[]; mainSegmentCount: number } {
  const fileMap = new Map(graph.files.map((f) => [f.id, f]));
  const domainIds = graph.domains.map((d) => d.id);
  const fileToDomainId = new Map<string, string>();
  for (const d of graph.domains) {
    for (const fid of d.fileIds) fileToDomainId.set(fid, d.id);
  }

  // Track files & edges participating in any LogicFlow (for subtle highlight + white flow dots)
  const flowFileSet = new Set<string>();
  const flowEdgeSet = new Set<string>();
  const domainFlowPos = new Map<string, number[]>();
  for (const fl of graph.logicFlows) {
    fl.steps.forEach((st, idx) => {
      flowFileSet.add(st.fileId);
      const did = fileToDomainId.get(st.fileId);
      if (did) {
        const arr = domainFlowPos.get(did) || [];
        arr.push(idx / Math.max(1, fl.steps.length - 1));
        domainFlowPos.set(did, arr);
      }
      if (idx > 0) {
        flowEdgeSet.add(`${fl.steps[idx - 1].fileId}->${st.fileId}`);
      }
    });
  }

  // Assign each domain to a left-to-right stage column (0..3) using flow position + category heuristic
  const getDomainStage = (d: FunctionalDomain): number => {
    const positions = domainFlowPos.get(d.id);
    if (positions && positions.length > 0) {
      const avg = positions.reduce((a, b) => a + b, 0) / positions.length;
      if (avg < 0.25) return 0;
      if (avg < 0.55) return 1;
      if (avg < 0.8) return 2;
      return 3;
    }
    if (d.category === 'ui') return 0;
    if (d.category === 'api') return 1;
    if (d.category === 'engine' || d.category === 'ai') return 2;
    if (d.category === 'data' || d.category === 'shared') return 3;
    return 3;
  };

  const columns: FunctionalDomain[][] = [[], [], [], []];
  for (const d of graph.domains) {
    columns[getDomainStage(d)].push(d);
  }
  const nonEmptyCols = columns.filter((c) => c.length > 0);

  const nodes: FlowNode[] = [];
  const zones: ModuleZone[] = [];
  const fileToVisualId = new Map<string, string>();

  const COL_W = 290;
  const COL_GAP = 86;
  const ROW_GAP = 36;
  const totalWidth = nonEmptyCols.length * COL_W + Math.max(0, nonEmptyCols.length - 1) * COL_GAP;
  const startX = -totalWidth / 2;

  nonEmptyCols.forEach((colDomains, colIdx) => {
    const colX = startX + colIdx * (COL_W + COL_GAP);

    // Precompute zone heights so we can center each column vertically
    const zoneSpecs = colDomains.map((d) => {
      const isCollapsed = collapsedDomainIds.has(d.id);
      const members = d.fileIds
        .map((fid) => fileMap.get(fid))
        .filter((f): f is FileNode => Boolean(f))
        .sort((a, b) => {
          const af = flowFileSet.has(a.id) ? 0 : 1;
          const bf = flowFileSet.has(b.id) ? 0 : 1;
          if (af !== bf) return af - bf;
          return b.metrics.fanIn + b.metrics.fanOut - (a.metrics.fanIn + a.metrics.fanOut);
        })
        .slice(0, 8);
      const rows = isCollapsed ? 1 : Math.ceil(members.length / 2);
      const h = isCollapsed ? 76 : Math.max(106, 56 + rows * 58);
      return { domain: d, isCollapsed, members, h };
    });

    const totalColH =
      zoneSpecs.reduce((sum, z) => sum + z.h, 0) + Math.max(0, zoneSpecs.length - 1) * ROW_GAP;
    let curY = -totalColH / 2;

    for (const spec of zoneSpecs) {
      const { domain: d, isCollapsed, members, h } = spec;
      const color = DOMAIN_CATEGORY_COLORS[d.category] || getClusterColor(d.id, domainIds);
      const memberNodeIds: string[] = [];

      if (isCollapsed) {
        const nid = `cdom::${d.id}`;
        nodes.push({
          id: nid,
          fileId: members[0]?.id || '',
          label: d.name,
          fullName: `${d.name} (${d.fileIds.length} 文件)`,
          kind: 'collapsed_domain',
          x: colX + COL_W / 2,
          y: curY + h / 2,
          radius: 18,
          color,
          domainId: d.id,
          domainName: d.name,
          domain: d,
          zoneId: d.id,
        });
        memberNodeIds.push(nid);
        for (const fid of d.fileIds) fileToVisualId.set(fid, nid);
      } else {
        members.forEach((f, idx) => {
          const rIdx = Math.floor(idx / 2);
          const cIdx = idx % 2;
          const itemsInRow = rIdx === Math.floor((members.length - 1) / 2) && members.length % 2 === 1 ? 1 : 2;
          const nx =
            itemsInRow === 1
              ? colX + COL_W / 2
              : colX + (cIdx === 0 ? COL_W * 0.28 : COL_W * 0.72);
          const ny = curY + 52 + rIdx * 58;
          const nid = `file::${f.id}`;
          nodes.push({
            id: nid,
            fileId: f.id,
            label: formatCompactFileLabel(f.name),
            fullName: f.name,
            kind: 'file',
            x: nx,
            y: ny,
            radius: flowFileSet.has(f.id) ? 10.5 : 8,
            color,
            domainId: d.id,
            domainName: d.name,
            inAnyFlow: flowFileSet.has(f.id),
            file: f,
            domain: d,
            zoneId: d.id,
          });
          memberNodeIds.push(nid);
          fileToVisualId.set(f.id, nid);
        });
      }

      zones.push({
        id: d.id,
        domainId: d.id,
        name: d.name,
        color,
        x: colX,
        y: curY,
        w: COL_W,
        h,
        collapsible: true,
        fileCount: d.fileIds.length,
        memberNodeIds,
      });

      curY += h + ROW_GAP;
    }
  });

  // Build straight edges between visible nodes / collapsed modules
  const edgeMap = new Map<string, FlowEdge>();
  for (const e of graph.edges) {
    if (e.diffStatus === 'deleted') continue;
    const vSrc = fileToVisualId.get(e.source);
    const vTgt = fileToVisualId.get(e.target);
    if (!vSrc || !vTgt || vSrc === vTgt) continue;

    const key = `${vSrc}->${vTgt}`;
    const isFlowEdge = flowEdgeSet.has(`${e.source}->${e.target}`);
    const isModuleEdge = vSrc.startsWith('cdom::') && vTgt.startsWith('cdom::');
    const existing = edgeMap.get(key);
    if (existing) {
      if (isFlowEdge) existing.isFlowWave = true;
      if (e.isCircular) existing.isCircular = true;
      if (!existing.label && e.relation) existing.label = e.relation;
      continue;
    }
    edgeMap.set(key, {
      id: key,
      source: vSrc,
      target: vTgt,
      label: e.relation,
      kind: isModuleEdge ? 'module' : 'file',
      isCircular: e.isCircular,
      isFlowWave: isFlowEdge,
    });
  }

  return {
    nodes,
    edges: Array.from(edgeMap.values()),
    zones,
    mainSegmentCount: 1,
  };
}

export function ExecutionFlowView({
  graph,
  selectedFlowId,
  onSelectFlowId,
  selectedFileId,
  hoverDelayMs = 500,
  onSelectFile,
  onLocateInStarMap,
  onDrillDownFile,
  onQuickEditFile,
  onOpenExternalEditor,
  onShowInFolder,
  onAskAboutStep,
  enriching,
  onAgentBuild,
}: ExecutionFlowViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef({ x: 0, y: 0, k: 1 });
  const nodesRef = useRef<FlowNode[]>([]);
  const edgesRef = useRef<FlowEdge[]>([]);
  const zonesRef = useRef<ModuleZone[]>([]);

  const rawHoverIdRef = useRef<string | null>(null);
  const debouncedHoverIdRef = useRef<string | null>(null);
  const focusAnimRef = useRef({ activeId: null as string | null, strength: 0, lastTs: 0 });
  const hoveredPillZoneIdRef = useRef<string | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const hasFittedKeyRef = useRef<string>('');

  const [hoveredState, setHoveredState] = useState<{ node: FlowNode; sx: number; sy: number } | null>(
    null
  );
  const [contextMenu, setContextMenu] = useState<{ node: FlowNode; sx: number; sy: number } | null>(
    null
  );
  const [pointerInteractive, setPointerInteractive] = useState(false);
  const [collapsedZoneIds, setCollapsedZoneIds] = useState<string[]>([]);

  const dragNodeRef = useRef<FlowNode | null>(null);
  const isPanningRef = useRef(false);
  const pointerDownPosRef = useRef({ x: 0, y: 0 });
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const didMoveRef = useRef(false);

  const effectiveFlowId =
    selectedFlowId === ALL_FLOWS_ID
      ? ALL_FLOWS_ID
      : selectedFlowId && graph.logicFlows.some((f) => f.id === selectedFlowId)
        ? selectedFlowId
        : graph.logicFlows[0]?.id || ALL_FLOWS_ID;

  const activeFlow = useMemo(
    () =>
      effectiveFlowId === ALL_FLOWS_ID
        ? null
        : graph.logicFlows.find((f) => f.id === effectiveFlowId) || null,
    [graph.logicFlows, effectiveFlowId]
  );

  const layoutData = useMemo(() => {
    if (activeFlow) {
      return buildSpecificFlowLayout(graph, activeFlow);
    }
    return buildAllProjectFlowLayout(graph, new Set(collapsedZoneIds));
  }, [graph, activeFlow, collapsedZoneIds]);

  const clearHover = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    debouncedHoverIdRef.current = null;
    setHoveredState(null);
  };

  useEffect(() => () => clearHover(), []);

  const fitView = () => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    const nodes = nodesRef.current;
    const zones = zonesRef.current;
    if (nodes.length === 0 && zones.length === 0) return;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - 90);
      maxX = Math.max(maxX, n.x + 90);
      minY = Math.min(minY, n.y - 60);
      maxY = Math.max(maxY, n.y + (n.kind === 'step' ? 95 : 55));
    }
    for (const z of zones) {
      minX = Math.min(minX, z.x - 24);
      maxX = Math.max(maxX, z.x + z.w + 24);
      minY = Math.min(minY, z.y - 32);
      maxY = Math.max(maxY, z.y + z.h + 24);
    }

    const gw = Math.max(240, maxX - minX + 90);
    const gh = Math.max(200, maxY - minY + 110);
    const k = Math.min(1.18, Math.max(0.28, Math.min(rect.width / gw, rect.height / gh)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    camRef.current = { x: rect.width / 2 - cx * k, y: rect.height / 2 - cy * k, k };
  };

  const zoomBy = (factor: number) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const cam = camRef.current;
    const nextK = Math.min(3.0, Math.max(0.24, cam.k * factor));
    const ratio = nextK / cam.k;
    camRef.current = { x: cx - (cx - cam.x) * ratio, y: cy - (cy - cam.y) * ratio, k: nextK };
  };

  const renderPropsRef = useRef({
    layoutData,
    selectedFileId,
    activeFlow,
    collapsedZoneIds,
    hoverDelayMs,
  });
  renderPropsRef.current = {
    layoutData,
    selectedFileId,
    activeFlow,
    collapsedZoneIds,
    hoverDelayMs,
  };

  useEffect(() => {
    nodesRef.current = layoutData.nodes.map((n) => ({ ...n }));
    edgesRef.current = layoutData.edges.map((e) => ({ ...e }));
    zonesRef.current = layoutData.zones.map((z) => ({ ...z }));
    const fitKey = `${graph.repoPath}::${effectiveFlowId}`;
    if (hasFittedKeyRef.current !== fitKey) {
      hasFittedKeyRef.current = fitKey;
      fitView();
      const raf = requestAnimationFrame(() => fitView());
      return () => cancelAnimationFrame(raf);
    }
  }, [layoutData, graph.repoPath, effectiveFlowId]);

  // HiDPI Canvas render loop with animated white flow dots (mounts ONCE so clicking never resets camera!)
  useEffect(() => {
    let rafId = 0;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!hasFittedKeyRef.current && nodesRef.current.length > 0) {
        hasFittedKeyRef.current = '__resized__';
        fitView();
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const tick = (timeMs: number) => {
      const rp = renderPropsRef.current;
      const rect = container.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      const cam = camRef.current;
      const scale = Math.sqrt(cam.k);
      const nodes = nodesRef.current;
      const edges = edgesRef.current;
      const zones = zonesRef.current;
      const nodeById = new Map(nodes.map((n) => [n.id, n]));

      ctx.fillStyle = '#07080a';
      ctx.fillRect(0, 0, width, height);

      // Subtle architectural grid dots
      ctx.save();
      ctx.translate(cam.x, cam.y);
      ctx.scale(cam.k, cam.k);

      const debHoverId = debouncedHoverIdRef.current;
      const rawHoverId = rawHoverIdRef.current;
      const selectedNode = rp.selectedFileId ? nodes.find((n) => n.fileId === rp.selectedFileId) : null;
      const targetFocusId =
        debHoverId && nodeById.has(debHoverId)
          ? debHoverId
          : !rp.activeFlow && selectedNode
            ? selectedNode.id
            : null;

      const anim = focusAnimRef.current;
      const dt = anim.lastTs ? Math.min(0.05, Math.max(0.001, (timeMs - anim.lastTs) / 1000)) : 0.016;
      anim.lastTs = timeMs;
      if (targetFocusId) {
        anim.activeId = targetFocusId;
        anim.strength += (1 - anim.strength) * (1 - Math.exp(-dt * 12));
      } else {
        anim.strength += (0 - anim.strength) * (1 - Math.exp(-dt * 10));
        if (anim.strength < 0.015) {
          anim.strength = 0;
          anim.activeId = null;
        }
      }
      const focusId = anim.activeId;
      const focusT = focusId ? anim.strength : 0;
      const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

      // 1. Dashed Rounded Module Zones
      for (const z of zones) {
        const isPillHover = hoveredPillZoneIdRef.current === z.id;
        ctx.save();
        drawRoundedRect(ctx, z.x, z.y, z.w, z.h, 14);
        ctx.fillStyle = hexToRgba(z.color, isPillHover ? 0.08 : 0.045);
        ctx.fill();
        ctx.setLineDash([7 / scale, 5 / scale]);
        ctx.lineWidth = (isPillHover ? 1.8 : 1.25) / scale;
        ctx.strokeStyle = hexToRgba(z.color, isPillHover ? 0.85 : 0.48);
        ctx.stroke();
        ctx.restore();
      }

      // 2. Straight Edges + Signature Animated White Flow Dots (#e2f1ff)
      const hoverEdgeLabels: Array<{ text: string; x: number; y: number; color: string }> = [];
      const segCount = Math.max(1, rp.layoutData.mainSegmentCount);
      const wavePhase = ((timeMs * 0.00028) % 1) * segCount;

      for (const e of edges) {
        const s = nodeById.get(e.source);
        const t = nodeById.get(e.target);
        if (!s || !t) continue;

        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.hypot(dx, dy) || 1;
        const ux = dx / dist;
        const uy = dy / dist;
        const startX = s.x + ux * (s.radius + 3);
        const startY = s.y + uy * (s.radius + 3);
        const endX = t.x - ux * (t.radius + 5);
        const endY = t.y - uy * (t.radius + 5);
        const midX = (startX + endX) / 2;
        const midY = (startY + endY) / 2;
        const angle = Math.atan2(dy, dx);

        const isFocusedEdge = Boolean(focusId) && (s.id === focusId || t.id === focusId);
        let color = e.kind === 'main' ? '#60a5fa' : e.isCircular ? '#e05252' : s.color;
        const baseAlpha =
          e.kind === 'main'
            ? 0.88
            : e.kind === 'satellite'
              ? 0.34
              : e.kind === 'module'
                ? 0.48
                : e.isFlowWave
                  ? 0.56
                  : 0.18;
        let alpha = baseAlpha;
        if (focusId) {
          if (e.kind === 'main') alpha = 0.88;
          else if (isFocusedEdge) alpha = lerp(baseAlpha, 0.94, focusT);
          else alpha = lerp(baseAlpha, e.kind === 'module' ? 0.14 : 0.07, focusT);
        }
        const baseLw = e.kind === 'main' ? 2.1 : e.isFlowWave ? 1.35 : 0.95;
        let lw = (isFocusedEdge ? lerp(baseLw, Math.max(baseLw, 1.65), focusT) : baseLw) / scale;
        const dashed = e.kind === 'satellite' || Boolean(e.isCircular);

        if (isFocusedEdge && focusId && e.kind !== 'main') {
          color = t.id === focusId ? '#60a5fa' : '#e09145';
        }

        ctx.save();
        ctx.beginPath();
        if (dashed) ctx.setLineDash([4 / scale, 3 / scale]);
        ctx.moveTo(startX, startY);
        ctx.lineTo(endX, endY);
        ctx.strokeStyle = hexToRgba(color, alpha);
        ctx.lineWidth = lw;
        ctx.stroke();

        if (e.kind === 'main' || e.kind === 'module' || isFocusedEdge || e.isFlowWave) {
          drawArrowHead(
            ctx,
            endX,
            endY,
            angle,
            (e.kind === 'main' ? 8.5 : 5.8) / scale,
            color,
            alpha
          );
        }

        // Preserve animated white dot flow effect (#e2f1ff) along main chain & flow edges!
        if (e.kind === 'main' && typeof e.stepOrder === 'number') {
          const prog = ((timeMs * 0.00055 + e.stepOrder * 0.17) % 1 + 1) % 1;
          const px = startX + (endX - startX) * prog;
          const py = startY + (endY - startY) * prog;
          ctx.beginPath();
          ctx.arc(px, py, 3.0 / scale, 0, Math.PI * 2);
          ctx.fillStyle = '#e2f1ff';
          ctx.fill();

          // Brighter sequential execution wave traveling left → right across Step 1..N
          if (wavePhase >= e.stepOrder && wavePhase < e.stepOrder + 1) {
            const wp = wavePhase - e.stepOrder;
            const wx = startX + (endX - startX) * wp;
            const wy = startY + (endY - startY) * wp;
            ctx.beginPath();
            ctx.arc(wx, wy, 7.5 / scale, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(226, 241, 255, 0.25)';
            ctx.fill();
            ctx.beginPath();
            ctx.arc(wx, wy, 3.9 / scale, 0, Math.PI * 2);
            ctx.fillStyle = '#f8fbff';
            ctx.fill();
          }
        } else if (e.isFlowWave && (!focusId || isFocusedEdge)) {
          const prog = ((timeMs * 0.00048 + s.x * 0.002) % 1 + 1) % 1;
          const px = startX + (endX - startX) * prog;
          const py = startY + (endY - startY) * prog;
          ctx.beginPath();
          ctx.arc(px, py, 2.7 / scale, 0, Math.PI * 2);
          ctx.fillStyle = '#e2f1ff';
          ctx.fill();
        }

        // Edge labels: main pipeline edges & module-to-module edges show persistently; file edges on 0.3s hover only
        if (e.label) {
          if (e.kind === 'main' || (e.kind === 'module' && (!focusId || isFocusedEdge))) {
            ctx.font = `500 ${Math.max(9, 10 / scale)}px Inter, "PingFang SC", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.lineWidth = 3.2 / scale;
            ctx.strokeStyle = 'rgba(7, 8, 10, 0.94)';
            ctx.strokeText(e.label, midX, midY - 11 / scale);
            ctx.fillStyle = e.kind === 'main' ? '#b8d7fc' : '#cbd5e1';
            ctx.fillText(e.label, midX, midY - 11 / scale);
          } else if (isFocusedEdge) {
            hoverEdgeLabels.push({ text: e.label, x: midX, y: midY, color });
          }
        }

        ctx.restore();
      }

      // 3. Nodes (main steps with numbers, context satellites, and modular files)
      for (const n of nodes) {
        const isSelected = rp.selectedFileId === n.fileId && n.kind !== 'collapsed_domain';
        const isHovered = rawHoverId === n.id || debHoverId === n.id;
        const dimmed =
          Boolean(focusId) &&
          focusId !== n.id &&
          !edges.some(
            (e) =>
              (e.source === focusId && e.target === n.id) ||
              (e.target === focusId && e.source === n.id)
          );
        const baseNodeAlpha = n.kind === 'satellite' ? 0.78 : 1;
        const alpha = dimmed ? lerp(baseNodeAlpha, 0.25, focusT) : baseNodeAlpha;

        ctx.save();
        const isFileGlyph = n.kind === 'file' || n.kind === 'satellite';
        if (isFileGlyph) {
          if (isSelected || isHovered || n.inAnyFlow) {
            drawFileIconPath(ctx, n.x, n.y, n.radius, 3.2 / scale);
            ctx.strokeStyle =
              isSelected || isHovered
                ? 'rgba(241, 245, 249, 0.92)'
                : 'rgba(96, 165, 250, 0.75)';
            ctx.lineWidth = 1.5 / scale;
            ctx.stroke();
          }
          const { left, top, w, fold } = drawFileIconPath(ctx, n.x, n.y, n.radius);
          ctx.fillStyle = hexToRgba(n.color, alpha);
          ctx.fill();
          ctx.lineWidth = 1.1 / scale;
          ctx.strokeStyle = 'rgba(7, 8, 10, 0.85)';
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(left + w - fold, top);
          ctx.lineTo(left + w - fold, top + fold);
          ctx.lineTo(left + w, top + fold);
          ctx.closePath();
          ctx.fillStyle = 'rgba(7, 8, 10, 0.34)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
          ctx.lineWidth = 0.7 / scale;
          ctx.stroke();
        } else {
          if (n.kind === 'step' || isSelected || isHovered || n.inAnyFlow) {
            ctx.beginPath();
            ctx.arc(n.x, n.y, n.radius + 4, 0, Math.PI * 2);
            ctx.strokeStyle =
              isSelected || isHovered
                ? 'rgba(241, 245, 249, 0.92)'
                : 'rgba(96, 165, 250, 0.75)';
            ctx.lineWidth = (n.kind === 'step' ? 2.0 : 1.4) / scale;
            ctx.stroke();
          }

          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(n.color, alpha);
          ctx.fill();
          ctx.lineWidth = 1.2 / scale;
          ctx.strokeStyle = 'rgba(7, 8, 10, 0.85)';
          ctx.stroke();
        }

        // Step index number inside main pipeline nodes
        if (n.kind === 'step' && n.stepIndex) {
          ctx.font = `700 ${Math.max(10.5, 12 / scale)}px Inter, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#07080a';
          ctx.fillText(String(n.stepIndex), n.x, n.y + 0.5);
        }

        // Primary label below node
        const fontSize = Math.max(9.5, (n.kind === 'step' ? 11.5 : 10.2) / scale);
        ctx.font = `${n.kind === 'step' ? '600' : '500'} ${fontSize}px Inter, "PingFang SC", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.lineWidth = 3 / scale;
        ctx.strokeStyle = 'rgba(7, 8, 10, 0.95)';
        const labelY = n.y + n.radius + 7 / scale;
        ctx.strokeText(n.label, n.x, labelY);
        ctx.fillStyle = hexToRgba('#f1f5f9', alpha);
        ctx.fillText(n.label, n.x, labelY);

        // Short wrapped runtime action caption directly underneath main step nodes
        if (n.kind === 'step' && n.action) {
          const lines = wrapShortText(n.action, 14, 2);
          ctx.font = `400 ${Math.max(8.8, 9.6 / scale)}px Inter, "PingFang SC", sans-serif`;
          lines.forEach((ln, li) => {
            const ly = labelY + fontSize + 4 / scale + li * (12.5 / scale);
            ctx.strokeText(ln, n.x, ly);
            ctx.fillStyle = hexToRgba('#9db0cc', alpha * 0.92);
            ctx.fillText(ln, n.x, ly);
          });
        }

        ctx.restore();
      }

      // 4. Hovered file-edge labels rendered smoothly inside micro-pills (fade + lift)
      const pillAlpha = Math.pow(focusT, 1.2) * 0.96;
      const pillLiftY = (1 - focusT) * (5 / scale);
      if (pillAlpha > 0.02) {
        for (const el of hoverEdgeLabels.slice(0, 12)) {
          const fs = Math.max(8.8, 9.8 / scale);
          ctx.save();
          ctx.font = `500 ${fs}px Inter, "PingFang SC", sans-serif`;
          const tw = ctx.measureText(el.text).width;
          const padX = 7 / scale;
          const ph = Math.max(15, 17 / scale);
          const pw = tw + padX * 2;
          const py = el.y + pillLiftY;
          drawRoundedRect(ctx, el.x - pw / 2, py - ph / 2, pw, ph, ph / 2);
          ctx.fillStyle = `rgba(11, 14, 21, ${(0.9 * pillAlpha).toFixed(3)})`;
          ctx.fill();
          ctx.lineWidth = 1 / scale;
          ctx.strokeStyle = hexToRgba(el.color, 0.52 * pillAlpha);
          ctx.stroke();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = hexToRgba('#f1f5f9', Math.min(1, pillAlpha * 1.02));
          ctx.fillText(el.text, el.x, py + 0.3 / scale);
          ctx.restore();
        }
      }

      // 5. Module zone header pills (drawn last so always legible & clickable)
      for (const z of zones) {
        const isPillHover = hoveredPillZoneIdRef.current === z.id;
        const isCollapsed = rp.collapsedZoneIds.includes(z.domainId);
        const fontSize = Math.max(9.5, 11 / scale);
        ctx.save();
        ctx.font = `600 ${fontSize}px Inter, "PingFang SC", sans-serif`;
        const nameW = ctx.measureText(z.name).width;
        const suffix = z.collapsible ? (isCollapsed ? ` · 展开(${z.fileCount})` : ' · 收起') : '';
        ctx.font = `500 ${Math.max(8.5, 9.5 / scale)}px Inter, "PingFang SC", sans-serif`;
        const sufW = suffix ? ctx.measureText(suffix).width : 0;

        const dotR = 3 / scale;
        const padX = 9 / scale;
        const gap = 5 / scale;
        const pillH = Math.max(19, 21 / scale);
        const pillW = padX * 2 + dotR * 2 + gap + nameW + (suffix ? gap + sufW : 0);
        const pillX = z.x + 14 / scale;
        const pillY = z.y - pillH / 2;

        drawRoundedRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
        ctx.fillStyle = isPillHover ? 'rgba(25, 32, 48, 0.97)' : 'rgba(13, 16, 22, 0.94)';
        ctx.fill();
        ctx.lineWidth = (isPillHover ? 1.4 : 1.0) / scale;
        ctx.strokeStyle = hexToRgba(z.color, isPillHover ? 0.95 : 0.62);
        ctx.stroke();

        const midY = pillY + pillH / 2;
        let cx = pillX + padX + dotR;
        ctx.beginPath();
        ctx.arc(cx, midY, dotR, 0, Math.PI * 2);
        ctx.fillStyle = z.color;
        ctx.fill();
        cx += dotR + gap;

        ctx.font = `600 ${fontSize}px Inter, "PingFang SC", sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(z.name, cx, midY + 0.3 / scale);
        if (suffix) {
          cx += nameW + gap;
          ctx.font = `500 ${Math.max(8.5, 9.5 / scale)}px Inter, "PingFang SC", sans-serif`;
          ctx.fillStyle = isPillHover ? '#93c5fd' : '#8b95a7';
          ctx.fillText(suffix, cx, midY + 0.3 / scale);
        }
        ctx.restore();
        z.pillRect = { x: pillX, y: pillY, w: pillW, h: pillH };
      }

      ctx.restore();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getWorldPos = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cam = camRef.current;
    return { sx, sy, wx: (sx - cam.x) / cam.k, wy: (sy - cam.y) / cam.k };
  };

  const hitTestZonePill = (wx: number, wy: number): ModuleZone | null => {
    const pad = 4 / camRef.current.k;
    for (const z of zonesRef.current) {
      if (!z.collapsible || !z.pillRect) continue;
      const r = z.pillRect;
      if (wx >= r.x - pad && wx <= r.x + r.w + pad && wy >= r.y - pad && wy <= r.y + r.h + pad) {
        return z;
      }
    }
    return null;
  };

  const hitTestNode = (wx: number, wy: number): FlowNode | null => {
    const nodes = nodesRef.current;
    const pad = 6 / camRef.current.k;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (Math.hypot(wx - n.x, wy - n.y) <= n.radius + pad) return n;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    setContextMenu(null);
    clearHover();
    const { sx, sy, wx, wy } = getWorldPos(e.clientX, e.clientY);
    pointerDownPosRef.current = { x: sx, y: sy };
    lastPointerRef.current = { x: sx, y: sy };
    didMoveRef.current = false;

    if (hitTestZonePill(wx, wy)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const hit = hitTestNode(wx, wy);
    if (hit) dragNodeRef.current = hit;
    else isPanningRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { sx, sy, wx, wy } = getWorldPos(e.clientX, e.clientY);
    const dx = sx - lastPointerRef.current.x;
    const dy = sy - lastPointerRef.current.y;
    lastPointerRef.current = { x: sx, y: sy };

    if (Math.hypot(sx - pointerDownPosRef.current.x, sy - pointerDownPosRef.current.y) > 4) {
      didMoveRef.current = true;
    }

    if (dragNodeRef.current) {
      dragNodeRef.current.x = wx;
      dragNodeRef.current.y = wy;
      return;
    }
    if (isPanningRef.current) {
      camRef.current = { ...camRef.current, x: camRef.current.x + dx, y: camRef.current.y + dy };
      return;
    }

    const pillHit = hitTestZonePill(wx, wy);
    hoveredPillZoneIdRef.current = pillHit?.id || null;
    if (pillHit) {
      rawHoverIdRef.current = null;
      clearHover();
      setPointerInteractive(true);
      return;
    }

    const hit = hitTestNode(wx, wy);
    setPointerInteractive(Boolean(hit));
    const nextId = hit?.id || null;
    if (nextId !== rawHoverIdRef.current) {
      rawHoverIdRef.current = nextId;
      clearHover();
      if (hit) {
        const snapHit = hit;
        const snapSx = sx;
        const snapSy = sy;
        hoverTimerRef.current = window.setTimeout(() => {
          if (rawHoverIdRef.current === snapHit.id) {
            debouncedHoverIdRef.current = snapHit.id;
            setHoveredState({ node: snapHit, sx: snapSx, sy: snapSy });
          }
        }, Math.max(0, renderPropsRef.current.hoverDelayMs));
      }
    } else if (hit) {
      setHoveredState((prev) => (prev ? { node: hit, sx, sy } : null));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { wx, wy } = getWorldPos(e.clientX, e.clientY);
    dragNodeRef.current = null;
    isPanningRef.current = false;

    if (!didMoveRef.current) {
      const pillHit = hitTestZonePill(wx, wy);
      if (pillHit) {
        setCollapsedZoneIds((prev) =>
          prev.includes(pillHit.domainId)
            ? prev.filter((id) => id !== pillHit.domainId)
            : [...prev, pillHit.domainId]
        );
        return;
      }
      const hit = hitTestNode(wx, wy);
      if (hit) {
        if (hit.kind === 'collapsed_domain' && hit.domainId) {
          setCollapsedZoneIds((prev) => prev.filter((id) => id !== hit.domainId));
        } else if (hit.fileId) {
          onSelectFile(hit.fileId);
        }
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { wx, wy } = getWorldPos(e.clientX, e.clientY);
    const hit = hitTestNode(wx, wy);
    if (!hit) return;
    if (hit.kind === 'collapsed_domain' && hit.domainId) {
      setCollapsedZoneIds((prev) => prev.filter((id) => id !== hit.domainId));
      return;
    }
    if (hit.fileId) onDrillDownFile(hit.fileId);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { sx, sy, wx, wy } = getWorldPos(e.clientX, e.clientY);
    const hit = hitTestNode(wx, wy);
    if (!hit || hit.kind === 'collapsed_domain') {
      setContextMenu(null);
      return;
    }
    clearHover();
    setContextMenu({ node: hit, sx, sy });
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { sx, sy } = getWorldPos(e.clientX, e.clientY);
    const cam = camRef.current;
    const nextK = Math.min(3.0, Math.max(0.24, cam.k * (e.deltaY < 0 ? 1.12 : 0.89)));
    const ratio = nextK / cam.k;
    camRef.current = { x: sx - (sx - cam.x) * ratio, y: sy - (sy - cam.y) * ratio, k: nextK };
  };

  const rect = containerRef.current?.getBoundingClientRect();
  const canvasW = rect?.width || 900;
  const canvasH = rect?.height || 640;

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#07080a] select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        onWheel={handleWheel}
        onPointerLeave={() => {
          rawHoverIdRef.current = null;
          hoveredPillZoneIdRef.current = null;
          setPointerInteractive(false);
          clearHover();
        }}
        className={`block h-full w-full ${
          pointerInteractive ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {/* Top-Left Floating Flow Pills */}
      <div className="absolute left-4 top-3.5 z-20 flex max-w-[calc(100%-220px)] flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onSelectFlowId(ALL_FLOWS_ID)}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium backdrop-blur transition cursor-pointer ${
            effectiveFlowId === ALL_FLOWS_ID
              ? 'border-[#3b82f6] bg-[#162135]/95 text-white'
              : 'border-[#23262f] bg-[#111216]/90 text-[#9ba1ad] hover:border-[#353b4a] hover:text-white'
          }`}
        >
          全项目运行流
        </button>

        {graph.logicFlows.map((flow) => {
          const isSelected = effectiveFlowId === flow.id;
          return (
            <button
              key={flow.id}
              type="button"
              onClick={() => onSelectFlowId(flow.id)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium backdrop-blur transition cursor-pointer ${
                isSelected
                  ? 'border-[#3b82f6] bg-[#162135]/95 text-white'
                  : 'border-[#23262f] bg-[#111216]/90 text-[#9ba1ad] hover:border-[#353b4a] hover:text-white'
              }`}
            >
              <Play
                className={`h-3 w-3 shrink-0 ${
                  isSelected ? 'fill-[#60a5fa] text-[#60a5fa]' : 'text-[#6c7382]'
                }`}
              />
              <span className="max-w-[180px] truncate">{flow.name}</span>
              <span className="font-mono text-[10px] text-[#737a89]">{flow.steps.length}步</span>
            </button>
          );
        })}
      </div>

      {/* Top-Right Compact Re-extract Action */}
      <button
        type="button"
        disabled={enriching}
        onClick={() => onAgentBuild(graph.graphEngine === 'hybrid' ? 'auto' : 'full')}
        className="absolute right-4 top-3.5 z-20 inline-flex h-7 items-center gap-1.5 rounded-md border border-[#263248] bg-[#141c2b]/95 px-2.5 text-[11.5px] font-medium text-[#93c5fd] backdrop-blur hover:border-[#3b82f6] hover:text-white disabled:opacity-50 cursor-pointer"
      >
        {enriching ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
        AI 重新提炼主线
      </button>

      {/* Bottom-left subtle hint */}
      <div className="pointer-events-none absolute bottom-3 left-4 z-10 text-[11px] text-[#5c6270]">
        从左到右按运行顺序展开 · 白点指示执行流向 · 悬停 0.3s 看详情与连线 · 双击查看内部或编辑 · 右键更多操作
      </div>

      {/* Bottom-right zoom controls */}
      <div className="absolute bottom-3.5 right-4 z-20 flex items-center overflow-hidden rounded-md border border-[#23262f] bg-[#111216]/90">
        <button
          type="button"
          onClick={() => zoomBy(1.22)}
          className="p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
          title="放大"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => zoomBy(0.82)}
          className="border-x border-[#23262f] p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
          title="缩小"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={fitView}
          className="p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
          title="重置视野"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 0.3s Hover Detail Card */}
      {hoveredState && (
        <div
          style={{
            left:
              hoveredState.sx + 18 + 320 > canvasW - 12
                ? Math.max(12, hoveredState.sx - 338)
                : hoveredState.sx + 18,
            top:
              hoveredState.sy + 16 + 210 > canvasH - 12
                ? Math.max(12, canvasH - 222)
                : Math.max(12, hoveredState.sy + 16),
            width: 320,
          }}
          className="vc-hover-card pointer-events-none absolute z-30 rounded-lg border border-[#2a2f3d] bg-[#111216]/96 p-3 text-xs shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: hoveredState.node.color }}
                />
                <span className="truncate font-semibold text-[#f1f3f7]">
                  {hoveredState.node.stepIndex ? `第 ${hoveredState.node.stepIndex} 步 · ` : ''}
                  {hoveredState.node.fullName}
                </span>
              </div>
              <div className="mt-0.5 truncate font-mono text-[10.5px] text-[#7d8390]">
                {hoveredState.node.fileId || hoveredState.node.domainName}
              </div>
            </div>
            {hoveredState.node.domainName && (
              <span className="shrink-0 rounded bg-[#1d212b] px-1.5 py-0.5 text-[10px] text-[#b8c0ce]">
                {hoveredState.node.domainName}
              </span>
            )}
          </div>
          {hoveredState.node.action && (
            <p className="mt-2 text-[11.5px] leading-relaxed text-[#b8d7fc]">
              {hoveredState.node.action}
            </p>
          )}
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#cfd4dc]">
            {hoveredState.node.file?.aiSummary ||
              hoveredState.node.file?.summary ||
              hoveredState.node.domain?.summary ||
              ''}
          </p>
          {hoveredState.node.file && (
            <div className="mt-2 flex gap-3 border-t border-[#1e222b] pt-1.5 font-mono text-[10.5px] text-[#8b909a]">
              <span>{hoveredState.node.file.metrics.loc} 行</span>
              <span>风险: {hoveredState.node.file.metrics.shishanScore}</span>
              <span>入/出: {hoveredState.node.file.metrics.fanIn}/{hoveredState.node.file.metrics.fanOut}</span>
            </div>
          )}
        </div>
      )}

      {/* Right-click Context Menu */}
      {contextMenu && (
        <div
          style={{
            left:
              contextMenu.sx + 220 > canvasW - 8
                ? Math.max(8, contextMenu.sx - 220)
                : contextMenu.sx + 4,
            top:
              contextMenu.sy + 215 > canvasH - 8
                ? Math.max(8, canvasH - 223)
                : contextMenu.sy + 4,
            width: 220,
          }}
          onContextMenu={(e) => e.preventDefault()}
          className="absolute z-40 overflow-hidden rounded-lg border border-[#2a2f3d] bg-[#14161d]/98 py-1 text-xs shadow-2xl backdrop-blur-md"
        >
          <div className="truncate border-b border-[#20232c] px-3 py-1.5 font-mono text-[10.5px] text-[#7d8390]">
            {contextMenu.node.fullName}
          </div>
          <button
            type="button"
            onClick={() => {
              const fid = contextMenu.node.fileId;
              setContextMenu(null);
              onLocateInStarMap(fid);
            }}
            className="flex w-full px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            在关系星图中定位
          </button>
          <button
            type="button"
            onClick={() => {
              const fid = contextMenu.node.fileId;
              setContextMenu(null);
              onDrillDownFile(fid);
            }}
            className="flex w-full px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            {contextMenu.node.file && contextMenu.node.file.symbols.length > 0
              ? '查看内部结构'
              : '直接打开源码'}
          </button>
          <button
            type="button"
            onClick={() => {
              const n = contextMenu.node;
              setContextMenu(null);
              onQuickEditFile(n.fileId, 1, n.fullName);
            }}
            className="flex w-full px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            直接编辑源码
          </button>
          <button
            type="button"
            onClick={() => {
              const fid = contextMenu.node.fileId;
              setContextMenu(null);
              onOpenExternalEditor(fid, 1);
            }}
            className="flex w-full px-3 py-1.5 text-left text-[#cfd4dc] hover:bg-[#222633] cursor-pointer"
          >
            外部编辑器打开
          </button>
          <button
            type="button"
            onClick={() => {
              const fid = contextMenu.node.fileId;
              setContextMenu(null);
              onShowInFolder(fid);
            }}
            className="flex w-full px-3 py-1.5 text-left text-[#cfd4dc] hover:bg-[#222633] cursor-pointer"
          >
            定位文件位置
          </button>
          <button
            type="button"
            onClick={() => {
              const n = contextMenu.node;
              setContextMenu(null);
              const stepText = n.stepIndex ? `在「${activeFlow?.name || '主线'}」第 ${n.stepIndex} 步中，` : '';
              onAskAboutStep(`${stepText}${n.fileId} 具体怎么运行、有哪些关键逻辑？`);
            }}
            className="flex w-full border-t border-[#20232c] px-3 py-1.5 text-left text-[#93c5fd] hover:bg-[#222633] cursor-pointer"
          >
            问 Agent 这步怎么运行
          </button>
        </div>
      )}
    </div>
  );
}
