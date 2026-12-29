import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  EyeOff,
  Loader2,
  XCircle,
} from 'lucide-react';
import type { AgentToolTrace, AuditReport } from '../../shared/types';

interface AuditPanelProps {
  userRequirementInput: string;
  onChangeUserRequirementInput: (val: string) => void;
  aiReportInput: string;
  onChangeReportInput: (val: string) => void;
  auditing: boolean;
  auditSteps?: AgentToolTrace[];
  latestAudit: AuditReport | null;
  llmEnabled: boolean;
  onRunAudit: () => void;
  onFocusFile: (fileId: string) => void;
}

export function AuditPanel({
  userRequirementInput,
  onChangeUserRequirementInput,
  aiReportInput,
  onChangeReportInput,
  auditing,
  auditSteps = [],
  latestAudit,
  llmEnabled,
  onRunAudit,
  onFocusFile,
}: AuditPanelProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex flex-col gap-3.5 text-xs">
      {/* Input boxes: User Requirement + AI Report (3-way verification) */}
      <div className="flex flex-col gap-3">
        <div>
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#737885]">
            我提的原始需求 / Prompt（选填）
          </span>
          <textarea
            value={userRequirementInput}
            onChange={(e) => onChangeUserRequirementInput(e.target.value)}
            rows={3}
            placeholder="把你这一轮给写代码 AI 的需求复制进来，审核时会重点揪出「漏做/没按要求改」..."
            className="mt-1.5 w-full resize-y rounded-md border border-[#262a35] bg-[#0b0c10] p-2.5 text-xs leading-relaxed text-[#e6e8ec] placeholder:text-[#555a66] focus:border-[#3b82f6] focus:outline-none"
          />
        </div>

        <div>
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#737885]">
            粘贴写代码 AI 的汇报
          </span>

          <textarea
            value={aiReportInput}
            onChange={(e) => onChangeReportInput(e.target.value)}
            rows={4}
            placeholder="把写代码 AI 给你的完成汇报粘贴到这里，点击核验后将严格对照真实 Git Diff 逐条验证..."
            className="mt-1.5 w-full resize-y rounded-md border border-[#262a35] bg-[#0b0c10] p-2.5 text-xs leading-relaxed text-[#e6e8ec] placeholder:text-[#555a66] focus:border-[#3b82f6] focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[#737885]">
            引擎：{llmEnabled ? '只读 LLM Agent' : '离线静态核验'}
          </span>
          <button
            type="button"
            disabled={auditing || (!aiReportInput.trim() && !userRequirementInput.trim())}
            onClick={onRunAudit}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#3b82f6] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#2563eb] disabled:opacity-45 cursor-pointer"
          >
            {auditing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {userRequirementInput.trim() && aiReportInput.trim()
              ? '对照 Diff 三方核验'
              : '对照 Diff 逐条核验'}
          </button>
        </div>
      </div>

      {/* Live Tool-Calling Audit Progress */}
      {auditing && (
        <div className="rounded-md border border-[#24324a] bg-[#101520] p-2.5 text-[11px]">
          <div className="flex items-center gap-1.5 font-medium text-[#93c5fd]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>
              {auditSteps.length > 0
                ? `只读 Agent 正在翻阅源码与 Diff（已查 ${auditSteps.length} 处）...`
                : '只读 Agent 正在启动并规划核验...'}
            </span>
          </div>
          {auditSteps.length > 0 && (
            <div className="mt-2 flex max-h-32 flex-col gap-1 overflow-y-auto border-t border-[#1e2a3f] pt-1.5">
              {auditSteps.map((s, idx) => (
                <div key={`${s.tool}-${idx}`} className="flex items-center gap-1.5 text-[10.5px]">
                  <span className="shrink-0 rounded bg-[#1b2436] px-1 py-0.5 font-mono text-[9.5px] text-[#a5b4fc]">
                    {s.tool}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[#cfd4dc]" title={s.target}>
                    {s.target}
                  </span>
                  <span className="shrink-0 text-[9.5px] text-[#7d8597]">{s.summary}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Results */}
      {!latestAudit ? (
        <div className="rounded-md border border-dashed border-[#262a35] p-4 text-center text-[11.5px] leading-relaxed text-[#737885]">
          对照真实 Git Diff 核验每条声称是否落实，揪出偷懒占位、安全漏洞与未汇报暗改。
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Verdict Summary */}
          <div className="rounded-md border border-[#262a35] bg-[#15171d] p-3">
            <div className="flex items-baseline justify-between">
              <span
                className={`text-sm font-semibold ${
                  latestAudit.verdict === 'pass'
                    ? 'text-[#5ab885]'
                    : latestAudit.verdict === 'suspicious'
                      ? 'text-[#e09145]'
                      : 'text-[#d65c5c]'
                }`}
              >
                {latestAudit.verdict === 'pass'
                  ? '核验通过'
                  : latestAudit.verdict === 'suspicious'
                    ? '存在敷衍/存疑'
                    : '发现未落实或糊弄'}
              </span>
              <span className="font-mono text-lg font-bold tabular-nums text-[#e6e8ec]">
                {latestAudit.trustScore}
                <span className="text-xs font-normal text-[#737885]">/100</span>
              </span>
            </div>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#b2b7c2]">
              {latestAudit.summary}
            </p>
            {latestAudit.toolTrace && latestAudit.toolTrace.length > 0 && (
              <details className="mt-2 rounded border border-[#202533] bg-[#101219] px-2 py-1 text-[10.5px] text-[#8b909a]">
                <summary className="cursor-pointer select-none text-[#93c5fd] hover:text-white">
                  已实查 {latestAudit.toolTrace.length} 处源码与 Diff（展开查看查证轨迹）
                </summary>
                <div className="mt-1.5 flex max-h-36 flex-col gap-1 overflow-y-auto border-t border-[#1d2230] pt-1.5">
                  {latestAudit.toolTrace.map((t, idx) => (
                    <div key={`${t.tool}-${idx}`} className="flex items-center gap-1.5">
                      <span className="shrink-0 rounded bg-[#1b2130] px-1 py-0.5 font-mono text-[9.5px] text-[#a5b4fc]">
                        {t.tool}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[#cfd4dc]" title={t.target}>
                        {t.target}
                      </span>
                      <span className="shrink-0 text-[9.5px] text-[#737885]">{t.summary}</span>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>

          {/* Checklist */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
              逐条核验 ({latestAudit.claims.length})
            </div>
            <div className="flex flex-col gap-1.5">
              {latestAudit.claims.map((c) => {
                const Icon =
                  c.status === 'verified'
                    ? CheckCircle2
                    : c.status === 'partial'
                      ? AlertTriangle
                      : XCircle;
                const statusColor =
                  c.status === 'verified'
                    ? 'text-[#5ab885]'
                    : c.status === 'partial'
                      ? 'text-[#e09145]'
                      : 'text-[#d65c5c]';
                const statusText =
                  c.status === 'verified'
                    ? '已落实'
                    : c.status === 'partial'
                      ? '部分/敷衍'
                      : '未落实';
                return (
                  <div
                    key={c.id}
                    className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="leading-snug text-[#e6e8ec]">{c.claim}</span>
                      <span className={`inline-flex shrink-0 items-center gap-1 font-medium ${statusColor}`}>
                        <Icon className="h-3.5 w-3.5" />
                        {statusText}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-[#8b909a]">{c.evidence}</div>
                    {c.issue && (
                      <div className="mt-1 text-[11px] text-[#e08b8b]">{c.issue}</div>
                    )}
                    {c.relatedFiles.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {c.relatedFiles.map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => onFocusFile(f)}
                            className="rounded bg-[#1e222c] px-1.5 py-0.5 font-mono text-[10.5px] text-[#93c5fd] hover:bg-[#282e3d] cursor-pointer"
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Unreported Changes */}
          {latestAudit.unreportedChanges.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#e09145]">
                <EyeOff className="h-3.5 w-3.5" />
                <span>未汇报的暗改 ({latestAudit.unreportedChanges.length})</span>
              </div>
              <div className="flex flex-col gap-1.5">
                {latestAudit.unreportedChanges.map((u) => (
                  <button
                    key={u.filePath}
                    type="button"
                    onClick={() => onFocusFile(u.filePath)}
                    className="flex flex-col items-start rounded-md border border-[#3a2e1f] bg-[#1b1712] p-2 text-left hover:border-[#e09145] cursor-pointer"
                  >
                    <span className="font-mono text-[11px] text-[#e8b474]">
                      [{u.changeType}] {u.filePath}
                    </span>
                    <span className="mt-0.5 text-[11px] text-[#a5aab5]">{u.detail}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Security / Laziness Findings */}
          {latestAudit.securityAndLaziness.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#d65c5c]">
                安全与偷懒告警 ({latestAudit.securityAndLaziness.length})
              </div>
              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                {latestAudit.securityAndLaziness.map((fd) => (
                  <button
                    key={fd.id}
                    type="button"
                    onClick={() => onFocusFile(fd.filePath)}
                    className="rounded-md border border-[#2a2024] bg-[#171214] px-2.5 py-1.5 text-left hover:border-[#d65c5c] cursor-pointer"
                  >
                    <div className="flex items-center justify-between font-mono text-[10.5px] text-[#e08b8b]">
                      <span className="truncate">
                        {fd.filePath}:{fd.line}
                      </span>
                      <span className="shrink-0 uppercase text-[#8b909a]">{fd.category}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#cfd4dc]">{fd.message}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Correction Prompt */}
          <div className="rounded-md border border-[#262a35] bg-[#15171d] p-2.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-[#e6e8ec]">纠偏指令</span>
              <button
                type="button"
                onClick={() => copyText('fix', latestAudit.correctionPrompt)}
                className="inline-flex items-center gap-1 rounded bg-[#232733] px-2 py-1 text-[11px] text-[#e6e8ec] hover:bg-[#2f3545] cursor-pointer"
              >
                {copiedKey === 'fix' ? <Check className="h-3 w-3 text-[#5ab885]" /> : <ClipboardCopy className="h-3 w-3" />}
                {copiedKey === 'fix' ? '已复制' : '复制'}
              </button>
            </div>
            <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap rounded bg-[#0b0c10] p-2 font-mono text-[10.5px] leading-relaxed text-[#b2b7c2]">
              {latestAudit.correctionPrompt}
            </pre>

            {latestAudit.mode === 'static' && latestAudit.externalReviewPrompt && (
              <button
                type="button"
                onClick={() => copyText('ext', latestAudit.externalReviewPrompt!)}
                className="mt-2 text-[11px] text-[#60a5fa] hover:underline cursor-pointer"
              >
                {copiedKey === 'ext' ? '已复制完整外部审查包' : '复制完整审查包（可粘贴给外部大模型复核）'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
