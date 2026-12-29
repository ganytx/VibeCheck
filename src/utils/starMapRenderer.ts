import { hexToRgba } from './palette';
import {
  computeConvexHull,
  drawHexagon,
  type SimLink,
  type SimNode,
  type StarColorMode,
  type StarViewLevel,
} from './starMapData';
import {
  drawBundledBoundaryEdges,
  drawEdgePillLabel,
  drawIndividualStarEdges,
  lerp,
} from './starMapEdgePainter';

export interface ExpandedCircleMetrics {
  groupId: string;
  name: string;
  color: string;
  cx: number;
  cy: number;
  radius: number;
  isSubCircle: boolean;
  parentGroupId?: string;
  members: SimNode[];
}

export interface ExpandedCircleHitbox {
  groupId: string;
  name: string;
  isSubCircle: boolean;
  cx: number;
  cy: number;
  radius: number;
  pillRect: { x: number; y: number; w: number; h: number };
}

export interface RenderFrameState {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  timeMs: number;
  cam: { x: number; y: number; k: number };
  nodes: SimNode[];
  links: SimLink[];
  viewLevel: StarViewLevel;
  colorMode: StarColorMode;
  showLabels: boolean;
  showModuleEdgeLabels?: boolean;
  showHulls: boolean;
  hideHubEdges: boolean;
  searchQuery: string;
  selectedClusterId: string | null;
  hoveredId: string | null;
  /** Immediate cursor hover (used only for subtle node ring feedback, NOT edge dimming/labels) */
  rawHoveredId?: string | null;
  /** Smooth 0..1 interpolation factor driving silky hover edge & dimming transitions */
  focusStrength?: number;
  /** Per-circle 0..1 open bloom progress for silky dashed-ring expansion */
  circleBloomProgress?: Map<string, number>;
  hoveredPillGroupId: string | null;
  selectedNodeId: string | null;
  flowStepMap: Map<string, number>;
  flowEdgePairs: Set<string>;
  qaSet: Set<string>;
  hasReplaySpotlight: boolean;
}

/**
 * Compute live bounding circles for BOTH inner secondary sub-circles AND outer domain circles.
 * Inner sub-circles are computed first so outer domain circles cleanly encompass them!
 */
export function computeExpandedCircleMetrics(nodes: SimNode[]): ExpandedCircleMetrics[] {
  const innerCircles: ExpandedCircleMetrics[] = [];
  const innerByGroup = new Map<string, SimNode[]>();

  for (const n of nodes) {
    if (!n.expandedSubGroupId || typeof n.x !== 'number' || typeof n.y !== 'number') continue;
    const list = innerByGroup.get(n.expandedSubGroupId) || [];
    list.push(n);
    innerByGroup.set(n.expandedSubGroupId, list);
  }

  const innerById = new Map<string, ExpandedCircleMetrics>();
  for (const [subId, members] of innerByGroup.entries()) {
    if (members.length < 2) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const m of members) {
      const mx = m.x ?? 0;
      const my = m.y ?? 0;
      minX = Math.min(minX, mx - m.radius);
      maxX = Math.max(maxX, mx + m.radius);
      minY = Math.min(minY, my - m.radius);
      maxY = Math.max(maxY, my + m.radius);
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    let maxDist = 0;
    for (const m of members) {
      const d = Math.hypot((m.x ?? 0) - cx, (m.y ?? 0) - cy) + m.radius;
      if (d > maxDist) maxDist = d;
    }
    const metric: ExpandedCircleMetrics = {
      groupId: subId,
      name: members[0].expandedSubGroupName || subId,
      color: members[0].expandedSubGroupColor || members[0].baseColor,
      cx,
      cy,
      radius: Math.max(44, maxDist + 18),
      isSubCircle: true,
      parentGroupId: members[0].expandedGroupId,
      members,
    };
    innerCircles.push(metric);
    innerById.set(subId, metric);
  }

  const outerCircles: ExpandedCircleMetrics[] = [];
  const outerByGroup = new Map<string, SimNode[]>();
  for (const n of nodes) {
    if (!n.expandedGroupId || typeof n.x !== 'number' || typeof n.y !== 'number') continue;
    const list = outerByGroup.get(n.expandedGroupId) || [];
    list.push(n);
    outerByGroup.set(n.expandedGroupId, list);
  }

  for (const [groupId, members] of outerByGroup.entries()) {
    if (members.length < 2) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const m of members) {
      const mx = m.x ?? 0;
      const my = m.y ?? 0;
      minX = Math.min(minX, mx - m.radius);
      maxX = Math.max(maxX, mx + m.radius);
      minY = Math.min(minY, my - m.radius);
      maxY = Math.max(maxY, my + m.radius);
    }
    for (const ic of innerById.values()) {
      if (ic.parentGroupId === groupId) {
        minX = Math.min(minX, ic.cx - ic.radius);
        maxX = Math.max(maxX, ic.cx + ic.radius);
        minY = Math.min(minY, ic.cy - ic.radius);
        maxY = Math.max(maxY, ic.cy + ic.radius);
      }
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    let maxDist = 0;
    for (const m of members) {
      const d = Math.hypot((m.x ?? 0) - cx, (m.y ?? 0) - cy) + m.radius;
      if (d > maxDist) maxDist = d;
    }
    for (const ic of innerById.values()) {
      if (ic.parentGroupId === groupId) {
        const d = Math.hypot(ic.cx - cx, ic.cy - cy) + ic.radius;
        if (d > maxDist) maxDist = d;
      }
    }
    outerCircles.push({
      groupId,
      name: members[0].expandedGroupName || groupId,
      color: members[0].expandedGroupColor || members[0].baseColor,
      cx,
      cy,
      radius: Math.max(60, maxDist + 24),
      isSubCircle: false,
      members,
    });
  }

  return [...outerCircles, ...innerCircles];
}

export function drawFileIconPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  pad = 0
): { left: number; top: number; w: number; h: number; fold: number } {
  const w = r * 1.65 + pad * 2;
  const h = r * 2.0 + pad * 2;
  const left = cx - w / 2;
  const top = cy - h / 2;
  const fold = Math.min(w * 0.36, r * 0.54 + pad * 0.25);
  const cr = Math.min(2.8, r * 0.28 + pad * 0.35);

  ctx.beginPath();
  ctx.moveTo(left + cr, top);
  ctx.lineTo(left + w - fold, top);
  ctx.lineTo(left + w, top + fold);
  ctx.lineTo(left + w, top + h - cr);
  ctx.quadraticCurveTo(left + w, top + h, left + w - cr, top + h);
  ctx.lineTo(left + cr, top + h);
  ctx.quadraticCurveTo(left, top + h, left, top + h - cr);
  ctx.lineTo(left, top + cr);
  ctx.quadraticCurveTo(left, top, left + cr, top);
  ctx.closePath();

  return { left, top, w, h, fold };
}

function drawDiamondPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  const d = r * 1.12;
  ctx.beginPath();
  ctx.moveTo(cx, cy - d);
  ctx.lineTo(cx + d, cy);
  ctx.lineTo(cx, cy + d);
  ctx.lineTo(cx - d, cy);
  ctx.closePath();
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

function drawExpandedDashedCircles(
  ctx: CanvasRenderingContext2D,
  circles: ExpandedCircleMetrics[],
  k: number,
  hoveredPillGroupId: string | null,
  anyDimming: boolean,
  circleBloomProgress?: Map<string, number>
) {
  const scale = Math.sqrt(k);
  for (const c of circles) {
    const rawT = Math.max(0, Math.min(1, circleBloomProgress?.get(c.groupId) ?? 1));
    const eased = 1 - Math.pow(1 - rawT, 3);
    const drawRadius = lerp(Math.min(34, c.radius), c.radius, eased);
    const bloomAlpha = Math.max(0.15, eased);
    const isHovered = hoveredPillGroupId === c.groupId;
    const baseAlpha = (anyDimming && !isHovered ? 0.32 : 1) * bloomAlpha;

    ctx.save();
    ctx.beginPath();
    ctx.arc(c.cx, c.cy, drawRadius, 0, Math.PI * 2);
    const fillBase = c.isSubCircle ? (isHovered ? 0.095 : 0.055) : isHovered ? 0.065 : 0.03;
    ctx.fillStyle = hexToRgba(c.color, fillBase * baseAlpha);
    ctx.fill();

    if (c.isSubCircle) {
      ctx.setLineDash([5 / scale, 4 / scale]);
      ctx.lineWidth = (isHovered ? 1.8 : 1.2) / scale;
      ctx.strokeStyle = hexToRgba(c.color, (isHovered ? 0.9 : 0.56) * baseAlpha);
    } else {
      ctx.setLineDash([9 / scale, 6 / scale]);
      ctx.lineWidth = (isHovered ? 2.1 : 1.45) / scale;
      ctx.strokeStyle = hexToRgba(c.color, (isHovered ? 0.92 : 0.62) * baseAlpha);
    }
    ctx.stroke();
    ctx.restore();
  }
}

function drawExpandedCircleHeaderPills(
  ctx: CanvasRenderingContext2D,
  circles: ExpandedCircleMetrics[],
  k: number,
  hoveredPillGroupId: string | null,
  circleBloomProgress?: Map<string, number>
): ExpandedCircleHitbox[] {
  const hitboxes: ExpandedCircleHitbox[] = [];
  const scale = Math.sqrt(k);

  for (const c of circles) {
    const rawT = Math.max(0, Math.min(1, circleBloomProgress?.get(c.groupId) ?? 1));
    const eased = 1 - Math.pow(1 - rawT, 3);
    const drawRadius = lerp(Math.min(34, c.radius), c.radius, eased);
    const isHovered = hoveredPillGroupId === c.groupId;
    const fontSize = Math.min(14 / k, Math.max(9.5, (c.isSubCircle ? 10.5 : 11.5) / scale));
    const closeFontSize = Math.min(12 / k, Math.max(8.5, 9.5 / scale));

    ctx.save();
    ctx.globalAlpha = Math.max(0.15, eased);
    ctx.font = `600 ${fontSize}px Inter, "PingFang SC", sans-serif`;
    const nameW = ctx.measureText(c.name).width;
    ctx.font = `500 ${closeFontSize}px Inter, "PingFang SC", sans-serif`;
    const closeText = '· 收起';
    const closeW = ctx.measureText(closeText).width;

    const dotR = (c.isSubCircle ? 2.6 : 3.2) / scale;
    const padX = (c.isSubCircle ? 8 : 10) / scale;
    const gap = 5.5 / scale;
    const pillH = Math.max(18, (c.isSubCircle ? 19 : 22) / scale);
    const pillW = padX * 2 + dotR * 2 + gap + nameW + gap + closeW;
    const pillX = c.cx - pillW / 2;
    const pillY = c.cy - drawRadius - pillH / 2;

    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
    ctx.fillStyle = isHovered ? 'rgba(26, 33, 50, 0.97)' : 'rgba(15, 17, 23, 0.94)';
    ctx.fill();
    ctx.lineWidth = (isHovered ? 1.5 : 1.05) / scale;
    ctx.strokeStyle = hexToRgba(c.color, isHovered ? 0.95 : c.isSubCircle ? 0.52 : 0.62);
    ctx.stroke();

    const midY = pillY + pillH / 2;
    let curX = pillX + padX + dotR;

    ctx.beginPath();
    ctx.arc(curX, midY, dotR, 0, Math.PI * 2);
    ctx.fillStyle = c.color;
    ctx.fill();
    curX += dotR + gap;

    ctx.font = `600 ${fontSize}px Inter, "PingFang SC", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(c.name, curX, midY + 0.3 / scale);
    curX += nameW + gap;

    ctx.font = `500 ${closeFontSize}px Inter, "PingFang SC", sans-serif`;
    ctx.fillStyle = isHovered ? '#93c5fd' : '#8b95a7';
    ctx.fillText(closeText, curX, midY + 0.3 / scale);
    ctx.restore();

    hitboxes.push({
      groupId: c.groupId,
      name: c.name,
      isSubCircle: c.isSubCircle,
      cx: c.cx,
      cy: c.cy,
      radius: c.radius,
      pillRect: { x: pillX, y: pillY, w: pillW, h: pillH },
    });
  }

  return hitboxes;
}

function drawClusterHulls(
  ctx: CanvasRenderingContext2D,
  nodes: SimNode[],
  k: number,
  selectedClusterId: string | null
) {
  const groups = new Map<string, SimNode[]>();
  for (const n of nodes) {
    if (n.kind !== 'file' || n.expandedGroupId) continue;
    const list = groups.get(n.clusterId) || [];
    list.push(n);
    groups.set(n.clusterId, list);
  }

  for (const [cid, list] of groups.entries()) {
    if (list.length < 2) continue;
    const color = list[0].baseColor;
    const pts = list.map((n) => ({ x: n.x ?? 0, y: n.y ?? 0 }));
    const hullPts = list.length === 2 ? pts : computeConvexHull(pts);
    const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
    const cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    const dim = Boolean(selectedClusterId) && selectedClusterId !== cid;

    ctx.save();
    if (hullPts.length === 2) {
      ctx.beginPath();
      ctx.moveTo(hullPts[0].x, hullPts[0].y);
      ctx.lineTo(hullPts[1].x, hullPts[1].y);
      ctx.lineWidth = 44;
      ctx.lineCap = 'round';
      ctx.strokeStyle = hexToRgba(color, dim ? 0.015 : 0.055);
      ctx.stroke();
    } else {
      const expanded = hullPts.map((p) => {
        const dx = p.x - cx;
        const dy = p.y - cy;
        const dist = Math.hypot(dx, dy) || 1;
        return { x: p.x + (dx / dist) * 28, y: p.y + (dy / dist) * 28 };
      });
      ctx.beginPath();
      expanded.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = hexToRgba(color, dim ? 0.015 : 0.04);
      ctx.fill();
      ctx.lineWidth = 1 / k;
      ctx.strokeStyle = hexToRgba(color, dim ? 0.04 : 0.16);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawBubbleNode(
  ctx: CanvasRenderingContext2D,
  n: SimNode,
  colorMode: StarColorMode,
  alpha: number,
  k: number,
  isActive: boolean,
  isQaTarget: boolean
) {
  const scale = Math.sqrt(k);
  let ringColor = n.baseColor;
  if (colorMode === 'shishan') {
    ringColor = n.shishanScore >= 65 ? '#d64545' : n.shishanScore >= 38 ? '#d4943e' : '#3d5870';
  } else if (colorMode === 'diff') {
    ringColor = n.diffStatus === 'modified' ? '#e09145' : '#3d4554';
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(n.x!, n.y!, n.radius, 0, Math.PI * 2);
  ctx.fillStyle = hexToRgba(ringColor, alpha * (isActive ? 0.16 : n.isSubCircle ? 0.11 : 0.09));
  ctx.fill();
  ctx.lineWidth = (isActive || isQaTarget ? 2.1 : n.isSubCircle ? 1.15 : 1.3) / scale;
  ctx.strokeStyle = hexToRgba(
    isQaTarget ? '#60a5fa' : ringColor,
    alpha * (isActive || isQaTarget ? 0.95 : 0.56)
  );
  ctx.stroke();

  if (n.memberDots) {
    for (const dot of n.memberDots) {
      const dx = n.x! + Math.cos(dot.angle) * n.radius * dot.distRatio;
      const dy = n.y! + Math.sin(dot.angle) * n.radius * dot.distRatio;
      const dotColor =
        dot.shishanScore >= 65
          ? '#e05252'
          : dot.diffStatus === 'added'
            ? '#5ab885'
            : dot.diffStatus === 'modified'
              ? '#e09145'
              : ringColor;
      ctx.beginPath();
      ctx.arc(dx, dy, n.isSubCircle ? 2.4 : 2.9, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(dotColor, alpha * 0.72);
      ctx.fill();
    }
  }

  const titleSize = Math.min(15 / k, Math.max(9.5, (n.isSubCircle ? 10.5 : 12) / scale));
  ctx.font = `600 ${titleSize}px Inter, "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(1.6, 2.8 / k);
  ctx.strokeStyle = 'rgba(7, 8, 10, 0.92)';
  ctx.strokeText(n.label, n.x!, n.y! - (n.isSubCircle ? 5 : 6));
  ctx.fillStyle = hexToRgba('#f3f5f9', alpha);
  ctx.fillText(n.label, n.x!, n.y! - (n.isSubCircle ? 5 : 6));

  ctx.font = `500 ${Math.min(12 / k, Math.max(8.5, (n.isSubCircle ? 8.8 : 9.6) / scale))}px Inter, sans-serif`;
  const countUnit = n.kind === 'symgroup' ? '个元素' : '个文件';
  ctx.strokeText(`${n.degree} ${countUnit}`, n.x!, n.y! + (n.isSubCircle ? 8.5 : 10));
  ctx.fillStyle = hexToRgba('#9ba1ad', alpha * 0.9);
  ctx.fillText(`${n.degree} ${countUnit}`, n.x!, n.y! + (n.isSubCircle ? 8.5 : 10));
  ctx.restore();
}

function drawStarNode(
  ctx: CanvasRenderingContext2D,
  n: SimNode,
  viewLevel: StarViewLevel,
  colorMode: StarColorMode,
  alpha: number,
  k: number,
  focused: boolean,
  isActive: boolean,
  isQaTarget: boolean,
  flowStepNum?: number
) {
  const scale = Math.sqrt(k);
  const screenRadius = n.radius * k;
  let fillHex = n.baseColor;
  if (viewLevel !== 'drilldown') {
    if (colorMode === 'diff') {
      fillHex =
        n.diffStatus === 'added'
          ? '#5ab885'
          : n.diffStatus === 'modified'
            ? '#e09145'
            : n.diffStatus === 'deleted'
              ? '#d65c5c'
              : '#353c49';
    } else if (colorMode === 'shishan') {
      fillHex =
        n.shishanScore >= 65 || n.inCycle
          ? '#d64545'
          : n.shishanScore >= 38
            ? '#d4943e'
            : '#3d5870';
    }
  } else if (colorMode === 'shishan' && n.shishanScore >= 50) {
    fillHex = '#d64545';
  }

  const ringStroke =
    isActive || flowStepNum || isQaTarget
      ? flowStepNum || isQaTarget
        ? 'rgba(96, 165, 250, 0.95)'
        : 'rgba(226, 232, 240, 0.92)'
      : viewLevel !== 'drilldown' && focused && colorMode === 'cluster'
        ? n.inCycle || n.shishanScore >= 65
          ? 'rgba(214, 69, 69, 0.85)'
          : n.diffStatus === 'added'
            ? 'rgba(90, 184, 133, 0.82)'
            : null
        : null;
  const ringWidth = (isActive || flowStepNum || isQaTarget ? 1.8 : 1.3) / scale;

  ctx.save();
  if (n.kind === 'file') {
    const hasInternal = (n.rawFile?.symbols.length || 0) > 0;
    if (ringStroke) {
      drawFileIconPath(ctx, n.x!, n.y!, n.radius, 3.0 / scale);
      ctx.strokeStyle = ringStroke;
      ctx.lineWidth = ringWidth;
      ctx.stroke();
    }
    const { left, top, w, h, fold } = drawFileIconPath(ctx, n.x!, n.y!, n.radius);
    if (hasInternal) {
      // Expandable code file: solid colored document with internal structure lines & subtle `+` badge
      ctx.fillStyle = hexToRgba(fillHex, alpha);
      ctx.fill();
      ctx.lineWidth = 0.95 / scale;
      ctx.strokeStyle = 'rgba(7, 8, 10, 0.86)';
      ctx.stroke();

      if (screenRadius >= 5.5) {
        const lineX1 = left + w * 0.22;
        const lineX2 = left + w * 0.72;
        ctx.strokeStyle = 'rgba(7, 8, 10, 0.45)';
        ctx.lineWidth = Math.max(0.8, 1.05 / scale);
        ctx.lineCap = 'round';
        [0.42, 0.58, 0.74].forEach((ratio, idx) => {
          const ly = top + h * ratio;
          const endX = idx === 2 ? left + w * 0.54 : lineX2;
          ctx.beginPath();
          ctx.moveTo(lineX1, ly);
          ctx.lineTo(endX, ly);
          ctx.stroke();
        });
      }
    } else {
      // Non-decomposable / config / doc file: hollow matte dark document with colored outline
      ctx.fillStyle = hexToRgba('#11141c', Math.max(0.55, alpha));
      ctx.fill();
      ctx.lineWidth = 1.45 / scale;
      ctx.strokeStyle = hexToRgba(fillHex, alpha);
      ctx.stroke();
    }

    // Crisp folded top-right dog-ear corner
    ctx.beginPath();
    ctx.moveTo(left + w - fold, top);
    ctx.lineTo(left + w - fold, top + fold);
    ctx.lineTo(left + w, top + fold);
    ctx.closePath();
    ctx.fillStyle = hasInternal ? 'rgba(7, 8, 10, 0.34)' : hexToRgba(fillHex, alpha * 0.3);
    ctx.fill();
    ctx.strokeStyle = hasInternal ? 'rgba(255, 255, 255, 0.28)' : hexToRgba(fillHex, alpha * 0.6);
    ctx.lineWidth = 0.7 / scale;
    ctx.stroke();

    // Small crisp `+` expandable indicator dot on bottom-right corner
    if (hasInternal && screenRadius >= 7) {
      const bx = left + w - 1.2 / scale;
      const by = top + h - 1.2 / scale;
      const br = Math.max(2.6, 3.6 / scale);
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fillStyle = '#0c1018';
      ctx.fill();
      ctx.lineWidth = 0.9 / scale;
      ctx.strokeStyle = hexToRgba(fillHex, Math.max(0.75, alpha));
      ctx.stroke();
      const cross = br * 0.52;
      ctx.beginPath();
      ctx.moveTo(bx - cross, by);
      ctx.lineTo(bx + cross, by);
      ctx.moveTo(bx, by - cross);
      ctx.lineTo(bx, by + cross);
      ctx.strokeStyle = '#e6edf7';
      ctx.lineWidth = 0.95 / scale;
      ctx.stroke();
    }
  } else if (n.kind === 'class') {
    if (ringStroke) {
      drawHexagon(ctx, n.x!, n.y!, n.radius + 3.2 / scale);
      ctx.strokeStyle = ringStroke;
      ctx.lineWidth = ringWidth;
      ctx.stroke();
    }
    drawHexagon(ctx, n.x!, n.y!, n.radius);
    ctx.fillStyle = hexToRgba(fillHex, alpha);
    ctx.fill();
    ctx.lineWidth = 1.1 / scale;
    ctx.strokeStyle = 'rgba(7, 8, 10, 0.86)';
    ctx.stroke();
    drawHexagon(ctx, n.x!, n.y!, n.radius * 0.58);
    ctx.lineWidth = 0.8 / scale;
    ctx.strokeStyle = 'rgba(7, 8, 10, 0.38)';
    ctx.stroke();
    if (!flowStepNum && screenRadius >= 6.5) {
      ctx.font = `700 ${n.radius * 0.92}px Inter, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#07080a';
      ctx.fillText('C', n.x!, n.y! + n.radius * 0.04);
    }
  } else if (n.kind === 'variable') {
    if (ringStroke) {
      drawDiamondPath(ctx, n.x!, n.y!, n.radius + 3.0 / scale);
      ctx.strokeStyle = ringStroke;
      ctx.lineWidth = ringWidth;
      ctx.stroke();
    }
    drawDiamondPath(ctx, n.x!, n.y!, n.radius);
    ctx.fillStyle = '#0c1215';
    ctx.fill();
    ctx.lineWidth = 1.8 / scale;
    ctx.strokeStyle = hexToRgba(fillHex, alpha);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(n.x!, n.y!, n.radius * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(fillHex, alpha);
    ctx.fill();
  } else if (n.kind === 'external') {
    if (ringStroke) {
      ctx.beginPath();
      ctx.arc(n.x!, n.y!, n.radius + 3.2 / scale, 0, Math.PI * 2);
      ctx.strokeStyle = ringStroke;
      ctx.lineWidth = ringWidth;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.setLineDash([3, 2.5]);
    ctx.arc(n.x!, n.y!, n.radius, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(fillHex, alpha * 0.22);
    ctx.fill();
    ctx.lineWidth = 1.1 / scale;
    ctx.strokeStyle = hexToRgba(fillHex, alpha);
    ctx.stroke();
    if (!flowStepNum && screenRadius >= 6.5) {
      ctx.setLineDash([]);
      ctx.font = `600 ${n.radius * 1.0}px Inter, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = hexToRgba('#e2e8f0', alpha);
      ctx.fillText('↗', n.x!, n.y! + n.radius * 0.03);
    }
  } else {
    // function / method
    if (ringStroke) {
      ctx.beginPath();
      ctx.arc(n.x!, n.y!, n.radius + 3.2 / scale, 0, Math.PI * 2);
      ctx.strokeStyle = ringStroke;
      ctx.lineWidth = ringWidth;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(n.x!, n.y!, n.radius, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(fillHex, alpha);
    ctx.fill();
    ctx.lineWidth = 0.9 / scale;
    ctx.strokeStyle = 'rgba(7, 8, 10, 0.86)';
    ctx.stroke();
    if (!flowStepNum && screenRadius >= 6.5) {
      ctx.font = `italic 700 ${n.radius * 1.08}px Georgia, "Times New Roman", serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#07080a';
      ctx.fillText('ƒ', n.x!, n.y! + n.radius * 0.04);
    }
  }

  if (flowStepNum) {
    ctx.font = `700 ${Math.min(13 / k, Math.max(9.5, 10.5 / scale))}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#07080a';
    ctx.fillText(String(flowStepNum), n.x!, n.y! + 0.5);
  }
  ctx.restore();
}

function drawSmartLabels(
  state: RenderFrameState,
  isNodeFocused: (n: SimNode) => boolean,
  focusId: string | null
) {
  const {
    ctx,
    nodes,
    cam,
    showLabels,
    colorMode,
    hoveredId,
    selectedNodeId,
    flowStepMap,
    qaSet,
    hasReplaySpotlight,
  } = state;

  const starNodes = nodes.filter(
    (n) =>
      n.kind !== 'domain' &&
      n.kind !== 'symgroup' &&
      typeof n.x === 'number' &&
      typeof n.y === 'number'
  );
  if (starNodes.length === 0) return;

  const fontSize = Math.max(8.5 / cam.k, Math.min(13.5 / cam.k, 11.2 / Math.pow(cam.k, 0.88)));
  const subFontSize = Math.max(7.5 / cam.k, Math.min(11.5 / cam.k, 9.4 / Math.pow(cam.k, 0.88)));
  const nodePad = 2 / cam.k;
  const strokeW = Math.max(1.6, 2.8 / cam.k);
  ctx.textBaseline = 'middle';

  // Seed collision map with ALL visible node circles so no label ever sits on top of another icon
  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = nodes
    .filter((n) => typeof n.x === 'number' && typeof n.y === 'number')
    .map((n) => ({
      x1: n.x! - n.radius - nodePad,
      y1: n.y! - n.radius - nodePad,
      x2: n.x! + n.radius + nodePad,
      y2: n.y! + n.radius + nodePad,
    }));

  const collides = (b: { x1: number; y1: number; x2: number; y2: number }) =>
    placed.some((p) => !(b.x2 < p.x1 || b.x1 > p.x2 || b.y2 < p.y1 || b.y1 > p.y2));

  const prioritySorted = [...starNodes].sort((a, b) => {
    const score = (n: SimNode) =>
      (hoveredId === n.id ? 1000 : 0) +
      (selectedNodeId === n.id ? 800 : 0) +
      (flowStepMap.has(n.id) || qaSet.has(n.id) ? 600 : 0) +
      (n.isStandaloneSingle ? 280 : 0) +
      (n.internalRank === 0 ? 180 : n.internalRank === 1 ? 80 : 0) +
      n.radius * 8;
    return score(b) - score(a);
  });

  for (const n of prioritySorted) {
    const focused = isNodeFocused(n);
    const flowStepNum = flowStepMap.get(n.id);
    const forceShow =
      hoveredId === n.id ||
      selectedNodeId === n.id ||
      Boolean(flowStepNum) ||
      qaSet.has(n.id);
    const showByZoom =
      showLabels &&
      focused &&
      (Boolean(n.isStandaloneSingle) ||
        Boolean(n.expandedGroupId) ||
        cam.k >= 0.65 ||
        n.radius >= 9.5 ||
        starNodes.length <= 28 ||
        Boolean(focusId));
    if (!forceShow && !showByZoom) continue;

    const diffTag =
      (colorMode === 'diff' || hasReplaySpotlight) && n.diffStatus !== 'unchanged'
        ? n.diffStatus === 'added'
          ? ' +新'
          : n.diffStatus === 'deleted'
            ? ' -删'
            : n.linesAdded || n.linesDeleted
              ? ` +${n.linesAdded || 0}/-${n.linesDeleted || 0}`
              : ' ~改'
        : '';
    const staleTag = n.aiStale && !hasReplaySpotlight ? ' ·待重读' : '';
    const labelText = flowStepNum ? `${flowStepNum}. ${n.label}` : `${n.label}${diffTag}${staleTag}`;
    const roleText = n.isStandaloneSingle && n.roleAnnotation ? n.roleAnnotation : '';

    ctx.font = `500 ${fontSize}px Inter, -apple-system, sans-serif`;
    const primaryW = ctx.measureText(labelText).width;
    let roleW = 0;
    if (roleText) {
      ctx.font = `400 ${subFontSize}px Inter, "PingFang SC", sans-serif`;
      roleW = ctx.measureText(roleText).width;
    }

    const textW = Math.max(primaryW, roleW);
    const lineGap = fontSize * 1.18;
    const boxH = roleText ? fontSize * 1.18 + subFontSize * 1.22 : fontSize * 1.22;
    const gap = 5 / cam.k;

    // Prefer clean bottom/top placement inside dense circles to reduce horizontal collisions
    const candidates = [
      {
        x: n.x!,
        y: n.y! + n.radius + gap + fontSize * 0.45,
        align: 'center' as CanvasTextAlign,
        box: {
          x1: n.x! - textW / 2 - 2,
          y1: n.y! + n.radius + gap - 1,
          x2: n.x! + textW / 2 + 2,
          y2: n.y! + n.radius + gap + boxH,
        },
      },
      {
        x: n.x!,
        y: n.y! - n.radius - gap - (roleText ? lineGap : fontSize * 0.45),
        align: 'center' as CanvasTextAlign,
        box: {
          x1: n.x! - textW / 2 - 2,
          y1: n.y! - n.radius - gap - boxH,
          x2: n.x! + textW / 2 + 2,
          y2: n.y! - n.radius - gap + 1,
        },
      },
      {
        x: n.x! + n.radius + gap,
        y: roleText ? n.y! - subFontSize * 0.45 : n.y!,
        align: 'left' as CanvasTextAlign,
        box: {
          x1: n.x! + n.radius + gap - 2,
          y1: n.y! - boxH / 2,
          x2: n.x! + n.radius + gap + textW + 4,
          y2: n.y! + boxH / 2,
        },
      },
      {
        x: n.x! - n.radius - gap,
        y: roleText ? n.y! - subFontSize * 0.45 : n.y!,
        align: 'right' as CanvasTextAlign,
        box: {
          x1: n.x! - n.radius - gap - textW - 4,
          y1: n.y! - boxH / 2,
          x2: n.x! - n.radius - gap + 2,
          y2: n.y! + boxH / 2,
        },
      },
    ];

    // Strict collision avoidance at low zoom; ALWAYS show labels on hover/select/spotlight or zoomed-in!
    const chosen =
      candidates.find((c) => !collides(c.box)) || (forceShow || cam.k >= 1.5 ? candidates[0] : null);
    if (!chosen) continue;
    placed.push(chosen.box);

    ctx.save();
    ctx.textAlign = chosen.align;
    ctx.font = `500 ${fontSize}px Inter, -apple-system, sans-serif`;
    ctx.lineWidth = strokeW;
    ctx.strokeStyle = 'rgba(7, 8, 10, 0.94)';
    ctx.strokeText(labelText, chosen.x, chosen.y);
    ctx.fillStyle = forceShow
      ? '#f8fafc'
      : focused
        ? 'rgba(226, 232, 240, 0.9)'
        : 'rgba(148, 163, 184, 0.25)';
    ctx.fillText(labelText, chosen.x, chosen.y);

    if (roleText) {
      ctx.font = `400 ${subFontSize}px Inter, "PingFang SC", sans-serif`;
      ctx.lineWidth = strokeW * 0.85;
      ctx.strokeStyle = 'rgba(7, 8, 10, 0.92)';
      ctx.strokeText(roleText, chosen.x, chosen.y + lineGap);
      ctx.fillStyle = focused ? 'rgba(155, 174, 202, 0.88)' : 'rgba(148, 163, 184, 0.28)';
      ctx.fillText(roleText, chosen.x, chosen.y + lineGap);
    }
    ctx.restore();
  }
}

export function renderStarMapFrame(state: RenderFrameState): ExpandedCircleHitbox[] {
  const {
    ctx,
    width,
    height,
    timeMs,
    cam,
    nodes,
    links,
    viewLevel,
    colorMode,
    showHulls,
    showModuleEdgeLabels = true,
    hideHubEdges,
    searchQuery,
    selectedClusterId,
    hoveredId,
    rawHoveredId,
    focusStrength,
    hoveredPillGroupId,
    selectedNodeId,
    flowStepMap,
    flowEdgePairs,
    qaSet,
    hasReplaySpotlight,
  } = state;

  ctx.fillStyle = '#07080a';
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(cam.x, cam.y);
  ctx.scale(cam.k, cam.k);

  const visibleNodeIds = new Set(nodes.map((n) => n.id));
  const focusId =
    hoveredId && visibleNodeIds.has(hoveredId)
      ? hoveredId
      : selectedNodeId && visibleNodeIds.has(selectedNodeId)
        ? selectedNodeId
        : null;
  const neighborSet = new Set<string>();
  if (focusId) {
    neighborSet.add(focusId);
    for (const l of links) {
      const s = (l.source as SimNode).id;
      const t = (l.target as SimNode).id;
      if (s === focusId) neighborSet.add(t);
      if (t === focusId) neighborSet.add(s);
    }
  }

  const q = searchQuery.trim().toLowerCase();
  const hasFlowSpotlight = flowStepMap.size > 0;
  const hasQaSpotlight = qaSet.size > 0;
  const hasSearch = q.length > 0;
  const hasClusterFilter = Boolean(selectedClusterId) && viewLevel !== 'drilldown';

  const isNodeFocused = (n: SimNode): boolean => {
    if (hasFlowSpotlight) return flowStepMap.has(n.id);
    if (hasQaSpotlight) return qaSet.has(n.id);
    if (hasReplaySpotlight) return n.diffStatus !== 'unchanged';
    if (hasSearch) {
      return (
        n.id.toLowerCase().includes(q) ||
        n.label.toLowerCase().includes(q) ||
        n.summary.toLowerCase().includes(q) ||
        Boolean(n.rawDomain?.fileIds.some((fid) => fid.toLowerCase().includes(q)))
      );
    }
    if (hasClusterFilter) return (n.rawFile?.directory || '(root)') === selectedClusterId;
    if (focusId) return neighborSet.has(n.id);
    return true;
  };

  const anyDimming =
    hasFlowSpotlight || hasQaSpotlight || hasReplaySpotlight || hasSearch || hasClusterFilter || Boolean(focusId);
  const hardDimming =
    hasFlowSpotlight || hasQaSpotlight || hasReplaySpotlight || hasSearch || hasClusterFilter;
  const focusT = focusId && !hardDimming ? Math.max(0, Math.min(1, focusStrength ?? 1)) : 1;

  // 1. Nested dashed circles (outer domains first, inner secondary sub-circles on top)
  const expandedCircles = computeExpandedCircleMetrics(nodes);
  const outerCircleMap = new Map<string, ExpandedCircleMetrics>();
  for (const c of expandedCircles) {
    if (!c.isSubCircle) outerCircleMap.set(c.groupId, c);
  }
  drawExpandedDashedCircles(ctx, expandedCircles, cam.k, hoveredPillGroupId, anyDimming, state.circleBloomProgress);

  if (showHulls && viewLevel !== 'drilldown' && !hasFlowSpotlight && expandedCircles.length === 0) {
    drawClusterHulls(ctx, nodes, cam.k, selectedClusterId);
  }

  // 2. Cross-boundary edge bundling & individual straight edges
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const scale = Math.sqrt(cam.k);
  const { bundledLinkIds, hoverPills: bundleHoverPills } = drawBundledBoundaryEdges({
    ctx,
    links,
    outerCircleMap,
    nodeById,
    focusId,
    focusT,
    anyDimming,
    showModuleEdgeLabels,
    k: cam.k,
  });

  const edgeHoverPills = drawIndividualStarEdges({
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
    k: cam.k,
    timeMs,
  });
  const hoverFileEdgeLabels = [...bundleHoverPills, ...edgeHoverPills];

  // 4. Nodes (compact bubbles + secondary sub-circles + expanded/standalone stars)
  for (const n of nodes) {
    if (typeof n.x !== 'number' || typeof n.y !== 'number') continue;
    const focused = isNodeFocused(n);
    const isActive = rawHoveredId === n.id || hoveredId === n.id || selectedNodeId === n.id;
    const isQaTarget = qaSet.has(n.id);
    if (n.kind === 'domain' || n.kind === 'symgroup') {
      const bAlpha = anyDimming && !focused ? lerp(1, 0.18, focusT) : 1;
      drawBubbleNode(ctx, n, colorMode, bAlpha, cam.k, isActive, isQaTarget);
    } else {
      const baseAlpha = n.diffStatus === 'deleted' ? 0.45 : 0.94;
      const alpha = anyDimming && !focused ? lerp(baseAlpha, 0.16, focusT) : baseAlpha;
      drawStarNode(ctx, n, viewLevel, colorMode, alpha, cam.k, focused, isActive, isQaTarget, flowStepMap.get(n.id));
    }
  }

  // 5. Smart non-overlapping labels for file/symbol stars + standalone role annotations
  drawSmartLabels(state, isNodeFocused, focusId);

  // 6. Hovered file-edge labels rendered smoothly inside micro-pills (gentle fade + lift)
  const pillAlpha = Math.pow(focusT, 1.2) * 0.96;
  const pillLiftY = (1 - focusT) * (5 / scale);
  for (const el of hoverFileEdgeLabels.slice(0, 14)) {
    drawEdgePillLabel(ctx, el.text, el.x, el.y + pillLiftY, cam.k, el.color, pillAlpha);
  }

  // 7. Top collapse pills on dashed enclosing circles (drawn last so always clickable & legible)
  const hitboxes = drawExpandedCircleHeaderPills(ctx, expandedCircles, cam.k, hoveredPillGroupId, state.circleBloomProgress);

  ctx.restore();
  return hitboxes;
}
