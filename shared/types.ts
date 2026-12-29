export type DiffStatus = 'added' | 'modified' | 'deleted' | 'unchanged';

export type SupportedLanguage =
  | 'python'
  | 'typescript'
  | 'javascript'
  | 'go'
  | 'rust'
  | 'java'
  | 'kotlin'
  | 'cpp'
  | 'c'
  | 'csharp'
  | 'ruby'
  | 'php'
  | 'swift'
  | 'sql'
  | 'shell'
  | 'config'
  | 'markup'
  | 'other';

export interface SecurityFinding {
  id: string;
  filePath: string;
  line: number;
  severity: 'high' | 'medium' | 'low';
  category: 'security' | 'laziness' | 'smell';
  rule: string;
  message: string;
  snippet?: string;
}

export interface SymbolMetrics {
  loc: number;
  cyclomatic: number;
  maxNesting: number;
  paramCount: number;
  shishanScore: number; // 0 - 100
  reasons: string[];
}

export type SymbolKind =
  | 'class'
  | 'function'
  | 'method'
  | 'async_function'
  | 'async_method'
  | 'variable';

export interface SymbolNode {
  id: string; // e.g. "services/auth.py::AuthService.verify" or "services/auth.py::var:SESSION_CACHE"
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  parentClass?: string;
  filePath: string;
  startLine: number;
  endLine: number;
  signature: string;
  docstring?: string;
  summary: string;
  aiSummary?: string;
  // Variable-specific semantic metadata populated by Agent deep-dive (or static extraction)
  dataType?: string;
  scope?: 'global' | 'module' | 'class' | 'local' | 'config';
  mutability?: 'constant' | 'mutable' | 'state';
  decorators: string[];
  bases?: string[];
  calls: string[];
  metrics: SymbolMetrics;
  diffStatus: DiffStatus;
  findings: SecurityFinding[];
}

export type InternalEdgeKind = 'contains' | 'calls' | 'reads' | 'writes' | 'external';

export interface InternalCallEdge {
  id: string;
  source: string; // SymbolNode.id
  target: string; // SymbolNode.id or external::module::name
  targetLabel: string;
  edgeKind?: InternalEdgeKind;
  isExternal: boolean;
  externalFile?: string;
  diffStatus: DiffStatus;
}

export interface FileMetrics {
  loc: number;
  codeLines: number;
  symbolCount: number;
  classCount: number;
  functionCount: number;
  variableCount?: number;
  avgComplexity: number;
  maxComplexity: number;
  maxNesting: number;
  fanIn: number;
  fanOut: number;
  instability: number; // Ce / (Ca + Ce)
  inCycle: boolean;
  shishanScore: number; // 0 - 100
  shishanLevel: 'healthy' | 'warning' | 'danger';
  shishanReasons: string[];
}

export interface SymbolGroup {
  id: string; // e.g. "group-auth-check"
  name: string; // e.g. "权限与令牌校验"
  summary: string; // plain-Chinese description of what this group does
  symbolIds: string[];
  source: 'agent' | 'static';
}

export interface SymbolGroupEdge {
  id: string;
  source: string; // SymbolGroup.id
  target: string; // SymbolGroup.id
  label: string;
  weight: number;
}

export interface FileNode {
  id: string; // normalized relative posix path e.g. "app/services/auth.py"
  name: string;
  directory: string;
  language: SupportedLanguage;
  role?: string; // Agent-assigned architectural role tag e.g. "业务服务", "数据仓库", "入口"
  summary: string;
  aiSummary?: string;
  aiStale?: boolean; // true if file contentHash changed since last Agent interpretation
  aiAnalyzedHash?: string;
  changeSummary?: string; // Agent plain-Chinese summary of what changed in this file in current diff
  docstring?: string;
  imports: string[]; // raw import targets
  resolvedImports: string[]; // resolved local file IDs
  symbols: SymbolNode[];
  internalEdges: InternalCallEdge[];
  symbolGroups?: SymbolGroup[];
  symbolGroupEdges?: SymbolGroupEdge[];
  detailSource?: 'agent' | 'static'; // whether Level 2 internal graph was deeply analyzed by Agent
  detailStale?: boolean; // true if file changed since Level 2 Agent deep-dive
  detailAnalyzedAt?: string;
  metrics: FileMetrics;
  findings: SecurityFinding[];
  diffStatus: DiffStatus;
  linesAdded: number;
  linesDeleted: number;
  contentHash: string;
}

export type DependencyEdgeKind = 'import' | 'api_call' | 'data_flow' | 'event' | 'config' | 'logic';

export interface DependencyEdge {
  id: string; // `${source}->${target}`
  source: string;
  target: string;
  label?: string;
  relation?: string; // Agent-described semantic relation e.g. "调用支付扣款", "共享 orders 表"
  kind?: DependencyEdgeKind;
  sourceEngine?: 'agent' | 'static';
  isCircular: boolean;
  diffStatus: DiffStatus;
}

export interface ModuleCluster {
  id: string; // directory path e.g. "app/services" or "(root)"
  name: string;
  fileIds: string[];
  avgShishan: number;
  maxShishan: number;
  totalLoc: number;
  modifiedCount: number;
}

export interface RepoHealthSummary {
  totalFiles: number;
  totalLoc: number;
  totalSymbols: number;
  avgComplexity: number;
  maxComplexity: number;
  avgCoupling: number;
  maxCoupling: number;
  circularChains: string[][];
  overallShishanScore: number; // 0 - 100
  dangerFiles: string[];
  warningFiles: string[];
  securityFindingsCount: number;
  lazinessFindingsCount: number;
}

export interface HealthDelta {
  avgComplexityDelta: number;
  maxComplexityDelta: number;
  avgCouplingDelta: number;
  overallShishanDelta: number;
  newCircularChains: number;
  degradedFiles: Array<{
    filePath: string;
    previousScore: number;
    currentScore: number;
    delta: number;
    reasons: string[];
  }>;
  improvedFiles: Array<{
    filePath: string;
    previousScore: number;
    currentScore: number;
    delta: number;
  }>;
}

export interface GitDiffSummary {
  mode: DiffMode;
  baseRef: string;
  targetRef: string;
  branch: string;
  headCommit: string;
  headMessage: string;
  isDirty: boolean;
  addedFiles: string[];
  modifiedFiles: string[];
  deletedFiles: string[];
  addedEdges: string[];
  removedEdges: string[];
  totalLinesAdded: number;
  totalLinesDeleted: number;
  rawDiffPreview: string;
}

export type DiffMode = 'working' | 'staged' | 'last_commit' | 'custom';

export interface LogicFlowStep {
  fileId: string;
  title: string;
  action: string; // 1-sentence plain Chinese explanation of what happens at this step
}

export interface LogicFlow {
  id: string;
  name: string;
  description: string;
  source: 'agent' | 'static';
  steps: LogicFlowStep[];
}

export interface ArchitectureLayer {
  id: string;
  name: string;
  description: string;
  fileIds: string[];
}

export interface FunctionalDomain {
  id: string; // e.g. "domain-frontend"
  name: string; // e.g. "前端星图与界面"
  summary: string; // 1-sentence responsibility
  category: 'ui' | 'api' | 'ai' | 'data' | 'engine' | 'infra' | 'shared' | 'feature';
  fileIds: string[];
  color?: string;
  avgShishan: number;
  maxShishan: number;
  totalLoc: number;
  modifiedCount: number;
  source: 'agent' | 'static';
}

export interface DomainEdge {
  id: string; // `${source}->${target}`
  source: string; // FunctionalDomain.id
  target: string; // FunctionalDomain.id
  label: string;
  weight: number; // number of underlying file edges
  isCircular: boolean;
}

export interface AgentAskRequest {
  repoPath: string;
  question: string;
  diffMode?: DiffMode;
  baseRef?: string;
  targetRef?: string;
  context?: {
    viewLevel: 'domains' | 'files' | 'drilldown';
    activeDomainId?: string | null;
    selectedFileId?: string | null;
    drillFileId?: string | null;
    activeFlowName?: string | null;
  };
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface AgentToolTrace {
  tool: string;
  target: string;
  summary: string;
}

export interface AgentAskResponse {
  answer: string;
  mode: 'llm' | 'static';
  modelUsed?: string;
  referencedFiles: Array<{
    fileId: string;
    reason: string;
  }>;
  referencedDomainIds: string[];
  toolTrace?: AgentToolTrace[];
}

export interface DiffFileChangeItem {
  filePath: string;
  status: DiffStatus;
  linesAdded: number;
  linesDeleted: number;
  changeSummary?: string; // plain-Chinese explanation of what changed in this file
  changedSymbols: Array<{
    name: string;
    kind: SymbolKind;
    status: DiffStatus;
  }>;
  shishanScore: number;
  shishanDelta?: number;
}

export interface DiffHistoryEntry {
  id: string;
  label: string;
  createdAt: string;
  branch: string;
  commitHash: string;
  diffMode: DiffMode;
  baseRef: string;
  targetRef: string;
  source: 'agent_diff' | 'manual_snapshot';
  aiDeltaSummary?: string;
  totalLinesAdded: number;
  totalLinesDeleted: number;
  files: DiffFileChangeItem[];
  addedEdges: string[];
  removedEdges: string[];
  health: RepoHealthSummary;
  healthDelta?: HealthDelta;
  auditVerdict?: AuditReport['verdict'];
  auditTrustScore?: number;
}

export interface ProjectGraph {
  repoPath: string;
  repoName: string;
  analyzedAt: string;
  isGitRepo: boolean;
  graphEngine: 'agent' | 'hybrid' | 'static';
  languages: string[];
  staleFileCount: number;
  unanalyzedFileCount: number;
  analyzedCodeFileCount: number;
  totalCodeFileCount: number;
  architectureSummary?: string;
  layers: ArchitectureLayer[];
  logicFlows: LogicFlow[];
  domains: FunctionalDomain[];
  domainEdges: DomainEdge[];
  files: FileNode[];
  edges: DependencyEdge[];
  clusters: ModuleCluster[];
  health: RepoHealthSummary;
  diff?: GitDiffSummary;
  healthDelta?: HealthDelta;
  aiDeltaSummary?: string;
  savedPositions?: Record<string, { x: number; y: number }>;
}

export interface RoundSnapshot {
  id: string;
  label: string;
  createdAt: string;
  branch: string;
  commitHash: string;
  diffMode: DiffMode;
  addedCount: number;
  modifiedCount: number;
  deletedCount: number;
  health: RepoHealthSummary;
  healthDelta?: HealthDelta;
  aiDeltaSummary?: string;
  auditVerdict?: AuditReport['verdict'];
  auditTrustScore?: number;
  fileScores: Record<string, { shishanScore: number; avgComplexity: number; fanOut: number; loc: number }>;
}

export interface ClaimVerification {
  id: string;
  claim: string;
  status: 'verified' | 'partial' | 'unverified' | 'misleading';
  confidence: 'high' | 'medium' | 'low';
  evidence: string;
  relatedFiles: string[];
  issue?: string;
}

export interface AuditReport {
  id: string;
  createdAt: string;
  mode: 'llm' | 'static';
  modelUsed?: string;
  trustScore: number; // 0 - 100
  verdict: 'pass' | 'suspicious' | 'bs_detected';
  summary: string;
  claims: ClaimVerification[];
  unreportedChanges: Array<{
    filePath: string;
    changeType: DiffStatus;
    detail: string;
  }>;
  securityAndLaziness: SecurityFinding[];
  shishanImpact: {
    overallDelta: number;
    hotspots: Array<{
      filePath: string;
      score: number;
      delta: number;
      reasons: string[];
    }>;
  };
  correctionPrompt: string;
  externalReviewPrompt?: string;
  toolTrace?: AgentToolTrace[];
}

export interface LLMConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  hasApiKey?: boolean;
  timeoutSeconds?: number;
  batchSize?: number;
  maxCharsPerFile?: number;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
}

export type CfgNodeKind =
  | 'entry'
  | 'step'
  | 'branch'
  | 'loop'
  | 'try'
  | 'catch'
  | 'call'
  | 'return'
  | 'throw'
  | 'merge';

export interface CfgNode {
  id: string;
  kind: CfgNodeKind;
  label: string;
  code?: string;
  line: number;
  endLine?: number;
  calleeName?: string;
}

export interface CfgEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  kind: 'normal' | 'true' | 'false' | 'loop_body' | 'loop_back' | 'loop_exit' | 'exception';
}

export interface FunctionLogicFlow {
  id: string;
  filePath: string;
  name: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
  summary: string;
  branchCount: number;
  loopCount: number;
  nodes: CfgNode[];
  edges: CfgEdge[];
  source: 'static' | 'agent';
}

export interface FileLogicGraph {
  filePath: string;
  fileName: string;
  language: SupportedLanguage;
  contentHash: string;
  functions: FunctionLogicFlow[];
  functionCalls: Array<{ source: string; target: string; label?: string }>;
}
