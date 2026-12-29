import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
} from 'd3-force';
import type {
  DiffHistoryEntry,
  FileNode,
  LogicFlow,
  ProjectGraph,
} from '../../shared/types';
import {
  buildStarMapGraphData,
  type ContextMenuTarget,
  type SimLink,
  type SimNode,
  type StarColorMode,
  type StarViewLevel,
} from '../utils/starMapData';
import {
  computeExpandedCircleMetrics,
  renderStarMapFrame,
  type ExpandedCircleHitbox,
} from '../utils/starMapRenderer';
import { StarMapContextMenu } from './StarMapContextMenu';
import { StarMapHoverCard } from './StarMapHoverCard';

export type { StarColorMode, StarViewLevel };

export interface StarMapHandle {
  fitView: () => void;
  fitNodes: (nodeIds: string[]) => void;
  focusNode: (nodeId: string) => void;
  zoomBy: (factor: number) => void;
  resetLayout: () => void;
}

interface StarMapCanvasProps {
  graph: ProjectGraph;
  viewLevel: StarViewLevel;
  drillFile: FileNode | null;
  expandedDomainIds: string[];
  expandedSymbolGroupIds: string[];
  loadingFileDetail?: boolean;
  colorMode: StarColorMode;
  showLabels: boolean;
  showModuleEdgeLabels: boolean;
  showHulls: boolean;
  diffOnly: boolean;
  hideHubEdges: boolean;
  chargeStrength: number;
  linkDistance: number;
  hoverDelayMs: number;
  searchQuery: string;
  selectedClusterId: string | null;
  activeFlow: LogicFlow | null;
  replayEntry?: DiffHistoryEntry | null;
  qaHighlightIds: string[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null, nodeKind?: SimNode['kind']) => void;
  onToggleDomainExpand: (domainId: string) => void;
  onToggleSymbolGroupExpand: (groupId: string) => void;
  onDrillDownFile: (fileId: string) => void;
  onInterpretDomain: (domainId: string) => void;
  onInterpretFile: (fileId: string) => void;
  onQuickEditFile: (filePath: string, line: number, label?: string) => void;
  onOpenExternalEditor: (filePath: string, line: number) => void;
  onShowInFolder: (filePath: string) => void;
  onAskAboutNode: (question: string) => void;
  onOpenInLogicGraph?: (filePath: string, symbolName?: string) => void;
}

interface ModuleSpacingMetrics {
  moduleEdgeCount: number;
  edgeExcess: number;
  moduleDegree: Map<string, number>;
  densityDistBoost: number;
  domainCharge: number;
  subCircleCharge: number;
  domainCollidePad: number;
  outerSepExtra: number;
  bubbleDistanceMax: number;
  ringBoost: number;
}

function computeModuleSpacingMetrics(links: SimLink[]): ModuleSpacingMetrics {
  const moduleLinks = links.filter(
    (l) => l.kind === 'domain' || l.isModuleToModule || Boolean(l.crossBoundaryFromGroup)
  );
  const moduleEdgeCount = moduleLinks.length;
  const totalModuleWeight = moduleLinks.reduce((s, l) => s + Math.max(1, l.weight || 1), 0);
  const edgeExcess = Math.max(0, moduleEdgeCount - 6);
  const weightExcess = Math.max(0, totalModuleWeight - 12);
  const moduleDegree = new Map<string, number>();

  for (const l of moduleLinks) {
    const sid = typeof l.source === 'string' ? l.source : l.source.id;
    const tid = typeof l.target === 'string' ? l.target : l.target.id;
    moduleDegree.set(sid, (moduleDegree.get(sid) || 0) + 1);
    moduleDegree.set(tid, (moduleDegree.get(tid) || 0) + 1);
  }

  return {
    moduleEdgeCount,
    edgeExcess,
    moduleDegree,
    densityDistBoost: Math.min(200, edgeExcess * 14 + weightExcess * 3),
    domainCharge: -900 - Math.min(1100, edgeExcess * 90 + weightExcess * 18),
    subCircleCharge: -460 - Math.min(340, edgeExcess * 24),
    domainCollidePad: 26 + Math.min(48, edgeExcess * 4),
    outerSepExtra: Math.min(84, edgeExcess * 6),
    bubbleDistanceMax: Math.max(920, 920 + edgeExcess * 45),
    ringBoost: Math.min(220, edgeExcess * 16),
  };
}

function computeLinkDistance(
  l: SimLink,
  linkDistance: number,
  spacing: ModuleSpacingMetrics
): number {
  const s = l.source as SimNode;
  const t = l.target as SimNode;
  if (s.kind === 'domain' || t.kind === 'domain' || s.kind === 'symgroup' || t.kind === 'symgroup') {
    const pairDeg = (spacing.moduleDegree.get(s.id) || 0) + (spacing.moduleDegree.get(t.id) || 0);
    const pairBoost = Math.min(90, Math.max(0, pairDeg - 4) * 14);
    const weightBoost = Math.min(60, Math.max(0, (l.weight || 1) - 1) * 14);
    const userScale = Math.max(0.75, Math.min(1.5, linkDistance / 105));
    return (195 + spacing.densityDistBoost + pairBoost + weightBoost) * userScale;
  }
  if (s.expandedSubGroupId && s.expandedSubGroupId === t.expandedSubGroupId) {
    return Math.min(68, linkDistance * 0.65);
  }
  if (s.expandedGroupId && s.expandedGroupId === t.expandedGroupId) {
    return Math.min(76, linkDistance * 0.72);
  }
  if ((s.expandedGroupId || t.expandedGroupId) && s.expandedGroupId !== t.expandedGroupId) {
    return linkDistance * 1.55 + Math.min(150, spacing.edgeExcess * 11);
  }
  return s.clusterId === t.clusterId ? linkDistance * 0.88 : linkDistance * 1.55;
}

function computeChargeStrength(
  d: SimNode,
  chargeStrength: number,
  spacing: ModuleSpacingMetrics
): number {
  if (d.kind === 'domain' || d.kind === 'symgroup') {
    return d.isSubCircle ? spacing.subCircleCharge : spacing.domainCharge;
  }
  return d.expandedGroupId ? Math.max(-175, chargeStrength * 0.36) : chargeStrength;
}

/**
 * Custom d3-force keeping expanded module elements softly gathered in concentric
 * radial rings inside their dashed enclosing circles (both inner sub-circles AND
 * outer domains) while pushing outside elements cleanly beyond the circle rim!
 */
function createGroupEnclosingForce(nodes: SimNode[], outerSepExtra = 0) {
  return (alpha: number) => {
    const circles = computeExpandedCircleMetrics(nodes);
    if (circles.length === 0) return;

    const innerCircles = circles.filter((c) => c.isSubCircle);
    const outerCircles = circles.filter((c) => !c.isSubCircle);

    // 1. Apply tight proportional concentric layout + firm boundary containment spring
    const applyCircleLayout = (c: (typeof circles)[number], pullStrength: number) => {
      const directMembers = c.members.filter((m) => c.isSubCircle || !m.expandedSubGroupId);
      const count = Math.max(1, directMembers.length);
      const maxTargetR = c.isSubCircle
        ? Math.min(132, 34 + Math.sqrt(count) * 23)
        : Math.min(158, 40 + Math.sqrt(count) * 25);
      const targetRingBase = maxTargetR * 0.48;
      const targetRingOuter = maxTargetR * 0.84;

      for (const m of directMembers) {
        if (m.fx != null || m.fy != null) continue;
        const dx = (m.x ?? 0) - c.cx;
        const dy = (m.y ?? 0) - c.cy;
        const dist = Math.hypot(dx, dy) || 0.01;

        if (dist > maxTargetR) {
          const pull = (maxTargetR - dist) * 0.28 * alpha;
          m.vx = (m.vx || 0) + (dx / dist) * pull;
          m.vy = (m.vy || 0) + (dy / dist) * pull;
        } else if (typeof m.internalRank === 'number') {
          const desiredR =
            m.internalRank === 0
              ? 0
              : m.internalRank === 1
                ? targetRingBase
                : targetRingOuter;
          const radialDiff = desiredR - dist;
          const kRadial = (m.internalRank === 0 ? 0.14 : 0.075) * alpha;
          m.vx = (m.vx || 0) + (dx / dist) * radialDiff * kRadial;
          m.vy = (m.vy || 0) + (dy / dist) * radialDiff * kRadial;
        } else {
          m.vx = (m.vx || 0) - dx * pullStrength * alpha;
          m.vy = (m.vy || 0) - dy * pullStrength * alpha;
        }
      }

      // Gently tether nested inner sub-circles inside their parent outer circle
      if (!c.isSubCircle) {
        const childSubs = innerCircles.filter((ic) => ic.parentGroupId === c.groupId);
        const outerSubLimit = maxTargetR * 1.15;
        for (const ic of childSubs) {
          const dx = ic.cx - c.cx;
          const dy = ic.cy - c.cy;
          const dist = Math.hypot(dx, dy) || 0.01;
          if (dist > outerSubLimit) {
            const pull = (outerSubLimit - dist) * 0.045 * alpha;
            for (const m of ic.members) {
              if (m.fx == null) m.vx = (m.vx || 0) + (dx / dist) * pull;
              if (m.fy == null) m.vy = (m.vy || 0) + (dy / dist) * pull;
            }
          }
        }
      }
    };

    for (const ic of innerCircles) applyCircleLayout(ic, 0.055);
    for (const oc of outerCircles) applyCircleLayout(oc, 0.055);

    // 2. Keep sibling inner sub-circles separated inside the same outer domain
    for (let i = 0; i < innerCircles.length; i++) {
      for (let j = i + 1; j < innerCircles.length; j++) {
        const a = innerCircles[i];
        const b = innerCircles[j];
        if (a.parentGroupId !== b.parentGroupId) continue;
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = a.radius + b.radius + 24;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.24 * alpha;
          const nx = dx / dist;
          const ny = dy / dist;
          for (const m of a.members) {
            if (m.fx == null) m.vx = (m.vx || 0) - nx * push;
            if (m.fy == null) m.vy = (m.vy || 0) - ny * push;
          }
          for (const m of b.members) {
            if (m.fx == null) m.vx = (m.vx || 0) + nx * push;
            if (m.fy == null) m.vy = (m.vy || 0) + ny * push;
          }
        }
      }
    }

    // 2b. Strictly keep non-member nodes outside expanded inner sub-circles
    for (const ic of innerCircles) {
      for (const other of nodes) {
        if (other.expandedSubGroupId === ic.groupId) continue;
        const ox = other.x ?? 0;
        const oy = other.y ?? 0;
        const dx = ox - ic.cx;
        const dy = oy - ic.cy;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = ic.radius + other.radius + 24;
        if (dist < minDist) {
          const overlap = minDist - dist;
          const nx = dx / dist;
          const ny = dy / dist;
          if (other.fx == null && other.fy == null) {
            other.vx = (other.vx || 0) + nx * overlap * 0.36 * alpha;
            other.vy = (other.vy || 0) + ny * overlap * 0.36 * alpha;
          }
          const groupNudge = (overlap * 0.07 * alpha) / Math.sqrt(ic.members.length);
          for (const m of ic.members) {
            if (m.fx != null || m.fy != null) continue;
            m.vx = (m.vx || 0) - nx * groupNudge;
            m.vy = (m.vy || 0) - ny * groupNudge;
          }
        }
      }
    }

    // 3. Push every outside node cleanly outside each expanded outer dashed circle
    for (const c of outerCircles) {
      for (const other of nodes) {
        if (other.expandedGroupId === c.groupId) continue;
        const ox = other.x ?? 0;
        const oy = other.y ?? 0;
        const dx = ox - c.cx;
        const dy = oy - c.cy;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = c.radius + other.radius + 32 + Math.round(outerSepExtra * 0.65);
        if (dist < minDist) {
          const overlap = minDist - dist;
          const nx = dx / dist;
          const ny = dy / dist;
          if (other.fx == null && other.fy == null) {
            other.vx = (other.vx || 0) + nx * overlap * 0.38 * alpha;
            other.vy = (other.vy || 0) + ny * overlap * 0.38 * alpha;
          }
          const groupNudge = (overlap * 0.06 * alpha) / Math.sqrt(c.members.length);
          for (const m of c.members) {
            if (m.fx != null || m.fy != null) continue;
            m.vx = (m.vx || 0) - nx * groupNudge;
            m.vy = (m.vy || 0) - ny * groupNudge;
          }
        }
      }
    }

    // 4. Keep multiple expanded outer dashed circles cleanly separated from each other
    for (let i = 0; i < outerCircles.length; i++) {
      for (let j = i + 1; j < outerCircles.length; j++) {
        const a = outerCircles[i];
        const b = outerCircles[j];
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = a.radius + b.radius + 44 + outerSepExtra;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.22 * alpha;
          const nx = dx / dist;
          const ny = dy / dist;
          for (const m of a.members) {
            if (m.fx == null) m.vx = (m.vx || 0) - nx * push;
            if (m.fy == null) m.vy = (m.vy || 0) - ny * push;
          }
          for (const m of b.members) {
            if (m.fx == null) m.vx = (m.vx || 0) + nx * push;
            if (m.fy == null) m.vy = (m.vy || 0) + ny * push;
          }
        }
      }
    }
  };
}

export const StarMapCanvas = forwardRef<StarMapHandle, StarMapCanvasProps>(function StarMapCanvas(
  props,
  ref
) {
  const {
    graph,
    viewLevel,
    drillFile,
    expandedDomainIds,
    expandedSymbolGroupIds,
    loadingFileDetail,
    colorMode,
    showLabels,
    showModuleEdgeLabels,
    showHulls,
    diffOnly,
    hideHubEdges,
    chargeStrength,
    linkDistance,
    hoverDelayMs,
    searchQuery,
    selectedClusterId,
    activeFlow,
    replayEntry,
    qaHighlightIds,
    selectedNodeId,
    onSelectNode,
    onToggleDomainExpand,
    onToggleSymbolGroupExpand,
    onDrillDownFile,
    onInterpretDomain,
    onInterpretFile,
    onQuickEditFile,
    onOpenExternalEditor,
    onShowInFolder,
    onAskAboutNode,
    onOpenInLogicGraph,
  } = props;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const camRef = useRef({ x: 0, y: 0, k: 1 });
  const posCacheRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const pinnedPosRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const clusterAnchorRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const spacingRef = useRef<ModuleSpacingMetrics>(computeModuleSpacingMetrics([]));
  const lastViewKeyRef = useRef<string>('');
  const hasFittedOnceRef = useRef(false);
  const circleBloomMapRef = useRef<Map<string, number>>(new Map());
  const expandedHitboxesRef = useRef<ExpandedCircleHitbox[]>([]);

  const hoveredIdRef = useRef<string | null>(null);
  const debouncedHoveredIdRef = useRef<string | null>(null);
  const focusAnimRef = useRef({ activeId: null as string | null, strength: 0, lastTs: 0 });
  const hoveredPillGroupIdRef = useRef<string | null>(null);
  const [pointerHoveringInteractive, setPointerHoveringInteractive] = useState(false);

  const hoverTimerRef = useRef<number | null>(null);
  const [hoveredState, setHoveredState] = useState<{ node: SimNode; sx: number; sy: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ sx: number; sy: number; target: ContextMenuTarget } | null>(null);

  const dragNodeRef = useRef<SimNode | null>(null);
  const dragOffsetRef = useRef({ x: 0, y: 0 });
  const dragStartedSimRef = useRef(false);
  const isPanningRef = useRef(false);
  const pointerDownPosRef = useRef({ x: 0, y: 0 });
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const didMoveRef = useRef(false);

  const clusterIds = useMemo(() => graph.clusters.map((c) => c.id), [graph.clusters]);
  const domainIds = useMemo(() => graph.domains.map((d) => d.id), [graph.domains]);

  const clearHoverCard = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    debouncedHoveredIdRef.current = null;
    setHoveredState(null);
  };

  useEffect(() => () => clearHoverCard(), []);

  const { initialNodes, initialLinks } = useMemo(
    () =>
      buildStarMapGraphData({
        graph,
        viewLevel,
        drillFile,
        expandedDomainIds,
        expandedSymbolGroupIds,
        diffOnly,
        hideHubEdges,
        activeFlow,
        replayEntry,
        selectedClusterId,
        clusterIds,
        domainIds,
      }),
    [
      graph,
      viewLevel,
      drillFile,
      expandedDomainIds,
      expandedSymbolGroupIds,
      diffOnly,
      hideHubEdges,
      activeFlow,
      replayEntry,
      selectedClusterId,
      clusterIds,
      domainIds,
    ]
  );

  const fitNodesList = (subset: SimNode[]) => {
    const container = containerRef.current;
    if (!container || subset.length === 0) return;
    const rect = container.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of subset) {
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      const pad = n.expandedGroupId ? n.radius + 32 : n.radius;
      minX = Math.min(minX, x - pad);
      maxX = Math.max(maxX, x + pad);
      minY = Math.min(minY, y - pad);
      maxY = Math.max(maxY, y + pad);
    }

    const padLeft = 90;
    const padRight = 145;
    const padY = 90;
    const gw = Math.max(160, maxX - minX + padLeft + padRight);
    const gh = Math.max(160, maxY - minY + padY * 2);
    const k = Math.min(1.2, Math.max(0.22, Math.min(rect.width / gw, rect.height / gh)));
    const cx = (minX - padLeft + (maxX + padRight)) / 2;
    const cy = (minY + maxY) / 2;
    camRef.current = { x: rect.width / 2 - cx * k, y: rect.height / 2 - cy * k, k };
  };

  const fitToView = () => fitNodesList(nodesRef.current);

  useImperativeHandle(ref, () => ({
    fitView: fitToView,
    fitNodes: (nodeIds: string[]) => {
      const set = new Set(nodeIds);
      const subset = nodesRef.current.filter((n) => set.has(n.id));
      fitNodesList(subset.length > 0 ? subset : nodesRef.current);
    },
    focusNode: (nodeId: string) => {
      const container = containerRef.current;
      const target = nodesRef.current.find((n) => n.id === nodeId);
      if (!container || !target) return;
      const rect = container.getBoundingClientRect();
      const targetK = Math.max(
        camRef.current.k,
        target.kind === 'domain' || target.kind === 'symgroup' ? 1.0 : 1.15
      );
      camRef.current = {
        x: rect.width / 2 - (target.x ?? 0) * targetK,
        y: rect.height / 2 - (target.y ?? 0) * targetK,
        k: targetK,
      };
    },
    zoomBy: (factor: number) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const cam = camRef.current;
      const nextK = Math.min(3.2, Math.max(0.2, cam.k * factor));
      const scale = nextK / cam.k;
      camRef.current = { x: cx - (cx - cam.x) * scale, y: cy - (cy - cam.y) * scale, k: nextK };
    },
    resetLayout: () => {
      pinnedPosRef.current.clear();
      const nodes = nodesRef.current;
      for (const n of nodes) {
        n.fx = null;
        n.fy = null;
        n.vx = 0;
        n.vy = 0;
      }
      const uniqueClusters = Array.from(new Set(nodes.map((n) => n.clusterId)));
      const ringR =
        Math.max(185, uniqueClusters.length * 46) + spacingRef.current.ringBoost;
      const nextAnchor = new Map<string, { x: number; y: number }>();
      uniqueClusters.forEach((cid, i) => {
        const angle = (2 * Math.PI * i) / Math.max(1, uniqueClusters.length) - Math.PI / 2;
        nextAnchor.set(cid, {
          x: uniqueClusters.length === 1 ? 0 : Math.cos(angle) * ringR,
          y: uniqueClusters.length === 1 ? 0 : Math.sin(angle) * ringR,
        });
      });
      clusterAnchorRef.current = nextAnchor;
      simRef.current?.alpha(0.55).restart();
    },
  }));

  // Physics simulation with smooth spatial preservation across inline circle expand/collapse
  useEffect(() => {
    const viewKey = `${graph.repoPath}::${viewLevel === 'drilldown' ? drillFile?.id || '' : 'map'}`;
    const isNewView = viewKey !== lastViewKeyRef.current;

    if (isNewView) {
      pinnedPosRef.current.clear();
      clusterAnchorRef.current.clear();
    }

    // Snapshot previous node & expanded-group centers before rebuilding
    const prevCache = isNewView ? new Map<string, { x: number; y: number }>() : posCacheRef.current;
    if (!isNewView) {
      for (const prevN of nodesRef.current) {
        if (typeof prevN.x === 'number' && typeof prevN.y === 'number') {
          prevCache.set(prevN.id, { x: prevN.x, y: prevN.y });
        }
      }
      for (const c of computeExpandedCircleMetrics(nodesRef.current)) {
        prevCache.set(c.groupId, { x: c.cx, y: c.cy });
        if (pinnedPosRef.current.has(c.groupId)) {
          pinnedPosRef.current.set(c.groupId, { x: c.cx, y: c.cy });
        }
      }
    }
    posCacheRef.current = prevCache;
    lastViewKeyRef.current = viewKey;

    const links: SimLink[] = initialLinks.map((l) => ({ ...l }));
    const spacing = computeModuleSpacingMetrics(links);
    spacingRef.current = spacing;

    const uniqueClusters = Array.from(new Set(initialNodes.map((n) => n.clusterId)));
    const clusterAnchor = new Map<string, { x: number; y: number }>();
    const hasBubbles = initialNodes.some((n) => n.kind === 'domain' || n.kind === 'symgroup');
    const ringR = Math.max(185, uniqueClusters.length * 46) + spacing.ringBoost;

    uniqueClusters.forEach((cid, i) => {
      const remembered = prevCache.get(cid);
      if (remembered) {
        clusterAnchor.set(cid, remembered);
      } else {
        const angle = (2 * Math.PI * i) / Math.max(1, uniqueClusters.length) - Math.PI / 2;
        clusterAnchor.set(cid, {
          x: uniqueClusters.length === 1 ? 0 : Math.cos(angle) * ringR,
          y: uniqueClusters.length === 1 ? 0 : Math.sin(angle) * ringR,
        });
      }
    });
    clusterAnchorRef.current = clusterAnchor;

    const groupSpawnCounter = new Map<string, number>();
    const nodes: SimNode[] = initialNodes.map((n, idx) => {
      const pinned = !isNewView ? pinnedPosRef.current.get(n.id) : undefined;
      if (pinned) {
        return { ...n, x: pinned.x, y: pinned.y, fx: pinned.x, fy: pinned.y };
      }
      const exactPrev = prevCache.get(n.id);
      if (exactPrev) {
        return { ...n, x: exactPrev.x, y: exactPrev.y };
      }
      // Newly bloomed member of an expanded circle -> spawn tightly inside the collapsed bubble center!
      const groupCenter =
        (n.expandedSubGroupId ? prevCache.get(n.expandedSubGroupId) : undefined) ||
        (n.expandedGroupId ? prevCache.get(n.expandedGroupId) : undefined);
      const groupKey = n.expandedSubGroupId || n.expandedGroupId;
      if (groupCenter && groupKey) {
        const gi = groupSpawnCounter.get(groupKey) || 0;
        groupSpawnCounter.set(groupKey, gi + 1);
        const angle = gi * 2.39996;
        const r = 6 + Math.sqrt(gi + 1) * 9;
        return { ...n, x: groupCenter.x + Math.cos(angle) * r, y: groupCenter.y + Math.sin(angle) * r };
      }
      const anchor = clusterAnchor.get(n.clusterId) || { x: 0, y: 0 };
      const jitterAngle = (idx * 2.39996) % (Math.PI * 2);
      const jitterR = n.kind === 'domain' || n.kind === 'symgroup' ? 10 : 22 + (idx % 5) * 16;
      return {
        ...n,
        x: anchor.x + Math.cos(jitterAngle) * jitterR,
        y: anchor.y + Math.sin(jitterAngle) * jitterR,
      };
    });

    nodesRef.current = nodes;
    linksRef.current = links;

    simRef.current?.stop();
    const sim = forceSimulation<SimNode>(nodes)
      .force(
        'link',
        forceLink<SimNode, SimLink>(links)
          .id((d) => d.id)
          .distance((l) => computeLinkDistance(l, linkDistance, spacing))
          .strength((l) => {
            const s = l.source as SimNode;
            const t = l.target as SimNode;
            if (s.expandedSubGroupId && s.expandedSubGroupId === t.expandedSubGroupId) return 0.36;
            if (s.expandedGroupId && s.expandedGroupId === t.expandedGroupId) return 0.28;
            if ((s.expandedGroupId || t.expandedGroupId) && s.expandedGroupId !== t.expandedGroupId) {
              return 0.035;
            }
            return l.kind === 'domain' ? 0.14 : 0.2;
          })
      )
      .force(
        'charge',
        forceManyBody<SimNode>()
          .strength((d) => computeChargeStrength(d, chargeStrength, spacing))
          .distanceMax(hasBubbles ? spacing.bubbleDistanceMax : 680)
      )
      .force(
        'x',
        forceX<SimNode>((d) => clusterAnchorRef.current.get(d.clusterId)?.x ?? 0).strength((d) =>
          d.expandedGroupId ? 0.03 : 0.06
        )
      )
      .force(
        'y',
        forceY<SimNode>((d) => clusterAnchorRef.current.get(d.clusterId)?.y ?? 0).strength((d) =>
          d.expandedGroupId ? 0.03 : 0.06
        )
      )
      .force(
        'collide',
        forceCollide<SimNode>((d) =>
          d.radius +
          (d.kind === 'domain' || d.kind === 'symgroup'
            ? d.isSubCircle
              ? 18
              : spacing.domainCollidePad
            : 20)
        ).iterations(3)
      )
      .force('groupEnclosing', createGroupEnclosingForce(nodes, spacing.outerSepExtra))
      .velocityDecay(isNewView ? 0.42 : 0.5)
      .alphaDecay(isNewView ? 0.045 : 0.035);

    sim.stop();
    const preTicks = isNewView ? 160 : 0;
    for (let i = 0; i < preTicks; i++) sim.tick();
    sim.alpha(isNewView ? 0.04 : 0.62).restart();

    simRef.current = sim;
    let rafFit = 0;
    if (isNewView) {
      hasFittedOnceRef.current = false;
      fitToView();
      hasFittedOnceRef.current = true;
      rafFit = requestAnimationFrame(() => fitToView());
    }
    return () => {
      if (rafFit) cancelAnimationFrame(rafFit);
      sim.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialNodes, initialLinks]);

  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    const spacing = spacingRef.current;
    const charge = sim.force('charge') as ReturnType<typeof forceManyBody<SimNode>> | undefined;
    if (charge) {
      charge.strength((d) => computeChargeStrength(d, chargeStrength, spacing));
    }
    const link = sim.force('link') as ReturnType<typeof forceLink<SimNode, SimLink>> | undefined;
    if (link) {
      link.distance((l) => computeLinkDistance(l, linkDistance, spacing));
    }
    sim.alpha(0.28).restart();
  }, [chargeStrength, linkDistance]);

  const { flowStepMap, flowEdgePairs, qaSet, hasReplaySpotlight } = useMemo(() => {
    const sm = new Map<string, number>();
    const ep = new Set<string>();
    if (activeFlow && viewLevel !== 'drilldown') {
      activeFlow.steps.forEach((st, idx) => {
        sm.set(st.fileId, idx + 1);
        if (idx > 0) ep.add(`${activeFlow.steps[idx - 1].fileId}->${st.fileId}`);
      });
    }
    return {
      flowStepMap: sm,
      flowEdgePairs: ep,
      qaSet: new Set(qaHighlightIds),
      hasReplaySpotlight: Boolean(replayEntry) && viewLevel !== 'drilldown',
    };
  }, [activeFlow, viewLevel, qaHighlightIds, replayEntry]);

  const renderPropsRef = useRef({
    viewLevel,
    colorMode,
    showLabels,
    showModuleEdgeLabels,
    showHulls,
    hideHubEdges,
    searchQuery,
    selectedClusterId,
    selectedNodeId,
    hoverDelayMs,
    flowStepMap,
    flowEdgePairs,
    qaSet,
    hasReplaySpotlight,
  });
  renderPropsRef.current = {
    viewLevel,
    colorMode,
    showLabels,
    showModuleEdgeLabels,
    showHulls,
    hideHubEdges,
    searchQuery,
    selectedClusterId,
    selectedNodeId,
    hoverDelayMs,
    flowStepMap,
    flowEdgePairs,
    qaSet,
    hasReplaySpotlight,
  };

  // HiDPI Canvas animation loop (mounts ONCE so clicking nodes/circles NEVER resets camera!)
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
      if (!hasFittedOnceRef.current && nodesRef.current.length > 0) {
        hasFittedOnceRef.current = true;
        fitToView();
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const tick = (timeMs: number) => {
      const rect = container.getBoundingClientRect();
      const nodes = nodesRef.current;
      const rp = renderPropsRef.current;
      const anim = focusAnimRef.current;
      const dt = anim.lastTs ? Math.min(0.05, Math.max(0.001, (timeMs - anim.lastTs) / 1000)) : 0.016;
      anim.lastTs = timeMs;

      // Advance per-circle bloom animations smoothly at 60fps
      const activeGroupIds = new Set<string>();
      for (const n of nodes) {
        if (n.expandedGroupId) activeGroupIds.add(n.expandedGroupId);
        if (n.expandedSubGroupId) activeGroupIds.add(n.expandedSubGroupId);
      }
      const bloomMap = circleBloomMapRef.current;
      for (const gid of activeGroupIds) {
        const cur = bloomMap.get(gid) ?? 0;
        const next = cur + (1 - cur) * (1 - Math.exp(-dt * 11));
        bloomMap.set(gid, next > 0.995 ? 1 : next);
      }
      for (const gid of Array.from(bloomMap.keys())) {
        if (!activeGroupIds.has(gid)) bloomMap.delete(gid);
      }

      const dHover = debouncedHoveredIdRef.current;
      const targetFocusId =
        dHover && nodes.some((n) => n.id === dHover)
          ? dHover
          : rp.selectedNodeId && nodes.some((n) => n.id === rp.selectedNodeId)
            ? rp.selectedNodeId
            : null;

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

      expandedHitboxesRef.current = renderStarMapFrame({
        ctx,
        width: rect.width,
        height: rect.height,
        timeMs,
        cam: camRef.current,
        nodes,
        links: linksRef.current,
        viewLevel: rp.viewLevel,
        colorMode: rp.colorMode,
        showLabels: rp.showLabels,
        showModuleEdgeLabels: rp.showModuleEdgeLabels,
        showHulls: rp.showHulls,
        hideHubEdges: rp.hideHubEdges,
        searchQuery: rp.searchQuery,
        selectedClusterId: rp.selectedClusterId,
        hoveredId: anim.activeId,
        rawHoveredId: hoveredIdRef.current,
        focusStrength: anim.strength,
        circleBloomProgress: bloomMap,
        hoveredPillGroupId: hoveredPillGroupIdRef.current,
        selectedNodeId: rp.selectedNodeId,
        flowStepMap: rp.flowStepMap,
        flowEdgePairs: rp.flowEdgePairs,
        qaSet: rp.qaSet,
        hasReplaySpotlight: rp.hasReplaySpotlight,
      });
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

  const hitTestExpandedPill = (wx: number, wy: number): ExpandedCircleHitbox | null => {
    const pad = 4 / camRef.current.k;
    for (let i = expandedHitboxesRef.current.length - 1; i >= 0; i--) {
      const hb = expandedHitboxesRef.current[i];
      const r = hb.pillRect;
      if (wx >= r.x - pad && wx <= r.x + r.w + pad && wy >= r.y - pad && wy <= r.y + r.h + pad) {
        return hb;
      }
    }
    return null;
  };

  const hitTestNode = (wx: number, wy: number): SimNode | null => {
    const nodes = nodesRef.current;
    const pad = 4 / camRef.current.k;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (typeof n.x === 'number' && typeof n.y === 'number' && Math.hypot(wx - n.x, wy - n.y) <= n.radius + pad) {
        return n;
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    setContextMenu(null);
    clearHoverCard();
    const { sx, sy, wx, wy } = getWorldPos(e.clientX, e.clientY);
    pointerDownPosRef.current = { x: sx, y: sy };
    lastPointerRef.current = { x: sx, y: sy };
    didMoveRef.current = false;

    // Don't start dragging a node if clicking a dashed-circle collapse pill
    if (hitTestExpandedPill(wx, wy)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    const hit = hitTestNode(wx, wy);
    if (hit) {
      dragNodeRef.current = hit;
      const hx = hit.x ?? wx;
      const hy = hit.y ?? wy;
      dragOffsetRef.current = { x: hx - wx, y: hy - wy };
      dragStartedSimRef.current = false;
      hit.fx = hx;
      hit.fy = hy;
      hit.vx = 0;
      hit.vy = 0;
    } else {
      isPanningRef.current = true;
    }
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
      if (didMoveRef.current) {
        if (!dragStartedSimRef.current) {
          dragStartedSimRef.current = true;
          simRef.current?.alphaTarget(0.08).restart();
        }
        const dragged = dragNodeRef.current;
        const nx = wx + dragOffsetRef.current.x;
        const ny = wy + dragOffsetRef.current.y;
        dragged.fx = nx;
        dragged.fy = ny;
        dragged.x = nx;
        dragged.y = ny;
        dragged.vx = 0;
        dragged.vy = 0;
        posCacheRef.current.set(dragged.id, { x: nx, y: ny });
        if (
          dragged.kind === 'domain' ||
          dragged.kind === 'symgroup' ||
          !dragged.expandedGroupId
        ) {
          clusterAnchorRef.current.set(dragged.clusterId, { x: nx, y: ny });
        }
      }
      return;
    }
    if (isPanningRef.current) {
      camRef.current = { ...camRef.current, x: camRef.current.x + dx, y: camRef.current.y + dy };
      return;
    }

    const pillHit = hitTestExpandedPill(wx, wy);
    hoveredPillGroupIdRef.current = pillHit?.groupId || null;

    if (pillHit) {
      hoveredIdRef.current = null;
      clearHoverCard();
      setPointerHoveringInteractive(true);
      return;
    }

    const hit = hitTestNode(wx, wy);
    setPointerHoveringInteractive(Boolean(hit));
    const nextHoverId = hit?.id || null;
    if (nextHoverId !== hoveredIdRef.current) {
      hoveredIdRef.current = nextHoverId;
      clearHoverCard();
      if (hit) {
        const snapHit = hit;
        const snapSx = sx;
        const snapSy = sy;
        hoverTimerRef.current = window.setTimeout(() => {
          if (hoveredIdRef.current === snapHit.id) {
            debouncedHoveredIdRef.current = snapHit.id;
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
    if (dragNodeRef.current) {
      const dragged = dragNodeRef.current;
      dragNodeRef.current = null;
      if (didMoveRef.current) {
        const px = dragged.fx ?? dragged.x ?? wx;
        const py = dragged.fy ?? dragged.y ?? wy;
        dragged.fx = px;
        dragged.fy = py;
        dragged.vx = 0;
        dragged.vy = 0;
        pinnedPosRef.current.set(dragged.id, { x: px, y: py });
        posCacheRef.current.set(dragged.id, { x: px, y: py });
        if (simRef.current) {
          simRef.current.alphaTarget(0);
          if (simRef.current.alpha() > 0.08) simRef.current.alpha(0.08);
        }
      } else {
        if (!pinnedPosRef.current.has(dragged.id)) {
          dragged.fx = null;
          dragged.fy = null;
        }
        if (dragStartedSimRef.current) {
          simRef.current?.alphaTarget(0);
        }
      }
      dragStartedSimRef.current = false;
    }
    isPanningRef.current = false;

    if (!didMoveRef.current) {
      // 1. Clicking an expanded dashed circle's top header pill collapses it back!
      const pillHit = hitTestExpandedPill(wx, wy);
      if (pillHit) {
        if (viewLevel === 'drilldown') onToggleSymbolGroupExpand(pillHit.groupId);
        else onToggleDomainExpand(pillHit.groupId);
        return;
      }

      // 2. Single-clicking a collapsed module circle expands it in place into a large dashed circle!
      const hit = hitTestNode(wx, wy);
      if (hit) {
        if (hit.kind === 'domain') {
          onToggleDomainExpand(hit.id);
          onSelectNode(hit.id, 'domain');
        } else if (hit.kind === 'symgroup') {
          onToggleSymbolGroupExpand(hit.id);
          onSelectNode(hit.id, 'symgroup');
        } else if (hit.kind === 'external' && hit.externalFile) {
          onDrillDownFile(hit.externalFile);
        } else {
          onSelectNode(hit.id, hit.kind);
        }
      } else {
        onSelectNode(null);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { wx, wy } = getWorldPos(e.clientX, e.clientY);
    if (hitTestExpandedPill(wx, wy)) return;
    const hit = hitTestNode(wx, wy);
    if (!hit) return;
    if (hit.kind === 'file' && hit.diffStatus !== 'deleted') onDrillDownFile(hit.id);
    else if (hit.kind === 'external' && hit.externalFile) onDrillDownFile(hit.externalFile);
    else if (
      (hit.kind === 'class' || hit.kind === 'function' || hit.kind === 'variable') &&
      (hit.rawSymbol?.filePath || drillFile?.id)
    ) {
      onQuickEditFile(
        hit.rawSymbol?.filePath || drillFile!.id,
        hit.rawSymbol?.startLine || 1,
        hit.rawSymbol?.qualifiedName || hit.label
      );
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { sx, sy } = getWorldPos(e.clientX, e.clientY);
    const cam = camRef.current;
    const nextK = Math.min(3.5, Math.max(0.18, cam.k * (e.deltaY < 0 ? 1.12 : 0.89)));
    const ratio = nextK / cam.k;
    camRef.current = { x: sx - (sx - cam.x) * ratio, y: sy - (sy - cam.y) * ratio, k: nextK };
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { sx, sy, wx, wy } = getWorldPos(e.clientX, e.clientY);

    // Right-clicking an expanded dashed circle's top header pill opens its group menu!
    const pillHit = hitTestExpandedPill(wx, wy);
    if (pillHit) {
      clearHoverCard();
      setContextMenu({
        sx,
        sy,
        target:
          viewLevel === 'drilldown'
            ? {
                kind: 'symgroup',
                id: pillHit.groupId,
                label: pillHit.name,
                filePath: drillFile?.id,
                symbolGroupId: pillHit.groupId,
              }
            : {
                kind: 'domain',
                id: pillHit.groupId,
                label: pillHit.name,
                domainId: pillHit.groupId,
              },
      });
      return;
    }

    const hit = hitTestNode(wx, wy);
    if (!hit) {
      setContextMenu(null);
      return;
    }
    clearHoverCard();
    setContextMenu({
      sx,
      sy,
      target: {
        kind: hit.kind,
        id: hit.id,
        label: hit.label,
        filePath:
          hit.kind === 'file'
            ? hit.id
            : hit.kind === 'external'
              ? hit.externalFile
              : hit.rawSymbol?.filePath || drillFile?.id,
        line: hit.rawSymbol?.startLine || 1,
        domainId: hit.kind === 'domain' ? hit.id : undefined,
        symbolGroupId: hit.kind === 'symgroup' ? hit.id : undefined,
        hasInternalStructure:
          hit.kind === 'file' ? Boolean(hit.rawFile && hit.rawFile.symbols.length > 0) : undefined,
      },
    });
  };

  const rect = containerRef.current?.getBoundingClientRect();
  const canvasW = rect?.width || 900;
  const canvasH = rect?.height || 650;

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#07080a] select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onContextMenu={handleContextMenu}
        onPointerLeave={() => {
          hoveredIdRef.current = null;
          hoveredPillGroupIdRef.current = null;
          setPointerHoveringInteractive(false);
          clearHoverCard();
        }}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        className={`block h-full w-full ${
          pointerHoveringInteractive ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {viewLevel === 'drilldown' && drillFile && initialNodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6">
          <div className="pointer-events-auto max-w-md rounded-xl border border-[#262a35] bg-[#111216]/95 p-5 text-center shadow-2xl">
            <div className="font-mono text-sm font-semibold text-[#f1f3f7]">{drillFile.id}</div>
            <p className="mt-2 text-xs leading-relaxed text-[#8b909a]">
              {loadingFileDetail
                ? '正在按你的要求调用 Agent 解读该文件内部结构（也可以先直接编辑源码）...'
                : '该文件不包含可拆解的内部函数/类结构，你可以直接打开编辑器查看或修改源码，也可以按需让 Agent 解读。'}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2.5 text-xs">
              <button
                type="button"
                onClick={() => onQuickEditFile(drillFile.id, 1, drillFile.name)}
                className="rounded-md bg-[#3b82f6] px-3.5 py-1.5 font-medium text-white hover:bg-[#2563eb] cursor-pointer"
              >
                直接打开源码
              </button>
              <button
                type="button"
                disabled={loadingFileDetail}
                onClick={() => onInterpretFile(drillFile.id)}
                className="rounded-md border border-[#2a2f3d] bg-[#181b22] px-3.5 py-1.5 font-medium text-[#e6e8ec] hover:border-[#3b82f6] disabled:opacity-50 cursor-pointer"
              >
                {loadingFileDetail ? 'AI 展开中...' : 'AI 展开内部结构'}
              </button>
            </div>
          </div>
        </div>
      )}

      {contextMenu && (
        <StarMapContextMenu
          sx={contextMenu.sx}
          sy={contextMenu.sy}
          canvasWidth={canvasW}
          canvasHeight={canvasH}
          target={contextMenu.target}
          drillFileName={drillFile?.name}
          onClose={() => setContextMenu(null)}
          onEnterDomain={onToggleDomainExpand}
          onEnterSymbolGroup={onToggleSymbolGroupExpand}
          onDrillDownFile={onDrillDownFile}
          onInterpretDomain={onInterpretDomain}
          onInterpretFile={onInterpretFile}
          onQuickEditFile={onQuickEditFile}
          onOpenExternalEditor={onOpenExternalEditor}
          onShowInFolder={onShowInFolder}
          onAskAboutNode={onAskAboutNode}
          onOpenInLogicGraph={onOpenInLogicGraph}
        />
      )}

      {hoveredState && (
        <StarMapHoverCard
          node={hoveredState.node}
          sx={hoveredState.sx}
          sy={hoveredState.sy}
          canvasWidth={canvasW}
          canvasHeight={canvasH}
          links={linksRef.current}
        />
      )}
    </div>
  );
});
