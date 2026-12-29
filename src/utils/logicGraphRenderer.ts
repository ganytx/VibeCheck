import { hexToRgba } from './palette';
import { drawLogicNode, drawRoundedRect } from './logicGraphNodePainter';
import type { LgEdge, LgLayout, LgNode, LgZone } from './logicGraphLayout';

interface EdgePillItem {
  text: string;
  x: number;
  y: number;
  color: string;
  alpha: number;
  priority: number;
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  angle: number,
  size: number,
  color: string,
  alpha: number
) {
  ctx.save();
  ctx.translate(tx, ty);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.56);
  ctx.lineTo(-size * 0.78, 0);
  ctx.lineTo(-size, size * 0.56);
  ctx.closePath();
  ctx.fillStyle = hexToRgba(color, alpha);
  ctx.fill();
  ctx.restore();
}

function getEdgeColor(kind: LgEdge['kind'], isCircular?: boolean): string {
  if (isCircular) return '#e05252';
  switch (kind) {
    case 'main':
      return '#60a5fa';
    case 'true':
      return '#5ab885';
    case 'false':
      return '#e07a5f';
    case 'loop_body':
    case 'loop_back':
      return '#a78bfa';
    case 'loop_exit':
      return '#7ea6d9';
    case 'exception':
      return '#e05252';
    case 'fn_call':
      return '#60a5fa';
    case 'module':
      return '#8b95a7';
    default:
      return '#4e596e';
  }
}

function getEdgePoints(e: LgEdge, s: LgNode, t: LgNode): Array<{ x: number; y: number }> {
  if (e.kind === 'loop_back') {
    const startY = s.y - s.h / 2;
    const endY = t.y - t.h / 2;
    const arcY = Math.min(startY, endY) - Math.max(34, Math.abs(s.x - t.x) * 0.14);
    return [
      { x: s.x, y: startY },
      { x: s.x, y: arcY },
      { x: t.x, y: arcY },
      { x: t.x, y: endY },
    ];
  }
  if (e.points && e.points.length >= 2) return e.points;

  const dx = t.x - s.x;
  const dy = t.y - s.y;
  const horiz = Math.abs(dx) >= Math.abs(dy);
  const start = horiz
    ? { x: s.x + (dx >= 0 ? s.w / 2 : -s.w / 2), y: s.y }
    : { x: s.x, y: s.y + (dy >= 0 ? s.h / 2 : -s.h / 2) };
  const end = horiz
    ? { x: t.x + (dx >= 0 ? -t.w / 2 : t.w / 2), y: t.y }
    : { x: t.x, y: t.y + (dy >= 0 ? -t.h / 2 : t.h / 2) };
  const midX = (start.x + end.x) / 2;
  const midY = (start.y + end.y) / 2;
  return horiz
    ? [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]
    : [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
}

function traceSmoothCurve(ctx: CanvasRenderingContext2D, pts: Array<{ x: number; y: number }>) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  if (pts.length === 4) {
    ctx.bezierCurveTo(pts[1].x, pts[1].y, pts[2].x, pts[2].y, pts[3].x, pts[3].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, (pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2);
  }
  ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
}

function samplePolyline(pts: Array<{ x: number; y: number }>, t: number): { x: number; y: number } {
  if (pts.length === 1) return pts[0];
  if (pts.length === 4) {
    const u = 1 - t;
    return {
      x: u * u * u * pts[0].x + 3 * u * u * t * pts[1].x + 3 * u * t * t * pts[2].x + t * t * t * pts[3].x,
      y: u * u * u * pts[0].y + 3 * u * u * t * pts[1].y + 3 * u * t * t * pts[2].y + t * t * t * pts[3].y,
    };
  }
  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    segLens.push(l);
    total += l;
  }
  if (total <= 0.01) return pts[0];
  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < segLens.length; i++) {
    if (target <= segLens[i] || i === segLens.length - 1) {
      const f = segLens[i] > 0.01 ? target / segLens[i] : 0;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * f,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * f,
      };
    }
    target -= segLens[i];
  }
  return pts[pts.length - 1];
}

function drawLogicBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cam: { x: number; y: number; k: number }
) {
  const dotStep = 36;
  const wx1 = Math.floor(-cam.x / cam.k / dotStep) * dotStep - dotStep;
  const wy1 = Math.floor(-cam.y / cam.k / dotStep) * dotStep - dotStep;
  const wx2 = (-cam.x + width) / cam.k + dotStep;
  const wy2 = (-cam.y + height) / cam.k + dotStep;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  for (let gx = wx1; gx <= wx2; gx += dotStep) {
    for (let gy = wy1; gy <= wy2; gy += dotStep) {
      ctx.fillRect(gx - 0.7, gy - 0.7, 1.4, 1.4);
    }
  }
}

function drawLogicZones(
  ctx: CanvasRenderingContext2D,
  zones: LgZone[],
  hoveredZoneId: string | null,
  zoneBloomProgress?: Map<string, number>
) {
  for (const z of zones) {
    const rawT = Math.max(0, Math.min(1, zoneBloomProgress?.get(z.id) ?? 1));
    const eased = 1 - Math.pow(1 - rawT, 3);
    const isHov = hoveredZoneId === z.id;
    ctx.save();
    ctx.globalAlpha = Math.max(0.18, eased);
    drawRoundedRect(ctx, z.x, z.y, z.w, z.h, 13);
    ctx.fillStyle = hexToRgba(z.color, isHov ? 0.075 : 0.035);
    ctx.fill();
    ctx.setLineDash([7, 5]);
    ctx.lineWidth = isHov ? 1.8 : 1.15;
    ctx.strokeStyle = hexToRgba(z.color, isHov ? 0.88 : 0.45);
    ctx.stroke();
    ctx.restore();
  }
}

function drawLogicEdges(
  ctx: CanvasRenderingContext2D,
  edges: LgEdge[],
  nodeById: Map<string, LgNode>,
  focusId: string | null,
  focusT: number,
  timeMs: number,
  camK: number,
  showModuleEdgeLabels: boolean
): EdgePillItem[] {
  const pills: EdgePillItem[] = [];
  for (const e of edges) {
    const s = nodeById.get(e.source);
    const t = nodeById.get(e.target);
    if (!s || !t) continue;
    const pts = getEdgePoints(e, s, t);
    const isFocusEdge = Boolean(focusId) && (e.source === focusId || e.target === focusId);
    const isStrong = e.kind !== 'file' && e.kind !== 'module';
    const baseAlpha = e.kind === 'main' ? 0.88 : e.kind === 'file' ? 0.28 : e.kind === 'module' ? 0.56 : 0.72;
    const alpha = focusId
      ? baseAlpha + ((isFocusEdge ? 0.96 : 0.14) - baseAlpha) * focusT
      : baseAlpha;
    const strokeCol = getEdgeColor(e.kind, e.isCircular);

    ctx.save();
    traceSmoothCurve(ctx, pts);
    if (e.kind === 'loop_back' || e.kind === 'exception' || e.isCircular) {
      ctx.setLineDash([6, 4]);
    }
    ctx.strokeStyle = hexToRgba(strokeCol, alpha);
    ctx.lineWidth = e.kind === 'main' ? 2.2 : isFocusEdge ? 2.0 : isStrong ? 1.5 : 1.15;
    ctx.stroke();

    const pPrev = pts[pts.length - 2];
    const pLast = pts[pts.length - 1];
    drawArrowHead(ctx, pLast.x, pLast.y, Math.atan2(pLast.y - pPrev.y, pLast.x - pPrev.x), 7.2, strokeCol, alpha);

    if ((isStrong || e.kind === 'module') && (!focusId || isFocusEdge)) {
      const speed = e.kind === 'loop_back' ? 0.00038 : e.kind === 'main' ? 0.0005 : 0.0003;
      const offset = ((s.x + s.y) * 0.0017) % 1;
      const pos = samplePolyline(pts, ((timeMs * speed + offset) % 1 + 1) % 1);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#e2f1ff';
      ctx.fill();
    }

    const showIdleModulePill = showModuleEdgeLabels && e.kind === 'module' && camK >= 0.48;
    if (e.label && (isFocusEdge || isStrong || showIdleModulePill)) {
      const mid = samplePolyline(pts, 0.5);
      pills.push({
        text: e.label.slice(0, 14),
        x: mid.x,
        y: mid.y,
        color: strokeCol,
        alpha: focusId && !isFocusEdge ? 0.2 : 0.94,
        priority: isFocusEdge ? 10 : isStrong ? 5 : 1,
      });
    }
    ctx.restore();
  }
  return pills;
}

function drawLogicEdgePills(ctx: CanvasRenderingContext2D, edgePills: EdgePillItem[]) {
  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  for (const p of [...edgePills].sort((a, b) => b.priority - a.priority)) {
    ctx.font = '500 9.5px Inter, "PingFang SC", sans-serif';
    const pw = ctx.measureText(p.text).width + 12;
    const ph = 16;
    const box = { x1: p.x - pw / 2 - 2, y1: p.y - ph / 2 - 2, x2: p.x + pw / 2 + 2, y2: p.y + ph / 2 + 2 };
    if (p.priority < 10 && placed.some((b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2))) {
      continue;
    }
    placed.push(box);

    ctx.save();
    ctx.globalAlpha = p.alpha;
    drawRoundedRect(ctx, p.x - pw / 2, p.y - ph / 2, pw, ph, ph / 2);
    ctx.fillStyle = 'rgba(10, 12, 18, 0.94)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = hexToRgba(p.color, 0.55);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8eef7';
    ctx.fillText(p.text, p.x, p.y + 0.5);
    ctx.restore();
  }
}

function drawLogicZonePills(
  ctx: CanvasRenderingContext2D,
  zones: LgZone[],
  hoveredZoneId: string | null,
  zoneBloomProgress?: Map<string, number>
) {
  for (const z of zones) {
    const isHov = hoveredZoneId === z.id;
    const rawT = Math.max(0, Math.min(1, zoneBloomProgress?.get(z.id) ?? 1));
    const eased = 1 - Math.pow(1 - rawT, 3);
    ctx.save();
    ctx.globalAlpha = Math.max(0.2, eased);
    ctx.font = '600 10.8px Inter, "PingFang SC", sans-serif';
    const titleW = ctx.measureText(z.title).width;
    const suf = z.subtitle ? ` · ${z.subtitle}` : '';
    ctx.font = '500 9.2px Inter, "PingFang SC", sans-serif';
    const sufW = suf ? ctx.measureText(suf).width : 0;
    const pillH = 20;
    const pillW = 22 + titleW + sufW;
    const px = z.x + 12;
    const py = z.y - pillH / 2;

    drawRoundedRect(ctx, px, py, pillW, pillH, pillH / 2);
    ctx.fillStyle = isHov ? 'rgba(26, 33, 50, 0.98)' : 'rgba(13, 16, 22, 0.96)';
    ctx.fill();
    ctx.lineWidth = isHov ? 1.4 : 1.0;
    ctx.strokeStyle = hexToRgba(z.color, isHov ? 0.95 : 0.65);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(px + 9.5, py + pillH / 2, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = z.color;
    ctx.fill();

    ctx.font = '600 10.8px Inter, "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(z.title, px + 17, py + pillH / 2 + 0.4);
    if (suf) {
      ctx.font = '500 9.2px Inter, "PingFang SC", sans-serif';
      ctx.fillStyle = isHov ? '#93c5fd' : '#8b95a7';
      ctx.fillText(suf, px + 17 + titleW, py + pillH / 2 + 0.4);
    }
    ctx.restore();
    z.pillRect = { x: px, y: py, w: pillW, h: pillH };
  }
}

export interface RenderLogicState {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  timeMs: number;
  cam: { x: number; y: number; k: number };
  layout: LgLayout;
  hoveredId: string | null;
  focusStrength: number;
  selectedId: string | null;
  hoveredZoneId: string | null;
  showModuleEdgeLabels?: boolean;
  zoneBloomProgress?: Map<string, number>;
}

export function renderLogicGraphFrame(state: RenderLogicState): LgZone[] {
  const {
    ctx,
    width,
    height,
    timeMs,
    cam,
    layout,
    hoveredId,
    focusStrength,
    selectedId,
    hoveredZoneId,
    showModuleEdgeLabels = true,
    zoneBloomProgress,
  } = state;

  const nodeById = new Map(layout.nodes.map((n) => [n.id, n]));
  const focusId =
    hoveredId && nodeById.has(hoveredId)
      ? hoveredId
      : selectedId && nodeById.has(selectedId)
        ? selectedId
        : null;
  const focusT = focusId ? Math.max(0, Math.min(1, focusStrength)) : 0;

  ctx.fillStyle = '#07080a';
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(cam.x, cam.y);
  ctx.scale(cam.k, cam.k);

  drawLogicBackdrop(ctx, width, height, cam);
  drawLogicZones(ctx, layout.zones, hoveredZoneId, zoneBloomProgress);

  const edgePills = drawLogicEdges(
    ctx,
    layout.edges,
    nodeById,
    focusId,
    focusT,
    timeMs,
    cam.k,
    showModuleEdgeLabels
  );

  const focusedNeighbors = new Set<string>();
  if (focusId) {
    focusedNeighbors.add(focusId);
    for (const e of layout.edges) {
      if (e.source === focusId) focusedNeighbors.add(e.target);
      if (e.target === focusId) focusedNeighbors.add(e.source);
    }
  }

  for (const n of layout.nodes) {
    const isActive = hoveredId === n.id || selectedId === n.id;
    const connected = !focusId || focusedNeighbors.has(n.id);
    const alpha = connected ? 1 : 1 - 0.74 * focusT;
    drawLogicNode(ctx, n, alpha, isActive, cam.k >= 1.15 || isActive);
  }

  drawLogicEdgePills(ctx, edgePills);
  drawLogicZonePills(ctx, layout.zones, hoveredZoneId, zoneBloomProgress);

  ctx.restore();
  return layout.zones;
}
