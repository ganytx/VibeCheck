import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentToolTrace,
  DiffMode,
  LLMConfig,
  ProjectGraph,
} from '../../shared/types.js';
import { callOpenAICompatible, getConfiguredTimeoutMs } from './llmCompat.js';
import { getFileUnifiedDiff } from './gitService.js';
import { parseResilientJson } from './jsonRepair.js';

export interface ToolChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAIToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const READ_ONLY_TOOLS: OpenAIToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        '按行读取当前仓库内指定文件的真实源码（只读）。用于核实真实实现机制、函数逻辑、边界处理或隐藏 Bug。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对于仓库根目录的文件路径，如 src/App.tsx' },
          startLine: { type: 'number', description: '起始行号（从 1 开始，默认 1）' },
          endLine: {
            type: 'number',
            description: '结束行号（默认 startLine + 180，单次最多返回 220 行）',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_code',
      description:
        '在当前仓库的有效源码文件中进行关键词检索（不区分大小写），用于查找函数调用点、变量定义、路由、报错文案或配置项。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要检索的关键词或标识符' },
          pathPrefix: { type: 'string', description: '可选：限定目录或文件前缀，如 server/services/' },
          maxResults: { type: 'number', description: '可选：最多返回命中条数（默认 20，最大 30）' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_file_diff',
      description:
        '获取真实 Git Diff。传入 path 时返回该文件的完整行级 diff；不传 path 时返回所有变动文件的汇总和 diff 预览。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '可选：相对文件路径。留空则返回全仓 Diff 概览。' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_neighbors',
      description:
        '查询某个文件的上下游依赖关系（它 import 了谁、谁依赖了它）、符号清单、史山评分及静态告警。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对文件路径' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: '按目录前缀或关键词列出仓库内文件清单及简要职责，帮助快速定位相关模块。',
      parameters: {
        type: 'object',
        properties: {
          pathPrefix: { type: 'string', description: '可选：目录前缀' },
          keyword: { type: 'string', description: '可选：匹配路径或摘要的关键词' },
        },
      },
    },
  },
];

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return trimmed || 'https://api.openai.com/v1';
}

function normalizeRelPath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Strict read-only sandbox resolver: guarantees target stays strictly inside repoPath.
 */
export function resolveSafeRepoPath(repoPath: string, relPath: string): string {
  const resolvedRoot = path.resolve(repoPath);
  const cleaned = normalizeRelPath(relPath);
  if (!cleaned) {
    throw new Error('缺少文件路径');
  }
  const absTarget = path.resolve(resolvedRoot, cleaned);
  const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  if (!absTarget.startsWith(rootWithSep) && absTarget !== resolvedRoot) {
    throw new Error(`安全拦截：不允许访问仓库外部路径 (${relPath})`);
  }
  return absTarget;
}

export interface ReadOnlyToolRunner {
  execute: (
    toolName: string,
    rawArgs: Record<string, unknown>
  ) => Promise<{ output: string; trace: AgentToolTrace }>;
}

export function createReadOnlyToolRunner(params: {
  repoPath: string;
  graph: ProjectGraph;
  diffMode: DiffMode;
  baseRef?: string;
  targetRef?: string;
  rawUnifiedDiff?: string;
}): ReadOnlyToolRunner {
  const { repoPath, graph, diffMode, baseRef, targetRef, rawUnifiedDiff = '' } = params;
  const activeFiles = graph.files.filter((f) => f.diffStatus !== 'deleted');
  const fileMap = new Map(graph.files.map((f) => [f.id, f]));

  const findGraphFile = (relInput: string) => {
    const clean = normalizeRelPath(relInput);
    const exact = fileMap.get(clean);
    if (exact) return exact;
    const lower = clean.toLowerCase();
    return graph.files.find((f) => f.id.toLowerCase() === lower) || null;
  };

  return {
    async execute(toolName: string, rawArgs: Record<string, unknown>) {
      if (toolName === 'read_file') {
        const rel = normalizeRelPath(String(rawArgs.path || ''));
        const abs = resolveSafeRepoPath(repoPath, rel);
        const stat = await fs.stat(abs);
        if (!stat.isFile()) {
          throw new Error(`目标不是文件: ${rel}`);
        }
        if (stat.size > 1024 * 1024) {
          throw new Error(`文件过大 (${Math.round(stat.size / 1024)}KB)，请缩小检索范围`);
        }
        const text = await fs.readFile(abs, 'utf8');
        const lines = text.split(/\r?\n/);
        const total = lines.length;
        const startLine = Math.max(1, Math.min(total, Math.floor(Number(rawArgs.startLine) || 1)));
        const reqEnd = Math.floor(Number(rawArgs.endLine) || startLine + 179);
        const endLine = Math.max(startLine, Math.min(total, startLine + 219, reqEnd));
        const body = lines
          .slice(startLine - 1, endLine)
          .map((line, i) => `L${startLine + i}: ${line}`)
          .join('\n');
        const clipped =
          body.length > 12000
            ? `${body.slice(0, 12000)}\n...（内容超过 12000 字符已截断，请指定更小行号区间）`
            : body;
        const lineCount = endLine - startLine + 1;
        return {
          output: `[${rel}] 共 ${total} 行，当前显示 L${startLine}-L${endLine}\n${clipped}`,
          trace: {
            tool: 'read_file',
            target: `${rel}:L${startLine}-${endLine}`,
            summary: `读取 ${lineCount} 行`,
          },
        };
      }

      if (toolName === 'search_code') {
        const query = String(rawArgs.query || '').trim();
        if (!query) throw new Error('search_code 缺少 query 参数');
        const prefix = normalizeRelPath(String(rawArgs.pathPrefix || '')).toLowerCase();
        const maxResults = Math.max(1, Math.min(30, Math.floor(Number(rawArgs.maxResults) || 20)));
        const qLower = query.toLowerCase();

        const matches: string[] = [];
        for (const f of activeFiles) {
          if (matches.length >= maxResults) break;
          if (prefix && !f.id.toLowerCase().startsWith(prefix)) continue;
          let abs: string;
          try {
            abs = resolveSafeRepoPath(repoPath, f.id);
          } catch {
            continue;
          }
          let content = '';
          try {
            const st = await fs.stat(abs);
            if (!st.isFile() || st.size > 512 * 1024) continue;
            content = await fs.readFile(abs, 'utf8');
          } catch {
            continue;
          }
          if (!content.toLowerCase().includes(qLower)) continue;
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(qLower)) {
              const snippet = lines[i].trim().slice(0, 180);
              matches.push(`${f.id}:${i + 1}: ${snippet}`);
              if (matches.length >= maxResults) break;
            }
          }
        }
        return {
          output:
            matches.length > 0
              ? `检索 "${query}" 命中 ${matches.length} 处：\n${matches.join('\n')}`
              : `检索 "${query}" 未命中任何结果。`,
          trace: {
            tool: 'search_code',
            target: prefix ? `"${query}" (${prefix})` : `"${query}"`,
            summary: `命中 ${matches.length} 处`,
          },
        };
      }

      if (toolName === 'get_file_diff') {
        const relRaw = String(rawArgs.path || '').trim();
        if (!relRaw) {
          const changed = graph.files.filter((f) => f.diffStatus !== 'unchanged');
          const summaryLines = changed.slice(0, 60).map((f) => {
            const syms = f.symbols
              .filter((s) => s.diffStatus !== 'unchanged')
              .slice(0, 6)
              .map((s) => `${s.qualifiedName}(${s.diffStatus})`)
              .join(', ');
            return `${f.id} | ${f.diffStatus} | +${f.linesAdded}/-${f.linesDeleted}${syms ? ` | 变动符号: ${syms}` : ''}`;
          });
          const preview = rawUnifiedDiff.slice(0, 5000);
          return {
            output: [
              `全仓 Diff 概览（共 ${changed.length} 个变动文件，mode=${diffMode}）：`,
              summaryLines.join('\n') || '（当前无文件改动）',
              preview ? `\n=== Unified Diff 预览（前 5000 / 共 ${rawUnifiedDiff.length} 字符）===\n${preview}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
            trace: {
              tool: 'get_file_diff',
              target: '全仓 Diff 概览',
              summary: `${changed.length} 个变动文件`,
            },
          };
        }

        const rel = normalizeRelPath(relRaw);
        const abs = resolveSafeRepoPath(repoPath, rel);
        let diff = await getFileUnifiedDiff(path.resolve(repoPath), rel, diffMode, baseRef, targetRef);
        let fallbackNote = '';
        if (!diff.trim()) {
          const gf = findGraphFile(rel);
          if (gf?.diffStatus === 'added' || !diff) {
            try {
              const st = await fs.stat(abs);
              if (st.isFile() && st.size <= 512 * 1024) {
                const content = await fs.readFile(abs, 'utf8');
                const lines = content.split(/\r?\n/).slice(0, 250);
                diff = `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;
                fallbackNote = '（未追踪新增文件或无行级 diff，已按新增内容返回前 250 行）';
              }
            } catch {
              // ignore deleted/missing
            }
          }
        }
        if (!diff.trim()) {
          return {
            output: `${rel} 在当前 diffMode=${diffMode} 下无行级变动。`,
            trace: { tool: 'get_file_diff', target: rel, summary: '无行级变动' },
          };
        }
        const clipped =
          diff.length > 12000
            ? `${diff.slice(0, 12000)}\n...（共 ${diff.length} 字符，已截断至 12000）`
            : diff;
        const added = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
        const removed = diff.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
        return {
          output: `${fallbackNote ? fallbackNote + '\n' : ''}${clipped}`,
          trace: {
            tool: 'get_file_diff',
            target: rel,
            summary: `+${added} / -${removed} 行`,
          },
        };
      }

      if (toolName === 'get_neighbors') {
        const rel = normalizeRelPath(String(rawArgs.path || ''));
        const gf = findGraphFile(rel);
        if (!gf) {
          throw new Error(`未在项目星图中找到文件: ${rel}`);
        }
        const imports = graph.edges
          .filter((e) => e.source === gf.id && e.diffStatus !== 'deleted')
          .map((e) => ({ target: e.target, relation: e.relation || '依赖', circular: e.isCircular }));
        const importedBy = graph.edges
          .filter((e) => e.target === gf.id && e.diffStatus !== 'deleted')
          .map((e) => ({ source: e.source, relation: e.relation || '依赖', circular: e.isCircular }));

        const payload = {
          path: gf.id,
          role: gf.role || gf.language,
          summary: gf.aiSummary || gf.summary,
          loc: gf.metrics.loc,
          diffStatus: gf.diffStatus,
          shishanScore: gf.metrics.shishanScore,
          shishanReasons: gf.metrics.shishanReasons,
          imports,
          importedBy,
          symbols: gf.symbols.slice(0, 40).map((s) => ({
            name: s.qualifiedName,
            kind: s.kind,
            startLine: s.startLine,
            endLine: s.endLine,
            diffStatus: s.diffStatus,
            cyclomatic: s.metrics.cyclomatic,
          })),
          findings: gf.findings.slice(0, 15).map((fd) => ({
            line: fd.line,
            severity: fd.severity,
            rule: fd.rule,
            message: fd.message,
          })),
        };
        return {
          output: JSON.stringify(payload, null, 2),
          trace: {
            tool: 'get_neighbors',
            target: gf.id,
            summary: `上游 ${importedBy.length} / 下游 ${imports.length}`,
          },
        };
      }

      if (toolName === 'list_files') {
        const prefix = normalizeRelPath(String(rawArgs.pathPrefix || '')).toLowerCase();
        const kw = String(rawArgs.keyword || '').trim().toLowerCase();
        const matched = activeFiles
          .filter((f) => {
            if (prefix && !f.id.toLowerCase().startsWith(prefix)) return false;
            if (kw) {
              const hay = `${f.id} ${f.role || ''} ${f.aiSummary || f.summary}`.toLowerCase();
              if (!hay.includes(kw)) return false;
            }
            return true;
          })
          .slice(0, 60);
        const lines = matched.map(
          (f) =>
            `${f.id} | ${f.role || f.language} | ${f.diffStatus} | ${f.metrics.loc}行 | ${f.aiSummary || f.summary}`
        );
        return {
          output: lines.length > 0 ? lines.join('\n') : '未匹配到符合条件的文件。',
          trace: {
            tool: 'list_files',
            target: kw || prefix || '全部文件',
            summary: `返回 ${matched.length} 个文件`,
          },
        };
      }

      throw new Error(`未知只读工具: ${toolName}`);
    },
  };
}

interface RawChatCompletionResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: OpenAIToolCall[];
    };
  }>;
}

async function postChatCompletion(
  config: LLMConfig,
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<{ resp: Response; rawBody: string }> {
  const url = `${normalizeBaseUrl(config.baseUrl)}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }
  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const rawBody = await resp.text();
  return { resp, rawBody };
}

export async function runReadOnlyToolAgent(params: {
  llm: LLMConfig;
  repoPath: string;
  graph: ProjectGraph;
  diffMode: DiffMode;
  baseRef?: string;
  targetRef?: string;
  rawUnifiedDiff?: string;
  systemPrompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  userPrompt: string;
  maxSteps?: number;
  expectJson?: boolean;
  onStep?: (trace: AgentToolTrace) => void;
}): Promise<{ content: string; toolTrace: AgentToolTrace[]; usedTools: boolean }> {
  const {
    llm,
    repoPath,
    graph,
    diffMode,
    baseRef,
    targetRef,
    rawUnifiedDiff,
    systemPrompt,
    history = [],
    userPrompt,
    maxSteps = 6,
    expectJson = true,
    onStep,
  } = params;

  const totalBudgetMs = Math.max(45_000, getConfiguredTimeoutMs(llm, 120));
  const deadline = Date.now() + totalBudgetMs;
  const remainingMs = () => Math.max(15_000, deadline - Date.now());

  const isDeepSeek =
    llm.baseUrl.toLowerCase().includes('deepseek') || llm.model.toLowerCase().includes('deepseek');

  const runner = createReadOnlyToolRunner({
    repoPath,
    graph,
    diffMode,
    baseRef,
    targetRef,
    rawUnifiedDiff,
  });

  const messages: ToolChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userPrompt },
  ];

  const toolTrace: AgentToolTrace[] = [];
  let usedTools = false;

  const buildBaseBody = (withTools: boolean, forceJson: boolean) => {
    const body: Record<string, unknown> = {
      model: llm.model.trim() || 'deepseek-flash',
      messages,
      temperature: 0.15,
    };
    if (withTools) {
      body.tools = READ_ONLY_TOOLS;
      body.tool_choice = 'auto';
    } else if (forceJson) {
      body.response_format = { type: 'json_object' };
    }
    if (isDeepSeek) {
      body.thinking = { type: 'disabled' };
    }
    return body;
  };

  for (let step = 0; step < maxSteps; step++) {
    if (Date.now() > deadline - 5_000 && step > 0) {
      break;
    }

    const body = buildBaseBody(true, false);
    let { resp, rawBody } = await postChatCompletion(llm, body, Math.min(60_000, remainingMs()));

    // Graceful retry without DeepSeek thinking field on 400/422
    if (!resp.ok && (resp.status === 400 || resp.status === 422) && body.thinking) {
      delete body.thinking;
      ({ resp, rawBody } = await postChatCompletion(llm, body, Math.min(60_000, remainingMs())));
    }

    // Automatic single-shot fallback if provider does not support OpenAI `tools`
    if (!resp.ok && (resp.status === 400 || resp.status === 422) && step === 0) {
      const fallbackContent = await callOpenAICompatible(
        llm,
        [
          { role: 'system', content: systemPrompt },
          ...history,
          { role: 'user', content: userPrompt },
        ],
        expectJson,
        { timeoutMs: remainingMs() }
      );
      return { content: fallbackContent, toolTrace: [], usedTools: false };
    }

    if (!resp.ok) {
      throw new Error(
        `LLM API 返回错误 (${resp.status}, model=${llm.model}): ${rawBody.slice(0, 300)}`
      );
    }

    const data = JSON.parse(rawBody) as RawChatCompletionResponse;
    const msg = data.choices?.[0]?.message;
    if (!msg) {
      throw new Error('LLM API 返回内容为空');
    }

    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (toolCalls.length === 0) {
      const finalContent = (msg.content || '').trim();
      if (!finalContent) {
        throw new Error('LLM API 返回内容为空');
      }
      return { content: finalContent, toolTrace, usedTools };
    }

    usedTools = true;
    messages.push({
      role: 'assistant',
      content: msg.content ?? '',
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls.slice(0, 6)) {
      const toolName = tc.function?.name || '';
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = tc.function?.arguments
          ? parseResilientJson<Record<string, unknown>>(tc.function.arguments)
          : {};
      } catch {
        parsedArgs = {};
      }

      let toolOutput: string;
      try {
        const res = await runner.execute(toolName, parsedArgs);
        toolOutput = res.output;
        toolTrace.push(res.trace);
        onStep?.(res.trace);
      } catch (err) {
        const errText = (err as Error).message;
        const trace: AgentToolTrace = {
          tool: toolName || 'unknown',
          target: String(parsedArgs.path || parsedArgs.query || ''),
          summary: `失败: ${errText.slice(0, 60)}`,
        };
        toolTrace.push(trace);
        onStep?.(trace);
        toolOutput = `工具执行出错: ${errText}`;
      }

      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: toolOutput,
      });
    }
  }

  // Final synthesis step without tools once step/time budget is reached
  messages.push({
    role: 'user',
    content: expectJson
      ? '你已完成代码与 Diff 查证。请立即基于以上真实工具返回结果输出最终严格 JSON 对象，不要再请求调用工具。'
      : '你已完成代码与 Diff 查证。请立即基于以上真实工具返回结果给出最终回答。',
  });

  const synthBody = buildBaseBody(false, expectJson);
  let { resp, rawBody } = await postChatCompletion(llm, synthBody, Math.min(75_000, remainingMs()));
  if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
    let retried = false;
    if (synthBody.thinking) {
      delete synthBody.thinking;
      retried = true;
    }
    if (expectJson && synthBody.response_format) {
      delete synthBody.response_format;
      retried = true;
    }
    if (retried) {
      ({ resp, rawBody } = await postChatCompletion(
        llm,
        synthBody,
        Math.min(75_000, remainingMs())
      ));
    }
  }
  if (!resp.ok) {
    throw new Error(
      `LLM 汇总返回错误 (${resp.status}, model=${llm.model}): ${rawBody.slice(0, 300)}`
    );
  }
  const synthData = JSON.parse(rawBody) as RawChatCompletionResponse;
  const finalContent = synthData.choices?.[0]?.message?.content?.trim();
  if (!finalContent) {
    throw new Error('LLM 汇总返回内容为空');
  }
  return { content: finalContent, toolTrace, usedTools };
}
