import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import type {
  AuditReport,
  DiffHistoryEntry,
  DiffMode,
  FileNode,
  FunctionalDomain,
  GitCommitInfo,
  LLMConfig,
  LogicFlow,
  ProjectGraph,
  SymbolGroup,
  SymbolNode,
} from '../shared/types';
import { api } from './api';
import { AuditPanel } from './components/AuditPanel';
import { DiffHistoryPanel } from './components/DiffHistoryPanel';
import { LogicGraphView } from './components/LogicGraphView';
import { FloatingAgentChat } from './components/FloatingAgentChat';
import { QuickEditorModal } from './components/QuickEditorModal';
import {
  DEFAULT_DISPLAY_SETTINGS,
  SettingsModal,
  type GraphDisplaySettings,
} from './components/SettingsModal';
import { ShishanPanel } from './components/ShishanPanel';
import { SelectionActionDock, StageViewSwitcher } from './components/StageOverlayControls';
import { StarInspectorSidebar } from './components/StarInspectorSidebar';
import {
  StarMapCanvas,
  type StarColorMode,
  type StarMapHandle,
  type StarViewLevel,
} from './components/StarMapCanvas';
import { StarMapOverlayBar } from './components/StarMapOverlayBar';
import { TopBar } from './components/TopBar';
import {
  findFileOwnerDomainAndSub,
  getExpandableDomainAndSubIds,
} from './utils/starMapData';

type WorkspaceView = 'map' | 'flow';
type MainTab = 'graph' | 'diff' | 'review';
type ReviewSubTab = 'audit' | 'shishan';

function loadDisplaySettings(): GraphDisplaySettings {
  try {
    const raw = localStorage.getItem('vibecheck_display_settings');
    if (!raw) return DEFAULT_DISPLAY_SETTINGS;
    return { ...DEFAULT_DISPLAY_SETTINGS, ...(JSON.parse(raw) as Partial<GraphDisplaySettings>) };
  } catch {
    return DEFAULT_DISPLAY_SETTINGS;
  }
}

export default function App() {
  const starMapRef = useRef<StarMapHandle>(null);

  // Repo & Diff state
  const [repoInput, setRepoInput] = useState('');
  const [activeRepoPath, setActiveRepoPath] = useState('');
  const [recentRepos, setRecentRepos] = useState<string[]>([]);
  const [diffMode, setDiffMode] = useState<DiffMode>('working');
  const [baseRef, setBaseRef] = useState('HEAD~1');
  const [targetRef, setTargetRef] = useState('HEAD');
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);

  // Graph & History state
  const [graph, setGraph] = useState<ProjectGraph | null>(null);
  const [diffHistory, setDiffHistory] = useState<DiffHistoryEntry[]>([]);
  const [replayEntry, setReplayEntry] = useState<DiffHistoryEntry | null>(null);
  const [audits, setAudits] = useState<AuditReport[]>([]);

  // Top-level Workspace View: Relationship Star Map vs Multi-Level Logic Graph View (persisted)
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(() => {
    try {
      const saved = localStorage.getItem('vibecheck_last_workspace_view');
      return saved === 'flow' ? 'flow' : 'map';
    } catch {
      return 'map';
    }
  });
  const [selectedFlowId, setSelectedFlowId] = useState<string>('__all__');
  const [dataDir, setDataDir] = useState<string>('');
  const didAutoLoadRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem('vibecheck_last_workspace_view', workspaceView);
    } catch {
      // ignore storage quota
    }
  }, [workspaceView]);
  const [logicTarget, setLogicTarget] = useState<{
    filePath: string;
    functionName?: string;
    token: number;
  } | null>(null);

  // Star Map Visual Controls
  const [colorMode, setColorMode] = useState<StarColorMode>('cluster');
  const [diffOnly, setDiffOnly] = useState(false);
  const [displaySettings, setDisplaySettings] = useState<GraphDisplaySettings>(loadDisplaySettings);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);

  const handleChangeDisplaySettings = useCallback((next: GraphDisplaySettings) => {
    setDisplaySettings(next);
    try {
      localStorage.setItem('vibecheck_display_settings', JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
  }, []);

  // Unified Star Map Navigation
  const [mainTab, setMainTab] = useState<MainTab>('graph');
  const [reviewSubTab, setReviewSubTab] = useState<ReviewSubTab>('audit');
  const [drillFileId, setDrillFileId] = useState<string | null>(null);
  const [expandedDomainIds, setExpandedDomainIds] = useState<string[]>([]);
  const [expandedSymbolGroupIds, setExpandedSymbolGroupIds] = useState<string[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeFlow, setActiveFlow] = useState<LogicFlow | null>(null);
  const [qaHighlightIds, setQaHighlightIds] = useState<string[]>([]);

  // Audit & Config
  const [userRequirementInput, setUserRequirementInput] = useState('');
  const [aiReportInput, setAiReportInput] = useState('');
  const [llmConfig, setLlmConfig] = useState<LLMConfig>({
    enabled: false,
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
  });
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Loading & Modals
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [interpretProgress, setInterpretProgress] = useState<string | null>(null);
  const stopInterpretRef = useRef(false);
  const [loadingFileDetail, setLoadingFileDetail] = useState(false);
  const [interpretingDomain, setInterpretingDomain] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [savingSnap, setSavingSnap] = useState(false);
  const [quickEditor, setQuickEditor] = useState<{
    filePath: string;
    line: number;
    label?: string;
  } | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<{ id: number; text: string } | null>(null);
  const [toast, setToast] = useState<{ kind: 'info' | 'error' | 'ok'; text: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const isDesktop = Boolean(window.vibecheckDesktop?.isDesktop);

  const showToast = useCallback((kind: 'info' | 'error' | 'ok', text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3600);
  }, []);

  const loadRepo = useCallback(
    async (
      targetPath: string,
      opts?: { mode?: DiffMode; bRef?: string; tRef?: string; forceRefresh?: boolean }
    ) => {
      const cleanPath = targetPath.trim();
      if (!cleanPath) {
        showToast('error', '请先选择或输入本地项目路径');
        return;
      }
      const effectiveMode = opts?.mode || diffMode;
      const effectiveBase = opts?.bRef ?? baseRef;
      const effectiveTarget = opts?.tRef ?? targetRef;

      setLoadingGraph(true);
      try {
        const res = await api.analyzeRepo({
          repoPath: cleanPath,
          diffMode: effectiveMode,
          baseRef: effectiveMode === 'custom' ? effectiveBase : undefined,
          targetRef: effectiveMode === 'custom' ? effectiveTarget : undefined,
          forceRefresh: opts?.forceRefresh,
        });
        setGraph(res.graph);
        setCommits(res.commits);
        setDiffHistory(res.diffHistory || []);
        setReplayEntry(null);
        setAudits(res.audits);
        setActiveRepoPath(res.graph.repoPath);
        setRepoInput(res.graph.repoPath);
        setDrillFileId(null);
        setExpandedDomainIds([]);
        setExpandedSymbolGroupIds([]);
        setSelectedNodeId(null);
        setSelectedClusterId(null);
        setActiveFlow(null);
        setSelectedFlowId('__all__');
        setQaHighlightIds([]);
        setRecentRepos((prev) => [
          res.graph.repoPath,
          ...prev.filter((r) => r.toLowerCase() !== res.graph.repoPath.toLowerCase()),
        ]);
      } catch (e) {
        showToast('error', (e as Error).message);
      } finally {
        setLoadingGraph(false);
      }
    },
    [diffMode, baseRef, targetRef, showToast]
  );

  // Pressing Esc quickly clears node selection when no modal dialog is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || settingsOpen || quickEditor) return;
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') {
        return;
      }
      setSelectedNodeId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, quickEditor]);

  // Restore last opened repository automatically on launch
  useEffect(() => {
    api
      .getConfig()
      .then((res) => {
        setLlmConfig(res.llm);
        setRecentRepos(res.recentRepos);
        if (res.dataDir) setDataDir(res.dataDir);
        if (res.recentRepos.length > 0) {
          setRepoInput(res.recentRepos[0]);
          if (!didAutoLoadRef.current) {
            didAutoLoadRef.current = true;
            void loadRepo(res.recentRepos[0]);
          }
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectFolder = async () => {
    if (!window.vibecheckDesktop?.selectFolder) return;
    const picked = await window.vibecheckDesktop.selectFolder();
    if (picked) {
      setRepoInput(picked);
      await loadRepo(picked);
    }
  };

  const handleAnalyzeFileDetail = useCallback(
    async (fileId: string, forceRefresh = false): Promise<boolean> => {
      if (!activeRepoPath) return false;
      setLoadingFileDetail(true);
      try {
        const res = await api.analyzeFileDetail({
          repoPath: activeRepoPath,
          filePath: fileId,
          diffMode,
          baseRef: diffMode === 'custom' ? baseRef : undefined,
          targetRef: diffMode === 'custom' ? targetRef : undefined,
          forceRefresh,
        });
        setGraph((prev) =>
          prev ? { ...prev, files: prev.files.map((f) => (f.id === fileId ? res.file : f)) } : prev
        );
        showToast(
          'ok',
          res.cached
            ? `已从哈希缓存载入 ${fileId} 的变量与逻辑细图`
            : `Agent 已解析 ${fileId}（${res.file.symbols.length} 个类/函数/关键变量）`
        );
        return true;
      } catch (e) {
        showToast('error', (e as Error).message);
        if ((e as Error).message.includes('设置')) setSettingsOpen(true);
        return false;
      } finally {
        setLoadingFileDetail(false);
      }
    },
    [activeRepoPath, diffMode, baseRef, targetRef, showToast]
  );

  const handleToggleDomainExpand = useCallback((domainId: string) => {
    setActiveFlow(null);
    setQaHighlightIds([]);
    setExpandedDomainIds((prev) => {
      if (prev.includes(domainId)) {
        // Collapsing an outer domain also cleanly collapses any nested secondary sub-circles
        return prev.filter((id) => id !== domainId && !id.startsWith(`${domainId}::`));
      }
      return [...prev, domainId];
    });
  }, []);

  const handleToggleSymbolGroupExpand = useCallback((groupId: string) => {
    setExpandedSymbolGroupIds((prev) =>
      prev.includes(groupId) ? prev.filter((id) => id !== groupId) : [...prev, groupId]
    );
  }, []);

  const handleDrillDownFile = useCallback(
    (fileId: string) => {
      const target = graph?.files.find((f) => f.id === fileId);
      if (!target || target.symbols.length === 0) {
        setQuickEditor({ filePath: fileId, line: 1, label: target?.name || fileId });
        return;
      }
      setWorkspaceView('map');
      setActiveFlow(null);
      setQaHighlightIds([]);
      setDrillFileId(fileId);
      setExpandedSymbolGroupIds([]);
      setSelectedNodeId(null);
    },
    [graph]
  );

  const handleInterpretDomain = useCallback(
    async (domainId: string) => {
      if (!activeRepoPath) return;
      const rootDomainId = domainId.includes('::') ? domainId.split('::')[0] : domainId;
      setInterpretingDomain(true);
      try {
        const res = await api.interpretDomain({
          repoPath: activeRepoPath,
          domainId: rootDomainId,
          diffMode,
          baseRef: diffMode === 'custom' ? baseRef : undefined,
          targetRef: diffMode === 'custom' ? targetRef : undefined,
        });
        setGraph(res.graph);
        showToast('ok', `已完成该功能圈解读（更新 ${res.updatedFileCount} 个文件说明）`);
      } catch (e) {
        showToast('error', (e as Error).message);
        if ((e as Error).message.includes('设置')) setSettingsOpen(true);
      } finally {
        setInterpretingDomain(false);
      }
    },
    [activeRepoPath, diffMode, baseRef, targetRef, showToast]
  );

  const handleOpenExternalEditor = useCallback(
    async (filePath: string, line = 1) => {
      if (!activeRepoPath) return;
      try {
        const res = await api.openInEditor(activeRepoPath, filePath, line);
        showToast('ok', `已使用 ${res.editor} 打开 ${filePath}（第 ${res.line} 行）`);
      } catch (e) {
        showToast('error', (e as Error).message);
      }
    },
    [activeRepoPath, showToast]
  );

  const handleShowInFolder = useCallback(
    async (filePath: string) => {
      if (!activeRepoPath) return;
      try {
        await api.showInFolder(activeRepoPath, filePath);
      } catch (e) {
        showToast('error', (e as Error).message);
      }
    },
    [activeRepoPath, showToast]
  );

  const handleOpenInLogicGraph = useCallback((filePath: string, functionName?: string) => {
    setWorkspaceView('flow');
    setLogicTarget({ filePath, functionName, token: Date.now() });
  }, []);

  const handleFocusFile = useCallback(
    (fileId: string) => {
      setWorkspaceView('map');
      setDrillFileId(null);
      setSelectedClusterId(null);
      if (graph) {
        const owner = findFileOwnerDomainAndSub(graph, fileId);
        if (owner) {
          setExpandedDomainIds((prev) => {
            const next = new Set(prev);
            next.add(owner.domainId);
            if (owner.subId) next.add(owner.subId);
            return Array.from(next);
          });
        }
      }
      setSelectedNodeId(fileId);
      setTimeout(() => starMapRef.current?.focusNode(fileId), 140);
    },
    [graph]
  );

  const handleAgentBuild = async (mode: 'auto' | 'full' | 'continue' = 'auto') => {
    if (!activeRepoPath) return;
    stopInterpretRef.current = false;
    setEnriching(true);
    setInterpretProgress(mode === 'continue' ? '继续解读中...' : null);
    let totalUpdated = 0;
    let lastRemaining = 0;

    try {
      if (mode === 'continue') {
        for (let step = 0; step < 40; step++) {
          const res = await api.agentBuildGraph({
            repoPath: activeRepoPath,
            diffMode,
            baseRef: diffMode === 'custom' ? baseRef : undefined,
            targetRef: diffMode === 'custom' ? targetRef : undefined,
            mode: 'continue',
          });
          setGraph(res.graph);
          setCommits(res.commits);
          setDiffHistory(res.diffHistory || []);
          setAudits(res.audits);
          totalUpdated += res.updatedFileCount;
          lastRemaining = res.remainingCount;
          setInterpretProgress(res.remainingCount > 0 ? `解读中 · 剩 ${res.remainingCount}` : null);
          if (
            res.remainingCount <= 0 ||
            res.updatedFileCount === 0 ||
            res.action === 'up_to_date' ||
            stopInterpretRef.current
          ) {
            break;
          }
        }
        if (stopInterpretRef.current && lastRemaining > 0) {
          showToast(
            'info',
            `已暂停，本次新解读 ${totalUpdated} 个文件，剩余 ${lastRemaining} 个可随时继续`
          );
        } else if (totalUpdated === 0) {
          showToast('ok', '全部代码文件均已解读完毕，无需继续');
        } else {
          showToast(
            'ok',
            lastRemaining > 0
              ? `本次已完成 ${totalUpdated} 个文件解读，还剩 ${lastRemaining} 个可继续`
              : `已完成全部代码文件解读（本次新增 ${totalUpdated} 个）`
          );
        }
        return;
      }

      const res = await api.agentBuildGraph({
        repoPath: activeRepoPath,
        diffMode,
        baseRef: diffMode === 'custom' ? baseRef : undefined,
        targetRef: diffMode === 'custom' ? targetRef : undefined,
        mode,
      });
      setGraph(res.graph);
      setCommits(res.commits);
      setDiffHistory(res.diffHistory || []);
      setAudits(res.audits);
      const msg =
        res.action === 'up_to_date'
          ? '当前 Git Diff 无新变动，星图已是最新（如需全量重跑请点右侧箭头选「全部重新解读」）'
          : res.remainingCount > 0
            ? `已完成本批 ${res.updatedFileCount} 个核心文件解读，剩余 ${res.remainingCount} 个代码文件可点「继续解读」分批续读`
            : res.action === 'incremental_patch'
              ? `已按 Git Diff 增量更新 ${res.updatedFileCount} 个节点并归类新增模块`
              : `Agent 已完成全语言建图与主线提炼（${res.updatedFileCount} 节点 / ${res.edgeCount} 连线）`;
      showToast('ok', msg);
    } catch (e) {
      const errMsg = (e as Error).message;
      if (totalUpdated > 0) {
        showToast(
          'error',
          `本次已保存 ${totalUpdated} 个文件解读，后续中断：${errMsg}（可点击「继续解读」接着完成）`
        );
      } else {
        showToast('error', errMsg);
      }
      if (errMsg.includes('设置')) setSettingsOpen(true);
    } finally {
      setInterpretProgress(null);
      setEnriching(false);
    }
  };

  const handleRunAudit = async () => {
    if (!activeRepoPath || (!aiReportInput.trim() && !userRequirementInput.trim())) return;
    setAuditing(true);
    try {
      const res = await api.verifyAudit({
        repoPath: activeRepoPath,
        aiReport: aiReportInput,
        userRequirement: userRequirementInput,
        diffMode,
        baseRef: diffMode === 'custom' ? baseRef : undefined,
        targetRef: diffMode === 'custom' ? targetRef : undefined,
      });
      setAudits(res.audits);
      showToast('info', `核验完成：可信度 ${res.report.trustScore}/100`);
    } catch (e) {
      showToast('error', (e as Error).message);
    } finally {
      setAuditing(false);
    }
  };

  const handleSaveSnapshot = async () => {
    if (!activeRepoPath) return;
    setSavingSnap(true);
    try {
      const res = await api.saveSnapshot({
        repoPath: activeRepoPath,
        diffMode,
        baseRef: diffMode === 'custom' ? baseRef : undefined,
        targetRef: diffMode === 'custom' ? targetRef : undefined,
        aiDeltaSummary: graph?.aiDeltaSummary,
      });
      setDiffHistory(res.diffHistory || []);
      showToast('ok', `已将本轮变化记入历史：${res.snapshot.label}`);
    } catch (e) {
      showToast('error', (e as Error).message);
    } finally {
      setSavingSnap(false);
    }
  };

  const handleGenerateShishanFix = async (fileId?: string): Promise<string> => {
    if (!activeRepoPath) return '';
    const res = await api.getShishanFixPrompt({
      repoPath: activeRepoPath,
      fileId,
      diffMode,
      baseRef: diffMode === 'custom' ? baseRef : undefined,
      targetRef: diffMode === 'custom' ? targetRef : undefined,
    });
    return res.prompt;
  };

  // Derived selection state
  const viewLevel: StarViewLevel = drillFileId
    ? 'drilldown'
    : expandedDomainIds.length > 0 || Boolean(activeFlow || replayEntry || selectedClusterId)
      ? 'files'
      : 'domains';

  const drillFile: FileNode | null = useMemo(
    () => (graph && drillFileId ? graph.files.find((f) => f.id === drillFileId) || null : null),
    [graph, drillFileId]
  );

  const selectedDomain: FunctionalDomain | null = useMemo(() => {
    if (!graph || drillFileId || !selectedNodeId) return null;
    return graph.domains.find((d) => d.id === selectedNodeId) || null;
  }, [graph, drillFileId, selectedNodeId]);

  const selectedSymbolGroup: SymbolGroup | null = useMemo(() => {
    if (!drillFile || !selectedNodeId) return null;
    return drillFile.symbolGroups?.find((g) => g.id === selectedNodeId) || null;
  }, [drillFile, selectedNodeId]);

  const selectedFile: FileNode | null = useMemo(() => {
    if (!graph) return null;
    if (drillFile) return drillFile;
    if (!selectedNodeId || selectedDomain) return null;
    return graph.files.find((f) => f.id === selectedNodeId) || null;
  }, [graph, drillFile, selectedNodeId, selectedDomain]);

  const selectedSymbol: SymbolNode | null = useMemo(() => {
    if (!drillFile || !selectedNodeId) return null;
    return drillFile.symbols.find((s) => s.id === selectedNodeId) || null;
  }, [drillFile, selectedNodeId]);

  const clusterIds = useMemo(() => graph?.clusters.map((c) => c.id) || [], [graph]);

  const incomingFiles = useMemo(() => {
    if (!graph || !selectedFile || drillFile) return [];
    return graph.edges
      .filter((e) => e.target === selectedFile.id && e.diffStatus !== 'deleted')
      .map((e) => e.source);
  }, [graph, selectedFile, drillFile]);

  const latestAudit = audits[0] || null;
  const changedCount =
    (graph?.diff?.addedFiles.length || 0) +
    (graph?.diff?.modifiedFiles.length || 0) +
    (graph?.diff?.deletedFiles.length || 0);
  const hasSelectionDock = Boolean(
    selectedDomain || (selectedFile && selectedFile.diffStatus !== 'deleted')
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#07080a] text-[#e6e8ec]">
      <TopBar
        isDesktop={isDesktop}
        repoInput={repoInput}
        onChangeRepoInput={setRepoInput}
        activeRepoPath={activeRepoPath}
        recentRepos={recentRepos}
        diffMode={diffMode}
        onChangeDiffMode={setDiffMode}
        baseRef={baseRef}
        onChangeBaseRef={setBaseRef}
        targetRef={targetRef}
        onChangeTargetRef={setTargetRef}
        commits={commits}
        graph={graph}
        activeDomain={null}
        selectedDomain={selectedDomain}
        drillFile={drillFile}
        selectedFile={selectedFile}
        llmConfig={llmConfig}
        loadingGraph={loadingGraph}
        enriching={enriching}
        interpretProgress={interpretProgress}
        loadingFileDetail={loadingFileDetail}
        interpretingDomain={interpretingDomain}
        onSelectFolder={() => void handleSelectFolder()}
        onLoadRepo={(p, opts) => void loadRepo(p, opts)}
        onAgentBuild={(mode) => void handleAgentBuild(mode)}
        onStopInterpret={() => {
          stopInterpretRef.current = true;
          showToast('info', '正在完成当前这一批并安全暂停...');
        }}
        onInterpretDomain={(did) => void handleInterpretDomain(did)}
        onInterpretFile={(fid) => {
          void handleAnalyzeFileDetail(fid, true).then((ok) => {
            if (ok) {
              setWorkspaceView('map');
              setDrillFileId(fid);
              setExpandedSymbolGroupIds([]);
            }
          });
        }}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Two-Column Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Main Stage: Relationship Star Map OR Dedicated Execution Flow View */}
        <main className="relative min-w-0 flex-1 overflow-hidden bg-[#07080a]">
          {!graph ? (
            <div className="flex h-full flex-col items-center justify-center p-10 text-center">
              <div className="max-w-md">
                <h1 className="text-xl font-semibold tracking-tight text-[#f1f3f7]">
                  代码架构星图与审查工作台
                </h1>
                <p className="mt-2.5 text-xs leading-relaxed text-[#8b909a]">
                  打开任意本地 Git 仓库，用「关系星图」理清模块依赖，切换到「逻辑图」逐层展开函数与 if/for 控制流，并对照真实 Git Diff 核验 AI 改动。
                </p>
                <div className="mt-6 flex items-center justify-center gap-2.5">
                  {isDesktop && (
                    <button
                      type="button"
                      onClick={() => void handleSelectFolder()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#3b82f6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563eb] cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      选择项目文件夹
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <>
              <StageViewSwitcher
                workspaceView={workspaceView}
                logicFlowCount={graph.logicFlows.length}
                onChangeWorkspaceView={(v) => {
                  setWorkspaceView(v);
                }}
              />

              {workspaceView === 'map' ? (
                <>
                  <StarMapCanvas
                    ref={starMapRef}
                    graph={graph}
                    viewLevel={viewLevel}
                    drillFile={drillFile}
                    expandedDomainIds={expandedDomainIds}
                    expandedSymbolGroupIds={expandedSymbolGroupIds}
                    loadingFileDetail={loadingFileDetail}
                    colorMode={colorMode}
                    showLabels={displaySettings.showLabels}
                    showModuleEdgeLabels={displaySettings.showModuleEdgeLabels}
                    showHulls={displaySettings.showHulls}
                    diffOnly={diffOnly}
                    hideHubEdges={displaySettings.hideHubEdges}
                    chargeStrength={displaySettings.chargeStrength}
                    linkDistance={displaySettings.linkDistance}
                    hoverDelayMs={displaySettings.hoverDelayMs}
                    searchQuery={searchQuery}
                    selectedClusterId={selectedClusterId}
                    activeFlow={activeFlow}
                    replayEntry={replayEntry}
                    qaHighlightIds={qaHighlightIds}
                    selectedNodeId={selectedNodeId}
                    onSelectNode={(id) => {
                      setSelectedNodeId(id);
                      if (id && mainTab === 'review') setMainTab('graph');
                    }}
                    onToggleDomainExpand={handleToggleDomainExpand}
                    onToggleSymbolGroupExpand={handleToggleSymbolGroupExpand}
                    onDrillDownFile={handleDrillDownFile}
                    onInterpretDomain={(did) => void handleInterpretDomain(did)}
                    onInterpretFile={(fid) => {
                      void handleAnalyzeFileDetail(fid, true).then((ok) => {
                        if (ok) {
                          setDrillFileId(fid);
                          setExpandedSymbolGroupIds([]);
                        }
                      });
                    }}
                    onQuickEditFile={(fp, line, label) =>
                      setQuickEditor({ filePath: fp, line, label })
                    }
                    onOpenExternalEditor={(fp, line) => void handleOpenExternalEditor(fp, line)}
                    onShowInFolder={(fp) => void handleShowInFolder(fp)}
                    onAskAboutNode={(q) => setPendingQuestion({ id: Date.now(), text: q })}
                    onOpenInLogicGraph={handleOpenInLogicGraph}
                  />

                  <StarMapOverlayBar
                    graph={graph}
                    viewLevel={viewLevel}
                    drillFile={drillFile}
                    expandedDomainIds={expandedDomainIds}
                    expandedSymbolGroupIds={expandedSymbolGroupIds}
                    activeFlow={activeFlow}
                    replayEntry={replayEntry}
                    selectedClusterId={selectedClusterId}
                    loadingFileDetail={loadingFileDetail}
                    hideBottomHint={hasSelectionDock}
                    onCollapseAllDomains={() => {
                      setExpandedDomainIds([]);
                      setSelectedNodeId(null);
                      setQaHighlightIds([]);
                    }}
                    onExpandAllDomains={() => {
                      setExpandedDomainIds(getExpandableDomainAndSubIds(graph));
                    }}
                    onCollapseAllSymbolGroups={() => {
                      setExpandedSymbolGroupIds([]);
                      setSelectedNodeId(null);
                    }}
                    onExpandAllSymbolGroups={() => {
                      setExpandedSymbolGroupIds(
                        (drillFile?.symbolGroups || [])
                          .filter((g) => g.symbolIds.length >= 2)
                          .map((g) => g.id)
                      );
                    }}
                    onNavigateBackFromDrill={() => {
                      setDrillFileId(null);
                      setExpandedSymbolGroupIds([]);
                      setSelectedNodeId(null);
                    }}
                    onAnalyzeFileDetail={(fid, force) => {
                      void handleAnalyzeFileDetail(fid, force).then((ok) => {
                        if (ok && drillFileId !== fid) {
                          setDrillFileId(fid);
                          setExpandedSymbolGroupIds([]);
                        }
                      });
                    }}
                    onClearReplay={() => {
                      setReplayEntry(null);
                      setColorMode('cluster');
                    }}
                    onClearFlow={() => setActiveFlow(null)}
                    onClearCluster={() => setSelectedClusterId(null)}
                    onZoomIn={() => starMapRef.current?.zoomBy(1.22)}
                    onZoomOut={() => starMapRef.current?.zoomBy(0.82)}
                    onFitView={() => starMapRef.current?.fitView()}
                  />
                </>
              ) : (
                <LogicGraphView
                  repoPath={activeRepoPath}
                  graph={graph}
                  selectedFlowId={selectedFlowId}
                  onSelectFlowId={setSelectedFlowId}
                  selectedFileId={selectedFile?.id || null}
                  initialTarget={logicTarget}
                  hoverDelayMs={displaySettings.hoverDelayMs}
                  showModuleEdgeLabels={displaySettings.showModuleEdgeLabels}
                  hideBottomHint={hasSelectionDock}
                  onSelectFile={(fid) => {
                    if (!fid) {
                      setSelectedNodeId(null);
                      return;
                    }
                    setDrillFileId(null);
                    setSelectedNodeId(fid);
                    if (mainTab === 'review') setMainTab('graph');
                  }}
                  onLocateInStarMap={handleFocusFile}
                  onQuickEditFile={(fp, line, label) =>
                    setQuickEditor({ filePath: fp, line, label })
                  }
                  onOpenExternalEditor={(fp, line) => void handleOpenExternalEditor(fp, line)}
                  onAskAboutLogic={(q) => setPendingQuestion({ id: Date.now(), text: q })}
                  enriching={enriching}
                  onAgentBuild={(mode) => void handleAgentBuild(mode)}
                  onNotify={showToast}
                />
              )}

              <SelectionActionDock
                drillFile={drillFile}
                selectedDomain={selectedDomain}
                selectedFile={selectedFile}
                selectedSymbol={selectedSymbol}
                loadingFileDetail={loadingFileDetail}
                interpretingDomain={interpretingDomain}
                onToggleDomain={handleToggleDomainExpand}
                onInterpretDomain={(did) => void handleInterpretDomain(did)}
                onExpandFileInternal={handleDrillDownFile}
                onAiExpandFile={(fid) => {
                  void handleAnalyzeFileDetail(fid, true).then((ok) => {
                    if (ok) {
                      setWorkspaceView('map');
                      setDrillFileId(fid);
                      setExpandedSymbolGroupIds([]);
                    }
                  });
                }}
                onOpenInLogicGraph={handleOpenInLogicGraph}
                onQuickEdit={(fp, line, label) => setQuickEditor({ filePath: fp, line, label })}
                onClearSelection={() => setSelectedNodeId(null)}
              />

              <FloatingAgentChat
                repoPath={activeRepoPath}
                diffMode={diffMode}
                baseRef={diffMode === 'custom' ? baseRef : undefined}
                targetRef={diffMode === 'custom' ? targetRef : undefined}
                viewLevel={viewLevel}
                activeDomainId={selectedDomain?.id || null}
                activeDomainName={selectedDomain?.name}
                selectedFileId={selectedFile?.id || null}
                drillFileId={drillFileId}
                activeFlowName={
                  workspaceView === 'flow'
                    ? graph.logicFlows.find((f) => f.id === selectedFlowId)?.name
                    : activeFlow?.name
                }
                llmEnabled={llmConfig.enabled}
                hasActiveHighlight={qaHighlightIds.length > 0}
                pendingQuestion={pendingQuestion}
                onHighlightTargets={(ids) => {
                  setQaHighlightIds(ids);
                  if (ids.length > 0) {
                    setWorkspaceView('map');
                    setTimeout(() => starMapRef.current?.fitNodes(ids), 60);
                  }
                }}
                onJumpToFile={(fid) => {
                  setQaHighlightIds([fid]);
                  handleFocusFile(fid);
                }}
                onDrillDownFile={handleDrillDownFile}
              />
            </>
          )}
        </main>

        {/* Right Control & Review Rail (clean 3 tabs: 星图/详情 | 变化 | 审查) */}
        <aside className="flex w-[340px] shrink-0 flex-col border-l border-[#1d2028] bg-[#111216]">
          <div className="grid shrink-0 grid-cols-3 border-b border-[#1d2028] bg-[#0e1014] p-1 text-[11.5px]">
            {(
              [
                ['graph', workspaceView === 'flow' ? '详情' : '星图', 0, ''],
                ['diff', '变化', changedCount, 'bg-[#2e2414] text-[#e09145]'],
                ['review', '审查', graph?.health.dangerFiles.length || 0, 'bg-[#3a2022] text-[#e08b8b]'],
              ] as const
            ).map(([tabId, label, badgeCount, badgeStyle]) => (
              <button
                key={tabId}
                type="button"
                onClick={() => setMainTab(tabId)}
                className={`flex items-center justify-center gap-1 rounded py-1.5 font-medium transition cursor-pointer ${
                  mainTab === tabId
                    ? 'bg-[#1c202a] text-[#f1f3f7]'
                    : 'text-[#7d8390] hover:text-[#cfd4dc]'
                }`}
              >
                <span>{label}</span>
                {badgeCount > 0 && (
                  <span className={`rounded px-1 font-mono text-[9.5px] ${badgeStyle}`}>
                    {badgeCount}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {mainTab === 'graph' && (
              <StarInspectorSidebar
                graph={graph}
                workspaceView={workspaceView}
                activeRepoPath={activeRepoPath}
                changedCount={changedCount}
                searchQuery={searchQuery}
                onChangeSearchQuery={setSearchQuery}
                colorMode={colorMode}
                onChangeColorMode={setColorMode}
                diffOnly={diffOnly}
                onChangeDiffOnly={setDiffOnly}
                clusterIds={clusterIds}
                selectedClusterId={selectedClusterId}
                onToggleCluster={setSelectedClusterId}
                drillFile={drillFile}
                selectedDomain={selectedDomain}
                selectedSymbolGroup={selectedSymbolGroup}
                selectedFile={selectedFile}
                selectedSymbol={selectedSymbol}
                incomingFiles={incomingFiles}
                interpretingDomain={interpretingDomain}
                loadingFileDetail={loadingFileDetail}
                onEnterDomain={handleToggleDomainExpand}
                onInterpretDomain={(did) => void handleInterpretDomain(did)}
                onEnterSymbolGroup={handleToggleSymbolGroupExpand}
                onSelectSymbolInGroup={(gid, sid) => {
                  setExpandedSymbolGroupIds((prev) => (prev.includes(gid) ? prev : [...prev, gid]));
                  setSelectedNodeId(sid);
                }}
                onDrillDownFile={handleDrillDownFile}
                onAnalyzeFileDetail={(fid, force) => {
                  void handleAnalyzeFileDetail(fid, force).then((ok) => {
                    if (ok && drillFileId !== fid) {
                      setWorkspaceView('map');
                      setDrillFileId(fid);
                      setExpandedSymbolGroupIds([]);
                    }
                  });
                }}
                onFocusFile={handleFocusFile}
                onQuickEdit={(fp, line, label) => setQuickEditor({ filePath: fp, line, label })}
                onOpenExternalEditor={(fp, line) => void handleOpenExternalEditor(fp, line)}
                onOpenInLogicGraph={handleOpenInLogicGraph}
              />
            )}

            {mainTab === 'diff' && (
              <DiffHistoryPanel
                repoPath={activeRepoPath}
                diffMode={diffMode}
                baseRef={diffMode === 'custom' ? baseRef : undefined}
                targetRef={diffMode === 'custom' ? targetRef : undefined}
                graph={graph}
                diffHistory={diffHistory}
                commits={commits}
                replayEntry={replayEntry}
                enriching={enriching}
                savingSnap={savingSnap}
                onRunDiffInterpret={() => void handleAgentBuild('auto')}
                onSaveSnapshot={() => void handleSaveSnapshot()}
                onSelectReplay={(entry) => {
                  setReplayEntry(entry);
                  setActiveFlow(null);
                  setDrillFileId(null);
                  if (entry) {
                    setWorkspaceView('map');
                    setColorMode('diff');
                    const ids = entry.files.map((f) => f.filePath);
                    if (ids.length > 0) setTimeout(() => starMapRef.current?.fitNodes(ids), 90);
                  } else {
                    setColorMode('cluster');
                  }
                }}
                onInspectCommit={(commitHash) => {
                  setReplayEntry(null);
                  setDiffMode('custom');
                  setBaseRef(`${commitHash}~1`);
                  setTargetRef(commitHash);
                  setWorkspaceView('map');
                  setColorMode('diff');
                  void loadRepo(activeRepoPath, {
                    mode: 'custom',
                    bRef: `${commitHash}~1`,
                    tRef: commitHash,
                  });
                }}
                onFocusFile={handleFocusFile}
                onQuickEditFile={(fp, line, label) => setQuickEditor({ filePath: fp, line, label })}
              />
            )}

            {mainTab === 'review' && (
              <div className="flex h-full flex-col overflow-hidden">
                <div className="grid shrink-0 grid-cols-2 border-b border-[#1f222b] px-3 pt-2.5 text-[11.5px]">
                  {(
                    [
                      ['audit', '防糊弄核验'],
                      ['shishan', '史山评估'],
                    ] as const
                  ).map(([sub, label]) => (
                    <button
                      key={sub}
                      type="button"
                      onClick={() => setReviewSubTab(sub)}
                      className={`border-b-2 pb-2 font-medium transition cursor-pointer ${
                        reviewSubTab === sub
                          ? 'border-[#3b82f6] text-[#f1f3f7]'
                          : 'border-transparent text-[#737885] hover:text-[#cfd4dc]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
                  {reviewSubTab === 'audit' && (
                    <AuditPanel
                      userRequirementInput={userRequirementInput}
                      onChangeUserRequirementInput={setUserRequirementInput}
                      aiReportInput={aiReportInput}
                      onChangeReportInput={setAiReportInput}
                      auditing={auditing}
                      latestAudit={latestAudit}
                      llmEnabled={llmConfig.enabled}
                      onRunAudit={handleRunAudit}
                      onFocusFile={handleFocusFile}
                    />
                  )}
                  {reviewSubTab === 'shishan' && (
                    <ShishanPanel
                      graph={graph}
                      onShowShishanOverlay={() => {
                        setWorkspaceView('map');
                        setDrillFileId(null);
                        setActiveFlow(null);
                        setReplayEntry(null);
                        if (graph) {
                          setExpandedDomainIds(getExpandableDomainAndSubIds(graph));
                        }
                        setColorMode('shishan');
                      }}
                      onFocusFile={handleFocusFile}
                      onDrillDownFile={handleDrillDownFile}
                      onGenerateFixPrompt={handleGenerateShishanFix}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {toast && (
        <div
          className={`fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-md border px-3.5 py-2 text-xs shadow-xl ${
            toast.kind === 'error'
              ? 'border-[#4a2326] bg-[#211214] text-[#e08b8b]'
              : 'border-[#2a2f3d] bg-[#161922] text-[#e6e8ec]'
          }`}
        >
          {toast.text}
        </div>
      )}

      <SettingsModal
        open={settingsOpen}
        config={llmConfig}
        dataDir={dataDir}
        displaySettings={displaySettings}
        onChangeDisplaySettings={handleChangeDisplaySettings}
        onResetLayout={() => starMapRef.current?.resetLayout()}
        onClose={() => setSettingsOpen(false)}
        onSaved={(next) => {
          setLlmConfig(next);
          showToast('ok', next.enabled ? `已启用 ${next.model}` : '已切换为离线静态模式');
        }}
      />

      <QuickEditorModal
        open={Boolean(quickEditor)}
        repoPath={activeRepoPath}
        filePath={quickEditor?.filePath || ''}
        targetLine={quickEditor?.line || 1}
        targetLabel={quickEditor?.label}
        interpretingFile={loadingFileDetail}
        onClose={() => setQuickEditor(null)}
        onSaved={() => {
          if (activeRepoPath) void loadRepo(activeRepoPath, { forceRefresh: true });
        }}
        onOpenExternal={(fp, ln) => void handleOpenExternalEditor(fp, ln)}
        onShowInFolder={(fp) => void handleShowInFolder(fp)}
        onInterpretFile={(fp) => {
          void handleAnalyzeFileDetail(fp, true).then((ok) => {
            if (ok) {
              setQuickEditor(null);
              setWorkspaceView('map');
              setDrillFileId(fp);
              setExpandedSymbolGroupIds([]);
            }
          });
        }}
      />
    </div>
  );
}
