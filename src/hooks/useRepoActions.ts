import { useCallback, useRef, useState } from 'react';
import type {
  AgentToolTrace,
  AuditReport,
  DiffHistoryEntry,
  DiffMode,
  GitCommitInfo,
  ProjectGraph,
} from '../../shared/types';
import { api } from '../api';

interface UseRepoActionsParams {
  activeRepoPath: string;
  diffMode: DiffMode;
  baseRef: string;
  targetRef: string;
  graph: ProjectGraph | null;
  userRequirementInput: string;
  aiReportInput: string;
  setGraph: React.Dispatch<React.SetStateAction<ProjectGraph | null>>;
  setCommits: React.Dispatch<React.SetStateAction<GitCommitInfo[]>>;
  setDiffHistory: React.Dispatch<React.SetStateAction<DiffHistoryEntry[]>>;
  setAudits: React.Dispatch<React.SetStateAction<AuditReport[]>>;
  setSettingsOpen: (open: boolean) => void;
  showToast: (kind: 'info' | 'error' | 'ok', text: string) => void;
}

export function useRepoActions(params: UseRepoActionsParams) {
  const {
    activeRepoPath,
    diffMode,
    baseRef,
    targetRef,
    graph,
    userRequirementInput,
    aiReportInput,
    setGraph,
    setCommits,
    setDiffHistory,
    setAudits,
    setSettingsOpen,
    showToast,
  } = params;

  const stopInterpretRef = useRef(false);
  const [enriching, setEnriching] = useState(false);
  const [interpretProgress, setInterpretProgress] = useState<string | null>(null);
  const [loadingFileDetail, setLoadingFileDetail] = useState(false);
  const [interpretingDomain, setInterpretingDomain] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [auditSteps, setAuditSteps] = useState<AgentToolTrace[]>([]);
  const [savingSnap, setSavingSnap] = useState(false);

  const customRefs = () => ({
    diffMode,
    baseRef: diffMode === 'custom' ? baseRef : undefined,
    targetRef: diffMode === 'custom' ? targetRef : undefined,
  });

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
        const msg = (e as Error).message;
        showToast('error', msg);
        if (msg.includes('设置')) setSettingsOpen(true);
        return false;
      } finally {
        setLoadingFileDetail(false);
      }
    },
    [activeRepoPath, diffMode, baseRef, targetRef, setGraph, setSettingsOpen, showToast]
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
        const msg = (e as Error).message;
        showToast('error', msg);
        if (msg.includes('设置')) setSettingsOpen(true);
      } finally {
        setInterpretingDomain(false);
      }
    },
    [activeRepoPath, diffMode, baseRef, targetRef, setGraph, setSettingsOpen, showToast]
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

  const runContinueLoop = async () => {
    let totalUpdated = 0;
    let lastRemaining = 0;
    for (let step = 0; step < 40; step++) {
      const res = await api.agentBuildGraph({
        repoPath: activeRepoPath,
        ...customRefs(),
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
    return { totalUpdated, lastRemaining };
  };

  const handleAgentBuild = async (mode: 'auto' | 'full' | 'continue' = 'auto') => {
    if (!activeRepoPath) return;
    stopInterpretRef.current = false;
    setEnriching(true);
    setInterpretProgress(mode === 'continue' ? '继续解读中...' : null);
    let totalUpdated = 0;

    try {
      if (mode === 'continue') {
        const res = await runContinueLoop();
        totalUpdated = res.totalUpdated;
        if (stopInterpretRef.current && res.lastRemaining > 0) {
          showToast(
            'info',
            `已暂停，本次新解读 ${res.totalUpdated} 个文件，剩余 ${res.lastRemaining} 个可随时继续`
          );
        } else if (res.totalUpdated === 0) {
          showToast('ok', '全部代码文件均已解读完毕，无需继续');
        } else {
          showToast(
            'ok',
            res.lastRemaining > 0
              ? `本次已完成 ${res.totalUpdated} 个文件解读，还剩 ${res.lastRemaining} 个可继续`
              : `已完成全部代码文件解读（本次新增 ${res.totalUpdated} 个）`
          );
        }
        return;
      }

      const res = await api.agentBuildGraph({
        repoPath: activeRepoPath,
        ...customRefs(),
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
      showToast(
        'error',
        totalUpdated > 0
          ? `本次已保存 ${totalUpdated} 个文件解读，后续中断：${errMsg}（可点击「继续解读」接着完成）`
          : errMsg
      );
      if (errMsg.includes('设置')) setSettingsOpen(true);
    } finally {
      setInterpretProgress(null);
      setEnriching(false);
    }
  };

  const handleStopInterpret = () => {
    stopInterpretRef.current = true;
    showToast('info', '正在完成当前这一批并安全暂停...');
  };

  const handleRunAudit = async () => {
    if (!activeRepoPath || (!aiReportInput.trim() && !userRequirementInput.trim())) return;
    setAuditing(true);
    setAuditSteps([]);
    try {
      const res = await api.verifyAuditStream(
        {
          repoPath: activeRepoPath,
          aiReport: aiReportInput,
          userRequirement: userRequirementInput,
          ...customRefs(),
        },
        (step) => setAuditSteps((prev) => [...prev, step])
      );
      setAudits(res.audits);
      const checkedCount = res.report.toolTrace?.length || 0;
      showToast(
        'info',
        checkedCount > 0
          ? `核验完成（实查 ${checkedCount} 处源码/Diff）：可信度 ${res.report.trustScore}/100`
          : `核验完成：可信度 ${res.report.trustScore}/100`
      );
    } catch (e) {
      showToast('error', (e as Error).message);
    } finally {
      setAuditSteps([]);
      setAuditing(false);
    }
  };

  const handleSaveSnapshot = async () => {
    if (!activeRepoPath) return;
    setSavingSnap(true);
    try {
      const res = await api.saveSnapshot({
        repoPath: activeRepoPath,
        ...customRefs(),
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
      ...customRefs(),
    });
    return res.prompt;
  };

  return {
    enriching,
    interpretProgress,
    loadingFileDetail,
    interpretingDomain,
    auditing,
    auditSteps,
    savingSnap,
    handleAnalyzeFileDetail,
    handleInterpretDomain,
    handleOpenExternalEditor,
    handleShowInFolder,
    handleAgentBuild,
    handleStopInterpret,
    handleRunAudit,
    handleSaveSnapshot,
    handleGenerateShishanFix,
  };
}
