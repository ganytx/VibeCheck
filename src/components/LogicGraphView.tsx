import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Code2,
  Loader2,
  Maximize2,
  Minus,
  Play,
  Plus,
  Sparkles,
} from 'lucide-react';
import type { FileLogicGraph, ProjectGraph } from '../../shared/types';
import { api } from '../api';
import {
  buildFileLogicLayout,
  buildFunctionCfgLayout,
  buildProjectLogicLayout,
  type LgLayout,
  type LgNode,
  type LgZone,
  type LogicDirection,
  type LogicLevel,
  type ProjectDirection,
} from '../utils/logicGraphLayout';
import { renderLogicGraphFrame } from '../utils/logicGraphRenderer';

interface LogicGraphViewProps {
  repoPath: string;
  graph: ProjectGraph;
  selectedFlowId: string | null;
  onSelectFlowId: (id: string) => void;
  selectedFileId: string | null;
  onSelectFile: (fileId: string | null) => void;
  initialTarget?: { filePath: string; functionName?: string; token: number } | null;
  hoverDelayMs?: number;
  showModuleEdgeLabels?: boolean;
  hideBottomHint?: boolean;
  onLocateInStarMap: (fileId: string) => void;
  onQuickEditFile: (filePath: string, line: number, label?: string) => void;
  onOpenExternalEditor: (filePath: string, line: number) => void;
  onAskAboutLogic: (question: string) => void;
  enriching: boolean;
  onAgentBuild: (mode: 'auto' | 'full') => void;
  onNotify?: (kind: 'info' | 'error' | 'ok', text: string) => void;
}

const ALL_FLOWS_ID = '__all__';

export function LogicGraphView({
  repoPath,
  graph,
  selectedFlowId,
  onSelectFlowId,
  selectedFileId,
  onSelectFile,
  initialTarget,
  hoverDelayMs = 500,
  showModuleEdgeLabels = true,
  hideBottomHint,
  onLocateInStarMap,
  onQuickEditFile,
  onOpenExternalEditor,
  onAskAboutLogic,
  enriching,
  onAgentBuild,
  onNotify,
}: LogicGraphViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef({ x: 0, y: 0, k: 1 });

  const [level, setLevel] = useState<LogicLevel>('project');
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [fileLogic, setFileLogic] = useState<FileLogicGraph | null>(null);
  const [loadingLogic, setLoadingLogic] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [activeFunctionId, setActiveFunctionId] = useState<string | null>(null);
  const [expandedFunctionIds, setExpandedFunctionIds] = useState<string[]>([]);
  const [expandedDomainIds, setExpandedDomainIds] = useState<string[]>([]);
  const [direction, setDirection] = useState<LogicDirection>('LR');
  const [projectDirection, setProjectDirection] = useState<ProjectDirection>('AUTO');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);

  const [hoveredState, setHoveredState] = useState<{ node: LgNode; sx: number; sy: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ node: LgNode; sx: number; sy: number } | null>(null);
  const [pointerInteractive, setPointerInteractive] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const rawHoverIdRef = useRef<string | null>(null);
  const debHoverIdRef = useRef<string | null>(null);
  const hoveredZoneIdRef = useRef<string | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const focusAnimRef = useRef({ activeId: null as string | null, strength: 0, lastTs: 0 });
  const zonesRef = useRef<LgZone[]>([]);
  const zoneBloomMapRef = useRef<Map<string, number>>(new Map());
  const animNodesRef = useRef<Map<string, { x: number; y: number; w: number; h: number }>>(new Map());
  const animZonesRef = useRef<Map<string, { x: number; y: number; w: number; h: number }>>(new Map());
  const expandOriginRef = useRef<{
    key: string;
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const pendingAnchorRef = useRef<{ key: string; oldX: number; oldY: number } | null>(null);
  const hasFittedKeyRef = useRef<string>('');
  const isPanningRef = useRef(false);
  const pointerDownPosRef = useRef({ x: 0, y: 0 });
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const didMoveRef = useRef(false);

  const effectiveFlowId =
    selectedFlowId === ALL_FLOWS_ID
      ? ALL_FLOWS_ID
      : selectedFlowId && graph.logicFlows.some((f) => f.id === selectedFlowId)
        ? selectedFlowId
        : ALL_FLOWS_ID;

  const activeFlow = useMemo(
    () =>
      effectiveFlowId === ALL_FLOWS_ID
        ? null
        : graph.logicFlows.find((f) => f.id === effectiveFlowId) || null,
    [graph.logicFlows, effectiveFlowId]
  );

  const openFileLogic = useCallback(
    async (filePath: string, preferFunctionName?: string) => {
      if (!repoPath) return;
      setLoadingLogic(true);
      setHoveredState(null);
      setContextMenu(null);
      try {
        const res = await api.getFileLogic(repoPath, filePath);
        setFileLogic(res.fileLogic);
        setActiveFilePath(filePath);
        setExpandedFunctionIds([]);
        if (preferFunctionName) {
          const match = res.fileLogic.functions.find(
            (f) => f.name === preferFunctionName || f.qualifiedName === preferFunctionName
          );
          if (match) {
            setActiveFunctionId(match.id);
            setLevel('function');
            return;
          }
        }
        // Auto-expand inline when file has <= 3 functions; auto-focus when file has 1 function
        if (res.fileLogic.functions.length === 1) {
          setActiveFunctionId(res.fileLogic.functions[0].id);
          setLevel('function');
        } else {
          setActiveFunctionId(null);
          setLevel('file');
        }
        if (res.fileLogic.functions.length === 0) {
          onNotify?.('info', `${filePath} 中没有可拆解的函数控制流，可双击打开源码`);
        }
      } catch (err) {
        onNotify?.('error', (err as Error).message);
      } finally {
        setLoadingLogic(false);
      }
    },
    [repoPath, onNotify]
  );

  // Jump straight to target file/function when routed from StarMap context menu / inspector
  const lastTargetTokenRef = useRef<number>(0);
  useEffect(() => {
    if (!initialTarget || initialTarget.token === lastTargetTokenRef.current) return;
    lastTargetTokenRef.current = initialTarget.token;
    void openFileLogic(initialTarget.filePath, initialTarget.functionName);
  }, [initialTarget, openFileLogic]);

  // Reset cleanly when switching repositories
  const lastRepoRef = useRef(repoPath);
  useEffect(() => {
    if (lastRepoRef.current !== repoPath) {
      lastRepoRef.current = repoPath;
      setLevel('project');
      setActiveFilePath(null);
      setFileLogic(null);
      setActiveFunctionId(null);
      setExpandedFunctionIds([]);
      setExpandedDomainIds([]);
      hasFittedKeyRef.current = '';
    }
  }, [repoPath]);

  const activeFn = useMemo(
    () =>
      fileLogic && activeFunctionId
        ? fileLogic.functions.find((f) => f.id === activeFunctionId) || null
        : null,
    [fileLogic, activeFunctionId]
  );

  const layout: LgLayout = useMemo(() => {
    if (level === 'function' && activeFn && fileLogic) {
      const localNames = new Set(fileLogic.functions.map((f) => f.name));
      return buildFunctionCfgLayout(activeFn, direction, localNames, '#60a5fa');
    }
    if (level === 'file' && fileLogic) {
      return buildFileLogicLayout(fileLogic, new Set(expandedFunctionIds), '#60a5fa');
    }
    return buildProjectLogicLayout(graph, activeFlow, new Set(expandedDomainIds), projectDirection);
  }, [level, activeFn, fileLogic, direction, expandedFunctionIds, graph, activeFlow, expandedDomainIds, projectDirection]);

  const fitView = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    if (layout.nodes.length === 0 && layout.zones.length === 0) return;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of layout.nodes) {
      minX = Math.min(minX, n.x - n.w / 2);
      maxX = Math.max(maxX, n.x + n.w / 2);
      minY = Math.min(minY, n.y - n.h / 2);
      maxY = Math.max(maxY, n.y + n.h / 2);
    }
    for (const z of layout.zones) {
      minX = Math.min(minX, z.x);
      maxX = Math.max(maxX, z.x + z.w);
      minY = Math.min(minY, z.y - 16);
      maxY = Math.max(maxY, z.y + z.h);
    }

    const padX = 72;
    const padTop = 86;
    const padBottom = 64;
    const gw = Math.max(200, maxX - minX + padX * 2);
    const gh = Math.max(160, maxY - minY + padTop + padBottom);
    const k = Math.min(1.22, Math.max(0.24, Math.min(rect.width / gw, rect.height / gh)));
    const cx = (minX + maxX) / 2;
    const cy = (minY - padTop / 2 + maxY + padBottom / 2) / 2;
    camRef.current = { x: rect.width / 2 - cx * k, y: rect.height / 2 - cy * k, k };
  }, [layout]);

  const zoomBy = (factor: number) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const cam = camRef.current;
    const nextK = Math.min(3.0, Math.max(0.2, cam.k * factor));
    const ratio = nextK / cam.k;
    camRef.current = { x: cx - (cx - cam.x) * ratio, y: cy - (cy - cam.y) * ratio, k: nextK };
  };

  const renderPropsRef = useRef({
    layout,
    selectedNodeId: selectedNodeId || selectedFileId,
    hoverDelayMs,
    showModuleEdgeLabels,
  });
  renderPropsRef.current = {
    layout,
    selectedNodeId: selectedNodeId || (level === 'project' ? selectedFileId : null),
    hoverDelayMs,
    showModuleEdgeLabels,
  };

  // Synchronous anchor-pinned zero-flash shift BEFORE paint when expanding/collapsing
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    const zMatch = layout.zones.find(
      (z) =>
        z.id === `dzone::${anchor.key}` ||
        z.id === `subzone::${anchor.key}` ||
        z.id === `fnzone::${anchor.key}`
    );
    const nMatch = layout.nodes.find(
      (n) =>
        n.id === `modcard::${anchor.key}` ||
        n.id === anchor.key ||
        n.domainId === anchor.key ||
        n.subDomainId === anchor.key ||
        n.functionId === anchor.key
    );
    const newX = zMatch ? zMatch.x + zMatch.w / 2 : nMatch?.x;
    const newY = zMatch ? zMatch.y + zMatch.h / 2 : nMatch?.y;
    if (typeof newX === 'number' && typeof newY === 'number') {
      const cam = camRef.current;
      camRef.current = {
        ...cam,
        x: cam.x + (anchor.oldX - newX) * cam.k,
        y: cam.y + (anchor.oldY - newY) * cam.k,
      };
    }
  }, [layout]);

  // Fit ONLY when changing view level / repo / scenario / file / function / orientation (NEVER on expand/collapse!)
  const fitKey = `${repoPath}::${level}::${effectiveFlowId}::${activeFilePath || ''}::${activeFunctionId || ''}::${level === 'project' ? projectDirection : direction}`;
  useEffect(() => {
    if (hasFittedKeyRef.current !== fitKey && layout.nodes.length > 0) {
      hasFittedKeyRef.current = fitKey;
      animNodesRef.current.clear();
      animZonesRef.current.clear();
      expandOriginRef.current = null;
      fitView();
      const raf = requestAnimationFrame(() => fitView());
      return () => cancelAnimationFrame(raf);
    }
  }, [fitKey, layout.nodes.length, fitView]);

  // Mount HiDPI animation loop ONCE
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
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const tick = (timeMs: number) => {
      const rect = container.getBoundingClientRect();
      const rp = renderPropsRef.current;
      const anim = focusAnimRef.current;
      const dt = anim.lastTs ? Math.min(0.05, Math.max(0.001, (timeMs - anim.lastTs) / 1000)) : 0.016;
      anim.lastTs = timeMs;

      const targetId =
        debHoverIdRef.current && rp.layout.nodes.some((n) => n.id === debHoverIdRef.current)
          ? debHoverIdRef.current
          : rp.selectedNodeId && rp.layout.nodes.some((n) => n.id === rp.selectedNodeId)
            ? rp.selectedNodeId
            : null;
      if (targetId) {
        anim.activeId = targetId;
        anim.strength += (1 - anim.strength) * (1 - Math.exp(-dt * 12));
      } else {
        anim.strength += (0 - anim.strength) * (1 - Math.exp(-dt * 10));
        if (anim.strength < 0.015) {
          anim.strength = 0;
          anim.activeId = null;
        }
      }

      // Advance smooth 60fps bloom fade-in + spring position/size interpolation for silky expand/collapse
      const activeZoneIds = new Set(rp.layout.zones.map((z) => z.id));
      const bloomMap = zoneBloomMapRef.current;
      for (const zid of activeZoneIds) {
        const cur = bloomMap.get(zid) ?? 0;
        const next = cur + (1 - cur) * (1 - Math.exp(-dt * 11));
        bloomMap.set(zid, next > 0.995 ? 1 : next);
      }
      for (const zid of Array.from(bloomMap.keys())) {
        if (!activeZoneIds.has(zid)) bloomMap.delete(zid);
      }

      const glide = 1 - Math.exp(-dt * 13);
      const origin = expandOriginRef.current;
      const aNodes = animNodesRef.current;
      const aZones = animZonesRef.current;
      const activeNodeIds = new Set(rp.layout.nodes.map((n) => n.id));
      let isAnimating = false;

      const drawNodes = rp.layout.nodes.map((n) => {
        let cur = aNodes.get(n.id);
        if (!cur) {
          const fromOrigin =
            origin &&
            (n.domainId === origin.key ||
              n.subDomainId === origin.key ||
              n.functionId === origin.key);
          cur = fromOrigin
            ? {
                x: origin.x + (n.x - origin.x) * 0.2,
                y: origin.y + (n.y - origin.y) * 0.2,
                w: n.w,
                h: n.h,
              }
            : { x: n.x, y: n.y, w: n.w, h: n.h };
          aNodes.set(n.id, cur);
        }
        const dx = n.x - cur.x;
        const dy = n.y - cur.y;
        const dw = n.w - cur.w;
        const dh = n.h - cur.h;
        if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25 || Math.abs(dw) > 0.25 || Math.abs(dh) > 0.25) {
          cur.x += dx * glide;
          cur.y += dy * glide;
          cur.w += dw * glide;
          cur.h += dh * glide;
          isAnimating = true;
          return { ...n, x: cur.x, y: cur.y, w: cur.w, h: cur.h };
        }
        cur.x = n.x;
        cur.y = n.y;
        cur.w = n.w;
        cur.h = n.h;
        return n;
      });
      for (const nid of Array.from(aNodes.keys())) {
        if (!activeNodeIds.has(nid)) aNodes.delete(nid);
      }

      const drawZones = rp.layout.zones.map((z) => {
        let cur = aZones.get(z.id);
        if (!cur) {
          const fromOrigin =
            origin &&
            (z.domainId === origin.key ||
              z.subDomainId === origin.key ||
              z.functionId === origin.key);
          cur = fromOrigin
            ? {
                x: origin.x - origin.w / 2,
                y: origin.y - origin.h / 2,
                w: origin.w,
                h: origin.h,
              }
            : { x: z.x, y: z.y, w: z.w, h: z.h };
          aZones.set(z.id, cur);
        }
        const dx = z.x - cur.x;
        const dy = z.y - cur.y;
        const dw = z.w - cur.w;
        const dh = z.h - cur.h;
        if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25 || Math.abs(dw) > 0.25 || Math.abs(dh) > 0.25) {
          cur.x += dx * glide;
          cur.y += dy * glide;
          cur.w += dw * glide;
          cur.h += dh * glide;
          isAnimating = true;
          return { ...z, x: cur.x, y: cur.y, w: cur.w, h: cur.h };
        }
        cur.x = z.x;
        cur.y = z.y;
        cur.w = z.w;
        cur.h = z.h;
        return z;
      });
      for (const zid of Array.from(aZones.keys())) {
        if (!activeZoneIds.has(zid)) aZones.delete(zid);
      }

      const frameLayout: LgLayout = isAnimating
        ? {
            nodes: drawNodes,
            zones: drawZones,
            edges: rp.layout.edges.map((e) => ({ ...e, points: undefined })),
          }
        : rp.layout;

      zonesRef.current = renderLogicGraphFrame({
        ctx,
        width: rect.width,
        height: rect.height,
        timeMs,
        cam: camRef.current,
        layout: frameLayout,
        hoveredId: anim.activeId,
        focusStrength: anim.strength,
        selectedId: rp.selectedNodeId,
        hoveredZoneId: hoveredZoneIdRef.current,
        showModuleEdgeLabels: rp.showModuleEdgeLabels,
        zoneBloomProgress: bloomMap,
      });

      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const clearHover = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    debHoverIdRef.current = null;
    setHoveredState(null);
  };

  useEffect(() => () => clearHover(), []);

  const getWorldPos = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cam = camRef.current;
    return { sx, sy, wx: (sx - cam.x) / cam.k, wy: (sy - cam.y) / cam.k };
  };

  const hitTestZonePill = (wx: number, wy: number): LgZone | null => {
    const pad = 4 / camRef.current.k;
    for (let i = zonesRef.current.length - 1; i >= 0; i--) {
      const z = zonesRef.current[i];
      if (!z.collapsible || !z.pillRect) continue;
      const r = z.pillRect;
      if (wx >= r.x - pad && wx <= r.x + r.w + pad && wy >= r.y - pad && wy <= r.y + r.h + pad) {
        return z;
      }
    }
    return null;
  };

  const hitTestNode = (wx: number, wy: number): LgNode | null => {
    const nodes = renderPropsRef.current.layout.nodes;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (wx >= n.x - n.w / 2 && wx <= n.x + n.w / 2 && wy >= n.y - n.h / 2 && wy <= n.y + n.h / 2) {
        return n;
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    setContextMenu(null);
    clearHover();
    const { sx, sy } = getWorldPos(e.clientX, e.clientY);
    pointerDownPosRef.current = { x: sx, y: sy };
    lastPointerRef.current = { x: sx, y: sy };
    didMoveRef.current = false;
    isPanningRef.current = true;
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

    if (isPanningRef.current && didMoveRef.current) {
      camRef.current = { ...camRef.current, x: camRef.current.x + dx, y: camRef.current.y + dy };
      return;
    }

    const zHit = hitTestZonePill(wx, wy);
    hoveredZoneIdRef.current = zHit?.id || null;
    if (zHit) {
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
        const snap = hit;
        const sx0 = sx;
        const sy0 = sy;
        hoverTimerRef.current = window.setTimeout(() => {
          if (rawHoverIdRef.current === snap.id) {
            debHoverIdRef.current = snap.id;
            setHoveredState({ node: snap, sx: sx0, sy: sy0 });
          }
        }, Math.max(0, renderPropsRef.current.hoverDelayMs));
      }
    } else if (hit) {
      setHoveredState((prev) => (prev ? { node: hit, sx, sy } : null));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    isPanningRef.current = false;
    if (didMoveRef.current) return;
    const { wx, wy } = getWorldPos(e.clientX, e.clientY);

    const zHit = hitTestZonePill(wx, wy);
    if (zHit) {
      const oldX = zHit.x + zHit.w / 2;
      const oldY = zHit.y + zHit.h / 2;
      if (zHit.subDomainId) {
        pendingAnchorRef.current = { key: zHit.subDomainId, oldX, oldY };
        setExpandedDomainIds((prev) => prev.filter((x) => x !== zHit.subDomainId));
      } else if (zHit.domainId) {
        pendingAnchorRef.current = { key: zHit.domainId, oldX, oldY };
        setExpandedDomainIds((prev) =>
          prev.filter((x) => x !== zHit.domainId && !x.startsWith(`${zHit.domainId}::`))
        );
      } else if (zHit.functionId) {
        pendingAnchorRef.current = { key: zHit.functionId, oldX, oldY };
        setExpandedFunctionIds((prev) => prev.filter((id) => id !== zHit.functionId));
      }
      return;
    }

    const hit = hitTestNode(wx, wy);
    if (!hit) {
      setSelectedNodeId(null);
      if (level === 'project') onSelectFile(null);
      return;
    }

    setSelectedNodeId(hit.id);
    if (hit.kind === 'module_card' && hit.domainId) {
      pendingAnchorRef.current = { key: hit.domainId, oldX: hit.x, oldY: hit.y };
      expandOriginRef.current = { key: hit.domainId, x: hit.x, y: hit.y, w: hit.w, h: hit.h };
      setExpandedDomainIds((prev) => (prev.includes(hit.domainId!) ? prev : [...prev, hit.domainId!]));
      return;
    }
    if (hit.kind === 'submodule_card' && hit.subDomainId) {
      pendingAnchorRef.current = { key: hit.subDomainId, oldX: hit.x, oldY: hit.y };
      expandOriginRef.current = { key: hit.subDomainId, x: hit.x, y: hit.y, w: hit.w, h: hit.h };
      setExpandedDomainIds((prev) =>
        prev.includes(hit.subDomainId!) ? prev : [...prev, hit.subDomainId!]
      );
      return;
    }
    if (hit.kind === 'fn_card' && hit.functionId) {
      pendingAnchorRef.current = { key: hit.functionId, oldX: hit.x, oldY: hit.y };
      expandOriginRef.current = { key: hit.functionId, x: hit.x, y: hit.y, w: hit.w, h: hit.h };
      setExpandedFunctionIds((prev) =>
        prev.includes(hit.functionId!) ? prev.filter((x) => x !== hit.functionId) : [...prev, hit.functionId!]
      );
      return;
    }
    if (hit.fileId && level === 'project') {
      onSelectFile(hit.fileId);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { wx, wy } = getWorldPos(e.clientX, e.clientY);
    const hit = hitTestNode(wx, wy);
    if (!hit) return;

    if (hit.kind === 'module_card' && hit.domainId) {
      setExpandedDomainIds((prev) => (prev.includes(hit.domainId!) ? prev : [...prev, hit.domainId!]));
      return;
    }
    if (hit.kind === 'submodule_card' && hit.subDomainId) {
      setExpandedDomainIds((prev) =>
        prev.includes(hit.subDomainId!) ? prev : [...prev, hit.subDomainId!]
      );
      return;
    }
    if (level === 'project' && hit.fileId) {
      void openFileLogic(hit.fileId);
      return;
    }
    if (hit.kind === 'fn_card' && hit.functionId) {
      setActiveFunctionId(hit.functionId);
      setLevel('function');
      return;
    }
    if (hit.hasLocalCallee && hit.calleeName && fileLogic) {
      const target = fileLogic.functions.find((f) => f.name === hit.calleeName);
      if (target) {
        setActiveFunctionId(target.id);
        setLevel('function');
        return;
      }
    }
    if (hit.fileId) {
      onQuickEditFile(hit.fileId, hit.line || 1, hit.label);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { sx, sy, wx, wy } = getWorldPos(e.clientX, e.clientY);
    const hit = hitTestNode(wx, wy);
    if (!hit || hit.kind === 'module_card' || hit.kind === 'submodule_card') {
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
    const nextK = Math.min(3.0, Math.max(0.18, cam.k * (e.deltaY < 0 ? 1.12 : 0.89)));
    const ratio = nextK / cam.k;
    camRef.current = { x: sx - (sx - cam.x) * ratio, y: sy - (sy - cam.y) * ratio, k: nextK };
  };

  const handleTranslateAi = async () => {
    if (!repoPath || !activeFilePath) return;
    setTranslating(true);
    try {
      const res = await api.translateFileLogic(
        repoPath,
        activeFilePath,
        level === 'function' ? activeFunctionId || undefined : undefined
      );
      setFileLogic(res.fileLogic);
      onNotify?.('ok', '已将条件判断与步骤翻译为白话中文并缓存');
    } catch (err) {
      onNotify?.('error', (err as Error).message);
    } finally {
      setTranslating(false);
    }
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
          hoveredZoneIdRef.current = null;
          setPointerInteractive(false);
          clearHover();
        }}
        className={`block h-full w-full ${
          pointerInteractive ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {loadingLogic && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[#07080a]/55">
          <div className="inline-flex items-center gap-2 rounded-lg border border-[#2a2f3d] bg-[#12151e] px-4 py-2 text-xs text-[#e6e8ec]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#60a5fa]" />
            正在解析函数控制流 (if / else / for)...
          </div>
        </div>
      )}

      {/* Top-Left Compact Breadcrumb or Scope Dropdown (leaves top-center clear for view switcher!) */}
      <div className="absolute left-4 top-3 z-20 flex max-w-[320px] items-center gap-1.5">
        {level !== 'project' ? (
          <div className="flex items-center gap-1 rounded-lg border border-[#262a35] bg-[#111216]/95 px-2.5 py-1 text-[11.5px] backdrop-blur">
            <button
              type="button"
              onClick={() => {
                setLevel('project');
                setActiveFunctionId(null);
              }}
              className="inline-flex items-center gap-1 text-[#9ba1ad] hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3 w-3" />
              全局
            </button>
            {activeFilePath && (
              <>
                <ChevronRight className="h-3 w-3 text-[#4b5160]" />
                <button
                  type="button"
                  onClick={() => {
                    setActiveFunctionId(null);
                    setLevel('file');
                  }}
                  className={`max-w-[140px] truncate font-mono cursor-pointer ${
                    level === 'file' ? 'font-semibold text-[#f1f3f7]' : 'text-[#9ba1ad] hover:text-white'
                  }`}
                >
                  {activeFilePath.split('/').pop()}
                </button>
              </>
            )}
            {level === 'function' && activeFn && (
              <>
                <ChevronRight className="h-3 w-3 text-[#4b5160]" />
                <span className="max-w-[130px] truncate font-mono font-semibold text-[#93c5fd]">
                  {activeFn.qualifiedName}()
                </span>
              </>
            )}
          </div>
        ) : (
          <div className="relative">
            <button
              type="button"
              onClick={() => setScopeMenuOpen((v) => !v)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#2a3040] bg-[#11131a]/94 px-3 text-[11.5px] font-medium text-[#e6e8ec] shadow-lg backdrop-blur hover:border-[#3b82f6] cursor-pointer"
            >
              {activeFlow ? (
                <Play className="h-3 w-3 fill-[#60a5fa] text-[#60a5fa]" />
              ) : null}
              <span className="max-w-[190px] truncate">
                {activeFlow ? activeFlow.name : '全局模块逻辑'}
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-[#7f8a9e]" />
            </button>

            {scopeMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setScopeMenuOpen(false)} />
                <div className="absolute left-0 top-9 z-40 w-72 overflow-hidden rounded-lg border border-[#2a2f3d] bg-[#14161d] py-1 text-xs shadow-2xl">
                  <button
                    type="button"
                    onClick={() => {
                      setScopeMenuOpen(false);
                      onSelectFlowId(ALL_FLOWS_ID);
                    }}
                    className={`flex w-full flex-col px-3 py-2 text-left hover:bg-[#222633] cursor-pointer ${
                      effectiveFlowId === ALL_FLOWS_ID ? 'bg-[#192235]' : ''
                    }`}
                  >
                    <span className="font-medium text-[#f1f5f9]">全局模块逻辑</span>
                    <span className="mt-0.5 text-[10.5px] text-[#7f8a9e]">
                      分层抽象查看所有功能模块与跨模块流向
                    </span>
                  </button>

                  {graph.logicFlows.length > 0 && (
                    <div className="border-t border-[#20232c] px-3 py-1 text-[10px] text-[#737c8f]">
                      场景主线 ({graph.logicFlows.length})
                    </div>
                  )}
                  <div className="max-h-60 overflow-y-auto">
                    {graph.logicFlows.map((flow) => {
                      const isSel = effectiveFlowId === flow.id;
                      return (
                        <button
                          key={flow.id}
                          type="button"
                          onClick={() => {
                            setScopeMenuOpen(false);
                            onSelectFlowId(flow.id);
                          }}
                          className={`flex w-full flex-col px-3 py-2 text-left hover:bg-[#222633] cursor-pointer ${
                            isSel ? 'bg-[#192235]' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-[#e6e8ec]">{flow.name}</span>
                            <span className="shrink-0 font-mono text-[10px] text-[#7f8a9e]">
                              {flow.steps.length}步
                            </span>
                          </div>
                          {flow.description && (
                            <span className="mt-0.5 line-clamp-1 text-[10.5px] text-[#7f8a9e]">
                              {flow.description}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Top-Right Contextual Actions */}
      <div className="absolute right-4 top-3.5 z-20 flex items-center gap-1.5">
        {level === 'function' && (
          <button
            type="button"
            onClick={() => setDirection((d) => (d === 'LR' ? 'TB' : 'LR'))}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#262a35] bg-[#111216]/95 px-2 text-[11px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
          >
            {direction === 'LR' ? '横向流' : '纵向流'}
          </button>
        )}

        {level !== 'project' && activeFilePath && (
          <>
            <button
              type="button"
              disabled={translating}
              onClick={() => void handleTranslateAi()}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2c2845] bg-[#181628]/95 px-2.5 text-[11.5px] font-medium text-[#c4b5fd] hover:border-[#7c3aed] hover:text-white disabled:opacity-50 cursor-pointer"
            >
              {translating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
              AI 翻译白话逻辑
            </button>
            <button
              type="button"
              onClick={() =>
                onQuickEditFile(
                  activeFilePath,
                  activeFn?.startLine || 1,
                  activeFn ? `${activeFn.qualifiedName}()` : activeFilePath.split('/').pop()
                )
              }
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#262a35] bg-[#111216]/95 px-2 text-[11px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
            >
              <Code2 className="h-3 w-3" />
              源码
            </button>
          </>
        )}

        {level === 'project' && (
          <>
            {!activeFlow && (
              <button
                type="button"
                onClick={() =>
                  setProjectDirection((d) => (d === 'AUTO' ? 'LR' : d === 'LR' ? 'TB' : 'AUTO'))
                }
                className="inline-flex h-7 items-center rounded-md border border-[#262a35] bg-[#111216]/95 px-2 text-[11px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
                title="切换全局排布方向"
              >
                {projectDirection === 'AUTO' ? '自动排布' : projectDirection === 'LR' ? '横向流' : '纵向流'}
              </button>
            )}
            {!activeFlow && expandedDomainIds.length > 0 && (
              <button
                type="button"
                onClick={() => setExpandedDomainIds([])}
                className="inline-flex h-7 items-center rounded-md border border-[#262a35] bg-[#111216]/95 px-2.5 text-[11px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
              >
                收起全部 ({expandedDomainIds.length})
              </button>
            )}
            <button
              type="button"
              disabled={enriching}
              onClick={() => onAgentBuild(graph.graphEngine === 'hybrid' ? 'auto' : 'full')}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#263248] bg-[#141c2b]/95 px-2.5 text-[11.5px] font-medium text-[#93c5fd] hover:border-[#3b82f6] hover:text-white disabled:opacity-50 cursor-pointer"
            >
              {enriching ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
              AI 提炼逻辑主线
            </button>
          </>
        )}
      </div>

      {/* Bottom-left Legend (hides smoothly when SelectionActionDock is shown) */}
      {!hideBottomHint && (
        <div className="pointer-events-none absolute bottom-3 left-4 z-10 flex flex-wrap items-center gap-3 text-[11px] text-[#6d7484]">
          {level === 'project' ? (
            <span>远观大字看职责 · 放大/悬停看详情 · 单击展开 · 双击文件看控制流</span>
          ) : level === 'file' ? (
            <span>单击函数展开 if/for · 双击专注全图</span>
          ) : (
            <span>◆ 判断 · ↻ 循环 · ↗ 跳被调函数 · 双击编辑源码</span>
          )}
        </div>
      )}

      {/* Bottom-right Zoom Controls */}
      <div className="absolute bottom-3.5 right-4 z-20 flex items-center overflow-hidden rounded-md border border-[#23262f] bg-[#111216]/90">
        <button
          type="button"
          onClick={() => zoomBy(1.22)}
          className="p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => zoomBy(0.82)}
          className="border-x border-[#23262f] p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={fitView}
          className="p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Hover Card */}
      {hoveredState && (
        <div
          style={{
            left:
              hoveredState.sx + 18 + 320 > canvasW - 12
                ? Math.max(12, hoveredState.sx - 338)
                : hoveredState.sx + 18,
            top:
              hoveredState.sy + 16 + 180 > canvasH - 12
                ? Math.max(12, canvasH - 192)
                : Math.max(12, hoveredState.sy + 16),
            width: 320,
          }}
          className="vc-hover-card pointer-events-none absolute z-30 rounded-lg border border-[#2a2f3d] bg-[#111216]/96 p-3 text-xs shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="font-semibold text-[#f1f3f7]">{hoveredState.node.label}</span>
            {hoveredState.node.line && (
              <span className="shrink-0 font-mono text-[10px] text-[#7d8390]">
                L{hoveredState.node.line}
              </span>
            )}
          </div>
          {hoveredState.node.code && (
            <div className="mt-1.5 truncate rounded bg-[#0a0b0e] px-2 py-1 font-mono text-[10.5px] text-[#93c5fd]">
              {hoveredState.node.code}
            </div>
          )}
          {hoveredState.node.sublabel && (
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#cfd4dc]">
              {hoveredState.node.sublabel}
            </p>
          )}
          {hoveredState.node.kind === 'file' && hoveredState.node.file && (
            <p className="mt-1 text-[11px] leading-relaxed text-[#8b909a]">
              {hoveredState.node.file.aiSummary || hoveredState.node.file.summary}
            </p>
          )}
        </div>
      )}

      {/* Context Menu */}
      {contextMenu && (
        <div
          style={{
            left:
              contextMenu.sx + 228 > canvasW - 8
                ? Math.max(8, contextMenu.sx - 228)
                : contextMenu.sx + 4,
            top:
              contextMenu.sy + 210 > canvasH - 8
                ? Math.max(8, canvasH - 218)
                : contextMenu.sy + 4,
            width: 228,
          }}
          onContextMenu={(e) => e.preventDefault()}
          className="absolute z-40 overflow-hidden rounded-lg border border-[#2a2f3d] bg-[#14161d]/98 py-1 text-xs shadow-2xl backdrop-blur-md"
        >
          <div className="truncate border-b border-[#20232c] px-3 py-1.5 font-mono text-[10.5px] text-[#7d8390]">
            {contextMenu.node.label}
          </div>

          {level === 'project' && contextMenu.node.fileId && (
            <>
              <button
                type="button"
                onClick={() => {
                  const fid = contextMenu.node.fileId!;
                  setContextMenu(null);
                  void openFileLogic(fid);
                }}
                className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[#c4b5fd] hover:bg-[#222633] cursor-pointer"
              >
                <span>展开函数与控制流 (if/for)</span>
                <ArrowRight className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const fid = contextMenu.node.fileId!;
                  setContextMenu(null);
                  onLocateInStarMap(fid);
                }}
                className="flex w-full px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
              >
                在关系星图中定位
              </button>
            </>
          )}

          {contextMenu.node.kind === 'fn_card' && contextMenu.node.functionId && (
            <button
              type="button"
              onClick={() => {
                const fnId = contextMenu.node.functionId!;
                setContextMenu(null);
                setActiveFunctionId(fnId);
                setLevel('function');
              }}
              className="flex w-full px-3 py-1.5 text-left text-[#c4b5fd] hover:bg-[#222633] cursor-pointer"
            >
              专注查看此函数完整控制流
            </button>
          )}

          {contextMenu.node.fileId && (
            <>
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node;
                  setContextMenu(null);
                  onQuickEditFile(n.fileId!, n.line || 1, n.label);
                }}
                className="flex w-full px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
              >
                直接编辑源码（L{contextMenu.node.line || 1}）
              </button>
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node;
                  setContextMenu(null);
                  onOpenExternalEditor(n.fileId!, n.line || 1);
                }}
                className="flex w-full px-3 py-1.5 text-left text-[#cfd4dc] hover:bg-[#222633] cursor-pointer"
              >
                在外部编辑器打开
              </button>
              <div className="my-1 border-t border-[#20232c]" />
              <button
                type="button"
                onClick={() => {
                  const n = contextMenu.node;
                  setContextMenu(null);
                  onAskAboutLogic(
                    `请用通俗的话解释一下 ${n.fileId} 第 ${n.line || 1} 行「${n.label}」这段逻辑在干什么、为什么需要它？`
                  );
                }}
                className="flex w-full px-3 py-1.5 text-left text-[#93c5fd] hover:bg-[#222633] cursor-pointer"
              >
                向 Agent 提问此逻辑
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
