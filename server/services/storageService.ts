import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AuditReport,
  DependencyEdgeKind,
  DiffHistoryEntry,
  FunctionalDomain,
  InternalCallEdge,
  LLMConfig,
  LogicFlow,
  RoundSnapshot,
  SymbolGroup,
  SymbolGroupEdge,
  SymbolNode,
} from '../../shared/types.js';
import type { RawFileAnalysis } from '../analyzers/jsAnalyzer.js';

export const DATA_ROOT = process.env.VIBECHECK_DATA_DIR
  ? path.resolve(process.env.VIBECHECK_DATA_DIR)
  : path.resolve(process.cwd(), '.vibecheck-data');
const CONFIG_FILE = path.join(DATA_ROOT, 'config.json');

export interface CachedFileEntry {
  contentHash: string;
  analyzerVersion?: number;
  raw: RawFileAnalysis;
  aiSummary?: string;
  role?: string;
  symbolAiSummaries?: Record<string, string>;
}

export interface AgentEdgeCache {
  source: string;
  target: string;
  relation: string;
  kind: DependencyEdgeKind;
}

export interface AgentFileMetaCache {
  contentHash: string;
  summary: string;
  role?: string;
  changeSummary?: string;
  shishanScore?: number;
  shishanReasons?: string[];
}

export interface AgentFileDetailCache {
  contentHash: string;
  analyzedAt: string;
  modelUsed: string;
  summary?: string;
  role?: string;
  symbols: SymbolNode[];
  internalEdges: InternalCallEdge[];
  symbolGroups?: SymbolGroup[];
  symbolGroupEdges?: SymbolGroupEdge[];
}

export interface AgentDomainCache {
  id: string;
  name: string;
  summary: string;
  category?: FunctionalDomain['category'];
  fileIds: string[];
}

export interface AgentGraphCache {
  builtAt: string;
  modelUsed: string;
  architectureSummary?: string;
  aiDeltaSummary?: string;
  domains?: AgentDomainCache[];
  logicFlows?: LogicFlow[];
  files: Record<string, AgentFileMetaCache>;
  edges: AgentEdgeCache[];
  fileDetails: Record<string, AgentFileDetailCache>;
  fileLogicLabels?: Record<
    string,
    {
      contentHash: string;
      nodeLabels: Record<string, string>;
      fnSummaries?: Record<string, string>;
    }
  >;
}

export interface RepoStore {
  repoPath: string;
  files: Record<string, CachedFileEntry>;
  agentGraph?: AgentGraphCache;
  savedPositions: Record<string, { x: number; y: number }>;
  rounds: RoundSnapshot[];
  diffHistory: DiffHistoryEntry[];
  audits: AuditReport[];
}

interface GlobalConfig {
  llm: LLMConfig;
  recentRepos: string[];
}

const DEFAULT_CONFIG: GlobalConfig = {
  llm: {
    enabled: false,
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    timeoutSeconds: 120,
    batchSize: 6,
    maxCharsPerFile: 1600,
  },
  recentRepos: [],
};

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export function hashRepoPath(repoPath: string): string {
  const normalized = path.resolve(repoPath).toLowerCase();
  return crypto.createHash('sha1').update(normalized).digest('hex').slice(0, 16);
}

export function hashContent(content: string): string {
  return crypto.createHash('sha1').update(content).digest('hex').slice(0, 16);
}

export async function loadGlobalConfig(): Promise<GlobalConfig> {
  try {
    const raw = await fs.readFile(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<GlobalConfig>;
    return {
      llm: { ...DEFAULT_CONFIG.llm, ...(parsed.llm || {}) },
      recentRepos: Array.isArray(parsed.recentRepos) ? parsed.recentRepos : [],
    };
  } catch {
    return { ...DEFAULT_CONFIG, llm: { ...DEFAULT_CONFIG.llm }, recentRepos: [] };
  }
}

export async function saveGlobalConfig(cfg: GlobalConfig): Promise<void> {
  await ensureDir(DATA_ROOT);
  await fs.writeFile(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

export async function addRecentRepo(repoPath: string): Promise<void> {
  const cfg = await loadGlobalConfig();
  const resolved = path.resolve(repoPath);
  const next = [resolved, ...cfg.recentRepos.filter((r) => r.toLowerCase() !== resolved.toLowerCase())].slice(0, 8);
  cfg.recentRepos = next;
  await saveGlobalConfig(cfg);
}

function repoStorePath(repoPath: string): string {
  return path.join(DATA_ROOT, 'repos', `${hashRepoPath(repoPath)}.json`);
}

export async function loadRepoStore(repoPath: string): Promise<RepoStore> {
  try {
    const raw = await fs.readFile(repoStorePath(repoPath), 'utf8');
    const parsed = JSON.parse(raw) as Partial<RepoStore>;
    return {
      repoPath: path.resolve(repoPath),
      files: parsed.files || {},
      agentGraph: parsed.agentGraph,
      savedPositions: parsed.savedPositions || {},
      rounds: Array.isArray(parsed.rounds) ? parsed.rounds : [],
      diffHistory: Array.isArray(parsed.diffHistory) ? parsed.diffHistory : [],
      audits: Array.isArray(parsed.audits) ? parsed.audits : [],
    };
  } catch {
    return {
      repoPath: path.resolve(repoPath),
      files: {},
      savedPositions: {},
      rounds: [],
      diffHistory: [],
      audits: [],
    };
  }
}

export async function saveRepoStore(store: RepoStore): Promise<void> {
  const filePath = repoStorePath(store.repoPath);
  await ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, JSON.stringify(store, null, 2), 'utf8');
}
