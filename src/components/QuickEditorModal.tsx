import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ExternalLink, FolderOpen, Loader2, Save, Sparkles, X } from 'lucide-react';
import { api } from '../api';
import {
  detectLanguage,
  getCompletionCandidates,
  TOKEN_COLOR_CLASS,
  tokenizeLine,
  type CompletionItem,
} from '../utils/codeHighlighter';

interface QuickEditorModalProps {
  open: boolean;
  repoPath: string;
  filePath: string;
  targetLine: number;
  targetLabel?: string;
  interpretingFile?: boolean;
  onClose: () => void;
  onSaved: () => void;
  onOpenExternal: (filePath: string, line: number) => void;
  onShowInFolder: (filePath: string) => void;
  onInterpretFile?: (filePath: string) => void;
}

const AUTO_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '`': '`',
};

const CLOSING_CHARS = new Set(Object.values(AUTO_PAIRS));
const LINE_HEIGHT = 20;

export function QuickEditorModal({
  open,
  repoPath,
  filePath,
  targetLine,
  targetLabel,
  interpretingFile,
  onClose,
  onSaved,
  onOpenExternal,
  onShowInFolder,
  onInterpretFile,
}: QuickEditorModalProps) {
  const [content, setContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeLine, setActiveLine] = useState(targetLine || 1);

  // Lightweight autocomplete popup state
  const [completion, setCompletion] = useState<{
    startPos: number;
    endPos: number;
    items: CompletionItem[];
    selectedIndex: number;
    top: number;
    left: number;
  } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const isDirty = content !== originalContent;
  const lang = useMemo(() => detectLanguage(filePath), [filePath]);
  const lines = useMemo(() => content.split('\n'), [content]);

  const highlightedLines = useMemo(
    () => lines.map((ln) => tokenizeLine(ln, lang)),
    [lines, lang]
  );

  const syncScroll = useCallback((scrollTop: number, scrollLeft: number) => {
    if (gutterRef.current) gutterRef.current.scrollTop = scrollTop;
    if (preRef.current) {
      preRef.current.scrollTop = scrollTop;
      preRef.current.scrollLeft = scrollLeft;
    }
  }, []);

  const updateCursorMeta = useCallback((text: string, pos: number) => {
    const before = text.slice(0, pos);
    const lineNo = before.split('\n').length;
    setActiveLine(lineNo);
    return {
      lineNo,
      col: before.length - (before.lastIndexOf('\n') + 1),
    };
  }, []);

  const refreshCompletion = useCallback(
    (text: string, pos: number, force = false) => {
      const res = getCompletionCandidates(text, pos, lang);
      if (!res || (!force && res.prefix.length < 2)) {
        setCompletion(null);
        return;
      }
      const ta = textareaRef.current;
      const { lineNo, col } = updateCursorMeta(text, pos);
      const scrollTop = ta?.scrollTop || 0;
      const scrollLeft = ta?.scrollLeft || 0;
      const charWidth = 7.22;
      const top = Math.max(8, lineNo * LINE_HEIGHT + 14 - scrollTop);
      const left = Math.max(12, Math.min(620, col * charWidth + 12 - scrollLeft));
      setCompletion({
        startPos: res.startPos,
        endPos: pos,
        items: res.items,
        selectedIndex: 0,
        top,
        left,
      });
    },
    [lang, updateCursorMeta]
  );

  const applyCompletion = useCallback(
    (item: CompletionItem) => {
      if (!completion) return;
      const nextText =
        content.slice(0, completion.startPos) + item.label + content.slice(completion.endPos);
      const nextCaret = completion.startPos + item.label.length;
      setContent(nextText);
      setCompletion(null);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(nextCaret, nextCaret);
        updateCursorMeta(nextText, nextCaret);
      });
    },
    [completion, content, updateCursorMeta]
  );

  useEffect(() => {
    if (!open || !repoPath || !filePath) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSavedNotice(false);
    setCompletion(null);

    api
      .getFullFile(repoPath, filePath)
      .then((res) => {
        if (cancelled) return;
        setContent(res.content);
        setOriginalContent(res.content);
        const initialLine = targetLine || 1;
        setActiveLine(initialLine);

        setTimeout(() => {
          const ta = textareaRef.current;
          if (!ta) return;
          const fileLines = res.content.split('\n');
          const safeLine = Math.max(1, Math.min(fileLines.length, initialLine));
          let charOffset = 0;
          for (let i = 0; i < safeLine - 1; i++) {
            charOffset += fileLines[i].length + 1;
          }
          const lineLen = fileLines[safeLine - 1]?.length || 0;
          ta.focus();
          ta.setSelectionRange(charOffset, charOffset + lineLen);
          const targetScrollTop = Math.max(0, (safeLine - 8) * LINE_HEIGHT);
          ta.scrollTop = targetScrollTop;
          syncScroll(targetScrollTop, 0);
        }, 40);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, repoPath, filePath, targetLine, syncScroll]);

  const handleSave = useCallback(async () => {
    if (saving || !repoPath || !filePath) return;
    setSaving(true);
    setError(null);
    try {
      await api.saveFile(repoPath, filePath, content);
      setOriginalContent(content);
      setSavedNotice(true);
      onSaved();
      setTimeout(() => setSavedNotice(false), 1800);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }, [saving, repoPath, filePath, content, onSaved]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      } else if (e.key === 'Escape') {
        if (completion) {
          e.preventDefault();
          setCompletion(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, completion, handleSave, onClose]);

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;

    // Manual autocomplete trigger: Ctrl+Space
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      refreshCompletion(content, start, true);
      return;
    }

    // Autocomplete popup navigation
    if (completion && completion.items.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setCompletion((prev) =>
          prev ? { ...prev, selectedIndex: (prev.selectedIndex + 1) % prev.items.length } : null
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setCompletion((prev) =>
          prev
            ? {
                ...prev,
                selectedIndex:
                  (prev.selectedIndex - 1 + prev.items.length) % prev.items.length,
              }
            : null
        );
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        applyCompletion(completion.items[completion.selectedIndex]);
        return;
      }
    }

    // Tab / Shift+Tab 2-space indent
    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        const lineStart = content.lastIndexOf('\n', start - 1) + 1;
        if (content.slice(lineStart, lineStart + 2) === '  ') {
          const nextText = content.slice(0, lineStart) + content.slice(lineStart + 2);
          setContent(nextText);
          requestAnimationFrame(() => {
            ta.setSelectionRange(Math.max(lineStart, start - 2), Math.max(lineStart, end - 2));
          });
        }
      } else {
        const nextText = content.slice(0, start) + '  ' + content.slice(end);
        setContent(nextText);
        requestAnimationFrame(() => ta.setSelectionRange(start + 2, start + 2));
      }
      return;
    }

    // Smart auto-indent on Enter
    if (e.key === 'Enter') {
      e.preventDefault();
      const lineStart = content.lastIndexOf('\n', start - 1) + 1;
      const currLineBefore = content.slice(lineStart, start);
      const indentMatch = /^(\s*)/.exec(currLineBefore);
      const baseIndent = indentMatch ? indentMatch[1] : '';
      const trimmedBefore = currLineBefore.trimEnd();
      const extraIndent = /[\{\[\(:]$/.test(trimmedBefore) ? '  ' : '';
      const insert = '\n' + baseIndent + extraIndent;
      const nextText = content.slice(0, start) + insert + content.slice(end);
      const nextCaret = start + insert.length;
      setContent(nextText);
      setCompletion(null);
      requestAnimationFrame(() => {
        ta.setSelectionRange(nextCaret, nextCaret);
        updateCursorMeta(nextText, nextCaret);
      });
      return;
    }

    // Auto-pair brackets / quotes
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key in AUTO_PAIRS) {
      const closing = AUTO_PAIRS[e.key];
      // Skip duplicate closing quote if caret is right before same quote
      if (start === end && closing === e.key && content[start] === e.key) {
        e.preventDefault();
        requestAnimationFrame(() => ta.setSelectionRange(start + 1, start + 1));
        return;
      }
      e.preventDefault();
      const selected = content.slice(start, end);
      const nextText = content.slice(0, start) + e.key + selected + closing + content.slice(end);
      setContent(nextText);
      requestAnimationFrame(() => {
        ta.setSelectionRange(start + 1, start + 1 + selected.length);
      });
      return;
    }

    // Skip over existing auto-closed bracket
    if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      start === end &&
      CLOSING_CHARS.has(e.key) &&
      content[start] === e.key
    ) {
      e.preventDefault();
      requestAnimationFrame(() => ta.setSelectionRange(start + 1, start + 1));
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-5">
      <div className="flex h-[84vh] w-[min(1060px,93vw)] flex-col overflow-hidden rounded-xl border border-[#272b36] bg-[#111216] shadow-2xl">
        {/* Top bar */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#20232c] bg-[#15171d] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <span className="truncate font-mono font-semibold text-[#f1f3f7]">{filePath}</span>
            <span className="shrink-0 rounded bg-[#1d2332] px-1.5 py-0.5 font-mono text-[10.5px] text-[#93c5fd]">
              第 {activeLine} 行{targetLabel ? ` · ${targetLabel}` : ''}
            </span>
            <span className="shrink-0 rounded bg-[#1a1d26] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#7d8390]">
              {lang}
            </span>
            {isDirty && (
              <span className="shrink-0 rounded bg-[#36291a] px-1.5 py-0.5 text-[10px] text-[#e09145]">
                未保存
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2 text-xs">
            {onInterpretFile && (
              <button
                type="button"
                disabled={interpretingFile}
                onClick={() => onInterpretFile(filePath)}
                className="inline-flex items-center gap-1 rounded-md border border-[#2a364d] bg-[#162033] px-2.5 py-1 text-[11.5px] text-[#93c5fd] hover:border-[#3b82f6] hover:text-white disabled:opacity-50 cursor-pointer"
                title="可选：让 Agent 拆解此文件内部的类、函数、变量与数据流"
              >
                {interpretingFile ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {interpretingFile ? 'AI 展开中...' : 'AI 展开内部'}
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenExternal(filePath, activeLine)}
              className="inline-flex items-center gap-1 rounded-md border border-[#262a35] bg-[#191c24] px-2.5 py-1 text-[11.5px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              外部打开
            </button>
            <button
              type="button"
              onClick={() => onShowInFolder(filePath)}
              className="inline-flex items-center gap-1 rounded-md border border-[#262a35] bg-[#191c24] px-2.5 py-1 text-[11.5px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              定位
            </button>
            <button
              type="button"
              disabled={saving || !isDirty}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1 rounded-md bg-[#3b82f6] px-3 py-1 text-[11.5px] font-medium text-white hover:bg-[#2563eb] disabled:opacity-45 cursor-pointer"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : savedNotice ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {savedNotice ? '已保存' : '保存 (Ctrl+S)'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-[#737885] hover:bg-[#222633] hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="border-b border-[#4a2326] bg-[#211214] px-4 py-2 text-xs text-[#e08b8b]">
            {error}
          </div>
        )}

        {/* Code editor body with synchronized syntax highlight backdrop + lightweight completion */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden bg-[#0a0b0e]">
          {loading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[#8b909a]">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载源码...
            </div>
          ) : (
            <>
              {/* Line number gutter */}
              <div
                ref={gutterRef}
                className="w-12 shrink-0 overflow-hidden border-r border-[#1c1f27] bg-[#0d0f14] py-3 pr-2.5 text-right font-mono text-[12px] leading-[20px] text-[#555b69] select-none"
              >
                {lines.map((_, i) => (
                  <div
                    key={i}
                    className={
                      i + 1 === activeLine
                        ? 'font-bold text-[#60a5fa]'
                        : i + 1 === targetLine
                          ? 'text-[#93c5fd]/70'
                          : undefined
                    }
                  >
                    {i + 1}
                  </div>
                ))}
              </div>

              {/* Layered highlight pre + transparent interactive textarea */}
              <div className="relative min-w-0 flex-1 overflow-hidden">
                <pre
                  ref={preRef}
                  aria-hidden="true"
                  style={{ tabSize: 2 }}
                  className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre p-3 font-mono text-[12px] leading-[20px]"
                >
                  {highlightedLines.map((lineTokens, lineIdx) => (
                    <div
                      key={lineIdx}
                      className={`min-h-[20px] ${
                        lineIdx + 1 === activeLine ? 'bg-[#171c29]/80' : ''
                      }`}
                    >
                      {lineTokens.length === 0 ? (
                        '\u200b'
                      ) : (
                        lineTokens.map((tok, tIdx) => (
                          <span key={tIdx} className={TOKEN_COLOR_CLASS[tok.type]}>
                            {tok.value}
                          </span>
                        ))
                      )}
                    </div>
                  ))}
                </pre>

                <textarea
                  ref={textareaRef}
                  value={content}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    const pos = e.target.selectionStart;
                    setContent(nextVal);
                    updateCursorMeta(nextVal, pos);
                    refreshCompletion(nextVal, pos, false);
                  }}
                  onKeyDown={handleEditorKeyDown}
                  onClick={(e) => {
                    updateCursorMeta(content, e.currentTarget.selectionStart);
                    setCompletion(null);
                  }}
                  onKeyUp={(e) => {
                    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
                      updateCursorMeta(content, e.currentTarget.selectionStart);
                    }
                  }}
                  onScroll={(e) => {
                    syncScroll(e.currentTarget.scrollTop, e.currentTarget.scrollLeft);
                    if (completion) setCompletion(null);
                  }}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  style={{ tabSize: 2 }}
                  className="relative z-10 h-full w-full resize-none overflow-auto whitespace-pre bg-transparent p-3 font-mono text-[12px] leading-[20px] text-transparent caret-[#60a5fa] selection:bg-[#3b82f6]/35 focus:outline-none"
                />

                {/* Lightweight Autocomplete Popup */}
                {completion && completion.items.length > 0 && (
                  <div
                    style={{ top: completion.top, left: completion.left }}
                    className="absolute z-30 w-56 overflow-hidden rounded-md border border-[#2a2f3d] bg-[#141720] py-1 text-xs shadow-2xl"
                  >
                    {completion.items.map((item, idx) => (
                      <button
                        key={item.label}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyCompletion(item);
                        }}
                        className={`flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left font-mono text-[11.5px] cursor-pointer ${
                          idx === completion.selectedIndex
                            ? 'bg-[#233252] text-white'
                            : 'text-[#cfd4dc] hover:bg-[#1c202c]'
                        }`}
                      >
                        <span className="truncate">{item.label}</span>
                        <span
                          className={`shrink-0 rounded px-1 text-[9.5px] ${
                            item.kind === 'kw'
                              ? 'bg-[#2b1f38] text-[#c678dd]'
                              : 'bg-[#1a283b] text-[#61afef]'
                          }`}
                        >
                          {item.kind === 'kw' ? 'kw' : 'id'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Slim footer tip */}
        <div className="flex shrink-0 items-center justify-between border-t border-[#1c1f27] bg-[#111216] px-4 py-1.5 text-[10.5px] text-[#646b7a]">
          <span>Tab/Enter 接受补全 · Ctrl+Space 手动补全 · 括号引号自动配对 · Ctrl+S 保存并刷新星图</span>
          <span className="font-mono">{lines.length} 行</span>
        </div>
      </div>
    </div>
  );
}
