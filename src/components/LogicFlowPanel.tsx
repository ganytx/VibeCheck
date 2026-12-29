import { ArrowRight, Layers, Loader2, Play, Sparkles, X } from 'lucide-react';
import type { LogicFlow, ProjectGraph } from '../../shared/types';

interface LogicFlowPanelProps {
  graph: ProjectGraph | null;
  activeFlow: LogicFlow | null;
  enriching: boolean;
  onSelectFlow: (flow: LogicFlow | null) => void;
  onFocusFile: (fileId: string) => void;
  onDrillDownFile: (fileId: string) => void;
  onAgentBuild: (mode: 'auto' | 'full') => void;
}

export function LogicFlowPanel({
  graph,
  activeFlow,
  enriching,
  onSelectFlow,
  onFocusFile,
  onDrillDownFile,
  onAgentBuild,
}: LogicFlowPanelProps) {
  if (!graph) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-[#737885]">
        打开项目后，自动提炼项目架构层级与核心执行主线。
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-3.5 text-xs">
      {/* Architecture Overview */}
      <div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#737885]">
            架构概览
          </span>
          <span className="font-mono text-[10.5px] text-[#737885]">
            {graph.graphEngine === 'hybrid' ? 'Agent 语义图谱' : '静态链路推导'}
          </span>
        </div>
        <p className="mt-2 leading-relaxed text-[#cfd4dc]">
          {graph.architectureSummary || '正在梳理项目核心入口与依赖拓扑。'}
        </p>

        {graph.aiDeltaSummary && (
          <div className="mt-2.5 rounded-md border border-[#252a36] bg-[#161922] px-2.5 py-2 text-[11.5px] leading-relaxed text-[#b8c4d9]">
            <span className="font-medium text-[#e6e8ec]">本轮变更解读：</span>
            {graph.aiDeltaSummary}
          </div>
        )}

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            disabled={enriching}
            onClick={() => onAgentBuild('auto')}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#3b82f6] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
          >
            {enriching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {graph.graphEngine === 'hybrid' ? 'Agent 按 Diff 增量更新' : 'Agent 通读源码建图与主线'}
          </button>
        </div>
      </div>

      {/* Core Logic Flows (Spotlight on Star Map) */}
      <div className="border-t border-[#22252e] pt-3.5">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#737885]">
            核心逻辑主线 ({graph.logicFlows.length})
          </span>
          {activeFlow && (
            <button
              type="button"
              onClick={() => onSelectFlow(null)}
              className="inline-flex items-center gap-0.5 text-[11px] text-[#8b909a] hover:text-[#e6e8ec] cursor-pointer"
            >
              <X className="h-3 w-3" /> 退出聚光
            </button>
          )}
        </div>

        {graph.logicFlows.length === 0 ? (
          <div className="rounded-md border border-[#22252e] bg-[#15171d] p-3 text-[11.5px] text-[#737885]">
            暂未检测到跨文件调用链，可点击上方「Agent 通读源码建图与主线」由只读 Agent 自动梳理。
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {graph.logicFlows.map((flow) => {
              const isActive = activeFlow?.id === flow.id;
              return (
                <div
                  key={flow.id}
                  className={`rounded-md border transition ${
                    isActive
                      ? 'border-[#3b82f6] bg-[#151a24]'
                      : 'border-[#22252e] bg-[#15171d] hover:border-[#323746]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectFlow(isActive ? null : flow)}
                    className="flex w-full items-start justify-between gap-2 p-2.5 text-left cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-[#e6e8ec]">
                        <Play
                          className={`h-3 w-3 shrink-0 ${
                            isActive ? 'fill-[#3b82f6] text-[#3b82f6]' : 'text-[#737885]'
                          }`}
                        />
                        <span className="truncate">{flow.name}</span>
                      </div>
                      {flow.description && (
                        <div className="mt-1 text-[11px] leading-snug text-[#8b909a]">
                          {flow.description}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[10.5px] text-[#737885]">
                      {flow.steps.length} 步
                    </span>
                  </button>

                  {isActive && (
                    <div className="border-t border-[#222836] px-2.5 py-2">
                      <div className="flex flex-col gap-1.5">
                        {flow.steps.map((step, idx) => (
                          <div
                            key={`${step.fileId}-${idx}`}
                            className="group flex items-start gap-2 rounded px-1.5 py-1 hover:bg-[#1d2230]"
                          >
                            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#3b82f6] font-mono text-[10px] font-bold text-white">
                              {idx + 1}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <button
                                  type="button"
                                  onClick={() => onFocusFile(step.fileId)}
                                  className="truncate font-mono text-[11px] font-medium text-[#e6e8ec] hover:text-[#60a5fa] cursor-pointer"
                                >
                                  {step.title}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDrillDownFile(step.fileId)}
                                  className="shrink-0 text-[10px] text-[#737885] opacity-0 group-hover:opacity-100 hover:text-[#e6e8ec] cursor-pointer"
                                >
                                  展开 <ArrowRight className="inline h-2.5 w-2.5" />
                                </button>
                              </div>
                              <div className="mt-0.5 text-[11px] leading-snug text-[#9ba1ad]">
                                {step.action}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Architectural Layers */}
      <div className="border-t border-[#22252e] pt-3.5">
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
          <Layers className="h-3.5 w-3.5" />
          <span>架构分层 ({graph.layers.length})</span>
        </div>
        <div className="flex flex-col gap-2">
          {graph.layers.map((layer) => (
            <div
              key={layer.id}
              className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5"
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#e6e8ec]">{layer.name}</span>
                <span className="font-mono text-[10.5px] text-[#737885]">
                  {layer.fileIds.length} 文件
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[#7d8390]">{layer.description}</div>
              <div className="mt-2 flex flex-wrap gap-1">
                {layer.fileIds.slice(0, 8).map((fid) => (
                  <button
                    key={fid}
                    type="button"
                    onClick={() => onFocusFile(fid)}
                    className="rounded bg-[#1e212b] px-1.5 py-0.5 font-mono text-[10.5px] text-[#c4c9d4] hover:bg-[#292e3d] hover:text-white cursor-pointer"
                  >
                    {fid.split('/').pop()}
                  </button>
                ))}
                {layer.fileIds.length > 8 && (
                  <span className="px-1 py-0.5 text-[10.5px] text-[#737885]">
                    +{layer.fileIds.length - 8}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
