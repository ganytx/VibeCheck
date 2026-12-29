import type { LLMConfig } from '../../shared/types.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function normalizeBaseUrl(baseUrl: string): string {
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
