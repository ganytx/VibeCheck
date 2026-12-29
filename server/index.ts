import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import cors from 'cors';
import express from 'express';
import type {
  AgentAskRequest,
  DiffFileChangeItem,
  DiffHistoryEntry,
  DiffMode,
  LLMConfig,
  RoundSnapshot,
} from '../shared/types.js';
import {
  analyzeFileDetailWithAgent,
  askStarMapAgent,
  buildOrPatchAgentGraph,
  interpretDomainWithAgent,
  translateFunctionLogicWithAgent,
} from './services/agentGraphService.js';
import { extractFileLogicGraph } from './analyzers/cfgAnalyzer.js';

const execFileAsync = promisify(execFile);
import {
  buildShishanFixPrompt,
  enrichGraphWithAI,
  runAntiBsAudit,
  testLLMConnection,
} from './services/auditAgent.js';
import { getFileUnifiedDiff, getRecentCommits } from './services/gitService.js';
import { analyzeRepository, readFileSnippet } from './services/graphService.js';
import {
  DATA_ROOT,
  loadGlobalConfig,
  loadRepoStore,
  saveGlobalConfig,
  saveRepoStore,
} from './services/storageService.js';

const app = express();
const PORT = Number(process.env.PORT || 3456);
const recentGraphCache = new Map<
  string,
  {
    ts: number;
    graph: Awaited<ReturnType<typeof analyzeRepository>>['graph'];
    rawUnifiedDiff: string;
  }
>();

function initSse(res: express.Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
}

function sendSse(res: express.Response, payload: Record<string, unknown>) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

app.use(cors());
app.use(express.json({ limit: '5mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'VibeCheck API', version: '0.2.0' });
});

// === Global Config & LLM Settings ===
app.get('/api/config', async (_req, res) => {
  try {
    const cfg = await loadGlobalConfig();
    res.json({
      llm: {
        ...cfg.llm,
        hasApiKey: Boolean(cfg.llm.apiKey.trim()),
        apiKey: cfg.llm.apiKey ? `${cfg.llm.apiKey.slice(0, 4)}****${cfg.llm.apiKey.slice(-4)}` : '',
      },
      recentRepos: cfg.recentRepos,
      dataDir: DATA_ROOT,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/config', async (req, res) => {
  try {
    const body = req.body as Partial<LLMConfig>;
    const cfg = await loadGlobalConfig();
    const incomingKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined;
    const isMasked = !incomingKey || incomingKey.includes('****') || incomingKey.includes('••••');

    const clampInt = (val: unknown, fallback: number, min: number, max: number) => {
      const n = Number(val);
      return Number.isFinite(n) && n > 0 ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };

    const resolvedApiKey = incomingKey !== undefined && !isMasked ? incomingKey : cfg.llm.apiKey;
    cfg.llm = {
      enabled:
        typeof body.enabled === 'boolean'
          ? body.enabled
          : incomingKey !== undefined && !isMasked && incomingKey.length > 0
            ? true
            : cfg.llm.enabled,
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl.trim() : cfg.llm.baseUrl,
      model: typeof body.model === 'string' ? body.model.trim() : cfg.llm.model,
      apiKey: resolvedApiKey,
      timeoutSeconds: clampInt(body.timeoutSeconds, cfg.llm.timeoutSeconds ?? 120, 20, 600),
      batchSize: clampInt(body.batchSize, cfg.llm.batchSize ?? 6, 2, 20),
      maxCharsPerFile: clampInt(body.maxCharsPerFile, cfg.llm.maxCharsPerFile ?? 1600, 600, 4000),
    };

    await saveGlobalConfig(cfg);
    res.json({
      ok: true,
      llm: {
        ...cfg.llm,
        hasApiKey: Boolean(cfg.llm.apiKey.trim()),
        apiKey: cfg.llm.apiKey ? `${cfg.llm.apiKey.slice(0, 4)}****${cfg.llm.apiKey.slice(-4)}` : '',
      },
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/config/test', async (req, res) => {
  try {
    const body = req.body as Partial<LLMConfig>;
    const cfg = await loadGlobalConfig();
    const incomingKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const isMasked = !incomingKey || incomingKey.includes('****') || incomingKey.includes('••••');
    const effective: LLMConfig = {
      enabled: true,
      baseUrl: body.baseUrl?.trim() || cfg.llm.baseUrl,
      model: body.model?.trim() || cfg.llm.model,
      apiKey: !isMasked ? incomingKey : cfg.llm.apiKey,
    };
    const result = await testLLMConnection(effective);
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: (err as Error).message });
  }
});

// === Repository Analysis & Incremental Diff ===
app.post('/api/repo/analyze', async (req, res) => {
  try {
    const { repoPath, diffMode, baseRef, targetRef, forceRefresh } = req.body as {
      repoPath: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
      forceRefresh?: boolean;
    };
    if (!repoPath || !repoPath.trim()) {
      res.status(400).json({ error: '请提供有效的本地仓库路径' });
      return;
    }
    const { graph, rawDiff, store } = await analyzeRepository({
      repoPath: repoPath.trim(),
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
      forceRefresh: Boolean(forceRefresh),
    });

    recentGraphCache.set(
      `${graph.repoPath}::${diffMode || 'working'}::${baseRef || ''}::${targetRef || ''}`,
      {
        ts: Date.now(),
        graph,
        rawUnifiedDiff: rawDiff?.unifiedDiff || graph.diff?.rawDiffPreview || '',
      }
    );

    const commits = graph.isGitRepo ? await getRecentCommits(graph.repoPath, 20) : [];

    res.json({
      graph,
      commits,
      rounds: store.rounds,
      diffHistory: store.diffHistory || [],
      audits: store.audits,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// === Universal All-Language Agent Graph Build / Incremental Git-Diff Patch ===
app.post('/api/repo/agent-build', async (req, res) => {
  try {
    const { repoPath, diffMode, baseRef, targetRef, mode } = req.body as {
      repoPath: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
      mode?: 'auto' | 'full' | 'continue';
    };
    const { graph, rawDiff, store } = await analyzeRepository({
      repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });

    const buildResult = await buildOrPatchAgentGraph({
      repoPath: graph.repoPath,
      graph,
      store,
      rawDiff,
      mode: mode || 'auto',
    });

    // Re-assemble graph with newly persisted Agent knowledge + Tarjan cycle detection
    const refreshed = await analyzeRepository({
      repoPath: graph.repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });
    const commits = refreshed.graph.isGitRepo
      ? await getRecentCommits(refreshed.graph.repoPath, 20)
      : [];

    res.json({
      ...buildResult,
      graph: refreshed.graph,
      commits,
      rounds: refreshed.store.rounds,
      diffHistory: refreshed.store.diffHistory || [],
      audits: refreshed.store.audits,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// === Domain-Scoped AI Interpretation ===
app.post('/api/repo/domain-interpret', async (req, res) => {
  try {
    const { repoPath, domainId, diffMode, baseRef, targetRef } = req.body as {
      repoPath: string;
      domainId: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
    };
    if (!repoPath || !domainId) {
      res.status(400).json({ error: '缺少 repoPath 或 domainId' });
      return;
    }
    const { graph, store } = await analyzeRepository({
      repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });
    const result = await interpretDomainWithAgent({
      repoPath: graph.repoPath,
      domainId,
      graph,
      store,
    });
    const refreshed = await analyzeRepository({
      repoPath: graph.repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });
    recentGraphCache.set(
      `${refreshed.graph.repoPath}::${diffMode || 'working'}::${baseRef || ''}::${targetRef || ''}`,
      {
        ts: Date.now(),
        graph: refreshed.graph,
        rawUnifiedDiff: refreshed.rawDiff?.unifiedDiff || refreshed.graph.diff?.rawDiffPreview || '',
      }
    );
    res.json({
      ...result,
      graph: refreshed.graph,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// === File-Level Multi-Language Control-Flow Logic Graph ===
app.post('/api/repo/file-logic', async (req, res) => {
  try {
    const { repoPath, filePath } = req.body as { repoPath: string; filePath: string };
    if (!repoPath || !filePath) {
      res.status(400).json({ error: '缺少 repoPath 或 filePath' });
      return;
    }
    const fileLogic = await extractFileLogicGraph(repoPath, filePath);
    const store = await loadRepoStore(repoPath);
    const cached = store.agentGraph?.fileLogicLabels?.[filePath];
    if (cached && cached.contentHash === fileLogic.contentHash) {
      for (const fn of fileLogic.functions) {
        if (cached.fnSummaries?.[fn.id]) fn.summary = cached.fnSummaries[fn.id];
        let touched = false;
        for (const n of fn.nodes) {
          if (cached.nodeLabels[n.id]) {
            n.label = cached.nodeLabels[n.id];
            touched = true;
          }
        }
        if (touched) fn.source = 'agent';
      }
    }
    res.json({ fileLogic });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/repo/file-logic-ai', async (req, res) => {
  try {
    const { repoPath, filePath, functionId } = req.body as {
      repoPath: string;
      filePath: string;
      functionId?: string;
    };
    if (!repoPath || !filePath) {
      res.status(400).json({ error: '缺少 repoPath 或 filePath' });
      return;
    }
    const rawLogic = await extractFileLogicGraph(repoPath, filePath);
    const store = await loadRepoStore(repoPath);
    const fileLogic = await translateFunctionLogicWithAgent({
      repoPath,
      filePath,
      functionId,
      fileLogic: rawLogic,
      store,
    });
    res.json({ fileLogic });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// === Safe Local File Open / Quick Edit / Reveal in Explorer ===
function resolveSafeRepoFile(repoPath: string, filePath: string): string {
  const resolvedRoot = path.resolve(repoPath);
  const absTarget = path.resolve(resolvedRoot, filePath);
  if (!absTarget.startsWith(resolvedRoot + path.sep) && absTarget !== resolvedRoot) {
    throw new Error('不允许访问目标仓库之外的文件');
  }
  return absTarget;
}

app.post('/api/repo/file-full', async (req, res) => {
  try {
    const { repoPath, filePath } = req.body as { repoPath: string; filePath: string };
    const absTarget = resolveSafeRepoFile(repoPath, filePath);
    const content = await fsp.readFile(absTarget, 'utf8');
    res.json({ content, absPath: absTarget });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/repo/save-file', async (req, res) => {
  try {
    const { repoPath, filePath, content } = req.body as {
      repoPath: string;
      filePath: string;
      content: string;
    };
    if (typeof content !== 'string') {
      res.status(400).json({ error: '缺少文件内容' });
      return;
    }
    const absTarget = resolveSafeRepoFile(repoPath, filePath);
    await fsp.writeFile(absTarget, content, 'utf8');
    // Invalidate in-memory graph cache for this repo
    const resolvedRoot = path.resolve(repoPath);
    for (const k of recentGraphCache.keys()) {
      if (k.startsWith(resolvedRoot)) recentGraphCache.delete(k);
    }
    res.json({ ok: true, absPath: absTarget });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

async function findWindowsEditorExe(cmdName: string, exeFileName: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('where.exe', [cmdName], {
      windowsHide: true,
      timeout: 3000,
    });
    const first = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (!first) return null;
    if (first.toLowerCase().endsWith('.exe')) return first;
    // VS Code / Cursor `bin/code.cmd` -> parent folder `Code.exe` / `Cursor.exe`
    const siblingExe = path.resolve(path.dirname(first), '..', exeFileName);
    if (fs.existsSync(siblingExe)) return siblingExe;
    return null;
  } catch {
    return null;
  }
}

app.post('/api/repo/open-editor', async (req, res) => {
  try {
    const { repoPath, filePath, line = 1 } = req.body as {
      repoPath: string;
      filePath: string;
      line?: number;
    };
    const absTarget = resolveSafeRepoFile(repoPath, filePath);
    const lineNum = Math.max(1, Math.round(Number(line) || 1));

    if (process.platform === 'win32') {
      // CRITICAL: strip ELECTRON_RUN_AS_NODE so Electron-based editors (VS Code / Cursor / Windsurf)
      // open as real GUI windows instead of silently exiting as headless Node!
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      delete cleanEnv.ELECTRON_RUN_AS_NODE;
      delete cleanEnv.NODE_OPTIONS;
      delete cleanEnv.NODE_USE_ENV_PROXY;

      const winEditors: Array<{ cmd: string; exe: string; label: string }> = [
        { cmd: 'code', exe: 'Code.exe', label: 'VS Code' },
        { cmd: 'cursor', exe: 'Cursor.exe', label: 'Cursor' },
        { cmd: 'windsurf', exe: 'Windsurf.exe', label: 'Windsurf' },
      ];
      for (const ed of winEditors) {
        const exePath = await findWindowsEditorExe(ed.cmd, ed.exe);
        if (exePath) {
          const child = spawn(exePath, ['--goto', `${absTarget}:${lineNum}`], {
            env: cleanEnv,
            detached: true,
            stdio: 'ignore',
          });
          child.unref();
          res.json({ ok: true, editor: ed.label, absPath: absTarget, line: lineNum });
          return;
        }
      }

      // Fallback: Windows PowerShell Start-Process (opens default associated app cleanly)
      const psChild = spawn(
        'powershell.exe',
        ['-NoProfile', '-Command', `Start-Process -FilePath '${absTarget.replace(/'/g, "''")}'`],
        { env: cleanEnv, detached: true, windowsHide: true, stdio: 'ignore' }
      );
      psChild.unref();
      res.json({ ok: true, editor: '系统默认程序', absPath: absTarget, line: lineNum });
      return;
    }

    // macOS / Linux
    const unixEditors = [
      { cmd: 'code', label: 'VS Code' },
      { cmd: 'cursor', label: 'Cursor' },
    ];
    for (const ed of unixEditors) {
      try {
        await execFileAsync(ed.cmd, ['--goto', `${absTarget}:${lineNum}`], { timeout: 4000 });
        res.json({ ok: true, editor: ed.label, absPath: absTarget, line: lineNum });
        return;
      } catch {
        // try next
      }
    }

    spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [absTarget], {
      detached: true,
      stdio: 'ignore',
    }).unref();
    res.json({ ok: true, editor: '系统默认编辑器', absPath: absTarget, line: lineNum });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/repo/show-in-folder', async (req, res) => {
  try {
    const { repoPath, filePath } = req.body as { repoPath: string; filePath: string };
    const absTarget = resolveSafeRepoFile(repoPath, filePath);
    if (process.platform === 'win32') {
      spawn('explorer.exe', [`/select,${absTarget}`], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', ['-R', absTarget], { detached: true, stdio: 'ignore' }).unref();
    }
    res.json({ ok: true, absPath: absTarget });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// === On-Demand Level 2 File Deep-Dive Agent (Classes + Functions + Key Variables + Data Flow) ===
app.post('/api/repo/file-detail', async (req, res) => {
  try {
    const { repoPath, filePath, diffMode, baseRef, targetRef, forceRefresh } = req.body as {
      repoPath: string;
      filePath: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
      forceRefresh?: boolean;
    };
    if (!repoPath || !filePath) {
      res.status(400).json({ error: '缺少 repoPath 或 filePath' });
      return;
    }
    const { graph, store } = await analyzeRepository({
      repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });
    const detail = await analyzeFileDetailWithAgent({
      repoPath: graph.repoPath,
      filePath,
      graph,
      store,
      forceRefresh: Boolean(forceRefresh),
    });
    res.json(detail);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/repo/positions', async (req, res) => {
  try {
    const { repoPath, positions } = req.body as {
      repoPath: string;
      positions: Record<string, { x: number; y: number }>;
    };
    if (!repoPath || !positions) {
      res.status(400).json({ error: '缺少参数' });
      return;
    }
    const store = await loadRepoStore(repoPath);
    store.savedPositions = { ...store.savedPositions, ...positions };
    await saveRepoStore(store);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/repo/file-diff', async (req, res) => {
  try {
    const { repoPath, filePath, diffMode, baseRef, targetRef } = req.body as {
      repoPath: string;
      filePath: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
    };
    const absTarget = resolveSafeRepoFile(repoPath, filePath);
    let diff = await getFileUnifiedDiff(
      path.resolve(repoPath),
      filePath,
      diffMode || 'working',
      baseRef,
      targetRef
    );
    if (!diff.trim()) {
      const content = await fsp.readFile(absTarget, 'utf8').catch(() => '');
      if (content) {
        const lines = content.split(/\r?\n/).slice(0, 300);
        diff = `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;
      }
    }
    res.json({ diff: diff || '（当前模式下该文件无行级代码变动）' });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/repo/file-snippet', async (req, res) => {
  try {
    const { repoPath, filePath, startLine, endLine } = req.body as {
      repoPath: string;
      filePath: string;
      startLine?: number;
      endLine?: number;
    };
    const snippet = await readFileSnippet(repoPath, filePath, startLine, endLine);
    res.json(snippet);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Keep legacy enrich route as alias
app.post('/api/repo/enrich', async (req, res) => {
  try {
    const { repoPath, diffMode, baseRef, targetRef } = req.body as {
      repoPath: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
    };
    const { graph, rawDiff, store } = await analyzeRepository({
      repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });
    const result = await enrichGraphWithAI(graph, store, rawDiff);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// === Pillar 2: Save Round Checkpoint ===
app.post('/api/repo/snapshot', async (req, res) => {
  try {
    const { repoPath, label, diffMode, baseRef, targetRef, aiDeltaSummary } = req.body as {
      repoPath: string;
      label?: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
      aiDeltaSummary?: string;
    };
    const { graph, store } = await analyzeRepository({
      repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });

    const roundNumber = store.rounds.length + 1;
    const latestAudit = store.audits[0];
    const fileScores: RoundSnapshot['fileScores'] = {};
    for (const f of graph.files) {
      if (f.diffStatus === 'deleted') continue;
      fileScores[f.id] = {
        shishanScore: f.metrics.shishanScore,
        avgComplexity: f.metrics.avgComplexity,
        fanOut: f.metrics.fanOut,
        loc: f.metrics.loc,
      };
    }

    const snapshot: RoundSnapshot = {
      id: crypto.randomUUID(),
      label: label?.trim() || `Round ${roundNumber}`,
      createdAt: new Date().toISOString(),
      branch: graph.diff?.branch || 'main',
      commitHash: graph.diff?.headCommit || 'working',
      diffMode: diffMode || 'working',
      addedCount: graph.diff?.addedFiles.length || 0,
      modifiedCount: graph.diff?.modifiedFiles.length || 0,
      deletedCount: graph.diff?.deletedFiles.length || 0,
      health: graph.health,
      healthDelta: graph.healthDelta,
      aiDeltaSummary,
      auditVerdict: latestAudit?.verdict,
      auditTrustScore: latestAudit?.trustScore,
      fileScores,
    };

    store.rounds = [...store.rounds, snapshot].slice(-30);

    const changedItems: DiffFileChangeItem[] = graph.files
      .filter((f) => f.diffStatus !== 'unchanged')
      .map((f) => {
        const deg = graph.healthDelta?.degradedFiles.find((d) => d.filePath === f.id);
        const imp = graph.healthDelta?.improvedFiles.find((d) => d.filePath === f.id);
        return {
          filePath: f.id,
          status: f.diffStatus,
          linesAdded: f.linesAdded,
          linesDeleted: f.linesDeleted,
          changeSummary: f.changeSummary || f.aiSummary || f.summary,
          changedSymbols: f.symbols
            .filter((s) => s.diffStatus !== 'unchanged')
            .slice(0, 12)
            .map((s) => ({ name: s.qualifiedName, kind: s.kind, status: s.diffStatus })),
          shishanScore: f.metrics.shishanScore,
          shishanDelta: deg ? deg.delta : imp ? imp.delta : undefined,
        };
      });

    const historyEntry: DiffHistoryEntry = {
      id: snapshot.id,
      label: label?.trim() || `第 ${(store.diffHistory?.length || 0) + 1} 轮 · ${snapshot.commitHash}`,
      createdAt: snapshot.createdAt,
      branch: snapshot.branch,
      commitHash: snapshot.commitHash,
      diffMode: snapshot.diffMode,
      baseRef: graph.diff?.baseRef || 'HEAD',
      targetRef: graph.diff?.targetRef || 'WORKING',
      source: 'manual_snapshot',
      aiDeltaSummary: aiDeltaSummary || graph.aiDeltaSummary,
      totalLinesAdded: graph.diff?.totalLinesAdded || 0,
      totalLinesDeleted: graph.diff?.totalLinesDeleted || 0,
      files: changedItems,
      addedEdges: graph.diff?.addedEdges || [],
      removedEdges: graph.diff?.removedEdges || [],
      health: graph.health,
      healthDelta: graph.healthDelta,
      auditVerdict: latestAudit?.verdict,
      auditTrustScore: latestAudit?.trustScore,
    };

    store.diffHistory = [historyEntry, ...(store.diffHistory || [])].slice(0, 40);
    await saveRepoStore(store);
    res.json({ snapshot, rounds: store.rounds, diffHistory: store.diffHistory });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// === Floating Context-Aware Star Map Q&A Agent (with Read-Only Tool Calling) ===
async function resolveAskGraphContext(body: AgentAskRequest) {
  const mode = body.diffMode || 'working';
  const resolvedPath = path.resolve(body.repoPath);
  const cacheKey = `${resolvedPath}::${mode}::${body.baseRef || ''}::${body.targetRef || ''}`;
  const cached = recentGraphCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 60_000) {
    return { graph: cached.graph, rawUnifiedDiff: cached.rawUnifiedDiff, mode };
  }
  const analyzed = await analyzeRepository({
    repoPath: resolvedPath,
    diffMode: mode,
    baseRef: body.baseRef,
    targetRef: body.targetRef,
  });
  const rawUnifiedDiff = analyzed.rawDiff?.unifiedDiff || analyzed.graph.diff?.rawDiffPreview || '';
  recentGraphCache.set(cacheKey, { ts: Date.now(), graph: analyzed.graph, rawUnifiedDiff });
  return { graph: analyzed.graph, rawUnifiedDiff, mode };
}

app.post('/api/agent/ask', async (req, res) => {
  try {
    const body = req.body as AgentAskRequest;
    if (!body.repoPath || !body.question?.trim()) {
      res.status(400).json({ error: '请提供 repoPath 与提问内容' });
      return;
    }
    const { graph, rawUnifiedDiff, mode } = await resolveAskGraphContext(body);
    const result = await askStarMapAgent({
      repoPath: graph.repoPath,
      question: body.question.trim(),
      graph,
      context: body.context,
      history: body.history,
      diffMode: mode,
      baseRef: body.baseRef,
      targetRef: body.targetRef,
      rawUnifiedDiff,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/agent/ask-stream', async (req, res) => {
  const body = req.body as AgentAskRequest;
  if (!body.repoPath || !body.question?.trim()) {
    res.status(400).json({ error: '请提供 repoPath 与提问内容' });
    return;
  }
  initSse(res);
  try {
    const { graph, rawUnifiedDiff, mode } = await resolveAskGraphContext(body);
    const result = await askStarMapAgent({
      repoPath: graph.repoPath,
      question: body.question.trim(),
      graph,
      context: body.context,
      history: body.history,
      diffMode: mode,
      baseRef: body.baseRef,
      targetRef: body.targetRef,
      rawUnifiedDiff,
      onStep: (step) => sendSse(res, { type: 'step', step }),
    });
    sendSse(res, { type: 'result', data: result });
  } catch (err) {
    sendSse(res, { type: 'error', error: (err as Error).message });
  } finally {
    res.end();
  }
});

// === Pillar 3: Anti-BS Verification & Shishan Correction Prompt (with Read-Only Tool Calling) ===
app.post('/api/audit/verify', async (req, res) => {
  try {
    const { repoPath, aiReport, userRequirement, diffMode, baseRef, targetRef } = req.body as {
      repoPath: string;
      aiReport?: string;
      userRequirement?: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
    };
    const cleanReport = (aiReport || '').trim();
    const cleanReq = (userRequirement || '').trim();
    if (!cleanReport && !cleanReq) {
      res.status(400).json({ error: '请至少粘贴「我的原始需求」或「写代码 AI 的汇报」其中一项' });
      return;
    }
    const mode = diffMode || 'working';
    const { graph, rawDiff, store } = await analyzeRepository({
      repoPath,
      diffMode: mode,
      baseRef,
      targetRef,
    });
    const report = await runAntiBsAudit(cleanReport, graph, store, rawDiff, cleanReq, {
      diffMode: mode,
      baseRef,
      targetRef,
    });
    res.json({ report, audits: store.audits });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/audit/verify-stream', async (req, res) => {
  const { repoPath, aiReport, userRequirement, diffMode, baseRef, targetRef } = req.body as {
    repoPath: string;
    aiReport?: string;
    userRequirement?: string;
    diffMode?: DiffMode;
    baseRef?: string;
    targetRef?: string;
  };
  const cleanReport = (aiReport || '').trim();
  const cleanReq = (userRequirement || '').trim();
  if (!cleanReport && !cleanReq) {
    res.status(400).json({ error: '请至少粘贴「我的原始需求」或「写代码 AI 的汇报」其中一项' });
    return;
  }
  initSse(res);
  try {
    const mode = diffMode || 'working';
    const { graph, rawDiff, store } = await analyzeRepository({
      repoPath,
      diffMode: mode,
      baseRef,
      targetRef,
    });
    const report = await runAntiBsAudit(
      cleanReport,
      graph,
      store,
      rawDiff,
      cleanReq,
      { diffMode: mode, baseRef, targetRef },
      (step) => sendSse(res, { type: 'step', step })
    );
    sendSse(res, { type: 'result', data: { report, audits: store.audits } });
  } catch (err) {
    sendSse(res, { type: 'error', error: (err as Error).message });
  } finally {
    res.end();
  }
});

app.post('/api/audit/shishan-fix', async (req, res) => {
  try {
    const { repoPath, fileId, diffMode, baseRef, targetRef } = req.body as {
      repoPath: string;
      fileId?: string;
      diffMode?: DiffMode;
      baseRef?: string;
      targetRef?: string;
    };
    const { graph } = await analyzeRepository({
      repoPath,
      diffMode: diffMode || 'working',
      baseRef,
      targetRef,
    });
    const prompt = buildShishanFixPrompt(graph, fileId);
    res.json({ prompt });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

app.post('/api/system/open-data-dir', async (_req, res) => {
  try {
    await fsp.mkdir(DATA_ROOT, { recursive: true });
    if (process.platform === 'win32') {
      spawn('explorer.exe', [DATA_ROOT], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [DATA_ROOT], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [DATA_ROOT], { detached: true, stdio: 'ignore' }).unref();
    }
    res.json({ ok: true, dataDir: DATA_ROOT });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Serve built frontend statically (used by Electron desktop window & production mode)
const distDir = process.env.VIBECHECK_DIST_DIR
  ? path.resolve(process.env.VIBECHECK_DIST_DIR)
  : path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`[VibeCheck API] running on http://127.0.0.1:${PORT}`);
});
server.requestTimeout = 660_000;
server.headersTimeout = 665_000;
