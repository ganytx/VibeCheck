import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Loader2,
  MessageSquare,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentToolTrace, DiffMode } from '../../shared/types';
import { api } from '../api';
import type { StarViewLevel } from './StarMapCanvas';

interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  mode?: 'llm' | 'static';
  referencedFiles?: Array<{ fileId: string; reason: string }>;
  referencedDomainIds?: string[];
  toolTrace?: AgentToolTrace[];
}

interface FloatingAgentChatProps {
  repoPath: string;
  diffMode: DiffMode;
  baseRef?: string;
  targetRef?: string;
  viewLevel: StarViewLevel;
  activeDomainId: string | null;
  activeDomainName?: string;
  selectedFileId: string | null;
  drillFileId: string | null;
  activeFlowName?: string;
  llmEnabled: boolean;
  hasActiveHighlight: boolean;
  pendingQuestion?: { id: number; text: string } | null;
  onHighlightTargets: (ids: string[]) => void;
  onJumpToFile: (fileId: string) => void;
  onDrillDownFile: (fileId: string) => void;
}

const STARTER_QUESTIONS = [
  '这个项目整体怎么运转的？',
  '调用 LLM / AI 的功能在哪里实现？',
  '缓存和历史记录在哪里存储？',
  '当前视角下哪些文件最关键或有风险？',
];

export function FloatingAgentChat({
  repoPath,
  diffMode,
  baseRef,
  targetRef,
  viewLevel,
  activeDomainId,
  activeDomainName,
  selectedFileId,
  drillFileId,
  activeFlowName,
  llmEnabled,
  hasActiveHighlight,
  pendingQuestion,
  onHighlightTargets,
  onJumpToFile,
  onDrillDownFile,
}: FloatingAgentChatProps) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [liveSteps, setLiveSteps] = useState<AgentToolTrace[]>([]);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Global Ctrl+K shortcut to toggle the floating Ask-Agent window
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [open]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading]);

  // Clear history when switching repositories
  useEffect(() => {
    setMessages([]);
  }, [repoPath]);

  // Open & auto-ask when triggered from right-click "向 Agent 提问此元素"
  const lastHandledQuestionIdRef = useRef<number>(0);
  useEffect(() => {
    if (pendingQuestion && pendingQuestion.id !== lastHandledQuestionIdRef.current) {
      lastHandledQuestionIdRef.current = pendingQuestion.id;
      setOpen(true);
      void sendQuestion(pendingQuestion.text);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingQuestion]);

  const contextLabel = drillFileId
    ? `当前文件：${drillFileId.split('/').pop()}`
    : selectedFileId
      ? `当前选中：${selectedFileId.split('/').pop()}`
      : activeDomainName
        ? `当前功能圈：${activeDomainName}`
        : activeFlowName
          ? `当前主线：${activeFlowName}`
          : viewLevel === 'domains'
            ? '当前视角：功能域总览'
            : '当前视角：全部文件星图';

  const sendQuestion = async (qText: string) => {
    const trimmed = qText.trim();
    if (!trimmed || !repoPath || loading) return;

    const userMsg: ChatMessageItem = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: trimmed,
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);
    setLiveSteps([]);

    try {
      const historyPayload = messages.slice(-6).map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const res = await api.askAgentStream(
        {
          repoPath,
          question: trimmed,
          diffMode,
          baseRef,
          targetRef,
          context: {
            viewLevel,
            activeDomainId,
            selectedFileId,
            drillFileId,
            activeFlowName: activeFlowName || null,
          },
          history: historyPayload,
        },
        (step) => setLiveSteps((prev) => [...prev, step])
      );

      const botMsg: ChatMessageItem = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.answer,
        mode: res.mode,
        referencedFiles: res.referencedFiles,
        referencedDomainIds: res.referencedDomainIds,
        toolTrace: res.toolTrace,
      };
      setMessages((prev) => [...prev, botMsg]);

      // Automatically spotlight referenced domains/files on the Star Map!
      const highlightIds =
        viewLevel === 'domains'
          ? res.referencedDomainIds
          : res.referencedFiles.map((f) => f.fileId);
      if (highlightIds.length > 0) {
        onHighlightTargets(highlightIds);
      }
    } catch (e) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: `提问失败：${(e as Error).message}`,
        },
      ]);
    } finally {
      setLiveSteps([]);
      setLoading(false);
    }
  };

  if (!repoPath) return null;

  if (!open) {
    return (
      <div className="absolute bottom-12 right-4 z-30 flex items-center gap-2">
        {hasActiveHighlight && (
          <button
            type="button"
            onClick={() => onHighlightTargets([])}
            className="rounded-md border border-[#2b3140] bg-[#14171f]/95 px-2.5 py-1.5 text-[11px] text-[#93c5fd] hover:text-white cursor-pointer"
          >
            清除问答高亮
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-2 rounded-lg border border-[#2a2f3d] bg-[#14161d]/95 px-3 py-1.5 text-xs font-medium text-[#e6e8ec] shadow-xl backdrop-blur transition hover:border-[#3b82f6] hover:bg-[#191d28] cursor-pointer"
        >
          <MessageSquare className="h-3.5 w-3.5 text-[#60a5fa]" />
          <span>问 Agent</span>
          <kbd className="rounded bg-[#1f232e] px-1.5 py-0.5 font-mono text-[10px] text-[#8b909a]">
            Ctrl+K
          </kbd>
        </button>
      </div>
    );
  }

  return (
    <div className="absolute bottom-12 right-4 z-30 flex h-[430px] w-[370px] flex-col overflow-hidden rounded-xl border border-[#272b36] bg-[#111216]/95 shadow-2xl backdrop-blur-md">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#20232c] bg-[#15171d] px-3 py-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#f1f3f7]">
            <MessageSquare className="h-3.5 w-3.5 text-[#60a5fa]" />
            <span>星图随行问答</span>
            <span className="rounded bg-[#1e222d] px-1.5 py-0.5 text-[10px] font-normal text-[#8b909a]">
              {llmEnabled ? '只读 Agent' : '离线检索'}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[10.5px] text-[#737885]">{contextLabel}</div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasActiveHighlight && (
            <button
              type="button"
              onClick={() => onHighlightTargets([])}
              className="rounded px-1.5 py-1 text-[10.5px] text-[#93c5fd] hover:bg-[#222633] cursor-pointer"
              title="清除星图上的问答聚光高亮"
            >
              清高亮
            </button>
          )}
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                onHighlightTargets([]);
              }}
              className="rounded p-1 text-[#737885] hover:bg-[#222633] hover:text-[#e6e8ec] cursor-pointer"
              title="清空对话"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded p-1 text-[#737885] hover:bg-[#222633] hover:text-[#e6e8ec] cursor-pointer"
            title="收起悬浮窗 (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Messages area */}
      <div ref={scrollRef} className="flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col justify-between">
            <p className="text-[11.5px] leading-relaxed text-[#8b909a]">
              随时针对当前看到的星图提问，例如「某个功能在哪里实现」「当前这个模块和谁交互」。回答后会自动在星图上标亮对应节点。
            </p>
            <div className="flex flex-col gap-1.5">
              <div className="text-[10.5px] text-[#666c7a]">试试这样问：</div>
              {STARTER_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendQuestion(q)}
                  className="rounded-md border border-[#222630] bg-[#161820] px-2.5 py-1.5 text-left text-[11.5px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[92%] whitespace-pre-wrap rounded-lg px-2.5 py-2 leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-[#23334d] text-[#eef2f8]'
                    : 'border border-[#22252e] bg-[#161820] text-[#d5d9e2]'
                }`}
              >
                {m.content}
              </div>

              {m.role === 'assistant' && m.toolTrace && m.toolTrace.length > 0 && (
                <details className="mt-1 w-full rounded border border-[#202430] bg-[#12141b] px-2 py-1 text-[10.5px] text-[#8b909a]">
                  <summary className="cursor-pointer select-none text-[#93c5fd] hover:text-white">
                    已实查 {m.toolTrace.length} 处源码/Diff
                  </summary>
                  <div className="mt-1 flex flex-col gap-1 border-t border-[#1e222e] pt-1">
                    {m.toolTrace.map((t, idx) => (
                      <div key={`${t.tool}-${idx}`} className="flex items-center gap-1.5">
                        <span className="shrink-0 rounded bg-[#1d2230] px-1 py-0.5 font-mono text-[9.5px] text-[#a5b4fc]">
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

              {m.role === 'assistant' && m.referencedFiles && m.referencedFiles.length > 0 && (
                <div className="mt-1.5 flex w-full flex-col gap-1">
                  {m.referencedFiles.map((rf) => (
                    <div
                      key={rf.fileId}
                      className="flex items-center justify-between gap-2 rounded border border-[#222632] bg-[#13151c] px-2 py-1 text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => onJumpToFile(rf.fileId)}
                        className="min-w-0 flex-1 truncate text-left font-mono text-[#93c5fd] hover:underline cursor-pointer"
                        title={rf.reason}
                      >
                        {rf.fileId}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDrillDownFile(rf.fileId)}
                        className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-[#8b909a] hover:text-white cursor-pointer"
                      >
                        展开 <ArrowRight className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))
        )}

        {loading && (
          <div className="flex flex-col gap-1.5 rounded-lg border border-[#22252e] bg-[#161820] px-2.5 py-2 text-[#8b909a]">
            <div className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#60a5fa]" />
              <span>
                {liveSteps.length > 0
                  ? `只读 Agent 正在实查代码（已查 ${liveSteps.length} 处）...`
                  : '正在定位代码并思考...'}
              </span>
            </div>
            {liveSteps.length > 0 && (
              <div className="flex flex-col gap-1 border-t border-[#222632] pt-1.5">
                {liveSteps.slice(-4).map((t, idx) => (
                  <div key={`${t.tool}-${idx}`} className="flex items-center gap-1.5 text-[10.5px]">
                    <span className="shrink-0 rounded bg-[#1e2433] px-1 py-0.5 font-mono text-[9.5px] text-[#93c5fd]">
                      {t.tool}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[#cfd4dc]">
                      {t.target}
                    </span>
                    <span className="shrink-0 text-[9.5px] text-[#737885]">{t.summary}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendQuestion(input);
        }}
        className="flex shrink-0 items-center gap-1.5 border-t border-[#20232c] bg-[#13151b] p-2"
      >
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="问任何功能位置或逻辑..."
          className="h-8 flex-1 rounded-md border border-[#262a35] bg-[#0a0b0e] px-2.5 text-xs text-[#e6e8ec] placeholder:text-[#555a66] focus:border-[#3b82f6] focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#3b82f6] text-white hover:bg-[#2563eb] disabled:opacity-40 cursor-pointer"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
}
