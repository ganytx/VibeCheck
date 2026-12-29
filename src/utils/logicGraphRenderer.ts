import { hexToRgba } from './palette';
import { drawFileIconPath } from './starMapRenderer';
import type { LgEdge, LgLayout, LgNode, LgZone } from './logicGraphLayout';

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

function drawChamferedDiamond(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const c = Math.min(18, h * 0.42);
  ctx.beginPath();
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w - c, y);
  ctx.lineTo(x + w, y + h / 2);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x + c, y + h);
  ctx.lineTo(x, y + h / 2);
  ctx.closePath();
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

function truncateToWidth(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : '…';
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxLines: number
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const lines: string[] = [];
  let rest = clean;
  while (rest.length > 0 && lines.length < maxLines) {
    if (lines.length === maxLines - 1) {
      lines.push(truncateToWidth(ctx, rest, maxW));
      break;
    }
    if (ctx.measureText(rest).width <= maxW) {
      lines.push(rest);
      break;
    }
    let cut = 1;
    while (cut < rest.length && ctx.measureText(rest.slice(0, cut + 1)).width <= maxW) {
      cut++;
    }
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return lines;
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
    const startX = s.x;
    const startY = s.y - s.h / 2;
    const endX = t.x;
    const endY = t.y - t.h / 2;
    const arcY = Math.min(startY, endY) - Math.max(34, Math.abs(startX - endX) * 0.14);
    return [
      { x: startX, y: startY },
      { x: startX, y: arcY },
      { x: endX, y: arcY },
      { x: endX, y: endY },
    ];
  }
  if (e.points && e.points.length >= 2) {
    return e.points;
  }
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
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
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

function fillCardGradient(
  ctx: CanvasRenderingContext2D,
  top: number,
  h: number,
  topHex: string,
  bottomHex: string
) {
  const grad = ctx.createLinearGradient(0, top, 0, top + h);
  grad.addColorStop(0, topHex);
  grad.addColorStop(1, bottomHex);
  ctx.fillStyle = grad;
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
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

  // Matte obsidian stage
  ctx.fillStyle = '#07080a';
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(cam.x, cam.y);
  ctx.scale(cam.k, cam.k);

  // Subtle architectural grid dots
  const dotStep = 36;
  const wx1 = Math.floor((-cam.x / cam.k) / dotStep) * dotStep - dotStep;
  const wy1 = Math.floor((-cam.y / cam.k) / dotStep) * dotStep - dotStep;
  const wx2 = (-cam.x + width) / cam.k + dotStep;
  const wy2 = (-cam.y + height) / cam.k + dotStep;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  for (let gx = wx1; gx <= wx2; gx += dotStep) {
    for (let gy = wy1; gy <= wy2; gy += dotStep) {
      ctx.fillRect(gx - 0.7, gy - 0.7, 1.4, 1.4);
    }
  }

  // 1. Dashed Module & Inline-Function Enclosing Zones (smooth bloom fade-in)
  for (const z of layout.zones) {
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

  // 2. Smooth Bezier Edges + Animated White Flow Pulses (#e2f1ff)
  const edgePills: Array<{
    text: string;
    x: number;
    y: number;
    color: string;
    alpha: number;
    priority: number;
  }> = [];

  for (const e of layout.edges) {
    const s = nodeById.get(e.source);
    const t = nodeById.get(e.target);
    if (!s || !t) continue;
    const pts = getEdgePoints(e, s, t);
    const isFocusEdge = Boolean(focusId) && (e.source === focusId || e.target === focusId);
    const isStrong = e.kind !== 'file' && e.kind !== 'module';
    const baseAlpha = e.kind === 'main' ? 0.88 : e.kind === 'file' ? 0.28 : e.kind === 'module' ? 0.56 : 0.72;
    const alpha = focusId
      ? isFocusEdge
        ? lerp(baseAlpha, 0.96, focusT)
        : lerp(baseAlpha, 0.14, focusT)
      : baseAlpha;
    const strokeCol = getEdgeColor(e.kind, e.isCircular);
    const lw = e.kind === 'main' ? 2.2 : isFocusEdge ? 2.0 : isStrong ? 1.5 : 1.15;

    ctx.save();
    traceSmoothCurve(ctx, pts);
    if (e.kind === 'loop_back' || e.kind === 'exception' || e.isCircular) {
      ctx.setLineDash([6, 4]);
    }
    ctx.strokeStyle = hexToRgba(strokeCol, alpha);
    ctx.lineWidth = lw;
    ctx.stroke();

    const pPrev = pts[pts.length - 2];
    const pLast = pts[pts.length - 1];
    drawArrowHead(ctx, pLast.x, pLast.y, Math.atan2(pLast.y - pPrev.y, pLast.x - pPrev.x), 7.2, strokeCol, alpha);

    // Animated white flow pulse dot
    if ((isStrong || e.kind === 'module') && (!focusId || isFocusEdge)) {
      const speed = e.kind === 'loop_back' ? 0.00038 : e.kind === 'main' ? 0.0005 : 0.0003;
      const offset = ((s.x + s.y) * 0.0017) % 1;
      const pos = samplePolyline(pts, ((timeMs * speed + offset) % 1 + 1) % 1);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#e2f1ff';
      ctx.fill();
    }

    // Queue pills: focused/semantic edges always high priority; idle module pills optional & hidden when zoomed far out
    const showIdleModulePill = showModuleEdgeLabels && e.kind === 'module' && cam.k >= 0.48;
    if (e.label && (isFocusEdge || isStrong || showIdleModulePill)) {
      const mid = samplePolyline(pts, 0.5);
      edgePills.push({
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

  // 3. Semantic-Zoom Cards & Distinct Flowchart Shapes
  for (const n of layout.nodes) {
    const isHov = hoveredId === n.id;
    const isSel = selectedId === n.id;
    const connectedToFocus =
      !focusId ||
      n.id === focusId ||
      layout.edges.some(
        (e) =>
          (e.source === focusId && e.target === n.id) ||
          (e.target === focusId && e.source === n.id)
      );
    const alpha = connectedToFocus ? 1 : lerp(1, 0.26, focusT);
    const left = n.x - n.w / 2;
    const top = n.y - n.h / 2;
    const showDetail = cam.k >= 1.15 || isHov || isSel;

    ctx.save();
    ctx.globalAlpha = alpha;

    if (n.kind === 'module_card') {
      // Soft elevation shadow
      ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
      ctx.shadowBlur = isHov || isSel ? 16 : 10;
      ctx.shadowOffsetY = 3;

      drawRoundedRect(ctx, left, top, n.w, n.h, 12);
      fillCardGradient(ctx, top, n.h, isHov || isSel ? '#1d2434' : '#171c28', isHov || isSel ? '#141925' : '#10131c');
      ctx.fill();
      ctx.shadowColor = 'transparent';

      ctx.lineWidth = isHov || isSel ? 2.0 : 1.4;
      ctx.strokeStyle = isHov || isSel ? n.color : hexToRgba(n.color, 0.68);
      ctx.stroke();

      // Subtle inner top highlight sheen
      drawRoundedRect(ctx, left + 14, top + 1, n.w - 28, 3, 1.5);
      ctx.fillStyle = n.color;
      ctx.fill();

      if (!showDetail) {
        // OVERVIEW SEMANTIC ZOOM: BIG, BOLD, CENTERED FUNCTION TITLE + COMPACT FOOTER PILL!
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '700 15px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#f5f8ff';
        const titleLines = wrapLines(ctx, n.label, n.w - 22, 2);
        const startY = titleLines.length === 1 ? n.y - 7 : n.y - 14;
        titleLines.forEach((ln, li) => {
          ctx.fillText(ln, n.x, startY + li * 18);
        });

        const modTxt = n.modifiedCount && n.modifiedCount > 0 ? ` · ${n.modifiedCount}改` : '';
        const badgeTxt = `${n.fileCount || 0} 文件${modTxt}  ▸`;
        ctx.font = '500 9.8px Inter, "PingFang SC", sans-serif';
        const bw = ctx.measureText(badgeTxt).width + 14;
        drawRoundedRect(ctx, n.x - bw / 2, top + n.h - 21, bw, 15, 7.5);
        ctx.fillStyle = hexToRgba(n.color, 0.14);
        ctx.fill();
        ctx.fillStyle = hexToRgba('#dbe6f8', 0.9);
        ctx.fillText(badgeTxt, n.x, top + n.h - 13.3);
      } else {
        // ZOOMED-IN / HOVERED: Full title + 2-line plain-Chinese summary + expand cue
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '700 12.5px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#f5f8ff';
        ctx.fillText(truncateToWidth(ctx, n.label, n.w - 24), left + 12, top + 18);

        if (n.summary) {
          ctx.font = '400 10px Inter, "PingFang SC", sans-serif';
          ctx.fillStyle = '#9aa8be';
          const lines = wrapLines(ctx, n.summary, n.w - 24, 2);
          lines.forEach((ln, li) => {
            ctx.fillText(ln, left + 12, top + 36 + li * 13);
          });
        }

        ctx.font = '500 9.5px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#7e8aa0';
        const modSuffix = n.modifiedCount && n.modifiedCount > 0 ? ` · ${n.modifiedCount} 改` : '';
        ctx.fillText(`${n.fileCount || 0} 文件${modSuffix}`, left + 12, top + n.h - 10);
        ctx.textAlign = 'right';
        ctx.fillStyle = isHov ? '#f8fafc' : hexToRgba(n.color, 0.95);
        ctx.fillText('展开 ▸', left + n.w - 12, top + n.h - 10);
      }
    } else if (n.kind === 'submodule_card') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;

      drawRoundedRect(ctx, left, top, n.w, n.h, 10);
      fillCardGradient(ctx, top, n.h, isHov || isSel ? '#1b2232' : '#141925', '#0f131c');
      ctx.fill();
      ctx.shadowColor = 'transparent';

      ctx.setLineDash([5, 3]);
      ctx.lineWidth = isHov || isSel ? 1.8 : 1.2;
      ctx.strokeStyle = hexToRgba(n.color, isHov || isSel ? 0.95 : 0.62);
      ctx.stroke();
      ctx.setLineDash([]);

      if (!showDetail) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '700 13.5px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(truncateToWidth(ctx, n.label, n.w - 18), n.x, n.y - 6);

        ctx.font = '500 9.5px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = hexToRgba('#b8c7de', 0.85);
        ctx.fillText(`${n.fileCount || 0} 文件  ▸`, n.x, top + n.h - 12);
      } else {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '600 11.5px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(truncateToWidth(ctx, n.label, n.w - 20), left + 10, top + 16);

        if (n.summary) {
          ctx.font = '400 9.5px Inter, "PingFang SC", sans-serif';
          ctx.fillStyle = '#909db2';
          ctx.fillText(truncateToWidth(ctx, n.summary, n.w - 20), left + 10, top + 34);
        }

        ctx.font = '500 9.2px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#7e8aa0';
        ctx.fillText(`${n.fileCount || 0} 文件`, left + 10, top + n.h - 10);
        ctx.textAlign = 'right';
        ctx.fillStyle = hexToRgba(n.color, 0.92);
        ctx.fillText('展开 ▸', left + n.w - 10, top + n.h - 10);
      }
    } else if (n.kind === 'step') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 3;

      drawRoundedRect(ctx, left, top, n.w, n.h, 10);
      fillCardGradient(ctx, top, n.h, isHov || isSel ? '#1c2436' : '#141926', '#10141e');
      ctx.fill();
      ctx.shadowColor = 'transparent';

      ctx.lineWidth = isHov || isSel ? 2.0 : 1.35;
      ctx.strokeStyle = isHov || isSel ? '#93c5fd' : hexToRgba(n.color, 0.72);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(left + 18, top + 20, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = '#60a5fa';
      ctx.fill();
      ctx.font = '700 10px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#07080a';
      ctx.fillText(String(n.stepIndex || ''), left + 18, top + 20.5);

      ctx.textAlign = 'left';
      ctx.font = '600 11.8px Inter, "PingFang SC", sans-serif';
      ctx.fillStyle = '#f3f6fb';
      ctx.fillText(truncateToWidth(ctx, n.label, n.w - 94), left + 33, top + 20);

      if (n.domainName) {
        ctx.font = '500 9px Inter, "PingFang SC", sans-serif';
        const tag = truncateToWidth(ctx, n.domainName, 54);
        const tw = ctx.measureText(tag).width + 8;
        drawRoundedRect(ctx, left + n.w - tw - 8, top + 12, tw, 16, 8);
        ctx.fillStyle = hexToRgba(n.color, 0.16);
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(tag, left + n.w - tw / 2 - 8, top + 20);
      }

      if (n.sublabel) {
        ctx.textAlign = 'left';
        ctx.font = '400 10px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#9db2cf';
        const lines = wrapLines(ctx, n.sublabel, n.w - 24, 2);
        lines.forEach((ln, li) => {
          ctx.fillText(ln, left + 12, top + 44 + li * 14);
        });
      }
    } else if (n.kind === 'branch') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 9;
      ctx.shadowOffsetY = 2;

      drawChamferedDiamond(ctx, left, top, n.w, n.h);
      fillCardGradient(ctx, top, n.h, isHov || isSel ? '#291f12' : '#1b160e', '#13100a');
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = isHov || isSel ? 2.1 : 1.5;
      ctx.strokeStyle = isHov || isSel ? '#fbbf24' : '#d9913b';
      ctx.stroke();

      ctx.font = '700 10px Inter, "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f5be6b';
      ctx.fillText('◆ 条件判断', n.x, top + 16);

      ctx.font = '500 11.2px Inter, "PingFang SC", sans-serif';
      ctx.fillStyle = '#f4f6fa';
      ctx.fillText(truncateToWidth(ctx, n.label, n.w - 38), n.x, top + n.h * 0.62);
    } else if (n.kind === 'loop') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 9;
      ctx.shadowOffsetY = 2;

      drawRoundedRect(ctx, left, top, n.w, n.h, n.h / 2);
      fillCardGradient(ctx, top, n.h, isHov || isSel ? '#241c3c' : '#171328', '#110e1d');
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = isHov || isSel ? 2.1 : 1.5;
      ctx.strokeStyle = isHov || isSel ? '#c4b5fd' : '#8b6de8';
      ctx.stroke();

      ctx.font = '700 10px Inter, "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#c4b5fd';
      ctx.fillText('↻ 循环', n.x, top + 16);

      ctx.font = '500 11.2px Inter, "PingFang SC", sans-serif';
      ctx.fillStyle = '#f4f6fa';
      ctx.fillText(truncateToWidth(ctx, n.label, n.w - 34), n.x, top + n.h * 0.62);
    } else if (n.kind === 'entry' || n.kind === 'return' || n.kind === 'throw') {
      const col = n.kind === 'entry' ? '#60a5fa' : n.kind === 'return' ? '#5ab885' : '#e05252';
      drawRoundedRect(ctx, left, top, n.w, n.h, n.h / 2);
      ctx.fillStyle = isHov || isSel ? hexToRgba(col, 0.22) : hexToRgba(col, 0.12);
      ctx.fill();
      ctx.lineWidth = isHov || isSel ? 2.0 : 1.4;
      ctx.strokeStyle = hexToRgba(col, isHov || isSel ? 1 : 0.78);
      ctx.stroke();

      ctx.font = '600 11.5px Inter, "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f3f6fb';
      ctx.fillText(truncateToWidth(ctx, n.label, n.w - 22), n.x, n.y);
    } else if (n.kind === 'try' || n.kind === 'catch') {
      const col = n.kind === 'try' ? '#56b6ae' : '#e05252';
      drawRoundedRect(ctx, left, top, n.w, n.h, 8);
      ctx.fillStyle = hexToRgba(col, 0.12);
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = hexToRgba(col, 0.78);
      ctx.stroke();
      ctx.font = '600 11px Inter, "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#eef2f7';
      ctx.fillText(truncateToWidth(ctx, n.label, n.w - 20), n.x, n.y);
    } else if (n.kind === 'fn_card') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.36)';
      ctx.shadowBlur = 9;
      ctx.shadowOffsetY = 2;

      drawRoundedRect(ctx, left, top, n.w, n.h, 10);
      fillCardGradient(ctx, top, n.h, isHov || isSel ? '#1c2333' : '#141925', '#0f131c');
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = isHov || isSel ? 1.8 : 1.2;
      ctx.strokeStyle = isHov || isSel ? '#e2e8f0' : hexToRgba(n.color, 0.55);
      ctx.stroke();

      drawRoundedRect(ctx, left + 1, top + 7, 3, n.h - 14, 1.5);
      ctx.fillStyle = n.color;
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '600 11.8px Inter, "PingFang SC", sans-serif';
      ctx.fillStyle = '#f1f5f9';
      ctx.fillText(truncateToWidth(ctx, n.label, n.w - 24), left + 12, top + 22);

      // Colored branch/loop micro-pills!
      let bx = left + 12;
      const by = top + n.h - 21;
      const br = n.branchCount || 0;
      const lp = n.loopCount || 0;
      if (br > 0) {
        const txt = `◆ ${br}`;
        ctx.font = '600 9.5px Inter, sans-serif';
        const bw = ctx.measureText(txt).width + 10;
        drawRoundedRect(ctx, bx, by, bw, 15, 7.5);
        ctx.fillStyle = 'rgba(217, 145, 59, 0.18)';
        ctx.fill();
        ctx.fillStyle = '#f5be6b';
        ctx.textAlign = 'center';
        ctx.fillText(txt, bx + bw / 2, by + 7.8);
        bx += bw + 5;
      }
      if (lp > 0) {
        const txt = `↻ ${lp}`;
        ctx.font = '600 9.5px Inter, sans-serif';
        const bw = ctx.measureText(txt).width + 10;
        drawRoundedRect(ctx, bx, by, bw, 15, 7.5);
        ctx.fillStyle = 'rgba(139, 109, 232, 0.2)';
        ctx.fill();
        ctx.fillStyle = '#c4b5fd';
        ctx.textAlign = 'center';
        ctx.fillText(txt, bx + bw / 2, by + 7.8);
      }
      if (br === 0 && lp === 0) {
        ctx.font = '400 9.5px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#7e8aa0';
        ctx.fillText('顺序逻辑', left + 12, by + 7.5);
      }
      ctx.textAlign = 'right';
      ctx.font = '500 9.5px Inter, "PingFang SC", sans-serif';
      ctx.fillStyle = '#93c5fd';
      ctx.fillText('展开 ▸', left + n.w - 10, by + 7.5);
    } else {
      // Sleek compact `file` / `call` / `step` (CFG) card
      const accent = n.kind === 'call' ? '#60a5fa' : n.color;
      drawRoundedRect(ctx, left, top, n.w, n.h, 9);
      fillCardGradient(ctx, top, n.h, isHov || isSel ? '#1b2231' : '#131722', '#0f121a');
      ctx.fill();
      ctx.lineWidth = isHov || isSel ? 1.8 : 1.05;
      ctx.strokeStyle = isHov || isSel ? '#e2e8f0' : hexToRgba(accent, 0.44);
      ctx.stroke();

      drawRoundedRect(ctx, left + 1, top + 6, 3, n.h - 12, 1.5);
      ctx.fillStyle = accent;
      ctx.fill();

      let textStartX = left + 12;
      if (n.kind === 'file') {
        const iconR = 5.4;
        const icx = left + 17;
        const icy = n.y;
        const { left: il, top: it, w: iw, fold } = drawFileIconPath(ctx, icx, icy, iconR);
        ctx.fillStyle = n.hasInternal ? hexToRgba(accent, 0.92) : '#121620';
        ctx.fill();
        ctx.lineWidth = 0.85;
        ctx.strokeStyle = n.hasInternal ? 'rgba(7,8,10,0.65)' : hexToRgba(accent, 0.9);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(il + iw - fold, it);
        ctx.lineTo(il + iw - fold, it + fold);
        ctx.lineTo(il + iw, it + fold);
        ctx.closePath();
        ctx.fillStyle = 'rgba(7,8,10,0.35)';
        ctx.fill();
        textStartX = left + 27;
      }

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = '500 11px Inter, "PingFang SC", sans-serif';
      ctx.fillStyle = '#f1f5f9';
      const titleY = showDetail && n.sublabel ? top + n.h * 0.36 : n.kind === 'file' ? n.y : n.sublabel ? top + n.h * 0.37 : n.y;
      ctx.fillText(truncateToWidth(ctx, n.label, left + n.w - textStartX - 10), textStartX, titleY);

      if (n.sublabel && (n.kind !== 'file' || showDetail)) {
        ctx.font = '400 9.4px Inter, "PingFang SC", sans-serif';
        ctx.fillStyle = '#8590a3';
        ctx.fillText(truncateToWidth(ctx, n.sublabel, left + n.w - textStartX - 10), textStartX, top + n.h * 0.72);
      }

      if (n.hasLocalCallee) {
        ctx.font = '600 10.5px Inter, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillStyle = '#60a5fa';
        ctx.fillText('↗', left + n.w - 7, top + 13);
      }
    }

    ctx.restore();
  }

  // 4. Non-overlapping edge micro-pill labels (priority-sorted)
  const placedPills: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const sortedPills = [...edgePills].sort((a, b) => b.priority - a.priority);
  for (const p of sortedPills) {
    ctx.font = '500 9.5px Inter, "PingFang SC", sans-serif';
    const tw = ctx.measureText(p.text).width;
    const pw = tw + 12;
    const ph = 16;
    const box = { x1: p.x - pw / 2 - 2, y1: p.y - ph / 2 - 2, x2: p.x + pw / 2 + 2, y2: p.y + ph / 2 + 2 };
    if (p.priority < 10 && placedPills.some((b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2))) {
      continue;
    }
    placedPills.push(box);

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

  // 5. Zone Top Header Pills (clickable for collapse/expand)
  for (const z of layout.zones) {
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

  ctx.restore();
  return layout.zones;
}
