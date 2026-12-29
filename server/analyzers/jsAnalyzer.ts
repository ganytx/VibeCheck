import type { SecurityFinding } from '../../shared/types.js';

export interface RawImport {
  kind: 'import' | 'from';
  module: string;
  names: string[];
  level: number;
  alias?: string;
}

export interface RawSymbol {
  id: string;
  name: string;
  qualifiedName: string;
  kind: 'class' | 'function' | 'method' | 'async_function' | 'async_method' | 'variable';
  parentClass?: string;
  filePath: string;
  startLine: number;
  endLine: number;
  signature: string;
  docstring: string;
  summary: string;
  dataType?: string;
  scope?: 'global' | 'module' | 'class' | 'local' | 'config';
  mutability?: 'constant' | 'mutable' | 'state';
  decorators: string[];
  bases?: string[];
  calls: string[];
  loc: number;
  cyclomatic: number;
  maxNesting: number;
  paramCount: number;
  findings: SecurityFinding[];
}

export interface RawFileAnalysis {
  filePath: string;
  loc: number;
  codeLines: number;
  docstring: string;
  summary?: string;
  imports: RawImport[];
  importAliasMap?: Record<string, string>;
  symbols: RawSymbol[];
  findings: SecurityFinding[];
  parseError?: string;
}

function scanBlockEnd(
  lines: string[],
  startIdx: number,
  isJsxFile: boolean
): { endLine: number; maxNesting: number; cyclomatic: number } {
  let depth = 0;
  let started = false;
  let endLine = startIdx + 1;
  let maxNesting = 0;
  let cyclomatic = 1;
  let inJsxReturn = false;

  for (let j = startIdx; j < lines.length; j++) {
    const ln = lines[j];
    const trimmed = ln.trim();
    if (isJsxFile && /^return\s*\(?$/.test(trimmed)) {
      inJsxReturn = true;
    }

    for (const ch of ln) {
      if (ch === '{') {
        depth++;
        started = true;
        // Don't inflate control-flow nesting depth from declarative JSX expression braces
        if (!inJsxReturn && depth - 1 > maxNesting) maxNesting = depth - 1;
      } else if (ch === '}') {
        depth--;
      }
    }

    // Strip optional chaining (`?.`), nullish coalescing (`??`), and TS optional types (`?:`)
    // so they are NOT falsely counted as McCabe cyclomatic decision branches.
    const cleaned = ln
      .replace(/\/\/.*$/, '')
      .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
      .replace(/\?\./g, '.')
      .replace(/\?\?/g, ' ')
      .replace(/\?:/g, ':');

    if (inJsxReturn) {
      // Inside JSX templates, only count real control statements (ignore `{cond && <Tag />}` markup toggles)
      const jsxBranch = cleaned.match(/\b(if|else\s+if|for|while|case|catch)\b/g);
      if (jsxBranch) cyclomatic += jsxBranch.length;
    } else {
      const branchMatches = cleaned.match(/\b(if|else\s+if|for|while|case|catch)\b|\?|\&\&|\|\|/g);
      if (branchMatches) cyclomatic += branchMatches.length;
    }

    endLine = j + 1;
    if (started && depth <= 0) break;
    if (!started && trimmed.endsWith(';')) break;
  }

  return { endLine, maxNesting, cyclomatic };
}

function detectStaticFindings(filePath: string, lines: string[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const evalPattern = new RegExp('\\beval\\s*\\(|\\bnew\\s+Function\\s*\\(');
  const xssPattern = new RegExp('dangerouslySetInnerHTML\\s*=');
  const emptyCatchPattern = new RegExp('catch\\s*(?:\\([^)]*\\))?\\s*\\{\\s*\\}');

  lines.forEach((lineText, idx) => {
    const lineNo = idx + 1;
    const trimmed = lineText.trim();
    // Strip string literals before checking whether this line is a regex rule test
    const withoutStrings = trimmed.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    const isRegexRuleLine =
      /\/[^\n/]+\/[gimsuy]*\.test\s*\(/.test(withoutStrings) ||
      /\bnew\s+RegExp\s*\(/.test(withoutStrings);

    const commentIdx = withoutStrings.indexOf('//');
    if (!isRegexRuleLine && commentIdx >= 0) {
      const commentBody = lineText.slice(commentIdx + 2);
      if (/^\s*(TODO|FIXME|HACK|XXX)(?:[\s:(]|$)|\b(TODO|FIXME|HACK|XXX)\s*:/i.test(commentBody)) {
        findings.push({
          id: `${filePath}:${lineNo}:todo`,
          filePath,
          line: lineNo,
          severity: 'low',
          category: 'laziness',
          rule: 'comment-todo',
          message: '残留 TODO/FIXME 标记',
          snippet: trimmed.slice(0, 120),
        });
      }
    }

    if (isRegexRuleLine || trimmed.startsWith('//') || trimmed.startsWith('*')) return;

    if (evalPattern.test(withoutStrings)) {
      findings.push({
        id: `${filePath}:${lineNo}:eval`,
        filePath,
        line: lineNo,
        severity: 'high',
        category: 'security',
        rule: 'dangerous-eval',
        message: '使用了危险的 eval / new Function 动态执行',
        snippet: trimmed.slice(0, 120),
      });
    }
    if (xssPattern.test(withoutStrings)) {
      findings.push({
        id: `${filePath}:${lineNo}:xss`,
        filePath,
        line: lineNo,
        severity: 'medium',
        category: 'security',
        rule: 'dangerously-set-html',
        message: '使用了 dangerouslySetInnerHTML，注意 XSS 风险',
        snippet: trimmed.slice(0, 120),
      });
    }
    if (emptyCatchPattern.test(withoutStrings)) {
      findings.push({
        id: `${filePath}:${lineNo}:empty-catch`,
        filePath,
        line: lineNo,
        severity: 'medium',
        category: 'laziness',
        rule: 'swallowed-exception',
        message: '空的 catch {} 吞掉了异常',
        snippet: trimmed.slice(0, 120),
      });
    }
  });

  return findings;
}

/**
 * Lightweight static analyzer for JS / TS / JSX / TSX files so mixed repos
 * (e.g. Python backend + React frontend) still appear cleanly on the Star Map.
 */
export function analyzeJsTsFile(filePath: string, source: string): RawFileAnalysis {
  const lines = source.split(/\r?\n/);
  const loc = lines.length;
  const codeLines = lines.filter((l) => {
    const t = l.trim();
    return t.length > 0 && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
  }).length;

  const imports: RawImport[] = [];
  const importRe = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let m: RegExpExecArray | null;
  while ((m = importRe.exec(source)) !== null) {
    imports.push({
      kind: 'from',
      module: m[1],
      names: [],
      level: m[1].startsWith('.') ? 1 : 0,
    });
  }

  const findings = detectStaticFindings(filePath, lines);
  const isJsxFile = /\.(tsx|jsx)$/i.test(filePath);
  const symbols: RawSymbol[] = [];
  const seenNames = new Set<string>();

  const fnRegex = /^\s*(?:export\s+)?(?:default\s+)?(async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(([^)]*)\)/;
  const arrowRegex = /^\s*(?:export\s+)?const\s+([A-Za-z0-9_$]+)\s*=\s*(async\s+)?\(([^)]*)\)\s*(?::[^=]+)?=>/;
  const classRegex = /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z0-9_$]+)/;
  const interfaceRegex = /^\s*(?:export\s+)?interface\s+([A-Za-z0-9_$]+)/;
  const typeAliasRegex = /^\s*(?:export\s+)?type\s+([A-Za-z0-9_$]+)\s*(?:<[^>]*>)?\s*=/;
  const enumRegex = /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z0-9_$]+)/;
  const exportedConstRegex = /^\s*export\s+const\s+([A-Z][A-Z0-9_]+|[A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?!.*=>)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const cm = classRegex.exec(line);
    const fm = fnRegex.exec(line);
    const am = arrowRegex.exec(line);

    if (cm || fm || am) {
      const startLine = i + 1;
      const name = cm ? cm[1] : fm ? fm[2] : am![1];
      if (seenNames.has(name)) continue;
      seenNames.add(name);

      const isAsync = Boolean((fm && fm[1]) || (am && am[2]));
      const paramsRaw = fm ? fm[3] : am ? am[3] : '';
      const paramCount = paramsRaw.trim() ? paramsRaw.split(',').length : 0;
      const { endLine, maxNesting, cyclomatic } = scanBlockEnd(lines, i, isJsxFile);

      const bodySlice = lines.slice(i, endLine).join('\n');
      const calls: string[] = [];
      const callRe = /\b([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
      let cMatch: RegExpExecArray | null;
      const skip = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', name]);
      while ((cMatch = callRe.exec(bodySlice)) !== null) {
        if (!skip.has(cMatch[1]) && !calls.includes(cMatch[1])) {
          calls.push(cMatch[1]);
        }
      }

      symbols.push({
        id: `${filePath}::${name}`,
        name,
        qualifiedName: name,
        kind: cm ? 'class' : isAsync ? 'async_function' : 'function',
        filePath,
        startLine,
        endLine,
        signature: line.trim().slice(0, 100),
        docstring: '',
        summary: cm ? `类 ${name}` : `函数 ${name}`,
        decorators: [],
        calls: calls.slice(0, 20),
        loc: Math.max(1, endLine - startLine + 1),
        cyclomatic,
        maxNesting,
        paramCount,
        findings: findings.filter((f) => f.line >= startLine && f.line <= endLine),
      });
      continue;
    }

    // TypeScript interface / type / enum declarations (e.g. shared/types.ts)
    const im = interfaceRegex.exec(line);
    const tm = typeAliasRegex.exec(line);
    const em = enumRegex.exec(line);
    if (im || tm || em) {
      const startLine = i + 1;
      const name = (im || tm || em)![1];
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      const { endLine } = scanBlockEnd(lines, i, false);
      const kindLabel = im ? '接口' : em ? '枚举' : '类型';
      symbols.push({
        id: `${filePath}::${im ? '' : 'var:'}${name}`,
        name,
        qualifiedName: name,
        kind: im ? 'class' : 'variable',
        filePath,
        startLine,
        endLine,
        signature: line.trim().slice(0, 100),
        docstring: '',
        summary: `TS ${kindLabel}定义 ${name}`,
        dataType: im ? 'interface' : em ? 'enum' : 'type',
        scope: 'module',
        mutability: 'constant',
        decorators: [],
        calls: [],
        loc: Math.max(1, endLine - startLine + 1),
        cyclomatic: 1,
        maxNesting: 0,
        paramCount: 0,
        findings: findings.filter((f) => f.line >= startLine && f.line <= endLine),
      });
      continue;
    }

    // Exported module constants (e.g. palette/config exports)
    const ecm = exportedConstRegex.exec(line);
    if (ecm && symbols.length < 40) {
      const name = ecm[1];
      if (!seenNames.has(name)) {
        seenNames.add(name);
        const startLine = i + 1;
        symbols.push({
          id: `${filePath}::var:${name}`,
          name,
          qualifiedName: name,
          kind: 'variable',
          filePath,
          startLine,
          endLine: startLine,
          signature: line.trim().slice(0, 100),
          docstring: '',
          summary: `导出常量 ${name}`,
          dataType: 'const',
          scope: 'module',
          mutability: 'constant',
          decorators: [],
          calls: [],
          loc: 1,
          cyclomatic: 1,
          maxNesting: 0,
          paramCount: 0,
          findings: findings.filter((f) => f.line === startLine),
        });
      }
    }
  }

  return {
    filePath,
    loc,
    codeLines,
    docstring: '',
    summary:
      symbols.length > 0
        ? `包含 ${symbols.slice(0, 3).map((s) => s.name).join('、')} 等 ${symbols.length} 个定义`
        : '模块文件',
    imports,
    symbols,
    findings,
  };
}
