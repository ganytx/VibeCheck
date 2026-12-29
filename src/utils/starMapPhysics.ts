import type { SimLink, SimNode } from './starMapData';
import { computeExpandedCircleMetrics, type ExpandedCircleMetrics } from './starMapRenderer';

export interface ModuleSpacingMetrics {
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

export function computeModuleSpacingMetrics(links: SimLink[]): ModuleSpacingMetrics {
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

export function computeLinkDistance(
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

export function computeChargeStrength(
  d: SimNode,
  chargeStrength: number,
  spacing: ModuleSpacingMetrics
): number {
  if (d.kind === 'domain' || d.kind === 'symgroup') {
    return d.isSubCircle ? spacing.subCircleCharge : spacing.domainCharge;
  }
  return d.expandedGroupId ? Math.max(-175, chargeStrength * 0.36) : chargeStrength;
}

function nudgeCircleMembers(members: SimNode[], dvx: number, dvy: number) {
  for (const m of members) {
    if (m.fx != null || m.fy != null) continue;
    m.vx = (m.vx || 0) + dvx;
    m.vy = (m.vy || 0) + dvy;
  }
}

function applyCircleMemberPull(
  c: ExpandedCircleMetrics,
  innerCircles: ExpandedCircleMetrics[],
  pullStrength: number,
  alpha: number
) {
  const directMembers = c.members.filter((m) => c.isSubCircle || !m.expandedSubGroupId);
  const count = Math.max(1, directMembers.length);
  const maxTargetR = c.isSubCircle
    ? Math.min(132, 34 + Math.sqrt(count) * 23)
    : Math.min(158, 40 + Math.sqrt(count) * 25);
  const ringBase = maxTargetR * 0.48;
  const ringOuter = maxTargetR * 0.84;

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
      const desiredR = m.internalRank === 0 ? 0 : m.internalRank === 1 ? ringBase : ringOuter;
      const kRadial = (m.internalRank === 0 ? 0.14 : 0.075) * alpha;
      m.vx = (m.vx || 0) + (dx / dist) * (desiredR - dist) * kRadial;
      m.vy = (m.vy || 0) + (dy / dist) * (desiredR - dist) * kRadial;
    } else {
      m.vx = (m.vx || 0) - dx * pullStrength * alpha;
      m.vy = (m.vy || 0) - dy * pullStrength * alpha;
    }
  }

  if (!c.isSubCircle) {
    const outerSubLimit = maxTargetR * 1.15;
    for (const ic of innerCircles) {
      if (ic.parentGroupId !== c.groupId) continue;
      const dx = ic.cx - c.cx;
      const dy = ic.cy - c.cy;
      const dist = Math.hypot(dx, dy) || 0.01;
      if (dist > outerSubLimit) {
        const pull = (outerSubLimit - dist) * 0.045 * alpha;
        nudgeCircleMembers(ic.members, (dx / dist) * pull, (dy / dist) * pull);
      }
    }
  }
}

function separateCirclePairs(
  circles: ExpandedCircleMetrics[],
  gap: number,
  factor: number,
  alpha: number,
  sameParentOnly: boolean
) {
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const a = circles[i];
      const b = circles[j];
      if (sameParentOnly && a.parentGroupId !== b.parentGroupId) continue;
      const dx = b.cx - a.cx;
      const dy = b.cy - a.cy;
      const dist = Math.hypot(dx, dy) || 0.01;
      const minDist = a.radius + b.radius + gap;
      if (dist < minDist) {
        const push = (minDist - dist) * factor * alpha;
        const nx = dx / dist;
        const ny = dy / dist;
        nudgeCircleMembers(a.members, -nx * push, -ny * push);
        nudgeCircleMembers(b.members, nx * push, ny * push);
      }
    }
  }
}

function pushOutsideNodesFromCircles(
  circles: ExpandedCircleMetrics[],
  nodes: SimNode[],
  gap: number,
  outFactor: number,
  recoilFactor: number,
  isMember: (node: SimNode, circleId: string) => boolean,
  alpha: number
) {
  for (const c of circles) {
    for (const other of nodes) {
      if (isMember(other, c.groupId)) continue;
      const dx = (other.x ?? 0) - c.cx;
      const dy = (other.y ?? 0) - c.cy;
      const dist = Math.hypot(dx, dy) || 0.01;
      const minDist = c.radius + other.radius + gap;
      if (dist < minDist) {
        const overlap = minDist - dist;
        const nx = dx / dist;
        const ny = dy / dist;
        if (other.fx == null && other.fy == null) {
          other.vx = (other.vx || 0) + nx * overlap * outFactor * alpha;
          other.vy = (other.vy || 0) + ny * overlap * outFactor * alpha;
        }
        const nudge = (overlap * recoilFactor * alpha) / Math.sqrt(c.members.length);
        nudgeCircleMembers(c.members, -nx * nudge, -ny * nudge);
      }
    }
  }
}

export function createGroupEnclosingForce(nodes: SimNode[], outerSepExtra = 0) {
  return (alpha: number) => {
    const circles = computeExpandedCircleMetrics(nodes);
    if (circles.length === 0) return;

    const innerCircles = circles.filter((c) => c.isSubCircle);
    const outerCircles = circles.filter((c) => !c.isSubCircle);

    for (const ic of innerCircles) applyCircleMemberPull(ic, innerCircles, 0.055, alpha);
    for (const oc of outerCircles) applyCircleMemberPull(oc, innerCircles, 0.055, alpha);

    separateCirclePairs(innerCircles, 24, 0.24, alpha, true);
    pushOutsideNodesFromCircles(
      innerCircles,
      nodes,
      24,
      0.36,
      0.07,
      (n, id) => n.expandedSubGroupId === id,
      alpha
    );
    pushOutsideNodesFromCircles(
      outerCircles,
      nodes,
      32 + Math.round(outerSepExtra * 0.65),
      0.38,
      0.06,
      (n, id) => n.expandedGroupId === id,
      alpha
    );
    separateCirclePairs(outerCircles, 44 + outerSepExtra, 0.22, alpha, false);
  };
}
