import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  Eye,
  Loader2,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  FileNode,
  FunctionalDomain,
  ProjectGraph,
  SymbolGroup,
  SymbolNode,
} from '../../shared/types';
import { api } from '../api';
import { getClusterColor } from '../utils/palette';
import type { StarColorMode } from './StarMapCanvas';

interface StarInspectorSidebarProps {
  graph: ProjectGraph | null;
  workspaceView?: 'map' | 'flow';
  activeRepoPath: string;
  changedCount: number;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  colorMode: StarColorMode;
  onChangeColorMode: (mode: StarColorMode) => void;
  diffOnly: boolean;
  onChangeDiffOnly: (val: boolean) => void;
  clusterIds: string[];
  selectedClusterId: string | null;
  onToggleCluster: (clusterId: string | null) => void;
  drillFile: FileNode | null;
  selectedDomain: FunctionalDomain | null;
  selectedSymbolGroup: SymbolGroup | null;
  selectedFile: FileNode | null;
  selectedSymbol: SymbolNode | null;
  incomingFiles: string[];
  interpretingDomain: boolean;
  loadingFileDetail: boolean;
  onEnterDomain: (domainId: string) => void;
  onInterpretDomain: (domainId: string) => void;
  onEnterSymbolGroup: (groupId: string) => void;
  onSelectSymbolInGroup: (groupId: string, symbolId: string) => void;
  onDrillDownFile: (fileId: string) => void;
  onAnalyzeFileDetail: (fileId: string, forceRefresh: boolean) => void;
  onFocusFile: (fileId: string) => void;
  onQuickEdit: (filePath: string, line: number, label?: string) => void;
  onOpenExternalEditor: (filePath: string, line: number) => void;
  onOpenInLogicGraph?: (filePath: string, symbolName?: string) => void;
}

function SelectedDomainCard({
  domain,
  interpretingDomain,
  onEnterDomain,
  onInterpretDomain,
  onDrillDownFile,
}: {
  domain: FunctionalDomain;
  interpretingDomain: boolean;
  onEnterDomain: (domainId: string) => void;
  onInterpretDomain: (domainId: string) => void;
  onDrillDownFile: (fileId: string) => void;
}) {
  return (
    <div className="border-t border-[#1f222b] pt-3">
      <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
        选中功能圈
      </div>
      <div className="rounded-md border border-[#242834] bg-[#15171d] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="font-semibold text-[#f1f3f7]">{domain.name}</div>
          <span className="font-mono text-[10.5px] text-[#8b909a]">
            {domain.fileIds.length} 文件
          </span>
        </div>
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#cfd4dc]">{domain.summary}</p>
        <div className="mt-2 flex gap-3 font-mono text-[10.5px] text-[#8b909a]">
          <span>{domain.totalLoc} 行</span>
          <span>峰值风险: {domain.maxShishan}</span>
          {domain.modifiedCount > 0 && (
            <span className="text-[#e09145]">{domain.modifiedCount} 本轮变动</span>
          )}
        </div>

        <div className="mt-2.5 flex gap-1.5">
          <button
            type="button"
            onClick={() => onEnterDomain(domain.id)}
            className="flex flex-1 items-center justify-center gap-1 rounded bg-[#232733] py-1.5 text-[11.5px] font-medium text-[#e6e8ec] hover:bg-[#2f3545] cursor-pointer"
          >
            展开 / 收起此圈
            <ArrowRight className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={interpretingDomain}
            onClick={() => onInterpretDomain(domain.id)}
            className="inline-flex items-center gap-1 rounded bg-[#3b82f6] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
          >
            {interpretingDomain ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            AI 解读
          </button>
        </div>

        <div className="mt-3 border-t border-[#22252e] pt-2">
          <div className="mb-1.5 text-[10.5px] text-[#737885]">包含文件</div>
          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
            {domain.fileIds.map((fid) => (
              <button
                key={fid}
                type="button"
                onClick={() => onDrillDownFile(fid)}
                className="flex items-center justify-between rounded px-2 py-1 text-left font-mono text-[11px] text-[#cfd4dc] hover:bg-[#1e222d] hover:text-white cursor-pointer"
              >
                <span className="truncate">{fid}</span>
                <span className="shrink-0 text-[10px] text-[#737885]">展开</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function SelectedSymbolGroupCard({
  group,
  drillFile,
  onEnterSymbolGroup,
  onSelectSymbolInGroup,
}: {
  group: SymbolGroup;
  drillFile: FileNode;
  onEnterSymbolGroup: (groupId: string) => void;
  onSelectSymbolInGroup: (groupId: string, symbolId: string) => void;
}) {
  return (
    <div className="border-t border-[#1f222b] pt-3">
      <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
        选中内部功能圈
      </div>
      <div className="rounded-md border border-[#242834] bg-[#15171d] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="font-semibold text-[#f1f3f7]">{group.name}</div>
          <span className="font-mono text-[10.5px] text-[#8b909a]">
            {group.symbolIds.length} 元素
          </span>
        </div>
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#cfd4dc]">{group.summary}</p>
        <button
          type="button"
          onClick={() => onEnterSymbolGroup(group.id)}
          className="mt-2.5 flex w-full items-center justify-center gap-1 rounded bg-[#3b82f6] py-1.5 text-[11.5px] font-medium text-white hover:bg-[#2563eb] cursor-pointer"
        >
          展开 / 收起圈内元素
          <ArrowRight className="h-3 w-3" />
        </button>

        <div className="mt-3 border-t border-[#22252e] pt-2">
          <div className="mb-1.5 text-[10.5px] text-[#737885]">包含元素</div>
          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
            {group.symbolIds.map((sid) => {
              const sym = drillFile.symbols.find((s) => s.id === sid);
              if (!sym) return null;
              return (
                <button
                  key={sid}
                  type="button"
                  onClick={() => onSelectSymbolInGroup(group.id, sid)}
                  className="flex items-center justify-between rounded px-2 py-1 text-left font-mono text-[11px] text-[#cfd4dc] hover:bg-[#1e222d] hover:text-white cursor-pointer"
                >
                  <span className="truncate">{sym.qualifiedName}</span>
                  <span className="shrink-0 text-[10px] text-[#737885]">
                    {sym.kind === 'variable' ? '变量' : sym.kind === 'class' ? '类' : '函数'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function SelectedNodeCard({
  activeRepoPath,
  drillFile,
  selectedFile,
  selectedSymbol,
  incomingFiles,
  loadingFileDetail,
  onDrillDownFile,
  onAnalyzeFileDetail,
  onFocusFile,
  onQuickEdit,
  onOpenExternalEditor,
  onOpenInLogicGraph,
}: {
  activeRepoPath: string;
  drillFile: FileNode | null;
  selectedFile: FileNode;
  selectedSymbol: SymbolNode | null;
  incomingFiles: string[];
  loadingFileDetail: boolean;
  onDrillDownFile: (fileId: string) => void;
  onAnalyzeFileDetail: (fileId: string, forceRefresh: boolean) => void;
  onFocusFile: (fileId: string) => void;
  onQuickEdit: (filePath: string, line: number, label?: string) => void;
  onOpenExternalEditor: (filePath: string, line: number) => void;
  onOpenInLogicGraph?: (filePath: string, symbolName?: string) => void;
}) {
  const [showCode, setShowCode] = useState(false);
  const [codeSnippet, setCodeSnippet] = useState('');
  const [loadingCode, setLoadingCode] = useState(false);

  useEffect(() => {
    setShowCode(false);
    setCodeSnippet('');
  }, [selectedFile.id, selectedSymbol?.id]);

  const handleToggleCode = async () => {
    if (showCode) {
      setShowCode(false);
      return;
    }
    if (!activeRepoPath) return;
    setShowCode(true);
    setLoadingCode(true);
    try {
      const start = selectedSymbol ? selectedSymbol.startLine : 1;
      const end = selectedSymbol ? selectedSymbol.endLine : 90;
      const res = await api.getFileSnippet(activeRepoPath, selectedFile.id, start, end);
      setCodeSnippet(res.content);
    } catch (e) {
      setCodeSnippet(`读取失败: ${(e as Error).message}`);
    } finally {
      setLoadingCode(false);
    }
  };

  const score = selectedSymbol
    ? selectedSymbol.metrics.shishanScore
    : selectedFile.metrics.shishanScore;
  const isStale = Boolean(selectedFile.aiStale || selectedFile.detailStale);
  const isNotDeleted = selectedFile.diffStatus !== 'deleted';

  return (
    <div className="border-t border-[#1f222b] pt-3">
      <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
        {selectedSymbol ? '符号详情' : '选中节点'}
      </div>
      <div className="rounded-md border border-[#242834] bg-[#15171d] p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-mono text-xs font-semibold text-[#f1f3f7]">
                {selectedSymbol ? selectedSymbol.qualifiedName : selectedFile.name}
              </span>
              {isStale && (
                <span className="shrink-0 rounded bg-[#36291a] px-1.5 py-0.5 text-[9.5px] font-medium text-[#e8b474]">
                  待重读
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate font-mono text-[10.5px] text-[#737885]">
              {selectedFile.id}
              {selectedSymbol ? ` (L${selectedSymbol.startLine}-L${selectedSymbol.endLine})` : ''}
            </div>
          </div>
          <span
            className={`shrink-0 font-mono text-xs font-bold ${
              score >= 65 ? 'text-[#d65c5c]' : 'text-[#8b909a]'
            }`}
          >
            {score}
          </span>
        </div>

        {selectedFile.changeSummary && !selectedSymbol && (
          <div className="mt-2 rounded border border-[#223045] bg-[#131926] px-2 py-1.5 text-[11px] leading-relaxed text-[#b8d0f5]">
            <span className="font-medium text-[#60a5fa]">本轮改动：</span>
            {selectedFile.changeSummary}
          </div>
        )}

        <p className="mt-2 text-[11.5px] leading-relaxed text-[#cfd4dc]">
          {selectedSymbol
            ? selectedSymbol.aiSummary || selectedSymbol.summary
            : selectedFile.aiSummary || selectedFile.summary}
        </p>

        {selectedSymbol?.kind === 'variable' ? (
          <div className="mt-2 flex gap-3 font-mono text-[10.5px] text-[#8b909a]">
            <span>类型: {selectedSymbol.dataType || 'var'}</span>
            <span>作用域: {selectedSymbol.scope || 'module'}</span>
          </div>
        ) : (
          <div className="mt-2 flex gap-3 font-mono text-[10.5px] text-[#8b909a]">
            <span>{selectedSymbol ? selectedSymbol.metrics.loc : selectedFile.metrics.loc} 行</span>
            <span>
              CC: {selectedSymbol ? selectedSymbol.metrics.cyclomatic : selectedFile.metrics.maxComplexity}
            </span>
            {!selectedSymbol && (
              <span>
                入/出: {selectedFile.metrics.fanIn}/{selectedFile.metrics.fanOut}
              </span>
            )}
          </div>
        )}

        {isNotDeleted && (
          <>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {!drillFile && (
                <button
                  type="button"
                  onClick={() => onDrillDownFile(selectedFile.id)}
                  className="flex flex-1 items-center justify-center gap-1 rounded bg-[#232733] px-2 py-1.5 text-[11.5px] font-medium text-[#e6e8ec] hover:bg-[#2f3545] cursor-pointer"
                >
                  {selectedFile.symbols.length > 0 ? '展开内部' : '打开源码'}
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                disabled={loadingFileDetail}
                onClick={() => onAnalyzeFileDetail(selectedFile.id, true)}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-[#3b82f6] px-2 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
              >
                {loadingFileDetail ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3" />
                )}
                {selectedFile.detailSource === 'agent' ? 'AI 重展开内部' : 'AI 展开内部'}
              </button>
            </div>

            {onOpenInLogicGraph && (
              <button
                type="button"
                onClick={() =>
                  onOpenInLogicGraph(
                    selectedFile.id,
                    selectedSymbol?.kind === 'function' ||
                      selectedSymbol?.kind === 'method' ||
                      selectedSymbol?.kind === 'async_function' ||
                      selectedSymbol?.kind === 'async_method'
                      ? selectedSymbol.name
                      : undefined
                  )
                }
                className="mt-1.5 flex w-full items-center justify-center gap-1 rounded border border-[#2c2845] bg-[#181628] py-1 text-[11px] font-medium text-[#c4b5fd] hover:border-[#7c3aed] hover:text-white cursor-pointer"
              >
                在逻辑图中查看控制流 (if/for)
              </button>
            )}

            <div className="mt-1.5 flex gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onQuickEdit(
                    selectedFile.id,
                    selectedSymbol?.startLine || 1,
                    selectedSymbol?.qualifiedName || selectedFile.name
                  )
                }
                className="flex flex-1 items-center justify-center gap-1 rounded border border-[#262a35] bg-[#191c24] py-1 text-[11px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
              >
                <Code2 className="h-3 w-3" />
                直接编辑{selectedSymbol ? ` (L${selectedSymbol.startLine})` : ''}
              </button>
              <button
                type="button"
                onClick={() =>
                  onOpenExternalEditor(selectedFile.id, selectedSymbol?.startLine || 1)
                }
                className="inline-flex items-center gap-1 rounded border border-[#262a35] bg-[#191c24] px-2 py-1 text-[11px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
                title="在 VS Code / Cursor / 系统默认编辑器打开并定位到该行"
              >
                <ExternalLink className="h-3 w-3" />
                外部打开
              </button>
            </div>
          </>
        )}

        {/* Dependencies quick jump */}
        {!drillFile && (selectedFile.resolvedImports.length > 0 || incomingFiles.length > 0) && (
          <div className="mt-3 flex flex-col gap-2 border-t border-[#22252e] pt-2.5">
            {selectedFile.resolvedImports.length > 0 && (
              <div>
                <div className="text-[10.5px] text-[#737885]">依赖下游</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {selectedFile.resolvedImports.map((imp) => (
                    <button
                      key={imp}
                      type="button"
                      onClick={() => onFocusFile(imp)}
                      className="rounded bg-[#1e222c] px-1.5 py-0.5 font-mono text-[10.5px] text-[#93c5fd] hover:bg-[#292f40] cursor-pointer"
                    >
                      {imp.split('/').pop()}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {incomingFiles.length > 0 && (
              <div>
                <div className="text-[10.5px] text-[#737885]">被上游引用</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {incomingFiles.map((inc) => (
                    <button
                      key={inc}
                      type="button"
                      onClick={() => onFocusFile(inc)}
                      className="rounded bg-[#1e222c] px-1.5 py-0.5 font-mono text-[10.5px] text-[#b2b7c2] hover:bg-[#292f40] hover:text-white cursor-pointer"
                    >
                      {inc.split('/').pop()}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Collapsible on-demand source preview */}
        {isNotDeleted && (
          <div className="mt-2.5 border-t border-[#22252e] pt-2">
            <button
              type="button"
              onClick={() => void handleToggleCode()}
              className="flex w-full items-center justify-between text-[11px] text-[#8b909a] hover:text-[#e6e8ec] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1">
                <Eye className="h-3 w-3" /> 按需查看源码片段
              </span>
              {showCode ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            {showCode && (
              <pre className="mt-2 max-h-52 overflow-auto rounded bg-[#0a0b0e] p-2 font-mono text-[10.5px] leading-relaxed text-[#b2b7c2]">
                {loadingCode ? '读取中...' : codeSnippet}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function StarInspectorSidebar({
  graph,
  workspaceView = 'map',
  activeRepoPath,
  changedCount,
  searchQuery,
  onChangeSearchQuery,
  colorMode,
  onChangeColorMode,
  diffOnly,
  onChangeDiffOnly,
  clusterIds,
  selectedClusterId,
  onToggleCluster,
  drillFile,
  selectedDomain,
  selectedSymbolGroup,
  selectedFile,
  selectedSymbol,
  incomingFiles,
  interpretingDomain,
  loadingFileDetail,
  onEnterDomain,
  onInterpretDomain,
  onEnterSymbolGroup,
  onSelectSymbolInGroup,
  onDrillDownFile,
  onAnalyzeFileDetail,
  onFocusFile,
  onQuickEdit,
  onOpenExternalEditor,
  onOpenInLogicGraph,
}: StarInspectorSidebarProps) {
  const [dirFilterOpen, setDirFilterOpen] = useState(false);

  if (!graph) {
    return (
      <div className="flex h-full flex-col gap-4 overflow-y-auto p-3.5 text-xs">
        <div className="py-12 text-center text-[#737885]">等待载入项目仓库...</div>
      </div>
    );
  }

  const edgeCount = graph.edges.filter((e) => e.diffStatus !== 'deleted').length;
  const cycleCount = graph.health.circularChains.length;
  const hasSelection = Boolean(selectedDomain || selectedSymbolGroup || selectedFile);

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3.5 text-xs">
      {/* Compact Project Header + Inline Stat Strip */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[13px] font-semibold text-[#f1f3f7]">
            {graph.repoName}
          </span>
          <span className="shrink-0 rounded bg-[#181b23] px-1.5 py-0.5 font-mono text-[10px] text-[#8b95a7]">
            {graph.diff?.branch || 'local'}
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10.5px] text-[#8b909a]">
          <span>{graph.health.totalFiles} 文件</span>
          <span className="text-[#363b47]">·</span>
          <span>{edgeCount} 边</span>
          {changedCount > 0 && (
            <>
              <span className="text-[#363b47]">·</span>
              <span className="text-[#e09145]">{changedCount} 改动</span>
            </>
          )}
          {cycleCount > 0 && (
            <>
              <span className="text-[#363b47]">·</span>
              <span className="text-[#e06c6c]">{cycleCount} 循环</span>
            </>
          )}
        </div>
      </div>

      {workspaceView === 'map' && (
        <div className="flex flex-col gap-2">
          {/* Search */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#5c6270]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onChangeSearchQuery(e.target.value)}
              placeholder="搜索文件、函数或职责..."
              className="h-7.5 w-full rounded-md border border-[#23262f] bg-[#0a0b0e] pl-8 pr-7 text-xs text-[#e6e8ec] placeholder:text-[#555a66] focus:border-[#3b82f6] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onChangeSearchQuery('')}
                className="absolute right-2 top-2 text-[#737885] hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Compact Color Overlay Row + inline Diff-only pill */}
          <div className="flex items-center gap-1.5">
            <div className="grid flex-1 grid-cols-3 gap-0.5 rounded-md border border-[#22252e] bg-[#0c0d11] p-0.5 text-[11px]">
              {(
                [
                  ['cluster', '模块'],
                  ['diff', 'Diff'],
                  ['shishan', '史山'],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => onChangeColorMode(m)}
                  className={`rounded py-1 font-medium transition cursor-pointer ${
                    colorMode === m
                      ? 'bg-[#3b82f6] text-white'
                      : 'text-[#8b909a] hover:text-[#e6e8ec]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => onChangeDiffOnly(!diffOnly)}
              className={`h-[29px] shrink-0 rounded-md border px-2 text-[11px] font-medium transition cursor-pointer ${
                diffOnly
                  ? 'border-[#e09145]/60 bg-[#2d2013] text-[#f5b673]'
                  : 'border-[#22252e] bg-[#14161d] text-[#8b909a] hover:text-[#e6e8ec]'
              }`}
              title="仅显示本轮 Git Diff 变动文件"
            >
              仅改
            </button>
          </div>
        </div>
      )}

      {/* HERO INSPECTOR IMMEDIATELY AT TOP (zero scrolling to find AI 展开内部!) */}
      {selectedDomain && (
        <SelectedDomainCard
          domain={selectedDomain}
          interpretingDomain={interpretingDomain}
          onEnterDomain={onEnterDomain}
          onInterpretDomain={onInterpretDomain}
          onDrillDownFile={onDrillDownFile}
        />
      )}

      {selectedSymbolGroup && drillFile && (
        <SelectedSymbolGroupCard
          group={selectedSymbolGroup}
          drillFile={drillFile}
          onEnterSymbolGroup={onEnterSymbolGroup}
          onSelectSymbolInGroup={onSelectSymbolInGroup}
        />
      )}

      {selectedFile && !selectedSymbolGroup && (
        <SelectedNodeCard
          activeRepoPath={activeRepoPath}
          drillFile={drillFile}
          selectedFile={selectedFile}
          selectedSymbol={selectedSymbol}
          incomingFiles={incomingFiles}
          loadingFileDetail={loadingFileDetail}
          onDrillDownFile={onDrillDownFile}
          onAnalyzeFileDetail={onAnalyzeFileDetail}
          onFocusFile={onFocusFile}
          onQuickEdit={onQuickEdit}
          onOpenExternalEditor={onOpenExternalEditor}
          onOpenInLogicGraph={onOpenInLogicGraph}
        />
      )}

      {/* Idle State: Architecture Summary + Functional Domain Quick Jump List */}
      {!hasSelection && (
        <>
          {graph.architectureSummary && (
            <div className="rounded-md border border-[#1f222b] bg-[#15171d] p-2.5 text-[11.5px] leading-relaxed text-[#cfd4dc]">
              <div className="mb-1 text-[10.5px] font-medium text-[#7d8597]">架构概览</div>
              {graph.architectureSummary}
            </div>
          )}

          {graph.domains.length > 0 && (
            <div className="border-t border-[#1f222b] pt-2.5">
              <div className="mb-1.5 text-[10.5px] font-medium text-[#7d8597]">
                功能模块 ({graph.domains.length})
              </div>
              <div className="flex flex-col gap-1">
                {graph.domains.slice(0, 12).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => onEnterDomain(d.id)}
                    className="flex items-center justify-between gap-2 rounded-md border border-transparent px-2 py-1.5 text-left hover:border-[#252a36] hover:bg-[#171a22] cursor-pointer"
                  >
                    <span className="truncate text-[11.5px] text-[#d5dbe6]">{d.name}</span>
                    <span className="shrink-0 font-mono text-[10px] text-[#737c8f]">
                      {d.fileIds.length}
                      {d.modifiedCount > 0 && (
                        <span className="ml-1 text-[#e09145]">·{d.modifiedCount}改</span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Raw Directory Filter — demoted to collapsed accordion at bottom */}
      {workspaceView === 'map' && !drillFile && graph.clusters.length > 0 && (
        <div className="mt-auto border-t border-[#1f222b] pt-2">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setDirFilterOpen((v) => !v)}
              className="flex items-center gap-1 py-1 text-[11px] text-[#7d8597] hover:text-[#d5dbe6] cursor-pointer"
            >
              {dirFilterOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              <span>按目录筛选 ({graph.clusters.length})</span>
            </button>
            {selectedClusterId && (
              <button
                type="button"
                onClick={() => onToggleCluster(null)}
                className="text-[10.5px] text-[#60a5fa] hover:underline cursor-pointer"
              >
                重置
              </button>
            )}
          </div>
          {(dirFilterOpen || Boolean(selectedClusterId)) && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {graph.clusters.map((c) => {
                const dotColor = getClusterColor(c.id, clusterIds);
                const active = selectedClusterId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onToggleCluster(active ? null : c.id)}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] transition cursor-pointer ${
                      active
                        ? 'border-[#3b82f6] bg-[#182030] text-white'
                        : 'border-[#22252e] bg-[#15171d] text-[#a5aebf] hover:border-[#343948] hover:text-white'
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                    />
                    <span className="max-w-[115px] truncate">{c.name}</span>
                    <span className="font-mono text-[9.5px] text-[#6c7485]">{c.fileIds.length}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
