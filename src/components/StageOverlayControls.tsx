import {
  ArrowRight,
  Code2,
  GitBranch,
  Loader2,
  Network,
  Sparkles,
  X,
} from 'lucide-react';
import type { FileNode, FunctionalDomain, SymbolNode } from '../../shared/types';

interface StageViewSwitcherProps {
  workspaceView: 'map' | 'flow';
  logicFlowCount: number;
  onChangeWorkspaceView: (view: 'map' | 'flow') => void;
}

/**
 * Prominent top-center floating segmented switcher between Relationship Star Map and Logic Graph.
 */
export function StageViewSwitcher({
  workspaceView,
  logicFlowCount,
  onChangeWorkspaceView,
}: StageViewSwitcherProps) {
  return (
    <div className="pointer-events-auto absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center rounded-lg border border-[#2a3040] bg-[#11131a]/92 p-0.5 text-[12px] shadow-2xl backdrop-blur-md">
      <button
        type="button"
        onClick={() => onChangeWorkspaceView('map')}
        className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1 font-medium transition cursor-pointer ${
          workspaceView === 'map'
            ? 'bg-[#252d3e] text-[#f5f8ff] shadow-sm'
            : 'text-[#8c95a6] hover:text-[#e6ebf5]'
        }`}
      >
        <Network className="h-3.5 w-3.5" />
        <span>关系星图</span>
      </button>
      <button
        type="button"
        onClick={() => onChangeWorkspaceView('flow')}
        className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1 font-medium transition cursor-pointer ${
          workspaceView === 'flow'
            ? 'bg-[#3b82f6] text-white shadow-sm'
            : 'text-[#8c95a6] hover:text-[#e6ebf5]'
        }`}
      >
        <GitBranch className="h-3.5 w-3.5" />
        <span>逻辑图</span>
        {logicFlowCount > 0 && (
          <span
            className={`rounded px-1 font-mono text-[10px] ${
              workspaceView === 'flow'
                ? 'bg-white/20 text-white'
                : 'bg-[#1e2330] text-[#7f8a9e]'
            }`}
          >
            {logicFlowCount}
          </span>
        )}
      </button>
    </div>
  );
}

interface SelectionActionDockProps {
  drillFile: FileNode | null;
  selectedDomain: FunctionalDomain | null;
  selectedFile: FileNode | null;
  selectedSymbol: SymbolNode | null;
  loadingFileDetail: boolean;
  interpretingDomain: boolean;
  onToggleDomain: (domainId: string) => void;
  onInterpretDomain: (domainId: string) => void;
  onExpandFileInternal: (fileId: string) => void;
  onAiExpandFile: (fileId: string) => void;
  onOpenInLogicGraph: (filePath: string, symbolName?: string) => void;
  onQuickEdit: (filePath: string, line: number, label?: string) => void;
  onClearSelection: () => void;
}

/**
 * Floating bottom-center contextual action dock that keeps high-value actions
 * (`AI 展开内部`, `逻辑图`, `编辑源码`) one unmistakable click away!
 */
export function SelectionActionDock({
  drillFile,
  selectedDomain,
  selectedFile,
  selectedSymbol,
  loadingFileDetail,
  interpretingDomain,
  onToggleDomain,
  onInterpretDomain,
  onExpandFileInternal,
  onAiExpandFile,
  onOpenInLogicGraph,
  onQuickEdit,
  onClearSelection,
}: SelectionActionDockProps) {
  if (!selectedDomain && !selectedFile) return null;
  if (selectedFile && selectedFile.diffStatus === 'deleted' && !selectedDomain) return null;

  return (
    <div className="pointer-events-auto absolute bottom-3.5 left-1/2 z-30 flex max-w-[calc(100%-260px)] -translate-x-1/2 items-center gap-1.5 rounded-xl border border-[#2c3345] bg-[#12151e]/95 px-2.5 py-1.5 text-[11.5px] shadow-2xl backdrop-blur-md">
      {/* Domain Selected */}
      {selectedDomain && (
        <>
          <span className="max-w-[160px] truncate px-1.5 font-semibold text-[#f1f5f9]">
            {selectedDomain.name}
          </span>
          <span className="h-4 w-[1px] bg-[#262b38]" />
          <button
            type="button"
            onClick={() => onToggleDomain(selectedDomain.id)}
            className="inline-flex items-center gap-1 rounded-md bg-[#202636] px-2.5 py-1 font-medium text-[#e6e8ec] hover:bg-[#2a3347] cursor-pointer"
          >
            展开 / 收起
            <ArrowRight className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={interpretingDomain}
            onClick={() => onInterpretDomain(selectedDomain.id)}
            className="inline-flex items-center gap-1 rounded-md bg-[#3b82f6] px-2.5 py-1 font-medium text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
          >
            {interpretingDomain ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            AI 解读此圈
          </button>
        </>
      )}

      {/* Symbol Selected inside a File */}
      {!selectedDomain && selectedFile && selectedSymbol && (
        <>
          <span className="max-w-[180px] truncate px-1.5 font-mono font-semibold text-[#f1f5f9]">
            {selectedSymbol.qualifiedName}
          </span>
          <span className="rounded bg-[#1e2330] px-1.5 py-0.5 font-mono text-[10px] text-[#8b95a7]">
            L{selectedSymbol.startLine}
          </span>
          <span className="h-4 w-[1px] bg-[#262b38]" />
          {(selectedSymbol.kind === 'function' ||
            selectedSymbol.kind === 'method' ||
            selectedSymbol.kind === 'async_function' ||
            selectedSymbol.kind === 'async_method' ||
            selectedSymbol.kind === 'class') && (
            <button
              type="button"
              onClick={() =>
                onOpenInLogicGraph(
                  selectedFile.id,
                  selectedSymbol.kind === 'class' ? undefined : selectedSymbol.name
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-[#322b4f] bg-[#1a172b] px-2.5 py-1 font-medium text-[#c4b5fd] hover:border-[#7c3aed] hover:text-white cursor-pointer"
            >
              <GitBranch className="h-3 w-3" />
              控制流 (if/for)
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              onQuickEdit(selectedFile.id, selectedSymbol.startLine, selectedSymbol.qualifiedName)
            }
            className="inline-flex items-center gap-1 rounded-md bg-[#202636] px-2.5 py-1 font-medium text-[#e6e8ec] hover:bg-[#2a3347] cursor-pointer"
          >
            <Code2 className="h-3 w-3" />
            编辑源码
          </button>
        </>
      )}

      {/* File Selected */}
      {!selectedDomain && selectedFile && !selectedSymbol && (
        <>
          <span className="max-w-[170px] truncate px-1.5 font-mono font-semibold text-[#f1f5f9]">
            {selectedFile.name}
          </span>
          <span className="h-4 w-[1px] bg-[#262b38]" />
          {!drillFile && selectedFile.symbols.length > 0 && (
            <button
              type="button"
              onClick={() => onExpandFileInternal(selectedFile.id)}
              className="inline-flex items-center gap-1 rounded-md bg-[#202636] px-2.5 py-1 font-medium text-[#e6e8ec] hover:bg-[#2a3347] cursor-pointer"
            >
              展开内部
              <ArrowRight className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            disabled={loadingFileDetail}
            onClick={() => onAiExpandFile(selectedFile.id)}
            className="inline-flex items-center gap-1 rounded-md bg-[#3b82f6] px-2.5 py-1 font-medium text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
          >
            {loadingFileDetail ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            {selectedFile.detailSource === 'agent' ? 'AI 重展开内部' : 'AI 展开内部'}
          </button>
          <button
            type="button"
            onClick={() => onOpenInLogicGraph(selectedFile.id)}
            className="inline-flex items-center gap-1 rounded-md border border-[#322b4f] bg-[#1a172b] px-2.5 py-1 font-medium text-[#c4b5fd] hover:border-[#7c3aed] hover:text-white cursor-pointer"
          >
            <GitBranch className="h-3 w-3" />
            逻辑图
          </button>
          <button
            type="button"
            onClick={() => onQuickEdit(selectedFile.id, 1, selectedFile.name)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[#cfd4dc] hover:bg-[#202636] hover:text-white cursor-pointer"
            title="在内置编辑器中编辑源码"
          >
            <Code2 className="h-3 w-3" />
            编辑
          </button>
        </>
      )}

      <button
        type="button"
        onClick={onClearSelection}
        className="ml-0.5 rounded p-1 text-[#737c8f] hover:bg-[#202636] hover:text-white cursor-pointer"
        title="取消选中 (Esc)"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
