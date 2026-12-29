import path from 'node:path';
import type { SecurityFinding, SupportedLanguage } from '../../shared/types.js';
import type { RawFileAnalysis, RawImport, RawSymbol } from './jsAnalyzer.js';

const EXT_LANG_MAP: Record<string, SupportedLanguage> = {
  '.py': 'python',
  '.pyi': 'python',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.scala': 'java',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.c': 'c',
  '.h': 'c',
  '.cs': 'csharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.swift': 'swift',
  '.dart': 'typescript',
  '.lua': 'ruby',
  '.zig': 'c',
  '.nim': 'python',
  '.ex': 'ruby',
  '.exs': 'ruby',
  '.erl': 'ruby',
  '.hs': 'other',
  '.ml': 'other',
  '.clj': 'other',
  '.r': 'python',
  '.jl': 'python',
  '.sol': 'csharp',
  '.gd': 'python',
  '.gdshader': 'c',
  '.tscn': 'config',
  '.tres': 'config',
  '.godot': 'config',
  '.proto': 'config',
  '.graphql': 'config',
  '.gql': 'config',
  '.prisma': 'config',
  '.tf': 'config',
  '.hcl': 'config',
  '.sql': 'sql',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.fish': 'shell',
  '.ps1': 'shell',
  '.bat': 'shell',
  '.cmd': 'shell',
  '.yaml': 'config',
  '.yml': 'config',
  '.toml': 'config',
  '.json': 'config',
  '.jsonc': 'config',
  '.ini': 'config',
  '.cfg': 'config',
  '.conf': 'config',
  '.env': 'config',
  '.properties': 'config',
  '.cmake': 'config',
  '.mk': 'shell',
  '.vue': 'markup',
  '.svelte': 'markup',
  '.astro': 'markup',
  '.html': 'markup',
  '.htm': 'markup',
  '.xml': 'markup',
  '.svg': 'markup',
  '.css': 'markup',
  '.scss': 'markup',
  '.less': 'markup',
  '.fx': 'c',
  '.hlsl': 'c',
  '.glsl': 'c',
  '.wgsl': 'c',
  '.vert': 'c',
  '.frag': 'c',
  '.shader': 'c',
};

const SKIP_BASENAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
  'composer.lock',
  'gemfile.lock',
  '.ds_store',
  'thumbs.db',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff', '.tif', '.avif',
  '.pdf', '.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm', '.node',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.mp3', '.wav', '.ogg', '.flac', '.mp4', '.webm', '.mov', '.avi', '.mkv',
  '.pyc', '.pyo', '.pyd', '.class', '.jar', '.war', '.o', '.obj', '.lib', '.a', '.pdb',
  '.db', '.sqlite', '.sqlite3', '.ldb',
  '.psd', '.ai', '.sketch', '.fig', '.blend', '.fbx', '.glb', '.gltf',
  '.xlsx', '.xls', '.doc', '.docx', '.ppt', '.pptx',
]);

const SKIP_EXTS = new Set([
  '.import', '.uid', '.meta', '.tmp', '.bak', '.swp', '.lock',
]);

const NON_CODE_EXTS = new Set([
  '.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc', '.csv', '.tsv', '.log', '.license',
]);

const NON_CODE_BASENAMES = new Set([
  'license', 'license.txt', 'license.md', 'readme', 'readme.md', 'changelog', 'changelog.md',
  'contributing', 'contributing.md', 'notice', 'authors', '.gitignore', '.gitattributes',
  '.editorconfig', '.npmrc', '.nvmrc', '.dockerignore', '.eslintignore', '.prettierignore',
]);

export function isNonCodeFile(filePath: string): boolean {
  const base = path.posix.basename(filePath).toLowerCase();
  if (NON_CODE_BASENAMES.has(base)) return true;
  const ext = path.posix.extname(base);
  if (NON_CODE_EXTS.has(ext)) return true;
  return (
    !EXT_LANG_MAP[ext] &&
    base !== 'dockerfile' &&
    !base.startsWith('dockerfile.') &&
    base !== 'makefile' &&
    base !== 'cmakelists.txt'
  );
}

export function detectUniversalLanguage(filePath: string): SupportedLanguage | null {
  const base = path.posix.basename(filePath).toLowerCase();
  if (SKIP_BASENAMES.has(base)) return null;
  if (base.endsWith('.min.js') || base.endsWith('.min.css') || base.endsWith('.map')) return null;
  const ext = path.posix.extname(base);
  if (ext && (BINARY_EXTS.has(ext) || SKIP_EXTS.has(ext))) return null;
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'config';
  if (base === 'makefile' || base === 'cmakelists.txt') return 'config';
  // Include ALL non-binary text files (returning 'other' for docs & unrecognized languages so nothing is silently dropped!)
  return EXT_LANG_MAP[ext] || 'other';
}

const SECRET_RE =
  /\b(api[_-]?key|secret[_-]?key|password|passwd|access[_-]?token|auth[_-]?token|private[_-]?key)\b\s*[:=]\s*["']([^"']{6,})["']/i;
const TODO_RE = /(\/\/|#|\/\*|--)\s*(TODO|FIXME|HACK|XXX|PLACEHOLDER)\b(.*)$/i;

function findLineForKey(lines: string[], key: string, startFrom = 0): number {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`["']${escaped}["']\\s*:`);
  for (let i = startFrom; i < lines.length; i++) {
    if (re.test(lines[i])) return i + 1;
  }
  return 1;
}

/**
 * Parse JSON files into immediate interactive structural nodes (top-level sections & key parameters)
 * so opening any JSON config/preset file renders a meaningful Star Map immediately!
 */
function parseJsonSymbols(filePath: string, source: string, lines: string[]): RawSymbol[] {
  const symbols: RawSymbol[] = [];
  try {
    // Strip simple // comments in JSONC just in case
    const cleaned = source.replace(/^\s*\/\/.*$/gm, '');
    const parsed = JSON.parse(cleaned) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return symbols;
    }

    const entries = Object.entries(parsed as Record<string, unknown>);
    let cursor = 0;

    for (const [key, val] of entries.slice(0, 45)) {
      const startLine = findLineForKey(lines, key, cursor);
      cursor = Math.max(0, startLine - 1);

      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const subEntries = Object.entries(val as Record<string, unknown>);
        const subKeysPreview = subEntries.slice(0, 5).map(([k]) => k).join(', ');
        const endLine = Math.min(lines.length, startLine + subEntries.length + 2);

        symbols.push({
          id: `${filePath}::${key}`,
          name: key,
          qualifiedName: key,
          kind: 'class',
          filePath,
          startLine,
          endLine,
          signature: `"${key}": { ${subKeysPreview}${subEntries.length > 5 ? ', ...' : ''} }`,
          docstring: '',
          summary: `配置区块 ${key}，包含 ${subEntries.length} 个参数项（${subKeysPreview || '空对象'}）`,
          dataType: 'object',
          scope: 'config',
          mutability: 'state',
          decorators: [],
          calls: [],
          loc: Math.max(1, endLine - startLine + 1),
          cyclomatic: 1,
          maxNesting: 1,
          paramCount: subEntries.length,
          findings: [],
        });

        // If top-level object has few top keys (<= 8), also expose its child keys as variables!
        if (entries.length <= 8) {
          for (const [sk, sv] of subEntries.slice(0, 8)) {
            const sLine = findLineForKey(lines, sk, Math.max(0, startLine - 1));
            const valType = Array.isArray(sv) ? 'array' : sv === null ? 'null' : typeof sv;
            const valPreview =
              typeof sv === 'object' ? valType : String(sv).slice(0, 40);
            symbols.push({
              id: `${filePath}::var:${key}.${sk}`,
              name: sk,
              qualifiedName: `${key}.${sk}`,
              kind: 'variable',
              parentClass: key,
              filePath,
              startLine: sLine,
              endLine: sLine,
              signature: `"${sk}": ${valPreview}`,
              docstring: '',
              summary: `${key} 下的配置参数 ${sk}（当前值：${valPreview}）`,
              dataType: valType,
              scope: 'config',
              mutability: 'mutable',
              decorators: [],
              calls: [],
              loc: 1,
              cyclomatic: 1,
              maxNesting: 0,
              paramCount: 0,
              findings: [],
            });
          }
        }
      } else {
        const valType = Array.isArray(val) ? `array[${val.length}]` : val === null ? 'null' : typeof val;
        const valPreview = Array.isArray(val) ? `[${val.length} 项]` : String(val).slice(0, 50);
        symbols.push({
          id: `${filePath}::var:${key}`,
          name: key,
          qualifiedName: key,
          kind: 'variable',
          filePath,
          startLine,
          endLine: startLine,
          signature: `"${key}": ${valPreview}`,
          docstring: '',
          summary: `配置项 ${key}（当前值：${valPreview}）`,
          dataType: valType,
          scope: 'config',
          mutability: 'mutable',
          decorators: [],
          calls: [],
          loc: 1,
          cyclomatic: 1,
          maxNesting: 0,
          paramCount: 0,
          findings: [],
        });
      }
    }
  } catch {
    // fallback if JSON is malformed
  }
  return symbols;
}

/**
 * Lightweight language-agnostic analyzer for JSON, YAML, C#, HLSL/GLSL, Go, Rust, Java, C/C++, etc.
 * Ensures opening ANY file shows immediate real structure without waiting for the Agent.
 */
export function analyzeUniversalFile(
  filePath: string,
  source: string,
  lang: SupportedLanguage
): RawFileAnalysis {
  const lines = source.split(/\r?\n/);
  const loc = lines.length;
  const ext = path.posix.extname(filePath).toLowerCase();

  // Keep docs / non-code text files clean: skip code-smell alerts, direct summary for display & quick editing.
  if (isNonCodeFile(filePath)) {
    const codeLines = lines.filter((l) => l.trim().length > 0).length;
    const firstHeading = lines
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('---'))
      ?.replace(/^#+\s*/, '')
      .slice(0, 60);
    return {
      filePath,
      loc,
      codeLines,
      docstring: '',
      summary: firstHeading
        ? `非代码文件 · ${firstHeading}`
        : `${ext || '文本'} 文件（${loc} 行）`,
      imports: [],
      symbols: [],
      findings: [],
    };
  }

  const codeLines = lines.filter((l) => {
    const t = l.trim();
    return t.length > 0 && !t.startsWith('//') && !t.startsWith('#') && !t.startsWith('--');
  }).length;

  const findings: SecurityFinding[] = [];
  const imports: RawImport[] = [];
  let symbols: RawSymbol[] = [];

  if (ext === '.json') {
    symbols = parseJsonSymbols(filePath, source, lines);
  }

  let currentClass: string | undefined;

  lines.forEach((lineText, idx) => {
    const lineNo = idx + 1;
    const trimmed = lineText.trim();

    // Extract Godot GDScript / Scene dependencies (res://...)
    if (ext === '.gd' || ext === '.tscn' || ext === '.tres') {
      const resMatches = lineText.matchAll(
        /(?:preload|load)\s*\(\s*["'](res:\/\/[^"']+)["']\s*\)|extends\s+["'](res:\/\/[^"']+)["']|path\s*=\s*["'](res:\/\/[^"']+)["']/g
      );
      for (const rm of resMatches) {
        const resPath = (rm[1] || rm[2] || rm[3] || '').trim();
        if (resPath) {
          imports.push({
            kind: 'from',
            module: resPath,
            names: [],
            level: 0,
          });
        }
      }
    }

    const withoutStrings = trimmed.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    const isRegexRuleLine =
      /\/[^\n/]+\/[gimsuy]*\.test\s*\(/.test(withoutStrings) ||
      /\bnew\s+RegExp\s*\(/.test(withoutStrings) ||
      /\b(?:TODO_RE|SECRET_RE)\b/.test(withoutStrings);

    const todoMatch = !isRegexRuleLine ? TODO_RE.exec(lineText) : null;
    if (todoMatch) {
      findings.push({
        id: `${filePath}:${lineNo}:todo`,
        filePath,
        line: lineNo,
        severity: todoMatch[2].toUpperCase() === 'TODO' ? 'low' : 'medium',
        category: 'laziness',
        rule: `comment-${todoMatch[2].toLowerCase()}`,
        message: `残留 ${todoMatch[2].toUpperCase()} 标记${todoMatch[3]?.trim() ? `: ${todoMatch[3].trim().slice(0, 50)}` : ''}`,
        snippet: trimmed.slice(0, 120),
      });
    }

    const secMatch = !isRegexRuleLine ? SECRET_RE.exec(lineText) : null;
    if (secMatch && !secMatch[2].startsWith('$') && !secMatch[2].startsWith('{')) {
      findings.push({
        id: `${filePath}:${lineNo}:secret`,
        filePath,
        line: lineNo,
        severity: 'high',
        category: 'security',
        rule: 'hardcoded-secret',
        message: `疑似硬编码敏感凭据 (${secMatch[1]})`,
        snippet: trimmed.slice(0, 120),
      });
    }

    if (
      !isRegexRuleLine &&
      (/\b(unimplemented!|todo!)\s*\(/.test(withoutStrings) ||
        /throw\s+new\s+(UnsupportedOperationException|NotImplementedException)/.test(withoutStrings))
    ) {
      findings.push({
        id: `${filePath}:${lineNo}:stub`,
        filePath,
        line: lineNo,
        severity: 'medium',
        category: 'laziness',
        rule: 'stub-function',
        message: '检测到未实现占位代码 (todo!/NotImplemented)',
        snippet: trimmed.slice(0, 120),
      });
    }

    if (ext === '.json' || symbols.length >= 60) return;

    let symKind: RawSymbol['kind'] | null = null;
    let symName = '';
    let dataType: string | undefined;

    if (lang === 'config' && (ext === '.yaml' || ext === '.yml' || ext === '.toml' || ext === '.ini')) {
      const topYaml = /^([A-Za-z0-9_.-]+)\s*[:=]/.exec(lineText); // column 0 top-level key
      const iniSec = /^\[([^\]]+)\]/.exec(trimmed);
      if (iniSec) {
        symKind = 'class';
        symName = iniSec[1];
      } else if (topYaml) {
        symKind = 'variable';
        symName = topYaml[1];
        dataType = 'config';
      }
    } else if (lang === 'go') {
      const fnM = /^func\s+(?:\([^)]+\)\s+)?([A-Za-z0-9_]+)\s*\(/.exec(trimmed);
      const stM = /^type\s+([A-Za-z0-9_]+)\s+(?:struct|interface)\b/.exec(trimmed);
      if (fnM) {
        symKind = 'function';
        symName = fnM[1];
      } else if (stM) {
        symKind = 'class';
        symName = stM[1];
      }
    } else if (lang === 'rust') {
      const fnM = /^(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)/.exec(trimmed);
      const stM = /^(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z0-9_]+)/.exec(trimmed);
      if (fnM) {
        symKind = trimmed.includes('async ') ? 'async_function' : 'function';
        symName = fnM[1];
      } else if (stM) {
        symKind = 'class';
        symName = stM[1];
      }
    } else if (lang === 'csharp' || lang === 'java' || lang === 'kotlin' || lang === 'cpp' || lang === 'swift') {
      const clsM =
        /^(?:public|private|protected|internal|export|abstract|final|sealed|static|partial|data|open|\s)*(?:class|struct|interface|enum|record)\s+([A-Za-z0-9_]+)/.exec(
          trimmed
        );
      const methodM =
        /^(?:public|private|protected|internal|static|virtual|override|async|extern|\s)+[A-Za-z0-9_<>,[\]?]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:\{|=>|$)/.exec(
          trimmed
        );
      const propM =
        /^(?:public|private|protected|internal|static|readonly|const|\s)+([A-Za-z0-9_<>,[\]?]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\{\s*get;|=\s*)/.exec(
          trimmed
        );
      if (clsM) {
        symKind = 'class';
        symName = clsM[1];
        currentClass = symName;
      } else if (
        methodM &&
        !['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock', 'return'].includes(
          methodM[1]
        )
      ) {
        symKind = trimmed.includes('async ')
          ? currentClass
            ? 'async_method'
            : 'async_function'
          : currentClass
            ? 'method'
            : 'function';
        symName = methodM[1];
      } else if (
        propM &&
        !['return', 'var', 'new', 'using', 'namespace'].includes(propM[1])
      ) {
        symKind = 'variable';
        dataType = propM[1];
        symName = propM[2];
      }
    } else if (lang === 'c') {
      // C / HLSL / GLSL shaders
      const fnM =
        /^(?:static\s+|inline\s+|uniform\s+)?([A-Za-z0-9_]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?::\s*[A-Za-z0-9_]+\s*)?\{?$/.exec(
          trimmed
        );
      const uniformM =
        /^(?:uniform|extern|static\s+const|const)\s+([A-Za-z0-9_]+)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          trimmed
        );
      const structM = /^(?:struct|cbuffer|technique)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (structM) {
        symKind = 'class';
        symName = structM[1];
      } else if (uniformM) {
        symKind = 'variable';
        dataType = uniformM[1];
        symName = uniformM[2];
      } else if (
        fnM &&
        !['if', 'for', 'while', 'switch', 'return', 'else', 'typedef'].includes(fnM[1]) &&
        !['if', 'for', 'while', 'switch'].includes(fnM[2])
      ) {
        symKind = 'function';
        symName = fnM[2];
      }
    } else if (lang === 'sql') {
      const tblM =
        /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."`]+)/i.exec(
          trimmed
        );
      if (tblM) {
        symKind = 'class';
        symName = tblM[1].replace(/["`]/g, '');
      }
    }

    if (symKind && symName) {
      const qname =
        currentClass && (symKind === 'method' || symKind === 'async_method' || symKind === 'variable')
          ? `${currentClass}.${symName}`
          : symName;
      if (!symbols.some((s) => s.qualifiedName === qname)) {
        symbols.push({
          id: `${filePath}::${symKind === 'variable' ? 'var:' : ''}${qname}`,
          name: symName,
          qualifiedName: qname,
          kind: symKind,
          parentClass:
            currentClass && (symKind === 'method' || symKind === 'async_method' || symKind === 'variable')
              ? currentClass
              : undefined,
          filePath,
          startLine: lineNo,
          endLine: symKind === 'variable' ? lineNo : Math.min(loc, lineNo + 14),
          signature: trimmed.slice(0, 110),
          docstring: '',
          summary:
            symKind === 'variable'
              ? `${lang.toUpperCase()} 属性/变量 ${qname}${dataType ? ` (${dataType})` : ''}`
              : `${lang.toUpperCase()} ${symKind === 'class' ? '类型/结构' : '函数/方法'} ${qname}`,
          dataType,
          scope: symKind === 'variable' ? (currentClass ? 'class' : 'module') : undefined,
          mutability: symKind === 'variable' ? 'state' : undefined,
          decorators: [],
          calls: [],
          loc: symKind === 'variable' ? 1 : 12,
          cyclomatic: 1,
          maxNesting: 1,
          paramCount: 0,
          findings: [],
        });
      }
    }
  });

  const langLabel = lang.toUpperCase();
  const summary =
    symbols.length > 0
      ? `${langLabel} 模块：包含 ${symbols.slice(0, 4).map((s) => s.name).join('、')} 等 ${symbols.length} 个定义`
      : `${langLabel} 文件（${loc} 行，可点击「AI 详细解读」深入分析）`;

  return {
    filePath,
    loc,
    codeLines,
    docstring: '',
    summary,
    imports,
    symbols,
    findings,
  };
}
