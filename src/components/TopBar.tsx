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
  workspaceView: 'map' | 'flow';
  onChangeWorkspaceView: (view: 'map' | 'flow') => void;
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
  workspaceView,
  onChangeWorkspaceView,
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
  const [recentMenuOpen, setRecentMenuOpen] = useState(false);
  const [interpretMenuOpen, setInterpretMenuOpen] = useState(false);

  const busyInterpreting = enriching || loadingFileDetail || interpretingDomain;
  const targetDomain = activeDomain || selectedDomain;
  const targetFile = drillFile || selectedFile;
  const staleCount = graph?.staleFileCount || 0;
  const unanalyzedCount = graph?.unanalyzedFileCount || 0;
  const pendingTotal = staleCount + unanalyzedCount;

  const primaryInterpretLabel = (() => {
    if (enriching && interpretProgress) return interpretProgress;
    if (drillFile) return drillFile.detailStale ? '重读此文件' : '解读此文件';
    if (activeDomain) return '解读此圈';
    if (graph && graph.graphEngine === 'hybrid' && staleCount > 0) {
      return `按 Diff 更新 (${staleCount} 待重读)`;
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
        isDesktop ? 'pr-36' : ''
      }`}
    >
      {/* Left: Wordmark + View Switcher + Repo Path + Diff Mode + Interpret Split Menu */}
      <div className="desktop-no-drag flex min-w-0 flex-1 items-center gap-2.5 max-w-4xl">
        <span className="shrink-0 text-[13px] font-semibold tracking-tight text-[#f1f3f7]">
          VibeCheck
        </span>
        <span className="h-3.5 w-[1px] bg-[#262a35]" />

        {/* First-class Workspace View Switcher: Relationship Star Map vs Runtime Execution Flow */}
        <div className="flex shrink-0 items-center rounded-md border border-[#23262f] bg-[#0a0b0e] p-0.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => onChangeWorkspaceView('map')}
            className={`rounded px-2.5 py-0.5 font-medium transition cursor-pointer ${
              workspaceView === 'map'
                ? 'bg-[#262c3a] text-[#f1f3f7]'
                : 'text-[#8b909a] hover:text-[#cfd4dc]'
            }`}
          >
            关系星图
          </button>
          <button
            type="button"
            onClick={() => onChangeWorkspaceView('flow')}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-0.5 font-medium transition cursor-pointer ${
              workspaceView === 'flow'
                ? 'bg-[#3b82f6] text-white'
                : 'text-[#8b909a] hover:text-[#cfd4dc]'
            }`}
          >
            <span>运行主线</span>
            {graph && graph.logicFlows.length > 0 && (
              <span
                className={`font-mono text-[10px] ${
                  workspaceView === 'flow' ? 'text-white/80' : 'text-[#6c7382]'
                }`}
              >
                {graph.logicFlows.length}
              </span>
            )}
          </button>
        </div>

        <span className="h-3.5 w-[1px] bg-[#262a35]" />

        {isDesktop && (
          <button
            type="button"
            onClick={onSelectFolder}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[#262a35] bg-[#181a21] px-2.5 text-xs text-[#cfd4dc] hover:border-[#3b4254] hover:text-white cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[#8b909a]" />
            打开项目
          </button>
        )}

        {/* Repo path input + custom recent-projects dropdown */}
        <div className="relative flex min-w-[140px] flex-1 items-center">
          <input
            type="text"
            value={repoInput}
            onChange={(e) => onChangeRepoInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setRecentMenuOpen(false);
                onLoadRepo(repoInput);
              }
            }}
            placeholder="输入本地 Git 仓库路径..."
            className="h-7 w-full rounded-md border border-[#23262f] bg-[#0a0b0e] pl-2.5 pr-7 font-mono text-[11.5px] text-[#e6e8ec] placeholder:text-[#555a66] focus:border-[#3b82f6] focus:outline-none"
          />
          {recentRepos.length > 0 && (
            <button
              type="button"
              onClick={() => setRecentMenuOpen((v) => !v)}
              className="absolute right-1 flex h-5 w-5 items-center justify-center rounded text-[#8b909a] hover:bg-[#1e222d] hover:text-white cursor-pointer"
              title="切换最近打开的项目"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          )}

          {recentMenuOpen && recentRepos.length > 0 && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setRecentMenuOpen(false)} />
              <div className="absolute left-0 top-8 z-40 w-full min-w-[340px] max-w-[460px] overflow-hidden rounded-lg border border-[#2a2f3d] bg-[#14161d] py-1 text-xs shadow-2xl">
                <div className="border-b border-[#20232c] px-3 py-1.5 text-[10.5px] text-[#7d8390]">
                  最近打开的项目
                </div>
                <div className="max-h-60 overflow-y-auto">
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
                          setRecentMenuOpen(false);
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
              className="h-7 max-w-[100px] rounded border border-[#23262f] bg-[#16181f] px-1 text-[11px] text-[#cfd4dc]"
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
              className="h-7 max-w-[100px] rounded border border-[#23262f] bg-[#16181f] px-1 text-[11px] text-[#cfd4dc]"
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
          disabled={loadingGraph}
          onClick={() => onLoadRepo(repoInput)}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-[#232733] px-2.5 text-[11.5px] font-medium text-[#e6e8ec] hover:bg-[#2f3545] disabled:opacity-50 cursor-pointer"
          title="扫描或刷新当前 Git Diff"
        >
          {loadingGraph ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          刷新
        </button>

        {/* Core AI Interpret Split Menu */}
        {graph && (
          <div className="relative flex shrink-0 items-center">
            <button
              type="button"
              disabled={busyInterpreting}
              onClick={handlePrimaryInterpret}
              className="inline-flex h-7 items-center gap-1.5 rounded-l-md bg-[#3b82f6] px-2.5 text-[11.5px] font-medium text-white hover:bg-[#2563eb] disabled:opacity-50 cursor-pointer"
              title="智能执行当前最合适的 AI 解读（点击右侧箭头可精确选择范围）"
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
                    选择 AI 解读范围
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
                      重新通读全仓库，重建功能域大圈与逻辑主线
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
                        详细解读文件：{targetFile.name}
                      </span>
                      <span className="mt-0.5 text-[10.5px] text-[#7d8390]">
                        解析内部功能分组、函数作用与关键变量数据流
                      </span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Right: Settings */}
      <div className="desktop-no-drag flex shrink-0 items-center gap-2">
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
