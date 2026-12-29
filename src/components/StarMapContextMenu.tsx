import type { ContextMenuTarget } from '../utils/starMapData';

interface StarMapContextMenuProps {
  sx: number;
  sy: number;
  canvasWidth: number;
  canvasHeight: number;
  target: ContextMenuTarget;
  drillFileName?: string;
  onClose: () => void;
  onEnterDomain: (domainId: string) => void;
  onEnterSymbolGroup: (groupId: string) => void;
  onDrillDownFile: (fileId: string) => void;
  onInterpretDomain: (domainId: string) => void;
  onInterpretFile: (fileId: string) => void;
  onQuickEditFile: (filePath: string, line: number, label?: string) => void;
  onOpenExternalEditor: (filePath: string, line: number) => void;
  onShowInFolder: (filePath: string) => void;
  onAskAboutNode: (question: string) => void;
  onOpenInLogicGraph?: (filePath: string, symbolName?: string) => void;
}

export function StarMapContextMenu({
  sx,
  sy,
  canvasWidth,
  canvasHeight,
  target,
  drillFileName,
  onClose,
  onEnterDomain,
  onEnterSymbolGroup,
  onDrillDownFile,
  onInterpretDomain,
  onInterpretFile,
  onQuickEditFile,
  onOpenExternalEditor,
  onShowInFolder,
  onAskAboutNode,
  onOpenInLogicGraph,
}: StarMapContextMenuProps) {
  const menuW = 232;
  const menuEstH = 225;
  const left = sx + menuW > canvasWidth - 8 ? Math.max(8, sx - menuW) : sx + 4;
  const top = sy + menuEstH > canvasHeight - 8 ? Math.max(8, canvasHeight - menuEstH - 8) : sy + 4;

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      style={{ left, top, width: menuW }}
      onContextMenu={(e) => e.preventDefault()}
      className="absolute z-40 overflow-hidden rounded-lg border border-[#2a2f3d] bg-[#14161d]/98 py-1 text-xs shadow-2xl backdrop-blur-md"
    >
      <div className="truncate border-b border-[#20232c] px-3 py-1.5 font-mono text-[10.5px] text-[#7d8390]">
        {target.label}
        {target.line && target.line > 1 ? ` (L${target.line})` : ''}
      </div>

      {target.kind === 'domain' && target.domainId && (
        <>
          <button
            type="button"
            onClick={() => run(() => onEnterDomain(target.domainId!))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            展开 / 收起此模块圈
          </button>
          <button
            type="button"
            onClick={() => run(() => onInterpretDomain(target.domainId!))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#93c5fd] hover:bg-[#222633] cursor-pointer"
          >
            AI 详细解读此模块圈
          </button>
        </>
      )}

      {target.kind === 'symgroup' && target.symbolGroupId && (
        <>
          <button
            type="button"
            onClick={() => run(() => onEnterSymbolGroup(target.symbolGroupId!))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            展开 / 收起圈内元素
          </button>
          {target.filePath && (
            <>
              <button
                type="button"
                onClick={() => run(() => onInterpretFile(target.filePath!))}
                className="flex w-full items-center px-3 py-1.5 text-left text-[#93c5fd] hover:bg-[#222633] cursor-pointer"
              >
                AI 重新解读当前文件
              </button>
              <button
                type="button"
                onClick={() => run(() => onQuickEditFile(target.filePath!, 1, drillFileName))}
                className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
              >
                直接编辑当前文件源码
              </button>
            </>
          )}
        </>
      )}

      {(target.kind === 'file' || target.kind === 'external') && target.filePath && (
        <>
          <button
            type="button"
            onClick={() => run(() => onDrillDownFile(target.filePath!))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            {target.hasInternalStructure !== false ? '展开文件内部' : '直接打开源码'}
          </button>
          <button
            type="button"
            onClick={() => run(() => onInterpretFile(target.filePath!))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#93c5fd] hover:bg-[#222633] cursor-pointer"
          >
            AI 展开内部结构
          </button>
          {onOpenInLogicGraph && (
            <button
              type="button"
              onClick={() => run(() => onOpenInLogicGraph(target.filePath!))}
              className="flex w-full items-center px-3 py-1.5 text-left text-[#c4b5fd] hover:bg-[#222633] cursor-pointer"
            >
              在逻辑图中查看控制流
            </button>
          )}
          <div className="my-1 border-t border-[#20232c]" />
          <button
            type="button"
            onClick={() => run(() => onQuickEditFile(target.filePath!, 1, target.label))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            直接编辑源码（内置编辑器）
          </button>
          <button
            type="button"
            onClick={() => run(() => onOpenExternalEditor(target.filePath!, 1))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
          >
            在外部编辑器打开
          </button>
          <button
            type="button"
            onClick={() => run(() => onShowInFolder(target.filePath!))}
            className="flex w-full items-center px-3 py-1.5 text-left text-[#9ba1ad] hover:bg-[#222633] hover:text-white cursor-pointer"
          >
            在资源管理器中显示
          </button>
        </>
      )}

      {(target.kind === 'class' || target.kind === 'function' || target.kind === 'variable') &&
        target.filePath && (
          <>
            {onOpenInLogicGraph && (target.kind === 'function' || target.kind === 'class') && (
              <button
                type="button"
                onClick={() => run(() => onOpenInLogicGraph(target.filePath!, target.label))}
                className="flex w-full items-center px-3 py-1.5 text-left text-[#c4b5fd] hover:bg-[#222633] cursor-pointer"
              >
                在逻辑图中查看控制流 (if/for)
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                run(() => onQuickEditFile(target.filePath!, target.line || 1, target.label))
              }
              className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
            >
              直接编辑源码（定位第 {target.line || 1} 行）
            </button>
            <button
              type="button"
              onClick={() => run(() => onOpenExternalEditor(target.filePath!, target.line || 1))}
              className="flex w-full items-center px-3 py-1.5 text-left text-[#e6e8ec] hover:bg-[#222633] cursor-pointer"
            >
              在外部编辑器打开（第 {target.line || 1} 行）
            </button>
            <button
              type="button"
              onClick={() => run(() => onShowInFolder(target.filePath!))}
              className="flex w-full items-center px-3 py-1.5 text-left text-[#9ba1ad] hover:bg-[#222633] hover:text-white cursor-pointer"
            >
              在资源管理器中显示
            </button>
            <div className="my-1 border-t border-[#20232c]" />
            <button
              type="button"
              onClick={() =>
                run(() =>
                  onAskAboutNode(
                    `请通俗详细地解释一下 ${target.filePath} 里的 ${target.label}（第 ${target.line || 1} 行）有什么作用、和哪些地方交互？`
                  )
                )
              }
              className="flex w-full items-center px-3 py-1.5 text-left text-[#93c5fd] hover:bg-[#222633] cursor-pointer"
            >
              向 Agent 提问此元素
            </button>
          </>
        )}
    </div>
  );
}
