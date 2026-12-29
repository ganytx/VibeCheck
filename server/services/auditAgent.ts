import crypto from 'node:crypto';
import type {
  AuditReport,
  ClaimVerification,
  FileNode,
  LLMConfig,
  ProjectGraph,
  SecurityFinding,
} from '../../shared/types.js';
import type { RawGitDiffResult } from './gitService.js';
import { loadGlobalConfig, saveRepoStore, type RepoStore } from './storageService.js';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return trimmed || 'https://api.openai.com/v1';
}

export function getConfiguredTimeoutMs(config: LLMConfig, fallbackSeconds = 120): number {
  const sec = Number(config.timeoutSeconds);
  const clamped =
    Number.isFinite(sec) && sec > 0 ? Math.max(20, Math.min(600, Math.round(sec))) : fallbackSeconds;
  return clamped * 1000;
}

export async function callOpenAICompatible(
  config: LLMConfig,
  messages: ChatMessage[],
  expectJson = true,
  options?: { timeoutMs?: number; maxTokens?: number; allowThinking?: boolean }
): Promise<string> {
  const timeoutMs = options?.timeoutMs ?? getConfiguredTimeoutMs(config, 120);
  const url = `${normalizeBaseUrl(config.baseUrl)}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }

  const isDeepSeek =
    config.baseUrl.toLowerCase().includes('deepseek') ||
    config.model.toLowerCase().includes('deepseek');

  const body: Record<string, unknown> = {
    model: config.model.trim() || 'deepseek-flash',
    messages,
    temperature: 0.15,
  };
  if (expectJson) {
    body.response_format = { type: 'json_object' };
  }
  if (options?.maxTokens) {
    body.max_tokens = options.maxTokens;
  }
  // DeepSeek V4 / deepseek-flash enables high-effort thinking by default (can take 45s+ per call);
  // disable thinking for snappy interactive star-map Q&A, graph building & connectivity checks.
  if (isDeepSeek && !options?.allowThinking) {
    body.thinking = { type: 'disabled' };
  }

  const execute = async (payload: Record<string, unknown>) => {
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const rawBody = await resp.text();
    return { resp, rawBody };
  };

  try {
    let { resp, rawBody } = await execute(body);

    // Graceful fallback if a proxy/provider rejects thinking or response_format fields
    if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
      let retried = false;
      if (body.thinking) {
        delete body.thinking;
        retried = true;
      }
      if (expectJson && body.response_format) {
        delete body.response_format;
        retried = true;
      }
      if (retried) {
        ({ resp, rawBody } = await execute(body));
      }
    }

    if (!resp.ok) {
      throw new Error(`LLM API 返回错误 (${resp.status}, model=${config.model}): ${rawBody.slice(0, 300)}`);
    }

    const data = JSON.parse(rawBody) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('LLM API 返回内容为空');
    }
    return content;
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      throw new Error(
        `请求超时 (${Math.round(timeoutMs / 1000)}s)：等待 ${config.model} 响应超时，请检查网络或代理设置。`
      );
    }
    if (e.message.startsWith('LLM API ')) {
      throw e;
    }
    const detail = e.cause?.code || e.cause?.message || e.message;
    throw new Error(`网络请求失败 (${url}): ${detail}`);
  }
}

function extractJsonObject<T>(raw: string): T {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim()) as T;
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1)) as T;
    }
    throw new Error('无法从模型输出解析 JSON');
  }
}

export async function testLLMConnection(config: LLMConfig): Promise<{ ok: boolean; reply: string }> {
  const reply = await callOpenAICompatible(
    config,
    [
      { role: 'system', content: 'You are VibeCheck Audit Agent. Reply in 1 short sentence in Chinese.' },
      { role: 'user', content: '连通性测试：请回复已就绪。' },
    ],
    false,
    { timeoutMs: Math.min(30000, getConfiguredTimeoutMs(config, 30)), maxTokens: 64 }
  );
  return { ok: true, reply: reply.trim().slice(0, 120) };
}

/**
 * Incrementally enrich only changed or unsummarized files using the Read-Only Agent,
 * plus produce a concise plain-language delta interpretation for the current round.
 */
export async function enrichGraphWithAI(
  graph: ProjectGraph,
  store: RepoStore,
  rawDiff?: RawGitDiffResult
): Promise<{ updatedFiles: Record<string, string>; aiDeltaSummary: string }> {
  const { llm } = await loadGlobalConfig();
  if (!llm.enabled || (!llm.apiKey.trim() && !llm.baseUrl.includes('localhost') && !llm.baseUrl.includes('127.0.0.1'))) {
    throw new Error('请先在右上角「审查模型设置」中启用并配置 OpenAI 兼容接口（或本地 Ollama 地址）。');
  }

  const filesToSummarize = graph.files.filter(
    (f) =>
      f.diffStatus !== 'deleted' &&
      (!f.aiSummary || f.diffStatus === 'added' || f.diffStatus === 'modified')
  );

  // Batch up to 24 files per request to keep token cost tiny
  const batch = filesToSummarize.slice(0, 24);
  const fileBriefs = batch.map((f) => ({
    path: f.id,
    diffStatus: f.diffStatus,
    loc: f.metrics.loc,
    imports: f.resolvedImports,
    symbols: f.symbols.slice(0, 12).map((s) => `${s.kind} ${s.qualifiedName}`),
    docstring: (f.docstring || '').slice(0, 140),
    shishanScore: f.metrics.shishanScore,
  }));

  const diffOverview = graph.diff
    ? {
        addedFiles: graph.diff.addedFiles,
        modifiedFiles: graph.diff.modifiedFiles,
        deletedFiles: graph.diff.deletedFiles,
        addedEdges: graph.diff.addedEdges,
        removedEdges: graph.diff.removedEdges,
        healthDelta: graph.healthDelta,
        diffSnippet: (rawDiff?.unifiedDiff || graph.diff.rawDiffPreview || '').slice(0, 6000),
      }
    : null;

  const prompt = `你是 VibeCheck 只读架构审查 Agent。请根据静态 AST 信息和本轮 Git Diff，完成两个任务：
1. 为下面每个文件写一句极简的中文架构职责描述（12~28字，让人一眼看懂它在项目中的角色）。
2. 用 2~4 句话总结「本轮开发对项目架构和依赖关系的真实影响」（如果没有 diff，则简述整体项目架构）。

严格返回 JSON 格式：
{
  "fileSummaries": { "相对路径": "一句话职责" },
  "deltaSummary": "本轮架构变更解读..."
}

待解读文件列表：
${JSON.stringify(fileBriefs, null, 2)}

本轮 Git Diff 与健康度变化：
${JSON.stringify(diffOverview, null, 2)}`;

  const rawText = await callOpenAICompatible(
    llm,
    [
      {
        role: 'system',
        content:
          '你是一个冷静、客观、严谨的只读代码架构审查员。严格基于事实输出 JSON，绝不编造不存在的逻辑。',
      },
      { role: 'user', content: prompt },
    ],
    true
  );

  const parsed = extractJsonObject<{
    fileSummaries?: Record<string, string>;
    deltaSummary?: string;
  }>(rawText);

  const updatedFiles: Record<string, string> = {};
  if (parsed.fileSummaries) {
    for (const [fpath, desc] of Object.entries(parsed.fileSummaries)) {
      if (typeof desc === 'string' && desc.trim()) {
        updatedFiles[fpath] = desc.trim();
        if (store.files[fpath]) {
          store.files[fpath].aiSummary = desc.trim();
        }
      }
    }
    await saveRepoStore(store);
  }

  return {
    updatedFiles,
    aiDeltaSummary: parsed.deltaSummary?.trim() || '已完成本轮架构星图语义更新。',
  };
}

/**
 * Split coding AI's free-form report into discrete verifiable claims.
 */
function parseClaimsFromReport(report: string): string[] {
  const lines = report
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4);

  const hasListItems = lines.some((l) => /^([-*•✅☑️✓✔🟢⚠️❌]+|\d+[.)、])\s*/.test(l));
  const claims: string[] = [];
  for (const line of lines) {
    // Skip pure markdown headings or introductory lead-in lines ending with colon when list items exist
    if (/^#{1,4}\s*[\u4e00-\u9fa5A-Za-z0-9\s]{1,18}$/.test(line) && !/[：:.]/.test(line)) {
      continue;
    }
    if (hasListItems && /[：:]$/.test(line) && !/^([-*•]|\d+[.)、])/.test(line)) {
      continue;
    }
    const cleaned = line
      .replace(/^[-*•✅☑️✓✔🟢⚠️❌]+\s*/, '')
      .replace(/^\d+[.)、]\s*/, '')
      .replace(/^\*\*([^*]+)\*\*/, '$1')
      .trim();
    if (cleaned.length >= 4) {
      claims.push(cleaned);
    }
  }
  return claims.slice(0, 15);
}

function buildCorrectionPrompt(params: {
  claims: ClaimVerification[];
  unreported: AuditReport['unreportedChanges'];
  findings: SecurityFinding[];
  hotspots: AuditReport['shishanImpact']['hotspots'];
}): string {
  const lines: string[] = [
    '【VibeCheck 审查纠偏指令】请严格对照真实代码逐条修复以下核验发现的问题，不要敷衍或使用占位实现：',
    '',
  ];

  const failedClaims = params.claims.filter((c) => c.status !== 'verified');
  if (failedClaims.length > 0) {
    lines.push('1. 汇报与实际改动不一致的项：');
    for (const c of failedClaims) {
      lines.push(
        `   - 原声称：「${c.claim}」 → 核验状态：${c.status}。问题：${c.issue || c.evidence}`
      );
    }
    lines.push('');
  }

  if (params.unreported.length > 0) {
    lines.push('2. 未在汇报中说明的改动（请确认是否误改，如无必要请回滚）：');
    for (const u of params.unreported.slice(0, 6)) {
      lines.push(`   - ${u.filePath} (${u.changeType}): ${u.detail}`);
    }
    lines.push('');
  }

  const seriousFindings = params.findings.filter(
    (f) => f.severity === 'high' || f.category === 'laziness'
  );
  if (seriousFindings.length > 0) {
    lines.push('3. 必须清理的安全隐患与偷懒代码：');
    for (const f of seriousFindings.slice(0, 8)) {
      lines.push(`   - ${f.filePath}:${f.line} [${f.rule}] ${f.message}`);
    }
    lines.push('');
  }

  if (params.hotspots.length > 0) {
    lines.push('4. 架构防史山纠偏（复杂度/耦合度异常升高）：');
    for (const h of params.hotspots.slice(0, 5)) {
      lines.push(
        `   - ${h.filePath}（史山指数 ${h.score}/100，较基准 ${h.delta >= 0 ? `+${h.delta}` : h.delta}）：${h.reasons.join('、')}`
      );
    }
    lines.push('   请拆分过长函数、降低嵌套层级并消除循环依赖。');
  }

  if (
    failedClaims.length === 0 &&
    params.unreported.length === 0 &&
    seriousFindings.length === 0 &&
    params.hotspots.length === 0
  ) {
    return '本轮改动通过 VibeCheck 基础核验，未发现明显糊弄或史山化恶化。可继续下一轮开发，并记得补充核心边界测试。';
  }

  return lines.join('\n').trim();
}

function buildExternalReviewPrompt(
  aiReport: string,
  graph: ProjectGraph,
  unifiedDiff: string,
  userRequirement = ''
): string {
  const changedSummary = graph.files
    .filter((f) => f.diffStatus !== 'unchanged')
    .map((f) => {
      const syms = f.symbols
        .filter((s) => s.diffStatus !== 'unchanged')
        .map((s) => `${s.diffStatus}:${s.qualifiedName}(CC=${s.metrics.cyclomatic})`)
        .join(', ');
      return `- [${f.diffStatus}] ${f.id} (+${f.linesAdded}/-${f.linesDeleted}, 史山=${f.metrics.shishanScore}) 变动符号: ${syms || '无符号级变更'}`;
    })
    .join('\n');

  const reqSection = userRequirement.trim()
    ? `\n=== 用户提出的原始需求 / Prompt ===\n${userRequirement.trim()}\n`
    : '';

  return `你是一个严格的只读代码审查员。请对照真实的 Git Diff 和静态分析结果，逐条核验${userRequirement.trim() ? '「用户原始需求」「写代码 AI 的汇报」与「真实代码变动」三方是否一致' : '「写代码 AI 的汇报」是否存在撒谎、偷懒、漏做、暗改或引入安全漏洞'}。
${reqSection}
=== 写代码 AI 的汇报 ===
${aiReport || '（未提供 AI 汇报）'}

=== 真实 AST 变动与史山指标 ===
${changedSummary || '（当前工作区无文件变动）'}
新增依赖边: ${(graph.diff?.addedEdges || []).join(', ') || '无'}
循环依赖环: ${graph.health.circularChains.map((c) => c.join(' -> ')).join(' ; ') || '无'}

=== 真实 Git Diff ===
${unifiedDiff.slice(0, 12000) || '（无 diff 内容）'}

请逐条输出核验结论（✅已落实 / ⚠️部分敷衍 / ❌未实现）、指出遗漏的用户需求与未汇报暗改、列出安全/偷懒代码，并给出一份可直接发给写代码 AI 的纠偏指令。`;
}

/**
 * Deterministic Offline Static Anti-BS Audit (runs cleanly without any API key).
 */
export function runStaticAntiBsAudit(
  aiReport: string,
  graph: ProjectGraph,
  unifiedDiff: string,
  userRequirement = ''
): AuditReport {
  const cleanReq = userRequirement.trim();
  const cleanReport = aiReport.trim();
  const reqClaims = cleanReq ? parseClaimsFromReport(cleanReq) : [];
  const reportClaims = cleanReport ? parseClaimsFromReport(cleanReport) : [];
  const rawClaims: string[] = [];
  if (cleanReq && cleanReport) {
    for (const c of reqClaims) rawClaims.push(`[用户需求] ${c}`);
    for (const c of reportClaims) rawClaims.push(`[AI汇报] ${c}`);
  } else if (cleanReq) {
    for (const c of reqClaims) rawClaims.push(`[用户需求] ${c}`);
  } else {
    for (const c of reportClaims) rawClaims.push(c);
  }
  const activeFiles = graph.files.filter((f) => f.diffStatus !== 'deleted');
  const changedFiles = graph.files.filter((f) => f.diffStatus !== 'unchanged');
  const addedFiles = changedFiles.filter((f) => f.diffStatus === 'added');
  // Detect initial/uncommitted repository state so we never falsely label existing repo files as "unreported sneaky edits"
  const isInitialRepoDiff =
    activeFiles.length >= 8 && addedFiles.length >= Math.floor(activeFiles.length * 0.7);
  const lowerDiff = unifiedDiff.toLowerCase();
  const lowerReport = `${cleanReq}\n${cleanReport}`.toLowerCase();

  // Gather changed symbols for matching
  const changedSymbols = changedFiles.flatMap((f) =>
    f.symbols
      .filter((s) => s.diffStatus !== 'unchanged' || f.diffStatus === 'added')
      .map((s) => ({ file: f, symbol: s }))
  );

  // Collect findings strictly in changed files (plus any high severity repo-wide)
  const changedFindings: SecurityFinding[] = changedFiles.flatMap((f) => f.findings);

  const claims: ClaimVerification[] = rawClaims.map((claim, idx) => {
    const claimLower = claim.toLowerCase();
    // Extract identifiers / filenames mentioned in claim
    const tokens = (claim.match(/[A-Za-z_][A-Za-z0-9_./-]{2,}/g) || []).map((t) => t.toLowerCase());

    const matchedFiles = new Set<string>();
    const evidenceParts: string[] = [];
    let matchScore = 0;

    for (const f of changedFiles) {
      const base = f.name.toLowerCase();
      const baseNoExt = base.replace(/\.[^.]+$/, '');
      if (
        claimLower.includes(f.id.toLowerCase()) ||
        claimLower.includes(base) ||
        (baseNoExt.length >= 3 && claimLower.includes(baseNoExt))
      ) {
        matchedFiles.add(f.id);
        matchScore += 3;
        evidenceParts.push(`命中变动文件 ${f.id} (+${f.linesAdded}/-${f.linesDeleted})`);
      }
    }

    for (const { file, symbol } of changedSymbols) {
      if (
        claimLower.includes(symbol.name.toLowerCase()) ||
        claimLower.includes(symbol.qualifiedName.toLowerCase())
      ) {
        matchedFiles.add(file.id);
        matchScore += 3;
        evidenceParts.push(`命中变动符号 ${file.id}::${symbol.qualifiedName}`);
      }
    }

    // Check keyword/identifier overlap with diff text
    const diffHits = tokens.filter(
      (t) => t.length >= 3 && !['the', 'and', 'for', 'with', 'from', 'import'].includes(t) && lowerDiff.includes(t)
    );
    if (diffHits.length > 0) {
      matchScore += Math.min(3, diffHits.length);
      evidenceParts.push(`Diff 中出现关键词: ${diffHits.slice(0, 4).join(', ')}`);
    }

    // Chinese domain keyword heuristics
    const cnKeywordMap: Array<[RegExp, RegExp, string]> = [
      [/测试|单测|pytest|unittest/, /test_|def test|assert\b/, '测试代码'],
      [/缓存|cache/, /cache|lru|redis|ttl/, '缓存逻辑'],
      [/鉴权|认证|token|jwt|登录|权限/, /auth|token|jwt|login|permission|verify/, '鉴权逻辑'],
      [/校验|验证|参数检查|合法性/, /validat|check|raise valueerror|schema/, '参数校验'],
      [/异常|错误处理|重试|容错/, /try:|except|retry|timeout|backoff/, '异常处理'],
      [/日志|log/, /logging|logger|\.info\(|\.warning\(|\.error\(/, '日志记录'],
      [/数据库|sql|查询|持久化/, /sql|select |insert |update |session|commit|db/, '数据库操作'],
      [/性能|优化|并发|异步/, /async |await |pool|thread|batch|index/, '并发/性能优化'],
    ];

    for (const [cnRe, codeRe, label] of cnKeywordMap) {
      if (cnRe.test(claim) && codeRe.test(lowerDiff)) {
        matchScore += 2;
        evidenceParts.push(`Diff 中检测到与「${label}」相关的实现变更`);
      }
    }

    // Check if matched files contain stubs or swallowed exceptions (AI laziness!)
    const matchedStubs = changedFindings.filter(
      (fd) =>
        (matchedFiles.size === 0 || matchedFiles.has(fd.filePath)) &&
        (fd.rule === 'stub-function' || fd.rule === 'swallowed-exception')
    );

    let status: ClaimVerification['status'] = 'unverified';
    let issue: string | undefined;

    if (changedFiles.length === 0) {
      status = 'unverified';
      issue = '当前选定的 Git Diff 范围内没有任何代码改动，声称内容无法被证实。';
    } else if (matchScore >= 3 && matchedStubs.length === 0) {
      status = 'verified';
    } else if (matchScore >= 2 && matchedStubs.length > 0) {
      status = 'partial';
      issue = `虽有相关文件改动，但检测到偷懒/占位实现：${matchedStubs[0].message}`;
    } else if (matchScore >= 1) {
      status = 'partial';
      issue = '仅检测到弱证据关联，建议配置审查 LLM 做语义级深度核验或检查对应函数。';
    } else {
      status = 'unverified';
      issue = '在当前 Git Diff 的改动文件、函数与代码行中未找到对应实现证据。';
    }

    return {
      id: `claim-${idx + 1}`,
      claim,
      status,
      confidence: matchScore >= 4 ? 'high' : matchScore >= 2 ? 'medium' : 'low',
      evidence: evidenceParts.join('；') || '未在真实 Git Diff 中匹配到直接代码证据',
      relatedFiles: Array.from(matchedFiles),
      issue,
    };
  });

  // Unreported changes: skip when entire repo is uncommitted initial baseline (otherwise every file looks like a sneaky edit!)
  const unreportedChanges: AuditReport['unreportedChanges'] = [];
  if (!isInitialRepoDiff) {
    for (const f of changedFiles) {
      const base = f.name.toLowerCase();
      const baseNoExt = base.replace(/\.[^.]+$/, '');
      const mentioned =
        lowerReport.includes(f.id.toLowerCase()) ||
        lowerReport.includes(base) ||
        (baseNoExt.length >= 3 && lowerReport.includes(baseNoExt)) ||
        f.symbols.some(
          (s) => s.diffStatus !== 'unchanged' && s.name.length >= 4 && lowerReport.includes(s.name.toLowerCase())
        );

      if (!mentioned) {
        const changedSyms = f.symbols
          .filter((s) => s.diffStatus !== 'unchanged')
          .map((s) => s.qualifiedName)
          .slice(0, 4);
        unreportedChanges.push({
          filePath: f.id,
          changeType: f.diffStatus,
          detail: `+${f.linesAdded}/-${f.linesDeleted} 行${changedSyms.length ? `，涉及 ${changedSyms.join('、')}` : ''}`,
        });
      }
    }
  }

  // Hotspots from healthDelta or danger files
  const hotspots: AuditReport['shishanImpact']['hotspots'] = [];
  if (graph.healthDelta?.degradedFiles.length) {
    for (const d of graph.healthDelta.degradedFiles) {
      hotspots.push({
        filePath: d.filePath,
        score: d.currentScore,
        delta: d.delta,
        reasons: d.reasons,
      });
    }
  } else {
    for (const f of changedFiles.filter((x) => x.metrics.shishanScore >= 45)) {
      hotspots.push({
        filePath: f.id,
        score: f.metrics.shishanScore,
        delta: 0,
        reasons: f.metrics.shishanReasons,
      });
    }
  }

  // Compute trust score
  let trustScore = 100;
  for (const c of claims) {
    if (c.status === 'unverified') trustScore -= 22;
    else if (c.status === 'misleading') trustScore -= 28;
    else if (c.status === 'partial') trustScore -= 10;
  }
  const highSec = changedFindings.filter((f) => f.severity === 'high').length;
  const stubs = changedFindings.filter((f) => f.rule === 'stub-function' || f.rule === 'swallowed-exception').length;
  trustScore -= highSec * 12;
  trustScore -= stubs * 10;
  trustScore -= Math.min(20, unreportedChanges.length * 6);
  if (graph.healthDelta && graph.healthDelta.newCircularChains > 0) {
    trustScore -= 15;
  }
  trustScore = Math.max(0, Math.min(100, Math.round(trustScore)));

  const verdict: AuditReport['verdict'] =
    trustScore >= 78 ? 'pass' : trustScore >= 48 ? 'suspicious' : 'bs_detected';

  const verifiedCnt = claims.filter((c) => c.status === 'verified').length;
  const unverifiedCnt = claims.filter((c) => c.status === 'unverified').length;

  const summary =
    `静态离线核验完成（未调用外部大模型）：共检查 ${claims.length} 条声称，${verifiedCnt} 条命中直接代码证据，${unverifiedCnt} 条未找到对应改动；` +
    `发现 ${unreportedChanges.length} 个未汇报的变动文件、${changedFindings.length} 处静态安全/偷懒告警。` +
    `（配置任意 OpenAI 兼容小模型可升级为语义级深度防糊弄审查）`;

  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    mode: 'static',
    trustScore,
    verdict,
    summary,
    claims,
    unreportedChanges,
    securityAndLaziness: changedFindings,
    shishanImpact: {
      overallDelta: graph.healthDelta?.overallShishanDelta || 0,
      hotspots,
    },
    correctionPrompt: buildCorrectionPrompt({
      claims,
      unreported: unreportedChanges,
      findings: changedFindings,
      hotspots,
    }),
    externalReviewPrompt: buildExternalReviewPrompt(aiReport, graph, unifiedDiff, userRequirement),
  };
}

/**
 * Full Anti-BS Audit: uses configured LLM if enabled, otherwise falls back cleanly to static heuristic audit.
 */
export async function runAntiBsAudit(
  aiReport: string,
  graph: ProjectGraph,
  store: RepoStore,
  rawDiff?: RawGitDiffResult,
  userRequirement = ''
): Promise<AuditReport> {
  const unifiedDiff = rawDiff?.unifiedDiff || graph.diff?.rawDiffPreview || '';
  const staticReport = runStaticAntiBsAudit(aiReport, graph, unifiedDiff, userRequirement);
  const { llm } = await loadGlobalConfig();

  const canUseLLM =
    llm.enabled &&
    (Boolean(llm.apiKey.trim()) ||
      llm.baseUrl.includes('localhost') ||
      llm.baseUrl.includes('127.0.0.1'));

  if (!canUseLLM) {
    store.audits = [staticReport, ...store.audits].slice(0, 15);
    await saveRepoStore(store);
    return staticReport;
  }

  const activeFilesAll = graph.files.filter((f) => f.diffStatus !== 'deleted');
  const addedAllCount = graph.files.filter((f) => f.diffStatus === 'added').length;
  const isInitialRepoDiff =
    activeFilesAll.length >= 8 && addedAllCount >= Math.floor(activeFilesAll.length * 0.7);

  // Build compact high-signal evidence bundle for the Read-Only Audit Agent
  const changedFilesBrief = graph.files
    .filter((f) => f.diffStatus !== 'unchanged')
    .map((f) => ({
      path: f.id,
      language: f.language,
      diffStatus: f.diffStatus,
      loc: f.metrics.loc,
      linesAdded: f.linesAdded,
      linesDeleted: f.linesDeleted,
      shishanScore: f.metrics.shishanScore,
      shishanReasons: f.metrics.shishanReasons,
      changedSymbols: f.symbols
        .filter((s) => s.diffStatus !== 'unchanged')
        .map((s) => ({
          name: s.qualifiedName,
          diffStatus: s.diffStatus,
          cyclomatic: s.metrics.cyclomatic,
          loc: s.metrics.loc,
        })),
      staticFindings: f.findings.map((fd) => ({
        line: fd.line,
        severity: fd.severity,
        category: fd.category,
        rule: fd.rule,
        message: fd.message,
      })),
    }));

  const hasBoth = Boolean(userRequirement.trim()) && Boolean(aiReport.trim());
  const hasReq = Boolean(userRequirement.trim());

  const systemPrompt = `你是 VibeCheck 的「只读客观代码审查 Agent」。你的职责不是写代码，而是像经验丰富、公正务实的资深架构师一样，进行${hasReq ? '「用户原始需求 ↔ 写代码 AI 的汇报 ↔ 真实 Git Diff」三方对账' : '「写代码 AI 的汇报 ↔ 真实 Git Diff + 静态 AST 分析」核验'}。

核心审查原则（务必公正，避免吹毛求疵的误报）：
1. **严格区分「真实性/糊弄问题」与「可继续优化的架构建议」**：
   - 真正该重罚（拉低 trustScore、判 suspicious/bs_detected）的是：${hasReq ? '**漏做用户明确提出的需求/挑肥拣瘦**、' : ''}空口撒谎（汇报说做了但代码里根本没有）、偷懒占位（pass / TODO / NotImplementedError / 硬编码假数据 / 吞异常）、真实安全漏洞（SQL注入/eval/明文密钥）、或偷偷改坏无关逻辑。
   - 即使写代码 AI 在汇报里绝口不提某个用户要求，只要用户在原始需求里提了而 Diff 里没落地，就必须明确揪出来放进 \`claims\` 并置顶写进 \`correctionPrompt\`！
   - **不要把无伤大雅的架构品味差异误判为「敷衍/撒谎」**：例如已实质性拆分了巨型文件（如 2000 行拆到 600 行）就应客观肯定进展；React TSX 根组件或画布组件自带一定行数和 props 回调属于正常前端形态，可作为温和建议提及，但不应因此把如实落地的改动打成「存在敷衍」。
2. **识别未提交基线的初始仓库**：
   - 如果输入里 \`repoBaselineStatus === "uncommitted_initial_repo"\`，说明该仓库尚未做首次 \`git commit\`，Git 会把整个项目的所有文件都标为 \`added\`。此时**严禁**把汇报未提及的仓库其他既有文件误判为「未汇报暗改」，也不要因此扣分！只需核验明确提到的需求/改动项。
3. **评分刻度校准**：
   - 85~100 (\`pass\`)：核心需求与汇报改动全部真实落地、无偷懒占位与高危隐患（即便还有可继续精简的架构建议，也应给 pass）。
   - 65~84 (\`pass\` 或 \`suspicious\`)：核心功能已落地，但存在局部夸大、个别小遗漏或新引入的明显复杂度风险。
   - 40~64 (\`suspicious\`)：存在明确的未落实需求/汇报项、占位/敷衍代码、或较严重的安全/暗改问题。
   - 0~39 (\`bs_detected\`)：核心需求/声称与真实代码严重不符、明显糊弄。

你必须严格输出 JSON 对象，语言要求**通俗易懂、说人话、客观分清主次**，格式如下：
{
  "trustScore": 0到100整数,
  "verdict": "pass" | "suspicious" | "bs_detected",
  "summary": "3-5句通俗客观的中文审计总评：先说哪些需求/声称已真实落地，再区分「必须修的硬伤（含漏做需求）」和「无伤大雅的可选优化」",
  "claims": [
    {
      "claim": "${hasBoth ? '以 [用户需求] 或 [AI汇报] 开头的单条核验项' : '原需求/汇报中的单条声称'}",
      "status": "verified" | "partial" | "unverified" | "misleading",
      "confidence": "high" | "medium" | "low",
      "evidence": "基于真实 diff 的具体文件/函数证据，用白话说明代码里实际写了什么",
      "relatedFiles": ["相对路径"],
      "issue": "如果未完全通过，具体说明少了什么或哪里有硬伤；无伤大雅的小建议请注明「无伤大雅」"
    }
  ],
  "unreportedChanges": [
    { "filePath": "相对路径", "changeType": "added|modified|deleted", "detail": "白话说明暗改了什么内容及可能影响（仅在非初始全仓未提交状态下列出真正可疑的暗改）" }
  ],
  "correctionPrompt": "一段可直接复制发给写代码 AI 的精准纠偏指令（优先列出漏做的用户需求；若全部落实且无硬伤，直接写无需纠偏或仅列出可选优化建议）"
}`;

  const userPrompt = `${
    hasReq ? `=== 用户提出的原始需求 / Prompt ===\n${userRequirement.trim()}\n\n` : ''
  }=== 写代码 AI 的汇报 ===
${aiReport.trim() || '（用户未粘贴 AI 汇报，请直接对照用户原始需求与真实 Git Diff 核验）'}

=== 仓库基线与真实 AST 变动检测结果 ===
${JSON.stringify(
  {
    repoBaselineStatus: isInitialRepoDiff ? 'uncommitted_initial_repo' : 'normal_incremental_diff',
    baselineNote: isInitialRepoDiff
      ? '注意：该仓库尚未提交基线 commit，导致几乎全部文件在 Git 中都显示为 added，请勿将无关既有文件判为未汇报暗改！'
      : '正常增量 Diff 对比。',
    changedFiles: changedFilesBrief,
    addedEdges: graph.diff?.addedEdges || [],
    removedEdges: graph.diff?.removedEdges || [],
    circularChains: graph.health.circularChains,
    healthDelta: graph.healthDelta || null,
  },
  null,
  2
)}

=== 真实 Git Diff (截断至 14000 字符) ===
${unifiedDiff.slice(0, 14000) || '（无 diff 内容）'}`;

  const rawText = await callOpenAICompatible(
    llm,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    true
  );

  const parsed = extractJsonObject<{
    trustScore?: number;
    verdict?: AuditReport['verdict'];
    summary?: string;
    claims?: Array<Omit<ClaimVerification, 'id'>>;
    unreportedChanges?: AuditReport['unreportedChanges'];
    correctionPrompt?: string;
  }>(rawText);

  const mergedClaims: ClaimVerification[] = (parsed.claims || []).map((c, idx) => ({
    id: `llm-claim-${idx + 1}`,
    claim: c.claim || `条目 ${idx + 1}`,
    status: c.status || 'partial',
    confidence: c.confidence || 'medium',
    evidence: c.evidence || '',
    relatedFiles: Array.isArray(c.relatedFiles) ? c.relatedFiles : [],
    issue: c.issue,
  }));

  const finalReport: AuditReport = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    mode: 'llm',
    modelUsed: llm.model,
    trustScore:
      typeof parsed.trustScore === 'number'
        ? Math.max(0, Math.min(100, Math.round(parsed.trustScore)))
        : staticReport.trustScore,
    verdict: parsed.verdict || staticReport.verdict,
    summary: parsed.summary || staticReport.summary,
    claims: mergedClaims.length > 0 ? mergedClaims : staticReport.claims,
    unreportedChanges: parsed.unreportedChanges || staticReport.unreportedChanges,
    securityAndLaziness: staticReport.securityAndLaziness,
    shishanImpact: staticReport.shishanImpact,
    correctionPrompt: parsed.correctionPrompt || staticReport.correctionPrompt,
    externalReviewPrompt: staticReport.externalReviewPrompt,
  };

  store.audits = [finalReport, ...store.audits].slice(0, 15);
  await saveRepoStore(store);
  return finalReport;
}

/**
 * Generate a targeted decoupling/refactoring correction prompt for a specific Shishan file or the whole repo.
 */
export function buildShishanFixPrompt(graph: ProjectGraph, targetFileId?: string): string {
  const targets: FileNode[] = targetFileId
    ? graph.files.filter((f) => f.id === targetFileId)
    : graph.files
        .filter((f) => f.diffStatus !== 'deleted' && f.metrics.shishanScore >= 40)
        .sort((a, b) => b.metrics.shishanScore - a.metrics.shishanScore)
        .slice(0, 5);

  if (targets.length === 0) {
    return '当前项目整体架构健康，暂无高危史山文件需要紧急重构。';
  }

  const lines: string[] = [
    '【VibeCheck 防史山架构纠偏指令】',
    '请对以下复杂度/耦合度超标的模块进行小步安全重构（保持对外接口兼容，不要顺手改坏无关功能）：',
    '',
  ];

  for (const f of targets) {
    lines.push(
      `### ${f.id}（史山指数 ${f.metrics.shishanScore}/100，${f.metrics.loc} 行，最大圈复杂度 ${f.metrics.maxComplexity}，扇出依赖 ${f.metrics.fanOut}，扇入被依赖 ${f.metrics.fanIn}）`
    );
    if (f.metrics.shishanReasons.length > 0) {
      lines.push(`- 告警原因：${f.metrics.shishanReasons.join('；')}`);
    }
    const worstSyms = [...f.symbols]
      .filter((s) => s.metrics.shishanScore >= 25)
      .sort((a, b) => b.metrics.shishanScore - a.metrics.shishanScore)
      .slice(0, 4);
    if (worstSyms.length > 0) {
      lines.push('- 重点拆分函数/类：');
      for (const s of worstSyms) {
        lines.push(
          `  * ${s.qualifiedName} (L${s.startLine}-L${s.endLine}, 圈复杂度 ${s.metrics.cyclomatic}, 嵌套 ${s.metrics.maxNesting}层): ${s.metrics.reasons.join('、') || '逻辑过重'}`
        );
      }
    }
    if (f.metrics.inCycle) {
      const cycle = graph.health.circularChains.find((c) => c.includes(f.id));
      if (cycle) {
        lines.push(
          `- 解耦循环依赖：打破 ${cycle.join(' -> ')} -> ${cycle[0]} 闭环（建议抽离共享类型/接口到独立模块或通过依赖注入反转依赖）。`
        );
      }
    }
    if (f.findings.length > 0) {
      lines.push('- 顺带清理的隐患：');
      for (const fd of f.findings.slice(0, 4)) {
        lines.push(`  * L${fd.line} [${fd.rule}] ${fd.message}`);
      }
    }
    lines.push('');
  }

  lines.push('重构完成后，请运行现有测试，并仅汇报你实际修改的文件与函数。');
  return lines.join('\n').trim();
}
