export type TokenType =
  | 'plain'
  | 'comment'
  | 'string'
  | 'keyword'
  | 'type'
  | 'number'
  | 'function'
  | 'property'
  | 'tag';

export interface CodeToken {
  type: TokenType;
  value: string;
}

export interface CompletionItem {
  label: string;
  kind: 'kw' | 'id';
}

export type EditorLang = 'ts' | 'python' | 'json' | 'css' | 'html' | 'cstyle' | 'yaml' | 'plain';

const TS_KEYWORDS = [
  'import', 'export', 'from', 'default', 'function', 'const', 'let', 'var', 'return',
  'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface', 'type',
  'enum', 'async', 'await', 'void', 'null', 'undefined', 'true', 'false', 'typeof',
  'keyof', 'readonly', 'private', 'public', 'protected', 'as', 'in', 'of', 'this',
];

const PY_KEYWORDS = [
  'import', 'from', 'as', 'def', 'async', 'await', 'class', 'return', 'yield',
  'if', 'elif', 'else', 'for', 'while', 'break', 'continue', 'pass', 'try', 'except',
  'finally', 'raise', 'with', 'lambda', 'and', 'or', 'not', 'in', 'is', 'None',
  'True', 'False', 'global', 'nonlocal', 'assert', 'del', 'match', 'case', 'self',
];

const CSTYLE_KEYWORDS = [
  'using', 'namespace', 'public', 'private', 'protected', 'internal', 'static', 'readonly',
  'class', 'struct', 'interface', 'enum', 'void', 'return', 'if', 'else', 'for', 'foreach',
  'while', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'new',
  'async', 'await', 'var', 'const', 'bool', 'int', 'float', 'float2', 'float3', 'float4',
  'double', 'string', 'true', 'false', 'null', 'fn', 'pub', 'let', 'mut', 'impl', 'trait',
  'func', 'package', 'defer', 'go', 'uniform', 'sampler2D', 'technique', 'pass',
];

const CSS_KEYWORDS = [
  'display', 'flex', 'grid', 'position', 'relative', 'absolute', 'fixed', 'color',
  'background', 'border', 'margin', 'padding', 'width', 'height', 'font-size', 'z-index',
  'overflow', 'opacity', 'transition', 'transform', 'important', 'var', 'calc',
];

export function detectLanguage(filePath: string): EditorLang {
  const lower = filePath.toLowerCase();
  if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(lower)) return 'ts';
  if (/\.py$/.test(lower)) return 'python';
  if (/\.json$/.test(lower)) return 'json';
  if (/\.(css|scss|less)$/.test(lower)) return 'css';
  if (/\.(html|htm|xml|svg)$/.test(lower)) return 'html';
  if (/\.(cs|java|cpp|c|h|hpp|go|rs|hlsl|glsl|fx|shader|vert|frag)$/.test(lower)) return 'cstyle';
  if (/\.(ya?ml|toml|ini|env|cfg)$/.test(lower)) return 'yaml';
  return 'plain';
}

export function getKeywordsForLang(lang: EditorLang): string[] {
  if (lang === 'ts') return TS_KEYWORDS;
  if (lang === 'python') return PY_KEYWORDS;
  if (lang === 'cstyle') return CSTYLE_KEYWORDS;
  if (lang === 'css') return CSS_KEYWORDS;
  if (lang === 'json') return ['true', 'false', 'null'];
  return [];
}

export const TOKEN_COLOR_CLASS: Record<TokenType, string> = {
  plain: 'text-[#dde1ea]',
  comment: 'text-[#62697a] italic',
  string: 'text-[#98c379]',
  keyword: 'text-[#c678dd]',
  type: 'text-[#e5c07b]',
  number: 'text-[#d19a66]',
  function: 'text-[#61afef]',
  property: 'text-[#7dcfff]',
  tag: 'text-[#e06c75]',
};

/**
 * Ultra-lightweight single-line tokenizer (fast enough for real-time typing on every keystroke).
 */
export function tokenizeLine(line: string, lang: EditorLang): CodeToken[] {
  if (!line) return [];
  if (lang === 'plain') return [{ type: 'plain', value: line }];

  const kwSet = new Set(getKeywordsForLang(lang));
  const tokens: CodeToken[] = [];
  let i = 0;
  const len = line.length;

  const push = (type: TokenType, value: string) => {
    if (!value) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === type) prev.value += value;
    else tokens.push({ type, value });
  };

  while (i < len) {
    const ch = line[i];
    const next = line[i + 1];

    // Comments
    if ((lang === 'python' || lang === 'yaml') && ch === '#') {
      push('comment', line.slice(i));
      break;
    }
    if ((lang === 'ts' || lang === 'cstyle' || lang === 'css') && ch === '/' && next === '/') {
      push('comment', line.slice(i));
      break;
    }
    if (ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end >= 0) {
        push('comment', line.slice(i, end + 2));
        i = end + 2;
        continue;
      }
      push('comment', line.slice(i));
      break;
    }
    if (lang === 'html' && line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      if (end >= 0) {
        push('comment', line.slice(i, end + 3));
        i = end + 3;
        continue;
      }
      push('comment', line.slice(i));
      break;
    }

    // Strings
    if (ch === '"' || ch === "'" || (lang === 'ts' && ch === '`')) {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (line[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      const rawStr = line.slice(i, j);
      // JSON key detection: "key":
      if (lang === 'json' && /^\s*:/.test(line.slice(j))) {
        push('property', rawStr);
      } else {
        push('string', rawStr);
      }
      i = j;
      continue;
    }

    // HTML / JSX tag names
    if (lang === 'html' && ch === '<') {
      const tagMatch = /^<\/?[A-Za-z][A-Za-z0-9:-]*/.exec(line.slice(i));
      if (tagMatch) {
        push('tag', tagMatch[0]);
        i += tagMatch[0].length;
        continue;
      }
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      const numMatch = /^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/.exec(line.slice(i));
      if (numMatch) {
        push('number', numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers / Keywords / Types / Function Calls
    if (/[A-Za-z_$@]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$-]/.test(line[j])) {
        if (line[j] === '-' && lang !== 'css' && lang !== 'yaml') break;
        j++;
      }
      const word = line.slice(i, j);
      const after = line.slice(j);

      if (lang === 'yaml' && /^\s*:/.test(after)) {
        push('property', word);
      } else if (kwSet.has(word) || word.startsWith('@')) {
        push('keyword', word);
      } else if (/^\s*\(/.test(after)) {
        push('function', word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length >= 2) {
        push('type', word);
      } else {
        push('plain', word);
      }
      i = j;
      continue;
    }

    push('plain', ch);
    i++;
  }

  return tokens;
}

/**
 * Lightweight completion engine combining current-file identifiers + language keywords.
 */
export function getCompletionCandidates(
  content: string,
  caretPos: number,
  lang: EditorLang
): { prefix: string; startPos: number; items: CompletionItem[] } | null {
  const before = content.slice(0, caretPos);
  const wordMatch = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(before);
  if (!wordMatch) return null;

  const prefix = wordMatch[1];
  const startPos = caretPos - prefix.length;
  const lowerPrefix = prefix.toLowerCase();

  // Extract unique identifiers from document
  const freq = new Map<string, number>();
  const idRe = /\b[A-Za-z_$][A-Za-z0-9_$]{1,48}\b/g;
  let m: RegExpExecArray | null;
  while ((m = idRe.exec(content)) !== null) {
    const w = m[0];
    freq.set(w, (freq.get(w) || 0) + 1);
  }

  const kwSet = new Set(getKeywordsForLang(lang));
  const candidates = new Map<string, CompletionItem>();

  for (const kw of kwSet) {
    if (kw !== prefix && kw.toLowerCase().startsWith(lowerPrefix)) {
      candidates.set(kw, { label: kw, kind: 'kw' });
    }
  }

  for (const [id, count] of freq.entries()) {
    // Ignore the exact unfinished word being typed if it only appears once
    if (id === prefix && count <= 1) continue;
    if (id === prefix) continue;
    if (id.toLowerCase().startsWith(lowerPrefix) && !candidates.has(id)) {
      candidates.set(id, { label: id, kind: 'id' });
    }
  }

  if (candidates.size === 0) return null;

  const sorted = Array.from(candidates.values())
    .sort((a, b) => {
      const aExact = a.label.startsWith(prefix) ? 0 : 1;
      const bExact = b.label.startsWith(prefix) ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      if (a.kind !== b.kind) return a.kind === 'id' ? -1 : 1;
      return a.label.length - b.label.length || a.label.localeCompare(b.label);
    })
    .slice(0, 8);

  return { prefix, startPos, items: sorted };
}
