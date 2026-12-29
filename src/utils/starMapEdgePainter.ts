import { hexToRgba } from './palette';
import type { SimLink, SimNode, StarColorMode } from './starMapData';

export interface CircleBoundsLike {
  groupId: string;
  cx: number;
  cy: number;
  radius: number;
  color: string;
}

export interface HoverEdgePill {
  text: string;
  x: number;
  y: number;
  color: string;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpHex(hexA: string, hexB: string, t: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const parse = (hex: string) => {
    const clean = hex.replace('#', '');
    const full =
      clean.length === 3
        ? clean
            .split('')
            .map((c) => c + c)
            .join('')
        : clean;
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return [90, 155, 230];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [r1, g1, b1] = parse(hexA);
  const [r2, g2, b2] = parse(hexB);
  const toHex = (v: number) => clamp(v).toString(16).padStart(2, '0');
  return `#${toHex(lerp(r1, r2, t))}${toHex(lerp(g1, g2, t))}${toHex(lerp(b1, b2, t))}`;
}

export function drawRoundedBoxPath(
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

export function drawEdgeLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  k: number,
  color: string,
  alpha: number
) {
  const scale = Math.sqrt(k);
  ctx.save();
  ctx.font = `500 ${Math.max(9, 10 / scale)}px Inter, "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3.2 / scale;
  ctx.strokeStyle = 'rgba(7, 8, 10, 0.94)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = hexToRgba(color, alpha);
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function drawEdgePillLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  k: number,
  color: string,
  alpha: number
) {
  if (alpha <= 0.02) return;
  const scale = Math.sqrt(k);
  const fontSize = Math.max(8.8, 9.8 / scale);
  ctx.save();
  ctx.font = `500 ${fontSize}px Inter, "PingFang SC", sans-serif`;
  const textW = ctx.measureText(text).width;
  const padX = 7 / scale;
  const pillH = Math.max(15, 17 / scale);
  const pillW = textW + padX * 2;
  drawRoundedBoxPath(ctx, x - pillW / 2, y - pillH / 2, pillW, pillH, pillH / 2);
  ctx.fillStyle = `rgba(11, 14, 21, ${(0.9 * alpha).toFixed(3)})`;
  ctx.fill();
  ctx.lineWidth = 1 / scale;
  ctx.strokeStyle = hexToRgba(color, 0.52 * alpha);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = hexToRgba('#f1f5f9', Math.min(1, alpha * 1.02));
  ctx.fillText(text, x, y + 0.3 / scale);
  ctx.restore();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  endX: number,
  endY: number,
  angle: number,
  arrowLen: number,
  color: string,
  alpha: number
) {
  ctx.beginPath();
  ctx.setLineDash([]);
  ctx.moveTo(endX, endY);
  ctx.lineTo(endX - arrowLen * Math.cos(angle - Math.PI / 7), endY - arrowLen * Math.sin(angle - Math.PI / 7));
  ctx.lineTo(endX - arrowLen * Math.cos(angle + Math.PI / 7), endY - arrowLen * Math.sin(angle + Math.PI / 7));
  ctx.closePath();
  ctx.fillStyle = hexToRgba(color, Math.min(0.96, alpha + 0.18));
  ctx.fill();
}

function getEdgeStyle(
  l: SimLink,
  s: SimNode,
  t: SimNode,
  focusId: string | null,
  focusT: number,
  colorMode: StarColorMode,
  anyDimming: boolean,
  highlighted: boolean,
  isFlowOrQaEdge: boolean,
  k: number
) {
  const scale = Math.sqrt(k);
  const baseIdleAlpha = l.isModuleToModule ? 0.42 : l.kind === 'domain' ? 0.28 : 0.22;
  let alpha = anyDimming ? lerp(baseIdleAlpha, 0.05, focusT) : baseIdleAlpha;
  let strokeColor = s.baseColor;
  let lineWidth =
    (l.isModuleToModule ? Math.min(2.8, 1.15 + (l.weight || 1) * 0.22) : 0.85) / scale;
  let dashed = false;

  if (l.kind === 'circular') {
    strokeColor = '#e05252';
    dashed = true;
    alpha = anyDimming && !highlighted ? lerp(0.72, 0.14, focusT) : 0.72;
    lineWidth = 1.4 / scale;
  } else if (l.kind === 'reads') {
    strokeColor = '#56b6ae';
    dashed = true;
    alpha = anyDimming && !highlighted ? lerp(0.55, 0.08, focusT) : 0.55;
  } else if (l.kind === 'writes') {
    strokeColor = '#e09145';
    alpha = anyDimming && !highlighted ? lerp(0.65, 0.09, focusT) : 0.65;
    lineWidth = 1.25 / scale;
  } else if (l.kind === 'contains') {
    strokeColor = '#64748b';
    alpha = anyDimming && !highlighted ? lerp(0.22, 0.04, focusT) : 0.22;
  } else if (l.kind === 'external' || l.kind === 'semantic') {
    strokeColor = '#9d7cd8';
    dashed = true;
    alpha = anyDimming && !highlighted ? lerp(0.34, 0.06, focusT) : 0.34;
  } else if (colorMode === 'diff' && !l.isModuleToModule) {
    if (l.diffStatus === 'added') {
      strokeColor = '#5ab885';
      alpha = 0.82;
      lineWidth = 1.4 / scale;
    } else if (l.diffStatus === 'deleted') {
      strokeColor = '#d65c5c';
      dashed = true;
      alpha = 0.65;
    } else {
      strokeColor = '#475569';
      alpha = 0.12;
    }
  }

  if (isFlowOrQaEdge) {
    strokeColor = '#60a5fa';
    alpha = 0.94;
    lineWidth = 2.0 / scale;
    dashed = false;
  } else if (highlighted && focusId) {
    const targetColor =
      t.id === focusId && s.id !== focusId
        ? '#60a5fa'
        : s.id === focusId && t.id !== focusId
          ? '#e09145'
          : strokeColor;
    strokeColor = lerpHex(strokeColor, targetColor, focusT);
    alpha = lerp(baseIdleAlpha, 0.94, focusT);
    lineWidth = lerp(lineWidth, Math.max(lineWidth, 1.65 / scale), focusT);
    dashed = l.kind === 'circular' || l.kind === 'reads';
  }

  return { alpha, strokeColor, lineWidth, dashed };
}

export function drawBundledBoundaryEdges(params: {
  ctx: CanvasRenderingContext2D;
  links: SimLink[];
  outerCircleMap: Map<string, CircleBoundsLike>;
  nodeById: Map<string, SimNode>;
  focusId: string | null;
  focusT: number;
  anyDimming: boolean;
  showModuleEdgeLabels: boolean;
  k: number;
}): { bundledLinkIds: Set<string>; hoverPills: HoverEdgePill[] } {
  const { ctx, links, outerCircleMap, nodeById, focusId, focusT, anyDimming, showModuleEdgeLabels, k } = params;
  const bundleBuckets = new Map<string, { groupId: string; extId: string; outgoing: boolean; links: SimLink[] }>();
  for (const l of links) {
    if (!l.crossBoundaryFromGroup || !l.crossBoundaryToExternal) continue;
    if (!outerCircleMap.has(l.crossBoundaryFromGroup)) continue;
    const s = l.source as SimNode;
    const outgoing = s.expandedGroupId === l.crossBoundaryFromGroup;
    const key = outgoing
      ? `OUT:${l.crossBoundaryFromGroup}->${l.crossBoundaryToExternal}`
      : `IN:${l.crossBoundaryToExternal}->${l.crossBoundaryFromGroup}`;
    const bucket = bundleBuckets.get(key) || {
      groupId: l.crossBoundaryFromGroup,
      extId: l.crossBoundaryToExternal,
      outgoing,
      links: [],
    };
    bucket.links.push(l);
    bundleBuckets.set(key, bucket);
  }

  const bundledLinkIds = new Set<string>();
  const hoverPills: HoverEdgePill[] = [];
  const scale = Math.sqrt(k);

  for (const bucket of bundleBuckets.values()) {
    if (bucket.links.length < 2) continue;
    const circle = outerCircleMap.get(bucket.groupId);
    const extNode = nodeById.get(bucket.extId);
    if (!circle || !extNode || typeof extNode.x !== 'number' || typeof extNode.y !== 'number') continue;

    bucket.links.forEach((l) => bundledLinkIds.add(l.id));
    const dx = extNode.x - circle.cx;
    const dy = extNode.y - circle.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;

    const rimX = circle.cx + ux * circle.radius;
    const rimY = circle.cy + uy * circle.radius;
    const extEdgeX = extNode.x - ux * (extNode.radius + 5);
    const extEdgeY = extNode.y - uy * (extNode.radius + 5);
    const startX = bucket.outgoing ? rimX : extEdgeX;
    const startY = bucket.outgoing ? rimY : extEdgeY;
    const endX = bucket.outgoing ? extEdgeX : rimX;
    const endY = bucket.outgoing ? extEdgeY : rimY;

    const involvesExtFocus = Boolean(focusId) && focusId === extNode.id;
    const involvesInteriorFocus =
      Boolean(focusId) &&
      bucket.links.some((l) => (l.source as SimNode).id === focusId || (l.target as SimNode).id === focusId);
    const bundleFade = involvesInteriorFocus ? 1 - focusT : 1;
    if (bundleFade <= 0.03) continue;

    const bundleAlpha =
      (anyDimming && !involvesExtFocus ? lerp(0.42, 0.1, focusT) : involvesExtFocus ? lerp(0.42, 0.88, focusT) : 0.42) *
      bundleFade;
    const baseBundleColor = bucket.outgoing ? circle.color : extNode.baseColor;
    const bundleColor = involvesExtFocus
      ? lerpHex(baseBundleColor, bucket.outgoing ? '#60a5fa' : '#e09145', focusT)
      : baseBundleColor;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.strokeStyle = hexToRgba(bundleColor, bundleAlpha);
    ctx.lineWidth = Math.min(3.0, 1.2 + bucket.links.length * 0.16) / scale;
    ctx.stroke();

    drawArrowHead(ctx, endX, endY, Math.atan2(endY - startY, endX - startX), 7.5 / scale, bundleColor, bundleAlpha);

    const firstLabel = bucket.links.find((l) => l.label)?.label || '关联';
    const labelText = `${firstLabel.slice(0, 10)} ×${bucket.links.length}`;
    if (showModuleEdgeLabels) {
      if (!anyDimming || involvesExtFocus || bundleFade > 0.2) {
        drawEdgeLabel(
          ctx,
          labelText,
          (startX + endX) / 2,
          (startY + endY) / 2,
          k,
          '#cbd5e1',
          (involvesExtFocus ? lerp(0.72, 0.96, focusT) : anyDimming ? lerp(0.72, 0.15, focusT) : 0.72) * bundleFade
        );
      }
    } else if (involvesExtFocus && focusT > 0.04) {
      hoverPills.push({ text: labelText, x: (startX + endX) / 2, y: (startY + endY) / 2, color: bundleColor });
    }
    ctx.restore();
  }

  return { bundledLinkIds, hoverPills };
}

export function drawIndividualStarEdges(params: {
  ctx: CanvasRenderingContext2D;
  links: SimLink[];
  bundledLinkIds: Set<string>;
  focusId: string | null;
  focusT: number;
  colorMode: StarColorMode;
  anyDimming: boolean;
  hideHubEdges: boolean;
  showModuleEdgeLabels: boolean;
  hasFlowSpotlight: boolean;
  hasQaSpotlight: boolean;
  flowEdgePairs: Set<string>;
  qaSet: Set<string>;
  k: number;
  timeMs: number;
}): HoverEdgePill[] {
  const {
    ctx,
    links,
    bundledLinkIds,
    focusId,
    focusT,
    colorMode,
    anyDimming,
    hideHubEdges,
    showModuleEdgeLabels,
    hasFlowSpotlight,
    hasQaSpotlight,
    flowEdgePairs,
    qaSet,
    k,
    timeMs,
  } = params;

  const hoverPills: HoverEdgePill[] = [];
  const scale = Math.sqrt(k);
  const directedPairSet = new Set<string>();
  for (const l of links) {
    const s = l.source as SimNode;
    const t = l.target as SimNode;
    if (s?.id && t?.id) directedPairSet.add(`${s.id}->${t.id}`);
  }

  for (const l of links) {
    const s = l.source as SimNode;
    const t = l.target as SimNode;
    if (typeof s.x !== 'number' || typeof t.x !== 'number') continue;

    const isFlowEdge = hasFlowSpotlight && flowEdgePairs.has(`${s.id}->${t.id}`);
    const isQaEdge = hasQaSpotlight && qaSet.has(s.id) && qaSet.has(t.id);
    const isFocusEdge = Boolean(focusId) && (s.id === focusId || t.id === focusId);
    const highlighted = isFlowEdge || isQaEdge || (!hasFlowSpotlight && !hasQaSpotlight && isFocusEdge);

    if (bundledLinkIds.has(l.id) && !highlighted) continue;
    if (hideHubEdges && l.isBroadcastHubEdge && !highlighted) continue;

    const style = getEdgeStyle(l, s, t, focusId, focusT, colorMode, anyDimming, highlighted, isFlowEdge || isQaEdge, k);
    const dx = t.x! - s.x!;
    const dy = t.y! - s.y!;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;

    const sideShift = directedPairSet.has(`${t.id}->${s.id}`) ? 3.5 / scale : 0;
    const shiftX = -uy * sideShift;
    const shiftY = ux * sideShift;
    const startX = s.x! + ux * (s.radius + 2) + shiftX;
    const startY = s.y! + uy * (s.radius + 2) + shiftY;
    const endX = t.x! - ux * (t.radius + 5) + shiftX;
    const endY = t.y! - uy * (t.radius + 5) + shiftY;
    const midX = (startX + endX) / 2;
    const midY = (startY + endY) / 2;

    ctx.save();
    ctx.beginPath();
    if (style.dashed) ctx.setLineDash([4 / scale, 3 / scale]);
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.strokeStyle = hexToRgba(style.strokeColor, style.alpha);
    ctx.lineWidth = style.lineWidth;
    ctx.stroke();

    if (
      l.isModuleToModule ||
      l.kind === 'domain' ||
      highlighted ||
      isFlowEdge ||
      l.kind === 'reads' ||
      l.kind === 'writes' ||
      l.kind === 'circular' ||
      k > 0.95
    ) {
      drawArrowHead(ctx, endX, endY, Math.atan2(dy, dx), (l.isModuleToModule || isFlowEdge ? 7.5 : 5.2) / scale, style.strokeColor, style.alpha);
    }

    if (l.label) {
      if (l.isModuleToModule) {
        if (showModuleEdgeLabels && (highlighted || !anyDimming)) {
          drawEdgeLabel(ctx, l.label, midX, midY, k, '#cbd5e1', highlighted ? 0.94 : 0.62);
        } else if (!showModuleEdgeLabels && highlighted && !isFlowEdge) {
          hoverPills.push({ text: l.label, x: midX, y: midY, color: style.strokeColor });
        }
      } else if (highlighted && !isFlowEdge) {
        hoverPills.push({ text: l.label, x: midX, y: midY, color: style.strokeColor });
      }
    }

    if (isFlowEdge) {
      const prog = ((timeMs * 0.00055) % 1 + 1) % 1;
      ctx.beginPath();
      ctx.arc(startX + (endX - startX) * prog, startY + (endY - startY) * prog, 3.2 / scale, 0, Math.PI * 2);
      ctx.fillStyle = '#e2f1ff';
      ctx.fill();
    }
    ctx.restore();
  }

  return hoverPills;
}
