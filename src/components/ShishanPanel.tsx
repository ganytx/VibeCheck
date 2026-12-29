import { useState } from 'react';
import { Check, ClipboardCopy, Loader2 } from 'lucide-react';
import type { ProjectGraph } from '../../shared/types';

interface ShishanPanelProps {
  graph: ProjectGraph | null;
  onShowShishanOverlay: () => void;
  onFocusFile: (fileId: string) => void;
  onDrillDownFile: (fileId: string) => void;
  onGenerateFixPrompt: (fileId?: string) => Promise<string>;
}

function DeltaTag({ value }: { value: number }) {
  if (value === 0) return <span className="font-mono text-[10.5px] text-[#737885]">±0</span>;
  const bad = value > 0;
  return (
    <span className={`font-mono text-[10.5px] font-medium ${bad ? 'text-[#d65c5c]' : 'text-[#5ab885]'}`}>
      {value > 0 ? `+${value}` : value}
    </span>
  );
}

export function ShishanPanel({
  graph,
  onShowShishanOverlay,
  onFocusFile,
  onDrillDownFile,
  onGenerateFixPrompt,
}: ShishanPanelProps) {
  const [fixPrompt, setFixPrompt] = useState('');
  const [loadingFix, setLoadingFix] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!graph) {
    return (
      <div className="p-4 text-center text-xs text-[#737885]">
        打开项目后自动评估复杂度、耦合度与循环依赖。
      </div>
    );
  }

  const { health, healthDelta } = graph;
  const ranked = [...graph.files]
    .filter((f) => f.diffStatus !== 'deleted')
    .sort((a, b) => b.metrics.shishanScore - a.metrics.shishanScore);

  const handleGenerate = async (fileId?: string) => {
    setLoadingFix(true);
    try {
      const prompt = await onGenerateFixPrompt(fileId);
      setFixPrompt(prompt);
    } finally {
      setLoadingFix(false);
    }
  };

  return (
    <div className="flex flex-col gap-3.5 text-xs">
      {/* Compact metrics table */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5">
          <div className="text-[10.5px] text-[#737885]">史山指数</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`font-mono text-lg font-bold tabular-nums ${
                health.overallShishanScore >= 60
                  ? 'text-[#d65c5c]'
                  : health.overallShishanScore >= 35
                    ? 'text-[#e09145]'
                    : 'text-[#e6e8ec]'
              }`}
            >
              {health.overallShishanScore}
            </span>
            {healthDelta && <DeltaTag value={healthDelta.overallShishanDelta} />}
          </div>
        </div>

        <div className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5">
          <div className="text-[10.5px] text-[#737885]">圈复杂度 (均/峰)</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-mono text-base font-bold tabular-nums text-[#e6e8ec]">
              {health.avgComplexity}/{health.maxComplexity}
            </span>
            {healthDelta && <DeltaTag value={healthDelta.avgComplexityDelta} />}
          </div>
        </div>

        <div className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5">
          <div className="text-[10.5px] text-[#737885]">扇出耦合 (均/峰)</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-mono text-base font-bold tabular-nums text-[#e6e8ec]">
              {health.avgCoupling}/{health.maxCoupling}
            </span>
            {healthDelta && <DeltaTag value={healthDelta.avgCouplingDelta} />}
          </div>
        </div>

        <div className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5">
          <div className="text-[10.5px] text-[#737885]">循环依赖</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`font-mono text-base font-bold tabular-nums ${
                health.circularChains.length > 0 ? 'text-[#d65c5c]' : 'text-[#5ab885]'
              }`}
            >
              {health.circularChains.length} 组
            </span>
            {healthDelta && <DeltaTag value={healthDelta.newCircularChains} />}
          </div>
        </div>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={onShowShishanOverlay}
          className="flex-1 rounded-md border border-[#2b303d] bg-[#181b22] px-2.5 py-1.5 text-[11.5px] text-[#d5d9e2] hover:border-[#d65c5c] hover:text-white cursor-pointer"
        >
          在星图标红异常点
        </button>
        <button
          type="button"
          disabled={loadingFix}
          onClick={() => handleGenerate(undefined)}
          className="flex-1 inline-flex items-center justify-center gap-1 rounded-md bg-[#232733] px-2.5 py-1.5 text-[11.5px] font-medium text-[#e6e8ec] hover:bg-[#2e3445] cursor-pointer"
        >
          {loadingFix && <Loader2 className="h-3 w-3 animate-spin" />}
          生成解耦纠偏指令
        </button>
      </div>

      {/* Circular chains */}
      {health.circularChains.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#d65c5c]">
            循环依赖环
          </div>
          <div className="flex flex-col gap-1.5">
            {health.circularChains.map((chain, i) => (
              <div
                key={i}
                className="flex flex-wrap items-center gap-1 rounded-md border border-[#3a2225] bg-[#181113] p-2 font-mono text-[11px] text-[#e08b8b]"
              >
                {chain.map((f, idx) => (
                  <span key={f} className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onFocusFile(f)}
                      className="hover:text-white hover:underline cursor-pointer"
                    >
                      {f.split('/').pop()}
                    </button>
                    {idx < chain.length - 1 && <span>⇄</span>}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Ranked files */}
      <div>
        <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
          风险文件排行
        </div>
        <div className="flex flex-col gap-1.5">
          {ranked.slice(0, 8).map((f) => (
            <div
              key={f.id}
              className="rounded-md border border-[#22252e] bg-[#15171d] px-2.5 py-2"
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onFocusFile(f.id)}
                  className="truncate font-mono text-[11px] text-[#e6e8ec] hover:text-[#60a5fa] cursor-pointer"
                >
                  {f.id}
                </button>
                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      f.metrics.shishanScore >= 65
                        ? 'text-[#d65c5c]'
                        : f.metrics.shishanScore >= 38
                          ? 'text-[#e09145]'
                          : 'text-[#8b909a]'
                    }`}
                  >
                    {f.metrics.shishanScore}
                  </span>
                  <button
                    type="button"
                    onClick={() => onDrillDownFile(f.id)}
                    className="text-[10.5px] text-[#8b909a] hover:text-white cursor-pointer"
                  >
                    展开
                  </button>
                  {f.metrics.shishanScore >= 38 && (
                    <button
                      type="button"
                      onClick={() => handleGenerate(f.id)}
                      className="text-[10.5px] text-[#e08b8b] hover:text-white cursor-pointer"
                    >
                      解耦
                    </button>
                  )}
                </div>
              </div>
              {f.metrics.shishanReasons.length > 0 && (
                <div className="mt-1 text-[10.5px] text-[#8b909a]">
                  {f.metrics.shishanReasons.join(' · ')}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Generated refactoring prompt */}
      {fixPrompt && (
        <div className="rounded-md border border-[#262a35] bg-[#15171d] p-2.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[#e6e8ec]">解耦纠偏指令</span>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(fixPrompt);
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }}
              className="inline-flex items-center gap-1 rounded bg-[#232733] px-2 py-1 text-[11px] text-[#e6e8ec] hover:bg-[#2f3545] cursor-pointer"
            >
              {copied ? <Check className="h-3 w-3 text-[#5ab885]" /> : <ClipboardCopy className="h-3 w-3" />}
              {copied ? '已复制' : '复制'}
            </button>
          </div>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[#0b0c10] p-2 font-mono text-[10.5px] leading-relaxed text-[#b2b7c2]">
            {fixPrompt}
          </pre>
        </div>
      )}
    </div>
  );
}
