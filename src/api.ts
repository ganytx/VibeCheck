import type {
  AgentAskRequest,
  AgentAskResponse,
  AgentToolTrace,
  AuditReport,
  DiffHistoryEntry,
  DiffMode,
  FileLogicGraph,
  FileNode,
  GitCommitInfo,
  LLMConfig,
  ProjectGraph,
  RoundSnapshot,
} from '../shared/types';

declare global {
  interface Window {
    vibecheckDesktop?: {
      isDesktop: boolean;
      platform: string;
      shell?: 'electron' | 'webview2';
      hasTitleBarOverlay?: boolean;
      selectFolder: () => Promise<string | null>;
    };
  }
}

async function streamPostSse<T>(
  url: string,
  body: unknown,
  onStep?: (step: AgentToolTrace) => void
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errData.error || `请求失败 (${res.status})`);
  }
  if (!res.body) {
    throw new Error('响应流不可用');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finalData: T | undefined;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || '';
    for (const part of parts) {
      const line = part
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith('data:'));
      if (!line) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;
      const evt = JSON.parse(jsonStr) as
        | { type: 'step'; step: AgentToolTrace }
        | { type: 'result'; data: T }
        | { type: 'error'; error: string };
      if (evt.type === 'step') {
        onStep?.(evt.step);
      } else if (evt.type === 'result') {
        finalData = evt.data;
      } else if (evt.type === 'error') {
        throw new Error(evt.error || 'Agent 执行失败');
      }
    }
  }

  if (finalData === undefined) {
    throw new Error('未收到 Agent 最终返回');
  }
  return finalData;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

export interface ConfigResponse {
  llm: LLMConfig;
  recentRepos: string[];
  dataDir?: string;
}

export interface AnalyzeResponse {
  graph: ProjectGraph;
  commits: GitCommitInfo[];
  rounds: RoundSnapshot[];
  diffHistory: DiffHistoryEntry[];
  audits: AuditReport[];
}

export interface AgentBuildResponse extends AnalyzeResponse {
  action: 'full_build' | 'incremental_patch' | 'continue_batch' | 'up_to_date';
  updatedFileCount: number;
  remainingCount: number;
  edgeCount: number;
  aiDeltaSummary: string;
}

export const api = {
  getConfig: () => request<ConfigResponse>('/api/config'),

  saveConfig: (llm: Partial<LLMConfig>) =>
    request<{ ok: boolean; llm: LLMConfig }>('/api/config', {
      method: 'POST',
      body: JSON.stringify(llm),
    }),

  testConfig: (llm: Partial<LLMConfig>) =>
    request<{ ok: boolean; reply: string }>('/api/config/test', {
      method: 'POST',
      body: JSON.stringify(llm),
    }),

  openDataDir: () =>
    request<{ ok: boolean; dataDir: string }>('/api/system/open-data-dir', {
      method: 'POST',
    }),

  analyzeRepo: (params: {
    repoPath: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
    forceRefresh?: boolean;
  }) =>
    request<AnalyzeResponse>('/api/repo/analyze', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  agentBuildGraph: (params: {
    repoPath: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
    mode?: 'auto' | 'full' | 'continue';
  }) =>
    request<AgentBuildResponse>('/api/repo/agent-build', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  analyzeFileDetail: (params: {
    repoPath: string;
    filePath: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
    forceRefresh?: boolean;
  }) =>
    request<{ cached: boolean; file: FileNode }>('/api/repo/file-detail', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  interpretDomain: (params: {
    repoPath: string;
    domainId: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
  }) =>
    request<{ updatedFileCount: number; domainSummary: string; graph: ProjectGraph }>(
      '/api/repo/domain-interpret',
      {
        method: 'POST',
        body: JSON.stringify(params),
      }
    ),

  getFileLogic: (repoPath: string, filePath: string) =>
    request<{ fileLogic: FileLogicGraph }>('/api/repo/file-logic', {
      method: 'POST',
      body: JSON.stringify({ repoPath, filePath }),
    }),

  translateFileLogic: (repoPath: string, filePath: string, functionId?: string) =>
    request<{ fileLogic: FileLogicGraph }>('/api/repo/file-logic-ai', {
      method: 'POST',
      body: JSON.stringify({ repoPath, filePath, functionId }),
    }),

  getFullFile: (repoPath: string, filePath: string) =>
    request<{ content: string; absPath: string }>('/api/repo/file-full', {
      method: 'POST',
      body: JSON.stringify({ repoPath, filePath }),
    }),

  saveFile: (repoPath: string, filePath: string, content: string) =>
    request<{ ok: boolean; absPath: string }>('/api/repo/save-file', {
      method: 'POST',
      body: JSON.stringify({ repoPath, filePath, content }),
    }),

  openInEditor: (repoPath: string, filePath: string, line = 1) =>
    request<{ ok: boolean; editor: string; absPath: string; line: number }>(
      '/api/repo/open-editor',
      {
        method: 'POST',
        body: JSON.stringify({ repoPath, filePath, line }),
      }
    ),

  showInFolder: (repoPath: string, filePath: string) =>
    request<{ ok: boolean; absPath: string }>('/api/repo/show-in-folder', {
      method: 'POST',
      body: JSON.stringify({ repoPath, filePath }),
    }),

  savePositions: (repoPath: string, positions: Record<string, { x: number; y: number }>) =>
    request<{ ok: boolean }>('/api/repo/positions', {
      method: 'POST',
      body: JSON.stringify({ repoPath, positions }),
    }),

  getFileSnippet: (repoPath: string, filePath: string, startLine = 1, endLine = 120) =>
    request<{ content: string; totalLines: number; startLine: number; endLine: number }>(
      '/api/repo/file-snippet',
      {
        method: 'POST',
        body: JSON.stringify({ repoPath, filePath, startLine, endLine }),
      }
    ),

  getFileDiff: (params: {
    repoPath: string;
    filePath: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
  }) =>
    request<{ diff: string }>('/api/repo/file-diff', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  saveSnapshot: (params: {
    repoPath: string;
    label?: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
    aiDeltaSummary?: string;
  }) =>
    request<{ snapshot: RoundSnapshot; rounds: RoundSnapshot[]; diffHistory: DiffHistoryEntry[] }>(
      '/api/repo/snapshot',
      {
        method: 'POST',
        body: JSON.stringify(params),
      }
    ),

  verifyAudit: (params: {
    repoPath: string;
    aiReport: string;
    userRequirement?: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
  }) =>
    request<{ report: AuditReport; audits: AuditReport[] }>('/api/audit/verify', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  verifyAuditStream: (
    params: {
      repoPath: string;
      aiReport: string;
      userRequirement?: string;
      diffMode: DiffMode;
      baseRef?: string;
      targetRef?: string;
    },
    onStep?: (step: AgentToolTrace) => void
  ) => streamPostSse<{ report: AuditReport; audits: AuditReport[] }>('/api/audit/verify-stream', params, onStep),

  getShishanFixPrompt: (params: {
    repoPath: string;
    fileId?: string;
    diffMode: DiffMode;
    baseRef?: string;
    targetRef?: string;
  }) =>
    request<{ prompt: string }>('/api/audit/shishan-fix', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  askAgent: (params: AgentAskRequest) =>
    request<AgentAskResponse>('/api/agent/ask', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  askAgentStream: (params: AgentAskRequest, onStep?: (step: AgentToolTrace) => void) =>
    streamPostSse<AgentAskResponse>('/api/agent/ask-stream', params, onStep),
};
