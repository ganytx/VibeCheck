/**
 * Resilient JSON parser for LLM outputs:
 * - Strips markdown code fences and surrounding prose
 * - Escapes raw unescaped newlines/tabs inside string literals
 * - Removes trailing commas before `}` or `]`
 * - Recovers gracefully from truncated outputs by closing open containers at the last safe boundary
 */
function stripFencesAndExtract(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = body.indexOf('{');
  if (firstBrace < 0) return body;
  const lastBrace = body.lastIndexOf('}');
  // If output looks truncated with no closing brace after start, keep to EOF for repair
  if (lastBrace > firstBrace) {
    return body.slice(firstBrace, lastBrace + 1);
  }
  return body.slice(firstBrace);
}

function sanitizeJsonText(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') {
        inString = true;
        out += ch;
        continue;
      }
      // Skip trailing comma before closing `}` or `]`
      if (ch === ',') {
        let j = i + 1;
        while (j < input.length && /\s/.test(input[j])) j++;
        if (j < input.length && (input[j] === '}' || input[j] === ']')) {
          continue;
        }
      }
      out += ch;
    }
  }
  return out;
}

function computeClosingSuffix(prefix: string): string | null {
  const stack: Array<'{' | '['> = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < prefix.length; i++) {
    const ch = prefix[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      const expected = ch === '}' ? '{' : '[';
      if (stack.length > 0 && stack[stack.length - 1] === expected) {
        stack.pop();
      } else {
        return null;
      }
    }
  }
  const quoteClose = inString ? '"' : '';
  return (
    quoteClose +
    stack
      .slice()
      .reverse()
      .map((c) => (c === '{' ? '}' : ']'))
      .join('')
  );
}

function tryCloseAndParse<T>(snippet: string): T | null {
  // Trim trailing commas, colons, or incomplete `"key":` pairs cleanly
  let cleaned = snippet.trimEnd();
  cleaned = cleaned.replace(/,\s*$/, '');
  cleaned = cleaned.replace(/,\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, '');
  cleaned = cleaned.replace(/\{\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, '{');
  const suffix = computeClosingSuffix(cleaned);
  if (suffix === null) return null;
  try {
    return JSON.parse(cleaned + suffix) as T;
  } catch {
    return null;
  }
}

function repairTruncatedJson<T>(raw: string): T | null {
  const sanitized = sanitizeJsonText(raw);
  const start = sanitized.indexOf('{');
  if (start < 0) return null;
  const text = sanitized.slice(start);

  // 1. Try direct EOF closure (works when truncated cleanly after a string or value)
  const direct = tryCloseAndParse<T>(text);
  if (direct !== null) return direct;

  // 2. Collect safe cut points outside strings (`,`, `}`, `]`)
  const cutPoints: number[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else {
      if (ch === '"') inString = true;
      else if (ch === ',' || ch === '}' || ch === ']') {
        cutPoints.push(ch === ',' ? i : i + 1);
      }
    }
  }

  // Test from the end backwards (most preserved content first)
  const tried = new Set<number>();
  for (let k = cutPoints.length - 1; k >= 0 && tried.size < 36; k--) {
    const idx = cutPoints[k];
    if (tried.has(idx) || idx < 2) continue;
    tried.add(idx);
    const parsed = tryCloseAndParse<T>(text.slice(0, idx));
    if (parsed !== null) return parsed;
  }

  return null;
}

export function parseResilientJson<T>(raw: string): T {
  const candidate = stripFencesAndExtract(raw);
  // Fast path
  try {
    return JSON.parse(candidate) as T;
  } catch {
    // continue to sanitization
  }

  // Sanitization pass (raw newlines/tabs in strings, trailing commas)
  const sanitized = sanitizeJsonText(candidate);
  try {
    return JSON.parse(sanitized) as T;
  } catch {
    // continue to truncation recovery
  }

  // Truncation recovery from the original fenced-stripped text starting at first `{`
  const fenced = raw.trim().match(/```(?:json)?\s*([\s\S]*?)```/i);
  const fullBody = fenced ? fenced[1].trim() : raw.trim();
  const recovered = repairTruncatedJson<T>(fullBody);
  if (recovered !== null) {
    return recovered;
  }

  throw new Error(
    '模型返回的 JSON 被截断或格式异常，已尝试自动修复仍失败。请在「设置 → 审查模型」中适当调小「每批文件」或重试。'
  );
}
