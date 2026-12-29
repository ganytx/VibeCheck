import { useState } from 'react';
import {
  ChevronDown,
  FolderOpen,
  Loader2,
  RefreshCw,
  Settings,
  Sparkles,
} from 'lucide-react';
import type {
  DiffMode,
  FileNode,
  FunctionalDomain,
  GitCommitInfo,
  LLMConfig,
  ProjectGraph,
} from '../../shared/types';

interface TopBarProps {
  isDesktop: boolean;
  hasTitleBarOverlay?: boolean;
  repoInput: string;
  onChangeRepoInput: (val: string) => void;
  activeRepoPath: string;
  recentRepos: string[];
  diffMode: DiffMode;
  onChangeDiffMode: (mode: DiffMode) => void;
  baseRef: string;
  onChangeBaseRef: (ref: string) => void;
  targetRef: string;
  onChangeTargetRef: (ref: string) => void;
  commits: GitCommitInfo[];
  graph: ProjectGraph | null;
  activeDomain: FunctionalDomain | null;
  selectedDomain: FunctionalDomain | null;
  drillFile: FileNode | null;
  selectedFile: FileNode | null;
  llmConfig: LLMConfig;
  loadingGraph: boolean;
  enriching: boolean;
  interpretProgress: string | null;
  loadingFileDetail: boolean;
  interpretingDomain: boolean;
  onSelectFolder: () => void;
  onLoadRepo: (
    path: string,
    opts?: { mode?: DiffMode; bRef?: string; tRef?: string; forceRefresh?: boolean }
  ) => void;
  onAgentBuild: (mode: 'auto' | 'full' | 'continue') => void;
  onStopInterpret: () => void;
  onInterpretDomain: (domainId: string) => void;
  onInterpretFile: (fileId: string) => void;
  onOpenSettings: () => void;
}

export function TopBar({
  isDesktop,
  hasTitleBarOverlay,
  repoInput,
  onChangeRepoInput,
  activeRepoPath,
  recentRepos,
  diffMode,
  onChangeDiffMode,
  baseRef,
  onChangeBaseRef,
  targetRef,
  onChangeTargetRef,
  commits,
  graph,
  activeDomain,
  selectedDomain,
  drillFile,
  selectedFile,
  llmConfig,
  loadingGraph,
  enriching,
  interpretProgress,
  loadingFileDetail,
  interpretingDomain,
  onSelectFolder,
  onLoadRepo,
  onAgentBuild,
  onStopInterpret,
  onInterpretDomain,
  onInterpretFile,
  onOpenSettings,
}: TopBarProps) {
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [interpretMenuOpen, setInterpretMenuOpen] = useState(false);

  const busyInterpreting = enriching || loadingFileDetail || interpretingDomain;
  const targetDomain = activeDomain || selectedDomain;
  const targetFile = drillFile || selectedFile;
  const staleCount = graph?.staleFileCount || 0;
  const unanalyzedCount = graph?.unanalyzedFileCount || 0;
  const pendingTotal = staleCount + unanalyzedCount;

  const activeFolderName = activeRepoPath
    ? activeRepoPath.split(/[/\\]/).filter(Boolean).pop() || activeRepoPath
    : '打开项目...';

  const primaryInterpretLabel = (() => {
    if (enriching && interpretProgress) return interpretProgress;
    if (drillFile) return drillFile.detailStale ? 'AI 重展开内部' : 'AI 展开内部';
    if (activeDomain) return '解读此圈';
    if (graph && graph.graphEngine === 'hybrid' && staleCount > 0) {
      return `按 Diff 更新 (${staleCount})`;
    }
    if (graph && graph.graphEngine === 'hybrid' && unanalyzedCount > 0) {
      return `继续解读 (剩 ${unanalyzedCount})`;
    }
    if (graph?.graphEngine === 'hybrid') return '按 Diff 解读';
    return 'AI 解读';
  })();

  const handlePrimaryInterpret = () => {
    setInterpretMenuOpen(false);
    if (drillFile) {
      onInterpretFile(drillFile.id);
    } else if (activeDomain) {
      onInterpretDomain(activeDomain.id);
    } else if (graph?.graphEngine === 'hybrid' && staleCount === 0 && unanalyzedCount > 0) {
      onAgentBuild('continue');
    } else {
      onAgentBuild('auto');
    }
  };

  return (
    <header
      className={`desktop-drag relative z-40 flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[#1d2028] bg-[#111216] px-3.5 ${
        hasTitleBarOverlay ? 'pr-36' : ''
      }`}
    >
      {/* Left: Brand + Compact Project Switcher Pill + Diff Scope + Refresh */}
      <div className="desktop-no-drag flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-[13px] font-semibold tracking-tight text-[#f1f3f7]">
          VibeCheck
        </span>
        <span className="h-3.5 w-[1px] bg-[#262a35]" />

        {/* Sleek Compact Project Switcher Pill */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setProjectMenuOpen((v) => !v)}
            title={activeRepoPath || '打开或切换本地 Git 仓库'}
            className="inline-flex h-7 max-w-[220px] items-center gap-1.5 rounded-md border border-[#262a35] bg-[#171a22] px-2.5 text-[12px] text-[#e6e8ec] hover:border-[#3b4254] hover:text-white cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#60a5fa]" />
            <span className="truncate font-medium">{activeFolderName}</span>
            <ChevronDown className="h-3 w-3 shrink-0 text-[#7d8390]" />
          </button>

          {projectMenuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setProjectMenuOpen(false)} />
              <div className="absolute left-0 top-8 z-40 w-[390px] overflow-hidden rounded-lg border border-[#2a2f3d] bg-[#14161d] text-xs shadow-2xl">
                <div className="border-b border-[#20232c] p-2.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={repoInput}
                      onChange={(e) => onChangeRepoInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          setProjectMenuOpen(false);
                          onLoadRepo(repoInput);
                        }
                      }}
                      placeholder="输入本地 Git 仓库路径..."
                      className="h-7 flex-1 rounded border border-[#262a35] bg-[#0a0b0e] px-2.5 font-mono text-[11px] text-[#e6e8ec] placeholder:text-[#555a66] focus:border-[#3b82f6] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setProjectMenuOpen(false);
                        onLoadRepo(repoInput);
                      }}
                      className="h-7 shrink-0 rounded bg-[#3b82f6] px-2.5 text-[11px] font-medium text-white hover:bg-[#2563eb] cursor-pointer"
                    >
                      载入
                    </button>
                  </div>
                  {isDesktop && (
                    <button
                      type="button"
                      onClick={() => {
                        setProjectMenuOpen(false);
                        onSelectFolder();
                      }}
                      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded border border-[#2a2f3d] bg-[#1a1e28] py-1.5 text-[11.5px] text-[#cfd4dc] hover:border-[#3b82f6] hover:text-white cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-[#8b909a]" />
                      选择本地文件夹...
                    </button>
                  )}
                </div>

                {recentRepos.length > 0 && (
                  <>
                    <div className="border-b border-[#1c2028] px-3 py-1.5 text-[10.5px] text-[#7d8390]">
                      最近打开的项目
                    </div>
                    <div className="max-h-60 overflow-y-auto py-1">
                      {recentRepos.map((r) => {
                        const folderName = r.split(/[/\\]/).filter(Boolean).pop() || r;
                        const isCurrent =
                          Boolean(activeRepoPath) &&
                          r.toLowerCase() === activeRepoPath.toLowerCase();
                        return (
                          <button
                            key={r}
                            type="button"
                            onClick={() => {
                              setProjectMenuOpen(false);
                              onChangeRepoInput(r);
                              onLoadRepo(r);
                            }}
                            className={`flex w-full flex-col px-3 py-2 text-left hover:bg-[#222633] cursor-pointer ${
                              isCurrent ? 'bg-[#192030]' : ''
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-[#e6e8ec]">{folderName}</span>
                              {isCurrent && <span className="text-[10px] text-[#60a5fa]">当前</span>}
                            </div>
                            <span className="mt-0.5 truncate font-mono text-[10.5px] text-[#7d8390]">
                              {r}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        {/* Diff Mode */}
        <select
          value={diffMode}
          onChange={(e) => {
            const nextMode = e.target.value as DiffMode;
            onChangeDiffMode(nextMode);
            if (activeRepoPath && nextMode !== 'custom') {
              onLoadRepo(activeRepoPath, { mode: nextMode });
            }
          }}
          className="h-7 rounded-md border border-[#23262f] bg-[#16181f] px-2 text-[11.5px] text-[#cfd4dc] focus:border-[#3b82f6] focus:outline-none"
        >
          <option value="working">工作区 vs HEAD</option>
          <option value="staged">暂存区</option>
          <option value="last_commit">最近一次提交</option>
          <option value="custom">自定义提交区间</option>
        </select>

        {diffMode === 'custom' && commits.length >= 2 && (
          <div className="flex items-center gap-1">
            <select
              value={baseRef}
              onChange={(e) => onChangeBaseRef(e.target.value)}
              className="h-7 max-w-[92px] rounded border border-[#23262f] bg-[#16181f] px-1 text-[11px] text-[#cfd4dc]"
            >
              {commits.map((c) => (
                <option key={c.hash} value={c.shortHash}>
                  {c.shortHash}
                </option>
              ))}
            </select>
            <span className="text-[11px] text-[#737885]">→</span>
            <select
              value={targetRef}
              onChange={(e) => onChangeTargetRef(e.target.value)}
              className="h-7 max-w-[92px] rounded border border-[#23262f] bg-[#16181f] px-1 text-[11px] text-[#cfd4dc]"
            >
              <option value="HEAD">HEAD</option>
              {commits.map((c) => (
                <option key={c.hash} value={c.shortHash}>
                  {c.shortHash}
                </option>
              ))}
            </select>
          </div>
        )}

        <button
          type="button"
          disabled={loadingGraph || !activeRepoPath}
          onClick={() => onLoadRepo(activeRepoPath || repoInput)}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[#23262f] bg-[#181a22] text-[#b4bccb] hover:border-[#3b4254] hover:text-white disabled:opacity-45 cursor-pointer"
          title="重新扫描当前 Git Diff"
        >
          {loadingGraph ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {/* Right: Hero AI Interpret Action + Model Status / Settings */}
      <div className="desktop-no-drag flex shrink-0 items-center gap-2">
        {graph && (
          <div className="relative flex shrink-0 items-center">
            <button
              type="button"
              disabled={busyInterpreting}
              onClick={handlePrimaryInterpret}
              className="inline-flex h-7 items-center gap-1.5 rounded-l-md bg-[#3b82f6] px-2.5 text-[11.5px] font-medium text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
              title="执行当前最合适的 AI 解读（右侧箭头可选精细范围）"
            >
              {busyInterpreting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>{primaryInterpretLabel}</span>
            </button>
            <button
              type="button"
              disabled={busyInterpreting}
              onClick={() => setInterpretMenuOpen((v) => !v)}
              className="inline-flex h-7 items-center rounded-r-md border-l border-[#2563eb] bg-[#3b82f6] px-1.5 text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
              title="选择精细解读范围"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>

            {enriching && (
              <button
                type="button"
                onClick={onStopInterpret}
                className="ml-1.5 inline-flex h-7 items-center rounded-md border border-[#5a3a23] bg-[#2a1d14] px-2 text-[11px] font-medium text-[#f2b379] hover:bg-[#3a271a] cursor-pointer"
                title="完成当前这一批后安全暂停（已解读进度自动保留）"
              >
                停止
              </button>
            )}

            {interpretMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setInterpretMenuOpen(false)} />
                <div className="absolute right-0 top-8 z-40 w-64 overflow-hidden rounded-lg border border-[#2a2f3d] bg-[#14161d] py-1 text-xs shadow-2xl">
                  <div className="border-b border-[#20232c] px-3 py-1.5 text-[10.5px] text-[#7d8390]">
                    选择 AI 操作范围
                  </div>

                  {graph.graphEngine === 'hybrid' && pendingTotal > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setInterpretMenuOpen(false);
                        onAgentBuild('continue');
                      }}
                      className="flex w-full flex-col border-b border-[#20232c] bg-[#152033]/60 px-3 py-2 text-left hover:bg-[#1e2d47] cursor-pointer"
                    >
                      <span className="font-medium text-[#93c5fd]">
                        继续解读未完成文件（剩余 {pendingTotal} 个）
                      </span>
                      <span className="mt-0.5 text-[10.5px] text-[#8b909a]">
                        每批 {llmConfig.batchSize || 6} 个文件连续续读，每批自动保存防超时
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setInterpretMenuOpen(false);
                      onAgentBuild('auto');
                    }}
                    className="flex w-full flex-col px-3 py-2 text-left hover:bg-[#222633] cursor-pointer"
                  >
                    <span className="font-medium text-[#e6e8ec]">按本轮 Git Diff 增量解读</span>
                    <span className="mt-0.5 text-[10.5px] text-[#7d8390]">
                      只读变动文件并增量更新星图，省时省 Token
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInterpretMenuOpen(false);
                      onAgentBuild('full');
                    }}
                    className="flex w-full flex-col px-3 py-2 text-left hover:bg-[#222633] cursor-pointer"
                  >
                    <span className="font-medium text-[#e6e8ec]">全部重新解读（全项目）</span>
                    <span className="mt-0.5 text-[10.5px] text-[#7d8390]">
                      重新通读全仓库，重建功能域与逻辑主线
                    </span>
                  </button>

                  {targetDomain && (
                    <button
                      type="button"
                      onClick={() => {
                        setInterpretMenuOpen(false);
                        onInterpretDomain(targetDomain.id);
                      }}
                      className="flex w-full flex-col border-t border-[#20232c] px-3 py-2 text-left hover:bg-[#222633] cursor-pointer"
                    >
                      <span className="font-medium text-[#93c5fd]">
                        详细解读当前功能圈：{targetDomain.name}
                      </span>
                      <span className="mt-0.5 text-[10.5px] text-[#7d8390]">
                        仅深读该圈内的 {targetDomain.fileIds.length} 个文件
                      </span>
                    </button>
                  )}

                  {targetFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setInterpretMenuOpen(false);
                        onInterpretFile(targetFile.id);
                      }}
                      className="flex w-full flex-col border-t border-[#20232c] px-3 py-2 text-left hover:bg-[#222633] cursor-pointer"
                    >
                      <span className="font-medium text-[#93c5fd]">
                        AI 展开文件内部：{targetFile.name}
                      </span>
                      <span className="mt-0.5 text-[10.5px] text-[#7d8390]">
                        拆解内部类、函数、变量与数据流
                      </span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#23262f] bg-[#16181f] px-2.5 text-[11.5px] text-[#cfd4dc] hover:border-[#3b4254] hover:text-white cursor-pointer"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              llmConfig.enabled ? 'bg-[#5ab885]' : 'bg-[#737885]'
            }`}
          />
          <Settings className="h-3 w-3 text-[#8b909a]" />
          <span>{llmConfig.enabled ? llmConfig.model : '离线静态'}</span>
        </button>
      </div>
    </header>
  );
}
