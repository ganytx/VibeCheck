import type { SimLink, SimNode } from '../utils/starMapData';

interface StarMapHoverCardProps {
  node: SimNode;
  sx: number;
  sy: number;
  canvasWidth: number;
  canvasHeight: number;
  links: SimLink[];
}

export function StarMapHoverCard({
  node,
  sx,
  sy,
  canvasWidth,
  canvasHeight,
  links,
}: StarMapHoverCardProps) {
  const cardW = 340;
  const cardEstH = 260;
  const left = sx + 18 + cardW > canvasWidth - 12 ? Math.max(12, sx - cardW - 18) : sx + 18;
  const top =
    sy + 16 + cardEstH > canvasHeight - 12 ? Math.max(12, canvasHeight - cardEstH - 12) : Math.max(12, sy + 16);

  const outgoingLabels: string[] = [];
  const incomingLabels: string[] = [];
  for (const l of links) {
    const s = l.source as SimNode;
    const t = l.target as SimNode;
    if (s.id === node.id) {
      outgoingLabels.push(l.label ? `${t.label}(${l.label})` : t.label);
    } else if (t.id === node.id) {
      incomingLabels.push(l.label ? `${s.label}(${l.label})` : s.label);
    }
  }

  const kindTag =
    node.kind === 'domain'
      ? node.isSubCircle
        ? '二级子模块'
        : '功能域'
      : node.kind === 'symgroup'
        ? '内部功能组'
        : node.kind === 'file'
          ? node.rawFile?.role || node.rawFile?.language || '文件'
          : node.kind === 'class'
            ? '类 / 结构'
            : node.kind === 'variable'
              ? node.rawSymbol?.mutability === 'constant'
                ? '常量'
                : node.rawSymbol?.mutability === 'state'
                  ? '状态变量'
                  : '关键变量'
              : node.kind === 'external'
                ? '跨圈/外部模块'
                : '函数 / 方法';

  return (
    <div
      style={{ left, top, width: cardW }}
      className="vc-hover-card pointer-events-none absolute z-30 rounded-lg border border-[#2a2f3d] bg-[#111216]/96 p-3 text-xs shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: node.baseColor }}
            />
            <span className="truncate font-semibold text-[#f1f3f7]">
              {node.rawFile?.name || node.label}
            </span>
          </div>
          <div className="mt-0.5 truncate font-mono text-[10.5px] text-[#7d8390]">
            {node.kind === 'file'
              ? node.id
              : node.kind === 'external' && node.externalFile
                ? node.externalFile
                : node.sublabel}
          </div>
        </div>
        <span className="shrink-0 rounded bg-[#1d212b] px-1.5 py-0.5 text-[10px] font-medium text-[#b8c0ce]">
          {kindTag}
        </span>
      </div>

      {node.aiStale && (
        <div className="mt-2 rounded border border-[#3a2e1f] bg-[#1b1712] px-2 py-1 text-[10.5px] text-[#e8b474]">
          该文件代码已更新，当前 AI 解读为旧版本（右键可重新解读或点顶部「按 Diff 更新」）
        </div>
      )}

      {node.changeSummary && (
        <div className="mt-2 rounded border border-[#223045] bg-[#131926] px-2 py-1.5 text-[11px] leading-relaxed text-[#b8d0f5]">
          <span className="font-medium text-[#60a5fa]">本轮改动：</span>
          {node.changeSummary}
        </div>
      )}

      <p className="mt-2 text-[11.5px] leading-relaxed text-[#d7dce5]">{node.summary}</p>

      {node.rawSymbol?.signature && (
        <div className="mt-2 truncate rounded bg-[#0a0b0e] px-2 py-1 font-mono text-[10.5px] text-[#93c5fd]">
          {node.rawSymbol.signature}
        </div>
      )}

      {node.rawDomain && (
        <div className="mt-2.5 flex flex-wrap gap-3 border-t border-[#1f222b] pt-2 font-mono text-[10.5px] text-[#9ba1ad]">
          <span>{node.rawDomain.fileIds.length} 文件</span>
          <span>{node.rawDomain.totalLoc} 行</span>
          <span>峰值风险 {node.rawDomain.maxShishan}</span>
          {node.rawDomain.modifiedCount > 0 && (
            <span className="text-[#e09145]">{node.rawDomain.modifiedCount} 本轮变动</span>
          )}
        </div>
      )}

      {node.rawFile && (
        <div className="mt-2.5 flex flex-wrap gap-3 border-t border-[#1f222b] pt-2 font-mono text-[10.5px] text-[#9ba1ad]">
          <span>{node.rawFile.metrics.loc} 行</span>
          <span>CC:{node.rawFile.metrics.maxComplexity}</span>
          <span>
            入/出 {node.rawFile.metrics.fanIn}/{node.rawFile.metrics.fanOut}
          </span>
          <span
            className={
              node.shishanScore >= 65
                ? 'font-semibold text-[#e05252]'
                : node.shishanScore >= 38
                  ? 'text-[#e09145]'
                  : 'text-[#5ab885]'
            }
          >
            史山 {node.shishanScore}
          </span>
          {node.diffStatus !== 'unchanged' && (
            <span className="text-[#e09145]">
              {node.diffStatus === 'added'
                ? '+未提交新文件'
                : `~修改 +${node.rawFile.linesAdded}/-${node.rawFile.linesDeleted}`}
            </span>
          )}
        </div>
      )}

      {node.rawSymbol && (
        <div className="mt-2.5 flex flex-wrap gap-3 border-t border-[#1f222b] pt-2 font-mono text-[10.5px] text-[#9ba1ad]">
          <span>
            L{node.rawSymbol.startLine}
            {node.rawSymbol.endLine > node.rawSymbol.startLine ? `-L${node.rawSymbol.endLine}` : ''}
          </span>
          {node.kind === 'variable' ? (
            <>
              <span>类型: {node.rawSymbol.dataType || 'var'}</span>
              <span>作用域: {node.rawSymbol.scope || 'module'}</span>
            </>
          ) : (
            <>
              <span>{node.rawSymbol.metrics.loc} 行</span>
              <span>CC:{node.rawSymbol.metrics.cyclomatic}</span>
              <span>嵌套:{node.rawSymbol.metrics.maxNesting}层</span>
            </>
          )}
        </div>
      )}

      {node.rawSymbolGroup && node.memberDots && node.memberDots.length > 0 && (
        <div className="mt-2 border-t border-[#1f222b] pt-2">
          <div className="text-[10px] text-[#737885]">包含类 / 函数 / 关键变量：</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {node.memberDots.slice(0, 7).map((dot) => (
              <span
                key={dot.id}
                className="rounded bg-[#1a1d26] px-1.5 py-0.5 font-mono text-[10px] text-[#cfd4dc]"
              >
                {dot.name}
              </span>
            ))}
            {node.degree > 7 && <span className="text-[10px] text-[#737885]">+{node.degree - 7}</span>}
          </div>
        </div>
      )}

      {node.rawDomain && node.rawDomain.fileIds.length > 0 && (
        <div className="mt-2 border-t border-[#1f222b] pt-2">
          <div className="text-[10px] text-[#737885]">包含核心文件：</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {node.rawDomain.fileIds.slice(0, 6).map((fid) => (
              <span
                key={fid}
                className="rounded bg-[#1a1d26] px-1.5 py-0.5 font-mono text-[10px] text-[#cfd4dc]"
              >
                {fid.split('/').pop()}
              </span>
            ))}
            {node.rawDomain.fileIds.length > 6 && (
              <span className="text-[10px] text-[#737885]">+{node.rawDomain.fileIds.length - 6}</span>
            )}
          </div>
        </div>
      )}

      {node.rawFile && node.rawFile.symbols.length > 0 && (
        <div className="mt-2 border-t border-[#1f222b] pt-2">
          <div className="text-[10px] text-[#737885]">主要定义 ({node.rawFile.symbols.length})：</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {node.rawFile.symbols.slice(0, 5).map((sym) => (
              <span
                key={sym.id}
                className="rounded bg-[#1a1d26] px-1.5 py-0.5 font-mono text-[10px] text-[#cfd4dc]"
              >
                {sym.qualifiedName}
              </span>
            ))}
            {node.rawFile.symbols.length > 5 && (
              <span className="text-[10px] text-[#737885]">+{node.rawFile.symbols.length - 5}</span>
            )}
          </div>
        </div>
      )}

      {node.kind === 'file' && node.rawFile && (
        <div
          className={`mt-2 rounded px-2 py-1 text-[10.5px] ${
            node.rawFile.symbols.length > 0
              ? 'border border-[#24344d] bg-[#131c2b] text-[#93c5fd]'
              : 'border border-[#242833] bg-[#151820] text-[#8b909a]'
          }`}
        >
          {node.rawFile.symbols.length > 0
            ? `可展开内部 (${node.rawFile.symbols.length} 个结构) · 双击进入内部星图 · 右键编辑源码`
            : '无内部结构 · 双击直接编辑源码 · 右键可点「AI 展开内部」'}
        </div>
      )}

      {(incomingLabels.length > 0 || outgoingLabels.length > 0) && (
        <div className="mt-2 space-y-1 border-t border-[#1f222b] pt-2 text-[10.5px]">
          {outgoingLabels.length > 0 && (
            <div className="truncate text-[#9ba1ad]">
              <span className="text-[#737885]">指向 → </span>
              {outgoingLabels.slice(0, 4).join('、')}
              {outgoingLabels.length > 4 ? ` 等${outgoingLabels.length}项` : ''}
            </div>
          )}
          {incomingLabels.length > 0 && (
            <div className="truncate text-[#9ba1ad]">
              <span className="text-[#737885]">来自 ← </span>
              {incomingLabels.slice(0, 4).join('、')}
              {incomingLabels.length > 4 ? ` 等${incomingLabels.length}项` : ''}
            </div>
          )}
        </div>
      )}

      {((node.rawFile && node.rawFile.metrics.shishanReasons.length > 0) ||
        (node.rawSymbol && node.rawSymbol.metrics.reasons.length > 0)) && (
        <div className="mt-2 rounded bg-[#211316] px-2 py-1 text-[10.5px] text-[#e08b8b]">
          注意：
          {(node.rawFile?.metrics.shishanReasons || node.rawSymbol?.metrics.reasons || []).join('；')}
        </div>
      )}

      <div className="mt-2 text-[10px] text-[#60a5fa]">
        {node.kind === 'domain'
          ? '双击进入该功能圈 · 右键可单独解读此圈'
          : node.kind === 'symgroup'
            ? '双击展开该功能组内的函数、类与变量'
            : node.kind === 'file'
              ? '双击展开内部结构 · 右键直接打开源码修改'
              : node.kind === 'external'
                ? '单击直接跳转到该外部文件'
                : '右键直接打开源码对应行进行修改'}
      </div>
    </div>
  );
}
