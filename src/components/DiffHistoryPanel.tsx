import { useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronRight,
  Code2,
  GitCommit,
  History,
  Loader2,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  DiffHistoryEntry,
  DiffMode,
  GitCommitInfo,
  ProjectGraph,
} from '../../shared/types';
import { api } from '../api';

interface DiffHistoryPanelProps {
  repoPath: string;
  diffMode: DiffMode;
  baseRef?: string;
  targetRef?: string;
  graph: ProjectGraph | null;
  diffHistory: DiffHistoryEntry[];
  commits: GitCommitInfo[];
  replayEntry: DiffHistoryEntry | null;
  enriching: boolean;
  savingSnap: boolean;
  onRunDiffInterpret: () => void;
  onSaveSnapshot: () => void;
  onSelectReplay: (entry: DiffHistoryEntry | null) => void;
  onInspectCommit: (commitHash: string) => void;
  onFocusFile: (fileId: string) => void;
  onQuickEditFile: (filePath: string, line: number, label?: string) => void;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return iso;
  }
}

function StatusPill({ status }: { status: string }) {
  if (status === 'added') {
    return <span className="rounded bg-[#13291e] px-1.5 py-0.5 text-[10px] font-medium text-[#5ab885]">新增</span>;
  }
  if (status === 'deleted') {
    return <span className="rounded bg-[#2b1518] px-1.5 py-0.5 text-[10px] font-medium text-[#e08b8b]">删除</span>;
  }
  return <span className="rounded bg-[#2d2213] px-1.5 py-0.5 text-[10px] font-medium text-[#e09145]">修改</span>;
}

function ColoredDiffView({ diffText }: { diffText: string }) {
  const lines = diffText.split(/\r?\n/);
  return (
    <pre className="mt-2 max-h-60 overflow-auto rounded bg-[#0a0b0e] p-2 font-mono text-[10.5px] leading-[17px]">
      {lines.map((line, idx) => {
        let cls = 'text-[#9ba1ad]';
        if (line.startsWith('+') && !line.startsWith('+++')) {
          cls = 'bg-[#12261b] text-[#7dd3a5]';
        } else if (line.startsWith('-') && !line.startsWith('---')) {
          cls = 'bg-[#291417] text-[#e08b8b]';
        } else if (line.startsWith('@@')) {
          cls = 'text-[#60a5fa]';
        }
        return (
          <div key={idx} className={`whitespace-pre px-1 ${cls}`}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}

export function DiffHistoryPanel({
  repoPath,
  diffMode,
  baseRef,
  targetRef,
  graph,
  diffHistory,
  commits,
  replayEntry,
  enriching,
  savingSnap,
  onRunDiffInterpret,
  onSaveSnapshot,
  onSelectReplay,
  onInspectCommit,
  onFocusFile,
  onQuickEditFile,
}: DiffHistoryPanelProps) {
  const [subTab, setSubTab] = useState<'current' | 'history'>('current');
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [fileDiffMap, setFileDiffMap] = useState<Record<string, string>>({});
  const [loadingDiffFile, setLoadingDiffFile] = useState<string | null>(null);
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  if (!graph) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-[#737885]">
        打开项目后，在此直观查看每轮代码改动与演进历史。
      </div>
    );
  }

  const changedFiles = graph.files.filter((f) => f.diffStatus !== 'unchanged');

  const handleToggleFileDiff = async (fileId: string) => {
    if (expandedFile === fileId) {
      setExpandedFile(null);
      return;
    }
    setExpandedFile(fileId);
    setLoadingDiffFile(fileId);
    try {
      const res = await api.getFileDiff({
        repoPath,
        filePath: fileId,
        diffMode,
        baseRef,
        targetRef,
      });
      setFileDiffMap((prev) => ({ ...prev, [fileId]: res.diff }));
    } catch (e) {
      setFileDiffMap((prev) => ({ ...prev, [fileId]: `加载 Diff 失败: ${(e as Error).message}` }));
    } finally {
      setLoadingDiffFile(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden text-xs">
      {/* Sub-tab bar */}
      <div className="grid shrink-0 grid-cols-2 border-b border-[#1f222b] px-3 pt-2.5 text-[11.5px]">
        <button
          type="button"
          onClick={() => setSubTab('current')}
          className={`border-b-2 pb-2 font-medium transition cursor-pointer ${
            subTab === 'current'
              ? 'border-[#3b82f6] text-[#f1f3f7]'
              : 'border-transparent text-[#737885] hover:text-[#cfd4dc]'
          }`}
        >
          本轮改动 ({changedFiles.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('history')}
          className={`border-b-2 pb-2 font-medium transition cursor-pointer ${
            subTab === 'history'
              ? 'border-[#3b82f6] text-[#f1f3f7]'
              : 'border-transparent text-[#737885] hover:text-[#cfd4dc]'
          }`}
        >
          变化历史 ({diffHistory.length})
        </button>
      </div>

      {/* Sub-tab 1: Current Diff Breakdown */}
      {subTab === 'current' && (
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
          {/* Action bar */}
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={enriching}
              onClick={onRunDiffInterpret}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#3b82f6] py-1.5 font-medium text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
            >
              {enriching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              AI 解读本轮改动
            </button>
            <button
              type="button"
              disabled={savingSnap}
              onClick={onSaveSnapshot}
              className="inline-flex items-center gap-1 rounded-md border border-[#262a35] bg-[#181b22] px-2.5 py-1.5 text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white disabled:opacity-50 cursor-pointer"
              title="将当前这一轮的改动与解读存入「变化历史」"
            >
              {savingSnap ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
              存为历史
            </button>
          </div>

          {/* Stale interpretations banner */}
          {graph.staleFileCount > 0 && (
            <div className="rounded-md border border-[#3a2e1f] bg-[#1b1712] px-2.5 py-2 text-[11px] text-[#e8b474]">
              检测到 <strong>{graph.staleFileCount}</strong> 个文件代码已更新，对应 AI 解读已标记为「旧」。点击上方「AI 解读本轮改动」即可增量刷新并自动记录到历史。
            </div>
          )}

          {/* AI Round Delta Summary */}
          {graph.aiDeltaSummary && (
            <div className="rounded-md border border-[#252a36] bg-[#151822] p-2.5">
              <div className="text-[10.5px] font-medium text-[#93c5fd]">本轮改动白话解读</div>
              <p className="mt-1 leading-relaxed text-[#d5d9e2]">{graph.aiDeltaSummary}</p>
            </div>
          )}

          {/* Dependency Edge Changes */}
          {graph.diff && (graph.diff.addedEdges.length > 0 || graph.diff.removedEdges.length > 0) && (
            <div className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5">
              <div className="text-[10.5px] font-medium text-[#8b909a]">依赖关系变化</div>
              <div className="mt-1.5 flex flex-col gap-1 font-mono text-[10.5px]">
                {graph.diff.addedEdges.slice(0, 6).map((e) => (
                  <div key={e} className="truncate text-[#5ab885]">
                    + {e}
                  </div>
                ))}
                {graph.diff.removedEdges.slice(0, 6).map((e) => (
                  <div key={e} className="truncate text-[#e08b8b]">
                    - {e}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Changed Files Detailed List */}
          {changedFiles.length === 0 ? (
            <div className="rounded-md border border-dashed border-[#262a35] p-5 text-center text-[11.5px] leading-relaxed text-[#737885]">
              当前对比模式下没有检测到改动文件。你可以在顶部切换「最近一次提交」或「自定义提交区间」查看历史改动。
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-[11px] text-[#737885]">
                <span>变动文件明细 ({changedFiles.length})</span>
                {graph.diff && (
                  <span className="font-mono">
                    <span className="text-[#5ab885]">+{graph.diff.totalLinesAdded}</span> /{' '}
                    <span className="text-[#e08b8b]">-{graph.diff.totalLinesDeleted}</span>
                  </span>
                )}
              </div>

              {changedFiles.map((f) => {
                const changedSyms = f.symbols.filter((s) => s.diffStatus !== 'unchanged');
                const isExpanded = expandedFile === f.id;
                return (
                  <div
                    key={f.id}
                    className="rounded-md border border-[#22252e] bg-[#15171d] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onFocusFile(f.id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                      >
                        <StatusPill status={f.diffStatus} />
                        <span className="truncate font-mono text-[11px] font-medium text-[#e6e8ec] hover:text-[#60a5fa]">
                          {f.id}
                        </span>
                      </button>
                      <span className="shrink-0 font-mono text-[10.5px]">
                        <span className="text-[#5ab885]">+{f.linesAdded}</span>
                        <span className="text-[#555a66]">/</span>
                        <span className="text-[#e08b8b]">-{f.linesDeleted}</span>
                      </span>
                    </div>

                    {/* Per-file change summary */}
                    <p className="mt-1.5 text-[11px] leading-relaxed text-[#b2b7c2]">
                      {f.changeSummary || f.aiSummary || f.summary}
                    </p>

                    {/* Changed functions/classes/variables pills */}
                    {changedSyms.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {changedSyms.slice(0, 6).map((s) => (
                          <span
                            key={s.id}
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                              s.diffStatus === 'added'
                                ? 'bg-[#12261b] text-[#7dd3a5]'
                                : s.diffStatus === 'deleted'
                                  ? 'bg-[#291417] text-[#e08b8b]'
                                  : 'bg-[#292012] text-[#e8b474]'
                            }`}
                          >
                            {s.diffStatus === 'added' ? '+' : s.diffStatus === 'deleted' ? '-' : '~'}{' '}
                            {s.qualifiedName}
                          </span>
                        ))}
                        {changedSyms.length > 6 && (
                          <span className="text-[10px] text-[#737885]">+{changedSyms.length - 6}</span>
                        )}
                      </div>
                    )}

                    {/* Action buttons: inline Diff viewer + quick edit */}
                    <div className="mt-2 flex items-center justify-between border-t border-[#20232c] pt-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => void handleToggleFileDiff(f.id)}
                        className="inline-flex items-center gap-1 text-[#93c5fd] hover:text-white cursor-pointer"
                      >
                        {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        {isExpanded ? '收起代码 Diff' : '查看具体改动行 (Diff)'}
                      </button>

                      {f.diffStatus !== 'deleted' && (
                        <button
                          type="button"
                          onClick={() => onQuickEditFile(f.id, 1, f.name)}
                          className="inline-flex items-center gap-1 text-[#8b909a] hover:text-white cursor-pointer"
                        >
                          <Code2 className="h-3 w-3" /> 编辑
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      loadingDiffFile === f.id ? (
                        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[#737885]">
                          <Loader2 className="h-3 w-3 animate-spin" /> 读取 Diff 中...
                        </div>
                      ) : (
                        <ColoredDiffView diffText={fileDiffMap[f.id] || ''} />
                      )
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: Persistent Multi-Round Diff History + Git Commits */}
      {subTab === 'history' && (
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
          {replayEntry && (
            <div className="flex items-center justify-between rounded-md border border-[#3b82f6] bg-[#151d2e] px-2.5 py-2 text-[11px] text-[#93c5fd]">
              <span className="truncate">正在星图回放：{replayEntry.label}</span>
              <button
                type="button"
                onClick={() => onSelectReplay(null)}
                className="ml-2 inline-flex shrink-0 items-center gap-0.5 text-white hover:underline cursor-pointer"
              >
                <X className="h-3 w-3" /> 回到当前
              </button>
            </div>
          )}

          {/* Saved Multi-Round Diff History */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
                <History className="h-3.5 w-3.5" />
                每轮解读与变化档案 ({diffHistory.length})
              </span>
              <button
                type="button"
                disabled={savingSnap}
                onClick={onSaveSnapshot}
                className="text-[11px] text-[#60a5fa] hover:underline cursor-pointer"
              >
                + 记入当前轮
              </button>
            </div>

            {diffHistory.length === 0 ? (
              <div className="rounded-md border border-dashed border-[#262a35] p-4 text-center text-[11.5px] leading-relaxed text-[#737885]">
                暂无历史记录。每次点击「AI 解读本轮改动」或「存为历史」，都会把该轮的完整变动清单、AI 白话解读与史山变化永久归档，方便随时回溯。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {diffHistory.map((entry) => {
                  const isReplaying = replayEntry?.id === entry.id;
                  const isOpen = expandedHistoryId === entry.id || isReplaying;
                  return (
                    <div
                      key={entry.id}
                      className={`rounded-md border transition ${
                        isReplaying
                          ? 'border-[#3b82f6] bg-[#151b28]'
                          : 'border-[#22252e] bg-[#15171d]'
                      }`}
                    >
                      <div className="p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedHistoryId((prev) => (prev === entry.id ? null : entry.id))
                            }
                            className="min-w-0 flex-1 text-left font-medium text-[#e6e8ec] hover:text-[#60a5fa] cursor-pointer"
                          >
                            <div className="truncate">{entry.label}</div>
                            <div className="mt-0.5 font-mono text-[10px] text-[#737885]">
                              {formatTime(entry.createdAt)} · {entry.files.length} 个文件 ·{' '}
                              <span className="text-[#5ab885]">+{entry.totalLinesAdded}</span>/
                              <span className="text-[#e08b8b]">-{entry.totalLinesDeleted}</span>
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={() => onSelectReplay(isReplaying ? null : entry)}
                            className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[10.5px] font-medium cursor-pointer ${
                              isReplaying
                                ? 'bg-[#3b82f6] text-white'
                                : 'bg-[#232733] text-[#cfd4dc] hover:bg-[#2f3545] hover:text-white'
                            }`}
                          >
                            <Play className="h-2.5 w-2.5" />
                            {isReplaying ? '退出回放' : '星图回放'}
                          </button>
                        </div>

                        {entry.aiDeltaSummary && (
                          <p className="mt-1.5 text-[11px] leading-relaxed text-[#c4c9d4]">
                            {entry.aiDeltaSummary}
                          </p>
                        )}

                        {entry.healthDelta && (
                          <div className="mt-1.5 flex gap-3 font-mono text-[10.5px] text-[#8b909a]">
                            <span>史山 {entry.health.overallShishanScore}</span>
                            {entry.healthDelta.overallShishanDelta !== 0 && (
                              <span
                                className={
                                  entry.healthDelta.overallShishanDelta > 0
                                    ? 'text-[#e08b8b]'
                                    : 'text-[#5ab885]'
                                }
                              >
                                ({entry.healthDelta.overallShishanDelta > 0 ? '+' : ''}
                                {entry.healthDelta.overallShishanDelta})
                              </span>
                            )}
                            {typeof entry.auditTrustScore === 'number' && (
                              <span className="text-[#93c5fd]">可信度 {entry.auditTrustScore}</span>
                            )}
                          </div>
                        )}
                      </div>

                      {isOpen && entry.files.length > 0 && (
                        <div className="border-t border-[#22252e] px-2.5 py-2">
                          <div className="flex flex-col gap-1.5">
                            {entry.files.map((item) => (
                              <div key={item.filePath} className="rounded bg-[#101218] p-2">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => onFocusFile(item.filePath)}
                                    className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] text-[#cfd4dc] hover:text-[#60a5fa] cursor-pointer"
                                  >
                                    <StatusPill status={item.status} />
                                    <span className="truncate">{item.filePath}</span>
                                  </button>
                                  <span className="shrink-0 font-mono text-[10px] text-[#737885]">
                                    +{item.linesAdded}/-{item.linesDeleted}
                                  </span>
                                </div>
                                {item.changeSummary && (
                                  <div className="mt-1 text-[10.5px] leading-snug text-[#9ba1ad]">
                                    {item.changeSummary}
                                  </div>
                                )}
                                {item.changedSymbols.length > 0 && (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {item.changedSymbols.slice(0, 4).map((s) => (
                                      <span
                                        key={s.name}
                                        className="rounded bg-[#1b1f29] px-1 py-0.5 font-mono text-[9.5px] text-[#9ba1ad]"
                                      >
                                        {s.status === 'added' ? '+' : s.status === 'deleted' ? '-' : '~'}{' '}
                                        {s.name}
                                      </span>
                                    ))}
                                  </div>
                                )}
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

          {/* Git Commits quick browser */}
          {commits.length > 1 && (
            <div className="border-t border-[#1f222b] pt-3">
              <div className="mb-2 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-[#737885]">
                <GitCommit className="h-3.5 w-3.5" />
                <span>按 Git 提交回看历史变化</span>
              </div>
              <div className="flex flex-col gap-1">
                {commits.slice(0, 10).map((c) => (
                  <button
                    key={c.hash}
                    type="button"
                    onClick={() => onInspectCommit(c.shortHash)}
                    className="flex items-center justify-between gap-2 rounded border border-[#20232c] bg-[#14161c] px-2.5 py-1.5 text-left hover:border-[#3b82f6] cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] text-[#e6e8ec]">{c.message}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-[#737885]">
                        {c.shortHash} · {c.date.slice(0, 10)}
                      </div>
                    </div>
                    <span className="shrink-0 text-[10.5px] text-[#60a5fa]">看这次 Diff</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
