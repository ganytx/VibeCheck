import { ArrowLeft, Loader2, Maximize2, Minus, Plus, Sparkles, X } from 'lucide-react';
import type {
  DiffHistoryEntry,
  FileNode,
  LogicFlow,
  ProjectGraph,
} from '../../shared/types';
import type { StarViewLevel } from './StarMapCanvas';

interface StarMapOverlayBarProps {
  graph: ProjectGraph;
  viewLevel: StarViewLevel;
  drillFile: FileNode | null;
  expandedDomainIds: string[];
  expandedSymbolGroupIds: string[];
  activeFlow: LogicFlow | null;
  replayEntry: DiffHistoryEntry | null;
  selectedClusterId: string | null;
  loadingFileDetail: boolean;
  hideBottomHint?: boolean;
  onCollapseAllDomains: () => void;
  onExpandAllDomains: () => void;
  onCollapseAllSymbolGroups: () => void;
  onExpandAllSymbolGroups: () => void;
  onNavigateBackFromDrill: () => void;
  onAnalyzeFileDetail: (fileId: string, forceRefresh: boolean) => void;
  onClearReplay: () => void;
  onClearFlow: () => void;
  onClearCluster: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
}

export function StarMapOverlayBar({
  graph,
  viewLevel,
  drillFile,
  expandedDomainIds,
  expandedSymbolGroupIds,
  activeFlow,
  replayEntry,
  selectedClusterId,
  loadingFileDetail,
  hideBottomHint,
  onCollapseAllDomains,
  onExpandAllDomains,
  onCollapseAllSymbolGroups,
  onExpandAllSymbolGroups,
  onNavigateBackFromDrill,
  onAnalyzeFileDetail,
  onClearReplay,
  onClearFlow,
  onClearCluster,
  onZoomIn,
  onZoomOut,
  onFitView,
}: StarMapOverlayBarProps) {
  const multiFileDomains = graph.domains.filter((d) => d.fileIds.length >= 2);
  const outerExpandedCount = multiFileDomains.filter((d) =>
    expandedDomainIds.includes(d.id)
  ).length;
  const allDomainsExpanded =
    multiFileDomains.length > 0 && outerExpandedCount === multiFileDomains.length;
  const noneDomainsExpanded = expandedDomainIds.length === 0;

  const multiSymGroups = (drillFile?.symbolGroups || []).filter((g) => g.symbolIds.length >= 2);
  const allSymGroupsExpanded =
    multiSymGroups.length > 0 &&
    multiSymGroups.every((g) => expandedSymbolGroupIds.includes(g.id));
  const noneSymGroupsExpanded = expandedSymbolGroupIds.length === 0;

  const hasBreadcrumb = Boolean(drillFile || activeFlow || replayEntry || selectedClusterId);

  const hintText = drillFile
    ? '单击分组展开 · 双击函数编辑 · 右键更多'
    : '单击模块展开 · 悬停看关系 · 右键更多 · Ctrl+K 问 Agent';

  return (
    <>
      {/* Top-Left Inline Group Toggle & Breadcrumb Bar */}
      <div className="absolute left-4 top-3.5 z-20 flex flex-wrap items-center gap-2">
        {viewLevel !== 'drilldown' ? (
          multiFileDomains.length > 0 && !activeFlow && !replayEntry && (
            <div className="flex items-center rounded-md border border-[#23262f] bg-[#111216]/95 p-0.5 text-[11.5px] backdrop-blur">
              <button
                type="button"
                onClick={onCollapseAllDomains}
                className={`rounded px-2.5 py-1 font-medium transition cursor-pointer ${
                  noneDomainsExpanded
                    ? 'bg-[#3b82f6] text-white'
                    : 'text-[#8b909a] hover:text-[#e6e8ec]'
                }`}
              >
                收起模块圈 ({multiFileDomains.length})
              </button>
              <button
                type="button"
                onClick={onExpandAllDomains}
                className={`rounded px-2.5 py-1 font-medium transition cursor-pointer ${
                  allDomainsExpanded
                    ? 'bg-[#3b82f6] text-white'
                    : 'text-[#8b909a] hover:text-[#e6e8ec]'
                }`}
              >
                展开全部 ({graph.health.totalFiles})
              </button>
              {!noneDomainsExpanded && !allDomainsExpanded && (
                <span className="px-2 font-mono text-[10.5px] text-[#93c5fd]">
                  已开 {outerExpandedCount}/{multiFileDomains.length} 圈
                </span>
              )}
            </div>
          )
        ) : (
          drillFile &&
          multiSymGroups.length > 0 && (
            <div className="flex items-center rounded-md border border-[#23262f] bg-[#111216]/95 p-0.5 text-[11.5px] backdrop-blur">
              <button
                type="button"
                onClick={onCollapseAllSymbolGroups}
                className={`rounded px-2.5 py-1 font-medium transition cursor-pointer ${
                  noneSymGroupsExpanded
                    ? 'bg-[#3b82f6] text-white'
                    : 'text-[#8b909a] hover:text-[#e6e8ec]'
                }`}
              >
                收起内部分组 ({multiSymGroups.length})
              </button>
              <button
                type="button"
                onClick={onExpandAllSymbolGroups}
                className={`rounded px-2.5 py-1 font-medium transition cursor-pointer ${
                  allSymGroupsExpanded
                    ? 'bg-[#3b82f6] text-white'
                    : 'text-[#8b909a] hover:text-[#e6e8ec]'
                }`}
              >
                展开全部 ({drillFile.symbols.length})
              </button>
            </div>
          )
        )}

        {hasBreadcrumb && (
          <div className="flex items-center gap-2 rounded-md border border-[#262a35] bg-[#111216]/95 px-3 py-1.5 text-xs backdrop-blur">
            {replayEntry && !drillFile && (
              <>
                <span className="font-medium text-[#60a5fa]">历史回放</span>
                <span className="text-[#e6e8ec]">{replayEntry.label}</span>
                <button
                  type="button"
                  onClick={onClearReplay}
                  className="ml-1 text-[#8b909a] hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            {drillFile && (
              <>
                <button
                  type="button"
                  onClick={onNavigateBackFromDrill}
                  className="inline-flex items-center gap-1 text-[#8b909a] hover:text-white cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  返回项目星图
                </button>
                <span className="text-[#454a57]">/</span>
                <span className="font-mono text-[#e6e8ec]">{drillFile.id}</span>
                <span className="h-3.5 w-[1px] bg-[#262a35]" />
                <button
                  type="button"
                  disabled={loadingFileDetail}
                  onClick={() =>
                    onAnalyzeFileDetail(drillFile.id, drillFile.detailSource === 'agent')
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-[#60a5fa] hover:text-[#93c5fd] cursor-pointer"
                >
                  {loadingFileDetail ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  {loadingFileDetail
                    ? 'AI 正在展开内部...'
                    : drillFile.detailSource === 'agent'
                      ? 'AI 重展开内部'
                      : 'AI 展开内部'}
                </button>
              </>
            )}

            {!drillFile && activeFlow && (
              <>
                <span className="font-medium text-[#60a5fa]">主线聚光</span>
                <span className="text-[#e6e8ec]">{activeFlow.name}</span>
                <button
                  type="button"
                  onClick={onClearFlow}
                  className="ml-1 text-[#8b909a] hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            )}

            {!drillFile && !activeFlow && selectedClusterId && (
              <>
                <span className="text-[#8b909a]">目录过滤</span>
                <span className="font-mono text-[#e6e8ec]">{selectedClusterId}</span>
                <button
                  type="button"
                  onClick={onClearCluster}
                  className="ml-1 text-[#8b909a] hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Bottom-left interaction hint (auto-hides when floating SelectionActionDock is active) */}
      {!hideBottomHint && (
        <div className="pointer-events-none absolute bottom-3 left-4 z-10 text-[11px] text-[#5c6270]">
          {hintText}
        </div>
      )}

      {/* Bottom-right zoom controls */}
      <div className="absolute bottom-3.5 right-4 z-20 flex items-center overflow-hidden rounded-md border border-[#23262f] bg-[#111216]/90">
        <button
          type="button"
          onClick={onZoomIn}
          className="p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
          title="放大"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onZoomOut}
          className="border-x border-[#23262f] p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
          title="缩小"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onFitView}
          className="p-1.5 text-[#8b909a] hover:bg-[#1e212b] hover:text-white cursor-pointer"
          title="重置视野"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </>
  );
}
