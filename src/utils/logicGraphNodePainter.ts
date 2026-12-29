import { hexToRgba } from './palette';
import { drawFileIconPath } from './starMapRenderer';
import type { LgNode } from './logicGraphLayout';

export function drawRoundedRect(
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

export function drawChamferedDiamond(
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

export function truncateToWidth(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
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

export function wrapLines(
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

export function fillCardGradient(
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

interface NodeDrawArgs {
  ctx: CanvasRenderingContext2D;
  n: LgNode;
  left: number;
  top: number;
  isActive: boolean;
  showDetail: boolean;
}

function drawCardShadow(ctx: CanvasRenderingContext2D, blur: number, y: number, alpha = 0.36) {
  ctx.shadowColor = `rgba(0, 0, 0, ${alpha})`;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = y;
}

function drawModuleCard({ ctx, n, left, top, isActive, showDetail }: NodeDrawArgs) {
  drawCardShadow(ctx, isActive ? 16 : 10, 3, 0.42);
  drawRoundedRect(ctx, left, top, n.w, n.h, 12);
  fillCardGradient(ctx, top, n.h, isActive ? '#1d2434' : '#171c28', isActive ? '#141925' : '#10131c');
  ctx.fill();
  ctx.shadowColor = 'transparent';

  ctx.lineWidth = isActive ? 2.0 : 1.4;
  ctx.strokeStyle = isActive ? n.color : hexToRgba(n.color, 0.68);
  ctx.stroke();

  drawRoundedRect(ctx, left + 14, top + 1, n.w - 28, 3, 1.5);
  ctx.fillStyle = n.color;
  ctx.fill();

  const modTxt = n.modifiedCount && n.modifiedCount > 0 ? ` · ${n.modifiedCount}改` : '';
  if (!showDetail) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 15px Inter, "PingFang SC", sans-serif';
    ctx.fillStyle = '#f5f8ff';
    const titleLines = wrapLines(ctx, n.label, n.w - 22, 2);
    const startY = titleLines.length === 1 ? n.y - 7 : n.y - 14;
    titleLines.forEach((ln, li) => ctx.fillText(ln, n.x, startY + li * 18));

    const badgeTxt = `${n.fileCount || 0} 文件${modTxt}  ▸`;
    ctx.font = '500 9.8px Inter, "PingFang SC", sans-serif';
    const bw = ctx.measureText(badgeTxt).width + 14;
    drawRoundedRect(ctx, n.x - bw / 2, top + n.h - 21, bw, 15, 7.5);
    ctx.fillStyle = hexToRgba(n.color, 0.14);
    ctx.fill();
    ctx.fillStyle = hexToRgba('#dbe6f8', 0.9);
    ctx.fillText(badgeTxt, n.x, top + n.h - 13.3);
    return;
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '700 12.5px Inter, "PingFang SC", sans-serif';
  ctx.fillStyle = '#f5f8ff';
  ctx.fillText(truncateToWidth(ctx, n.label, n.w - 24), left + 12, top + 18);

  if (n.summary) {
    ctx.font = '400 10px Inter, "PingFang SC", sans-serif';
    ctx.fillStyle = '#9aa8be';
    wrapLines(ctx, n.summary, n.w - 24, 2).forEach((ln, li) => ctx.fillText(ln, left + 12, top + 36 + li * 13));
  }

  ctx.font = '500 9.5px Inter, "PingFang SC", sans-serif';
  ctx.fillStyle = '#7e8aa0';
  ctx.fillText(`${n.fileCount || 0} 文件${modTxt}`, left + 12, top + n.h - 10);
  ctx.textAlign = 'right';
  ctx.fillStyle = isActive ? '#f8fafc' : hexToRgba(n.color, 0.95);
  ctx.fillText('展开 ▸', left + n.w - 12, top + n.h - 10);
}

function drawSubModuleCard({ ctx, n, left, top, isActive, showDetail }: NodeDrawArgs) {
  drawCardShadow(ctx, 8, 2, 0.35);
  drawRoundedRect(ctx, left, top, n.w, n.h, 10);
  fillCardGradient(ctx, top, n.h, isActive ? '#1b2232' : '#141925', '#0f131c');
  ctx.fill();
  ctx.shadowColor = 'transparent';

  ctx.setLineDash([5, 3]);
  ctx.lineWidth = isActive ? 1.8 : 1.2;
  ctx.strokeStyle = hexToRgba(n.color, isActive ? 0.95 : 0.62);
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
    return;
  }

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

function drawStepCard({ ctx, n, left, top, isActive }: NodeDrawArgs) {
  drawCardShadow(ctx, 10, 3, 0.38);
  drawRoundedRect(ctx, left, top, n.w, n.h, 10);
  fillCardGradient(ctx, top, n.h, isActive ? '#1c2436' : '#141926', '#10141e');
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = isActive ? 2.0 : 1.35;
  ctx.strokeStyle = isActive ? '#93c5fd' : hexToRgba(n.color, 0.72);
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
    wrapLines(ctx, n.sublabel, n.w - 24, 2).forEach((ln, li) => ctx.fillText(ln, left + 12, top + 44 + li * 14));
  }
}

function drawBranchOrLoop({ ctx, n, left, top, isActive }: NodeDrawArgs) {
  const isBranch = n.kind === 'branch';
  drawCardShadow(ctx, 9, 2, 0.35);
  if (isBranch) {
    drawChamferedDiamond(ctx, left, top, n.w, n.h);
    fillCardGradient(ctx, top, n.h, isActive ? '#291f12' : '#1b160e', '#13100a');
  } else {
    drawRoundedRect(ctx, left, top, n.w, n.h, n.h / 2);
    fillCardGradient(ctx, top, n.h, isActive ? '#241c3c' : '#171328', '#110e1d');
  }
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = isActive ? 2.1 : 1.5;
  ctx.strokeStyle = isBranch ? (isActive ? '#fbbf24' : '#d9913b') : isActive ? '#c4b5fd' : '#8b6de8';
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 10px Inter, "PingFang SC", sans-serif';
  ctx.fillStyle = isBranch ? '#f5be6b' : '#c4b5fd';
  ctx.fillText(isBranch ? '◆ 条件判断' : '↻ 循环', n.x, top + 16);
  ctx.font = '500 11.2px Inter, "PingFang SC", sans-serif';
  ctx.fillStyle = '#f4f6fa';
  ctx.fillText(truncateToWidth(ctx, n.label, n.w - (isBranch ? 38 : 34)), n.x, top + n.h * 0.62);
}

function drawPillTerminal({ ctx, n, left, top, isActive }: NodeDrawArgs) {
  const isTryCatch = n.kind === 'try' || n.kind === 'catch';
  const col =
    n.kind === 'entry'
      ? '#60a5fa'
      : n.kind === 'return'
        ? '#5ab885'
        : n.kind === 'try'
          ? '#56b6ae'
          : '#e05252';
  drawRoundedRect(ctx, left, top, n.w, n.h, isTryCatch ? 8 : n.h / 2);
  ctx.fillStyle = isActive && !isTryCatch ? hexToRgba(col, 0.22) : hexToRgba(col, 0.12);
  ctx.fill();
  ctx.lineWidth = isActive && !isTryCatch ? 2.0 : 1.4;
  ctx.strokeStyle = hexToRgba(col, isActive && !isTryCatch ? 1 : 0.78);
  ctx.stroke();

  ctx.font = `${isTryCatch ? 600 : 600} ${isTryCatch ? 11 : 11.5}px Inter, "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isTryCatch ? '#eef2f7' : '#f3f6fb';
  ctx.fillText(truncateToWidth(ctx, n.label, n.w - (isTryCatch ? 20 : 22)), n.x, n.y);
}

function drawMicroBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  txt: string,
  bg: string,
  fg: string
): number {
  ctx.font = '600 9.5px Inter, sans-serif';
  const bw = ctx.measureText(txt).width + 10;
  drawRoundedRect(ctx, x, y, bw, 15, 7.5);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.fillText(txt, x + bw / 2, y + 7.8);
  return bw + 5;
}

function drawFunctionCard({ ctx, n, left, top, isActive }: NodeDrawArgs) {
  drawCardShadow(ctx, 9, 2, 0.36);
  drawRoundedRect(ctx, left, top, n.w, n.h, 10);
  fillCardGradient(ctx, top, n.h, isActive ? '#1c2333' : '#141925', '#0f131c');
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = isActive ? 1.8 : 1.2;
  ctx.strokeStyle = isActive ? '#e2e8f0' : hexToRgba(n.color, 0.55);
  ctx.stroke();

  drawRoundedRect(ctx, left + 1, top + 7, 3, n.h - 14, 1.5);
  ctx.fillStyle = n.color;
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '600 11.8px Inter, "PingFang SC", sans-serif';
  ctx.fillStyle = '#f1f5f9';
  ctx.fillText(truncateToWidth(ctx, n.label, n.w - 24), left + 12, top + 22);

  let bx = left + 12;
  const by = top + n.h - 21;
  const br = n.branchCount || 0;
  const lp = n.loopCount || 0;
  if (br > 0) bx += drawMicroBadge(ctx, bx, by, `◆ ${br}`, 'rgba(217, 145, 59, 0.18)', '#f5be6b');
  if (lp > 0) drawMicroBadge(ctx, bx, by, `↻ ${lp}`, 'rgba(139, 109, 232, 0.2)', '#c4b5fd');
  if (br === 0 && lp === 0) {
    ctx.font = '400 9.5px Inter, "PingFang SC", sans-serif';
    ctx.fillStyle = '#7e8aa0';
    ctx.fillText('顺序逻辑', left + 12, by + 7.5);
  }
  ctx.textAlign = 'right';
  ctx.font = '500 9.5px Inter, "PingFang SC", sans-serif';
  ctx.fillStyle = '#93c5fd';
  ctx.fillText('展开 ▸', left + n.w - 10, by + 7.5);
}

function drawDefaultCard({ ctx, n, left, top, isActive, showDetail }: NodeDrawArgs) {
  const accent = n.kind === 'call' ? '#60a5fa' : n.color;
  drawRoundedRect(ctx, left, top, n.w, n.h, 9);
  fillCardGradient(ctx, top, n.h, isActive ? '#1b2231' : '#131722', '#0f121a');
  ctx.fill();
  ctx.lineWidth = isActive ? 1.8 : 1.05;
  ctx.strokeStyle = isActive ? '#e2e8f0' : hexToRgba(accent, 0.44);
  ctx.stroke();

  drawRoundedRect(ctx, left + 1, top + 6, 3, n.h - 12, 1.5);
  ctx.fillStyle = accent;
  ctx.fill();

  let textStartX = left + 12;
  if (n.kind === 'file') {
    const { left: il, top: it, w: iw, fold } = drawFileIconPath(ctx, left + 17, n.y, 5.4);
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
  const showSub = Boolean(n.sublabel) && (n.kind !== 'file' || showDetail);
  const titleY = showSub ? top + n.h * 0.36 : n.y;
  ctx.fillText(truncateToWidth(ctx, n.label, left + n.w - textStartX - 10), textStartX, titleY);

  if (showSub && n.sublabel) {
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

export function drawLogicNode(
  ctx: CanvasRenderingContext2D,
  n: LgNode,
  alpha: number,
  isActive: boolean,
  showDetail: boolean
) {
  const args: NodeDrawArgs = {
    ctx,
    n,
    left: n.x - n.w / 2,
    top: n.y - n.h / 2,
    isActive,
    showDetail,
  };
  ctx.save();
  ctx.globalAlpha = alpha;
  switch (n.kind) {
    case 'module_card':
      drawModuleCard(args);
      break;
    case 'submodule_card':
      drawSubModuleCard(args);
      break;
    case 'step':
      drawStepCard(args);
      break;
    case 'branch':
    case 'loop':
      drawBranchOrLoop(args);
      break;
    case 'entry':
    case 'return':
    case 'throw':
    case 'try':
    case 'catch':
      drawPillTerminal(args);
      break;
    case 'fn_card':
      drawFunctionCard(args);
      break;
    default:
      drawDefaultCard(args);
      break;
  }
  ctx.restore();
}
