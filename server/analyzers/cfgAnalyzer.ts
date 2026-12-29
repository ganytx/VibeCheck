import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import type {
  CfgEdge,
  CfgNode,
  CfgNodeKind,
  FileLogicGraph,
  FunctionLogicFlow,
  SupportedLanguage,
} from '../../shared/types.js';
import { hashContent } from '../services/storageService.js';
import { detectUniversalLanguage } from './universalAnalyzer.js';

const MAX_FUNCTIONS_PER_FILE = 40;
const MAX_NODES_PER_FUNCTION = 56;

function shortText(text: string, max = 42): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

class CfgBuilder {
  nodes: CfgNode[] = [];
  edges: CfgEdge[] = [];
  branchCount = 0;
  loopCount = 0;
  private seq = 0;
  private edgeSeq = 0;
  private prefix: string;

  constructor(prefix: string) {
    this.prefix = prefix;
  }

  get isFull(): boolean {
    return this.nodes.length >= MAX_NODES_PER_FUNCTION;
  }

  addNode(
    kind: CfgNodeKind,
    label: string,
    line: number,
    opts?: { code?: string; endLine?: number; calleeName?: string }
  ): string {
    const id = `${this.prefix}::n${++this.seq}`;
    if (kind === 'branch') this.branchCount++;
    if (kind === 'loop') this.loopCount++;
    this.nodes.push({
      id,
      kind,
      label: shortText(label, kind === 'branch' || kind === 'loop' ? 38 : 42),
      code: opts?.code ? shortText(opts.code, 160) : undefined,
      line: Math.max(1, line),
      endLine: opts?.endLine,
      calleeName: opts?.calleeName,
    });
    return id;
  }

  connect(
    source: string,
    target: string,
    kind: CfgEdge['kind'] = 'normal',
    label?: string
  ): void {
    if (!source || !target || source === target && kind !== 'loop_back') return;
    if (this.edges.some((e) => e.source === source && e.target === target && e.kind === kind)) {
      return;
    }
    this.edges.push({
      id: `${this.prefix}::e${++this.edgeSeq}`,
      source,
      target,
      kind,
      label,
    });
  }

  connectAll(
    exits: Array<{ id: string; kind?: CfgEdge['kind']; label?: string }>,
    target: string
  ): void {
    for (const ex of exits) {
      this.connect(ex.id, target, ex.kind || 'normal', ex.label);
    }
  }
}

type ExitRef = { id: string; kind?: CfgEdge['kind']; label?: string };

function getCalleeNameFromExpr(expr: ts.Expression): string | undefined {
  let cur: ts.Expression = expr;
  while (ts.isParenthesizedExpression(cur) || ts.isAwaitExpression(cur) || ts.isAsExpression(cur)) {
    cur = ts.isAwaitExpression(cur) ? cur.expression : cur.expression;
  }
  if (ts.isCallExpression(cur)) {
    const callee = cur.expression;
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  }
  return undefined;
}

function findPrimaryCall(node: ts.Node): string | undefined {
  let found: string | undefined;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const c = n.expression;
      if (ts.isIdentifier(c)) {
        found = c.text;
        return;
      }
      if (ts.isPropertyAccessExpression(c)) {
        found = c.name.text;
        return;
      }
    }
    // Don't descend into nested function bodies
    if (
      ts.isFunctionExpression(n) ||
      ts.isArrowFunction(n) ||
      ts.isFunctionDeclaration(n)
    ) {
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function extractTsFunctionCfg(
  filePath: string,
  sf: ts.SourceFile,
  name: string,
  qualifiedName: string,
  node: ts.Node,
  body: ts.Block | ts.Expression
): FunctionLogicFlow {
  const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  const fnId = `${filePath}::fn:${qualifiedName}@${startLine}`;
  const b = new CfgBuilder(fnId);

  const entryId = b.addNode('entry', `入口 · ${name}()`, startLine, {
    code: `${qualifiedName}()`,
    endLine: startLine,
  });

  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const endLineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1;
  const textOf = (n: ts.Node) => n.getText(sf).replace(/\s+/g, ' ').trim();

  function processStatements(stmts: readonly ts.Statement[], incoming: ExitRef[]): ExitRef[] {
    let cur = incoming;
    let pendingSteps: { lines: string[]; startLine: number; endLine: number } | null = null;

    const flushSteps = () => {
      if (!pendingSteps || b.isFull) {
        pendingSteps = null;
        return;
      }
      const label =
        pendingSteps.lines.length === 1
          ? pendingSteps.lines[0]
          : `${pendingSteps.lines[0]} 等 ${pendingSteps.lines.length} 步`;
      const sid = b.addNode('step', label, pendingSteps.startLine, {
        code: pendingSteps.lines.join('; '),
        endLine: pendingSteps.endLine,
      });
      b.connectAll(cur, sid);
      cur = [{ id: sid }];
      pendingSteps = null;
    };

    for (const stmt of stmts) {
      if (cur.length === 0) break;
      if (b.isFull) {
        flushSteps();
        const capId = b.addNode('step', '… 其余逻辑已折叠（双击看源码）', lineOf(stmt), {
          code: textOf(stmt),
        });
        b.connectAll(cur, capId);
        return [{ id: capId }];
      }

      if (ts.isBlock(stmt)) {
        flushSteps();
        cur = processStatements(stmt.statements, cur);
        continue;
      }

      if (ts.isIfStatement(stmt)) {
        flushSteps();
        const condText = textOf(stmt.expression);
        const brId = b.addNode('branch', `if (${condText})`, lineOf(stmt), {
          code: `if (${condText})`,
          endLine: lineOf(stmt),
        });
        b.connectAll(cur, brId);

        const thenExits = processSingle(stmt.thenStatement, [{ id: brId, kind: 'true', label: '是' }]);
        const elseExits = stmt.elseStatement
          ? processSingle(stmt.elseStatement, [{ id: brId, kind: 'false', label: '否' }])
          : [{ id: brId, kind: 'false' as const, label: '否' }];
        cur = [...thenExits, ...elseExits];
        continue;
      }

      if (
        ts.isForStatement(stmt) ||
        ts.isForOfStatement(stmt) ||
        ts.isForInStatement(stmt) ||
        ts.isWhileStatement(stmt) ||
        ts.isDoStatement(stmt)
      ) {
        flushSteps();
        let hdr = 'loop';
        if (ts.isForStatement(stmt)) {
          hdr = `for (${stmt.condition ? textOf(stmt.condition) : '…'})`;
        } else if (ts.isForOfStatement(stmt)) {
          hdr = `for (${textOf(stmt.initializer)} of ${textOf(stmt.expression)})`;
        } else if (ts.isForInStatement(stmt)) {
          hdr = `for (${textOf(stmt.initializer)} in ${textOf(stmt.expression)})`;
        } else if (ts.isWhileStatement(stmt)) {
          hdr = `while (${textOf(stmt.expression)})`;
        } else if (ts.isDoStatement(stmt)) {
          hdr = `do … while (${textOf(stmt.expression)})`;
        }
        const loopId = b.addNode('loop', hdr, lineOf(stmt), {
          code: hdr,
          endLine: endLineOf(stmt),
        });
        b.connectAll(cur, loopId);

        const bodyExits = processSingle(stmt.statement, [
          { id: loopId, kind: 'loop_body', label: '循环体' },
        ]);
        for (const be of bodyExits) {
          b.connect(be.id, loopId, 'loop_back', '下一轮');
        }
        cur = [{ id: loopId, kind: 'loop_exit', label: '结束' }];
        continue;
      }

      if (ts.isSwitchStatement(stmt)) {
        flushSteps();
        const exprText = textOf(stmt.expression);
        const swId = b.addNode('branch', `switch (${exprText})`, lineOf(stmt), {
          code: `switch (${exprText})`,
        });
        b.connectAll(cur, swId);
        const exits: ExitRef[] = [];
        let hasDefault = false;
        for (const clause of stmt.caseBlock.clauses.slice(0, 6)) {
          const cLabel = ts.isCaseClause(clause) ? `case ${textOf(clause.expression)}` : 'default';
          if (ts.isDefaultClause(clause)) hasDefault = true;
          if (clause.statements.length === 0) continue;
          const ce = processStatements(clause.statements, [
            { id: swId, kind: 'true', label: shortText(cLabel, 14) },
          ]);
          exits.push(...ce);
        }
        if (!hasDefault) exits.push({ id: swId, kind: 'false', label: '其他' });
        cur = exits;
        continue;
      }

      if (ts.isTryStatement(stmt)) {
        flushSteps();
        const tryId = b.addNode('try', 'try 尝试执行', lineOf(stmt), { code: 'try { ... }' });
        b.connectAll(cur, tryId);
        const tryExits = processStatements(stmt.tryBlock.statements, [{ id: tryId }]);
        let catchExits: ExitRef[] = [];
        if (stmt.catchClause) {
          const param = stmt.catchClause.variableDeclaration
            ? textOf(stmt.catchClause.variableDeclaration.name)
            : 'err';
          const cId = b.addNode('catch', `catch (${param})`, lineOf(stmt.catchClause), {
            code: `catch (${param})`,
          });
          b.connect(tryId, cId, 'exception', '异常');
          catchExits = processStatements(stmt.catchClause.block.statements, [{ id: cId }]);
        }
        let nextExits = [...tryExits, ...catchExits];
        if (stmt.finallyBlock && nextExits.length > 0) {
          const fId = b.addNode('step', 'finally 清理', lineOf(stmt.finallyBlock), {
            code: 'finally { ... }',
          });
          b.connectAll(nextExits, fId);
          nextExits = processStatements(stmt.finallyBlock.statements, [{ id: fId }]);
        }
        cur = nextExits;
        continue;
      }

      if (ts.isReturnStatement(stmt)) {
        flushSteps();
        const retVal = stmt.expression ? textOf(stmt.expression) : 'void';
        const retId = b.addNode('return', `return ${retVal}`, lineOf(stmt), {
          code: textOf(stmt),
          calleeName: stmt.expression ? getCalleeNameFromExpr(stmt.expression) : undefined,
        });
        b.connectAll(cur, retId);
        return [];
      }

      if (ts.isThrowStatement(stmt)) {
        flushSteps();
        const tId = b.addNode('throw', `throw ${textOf(stmt.expression)}`, lineOf(stmt), {
          code: textOf(stmt),
        });
        b.connectAll(cur, tId);
        return [];
      }

      if (ts.isBreakStatement(stmt) || ts.isContinueStatement(stmt)) {
        flushSteps();
        return [];
      }

      // Call expressions get dedicated `call` nodes so local function jumps work cleanly
      const callee = findPrimaryCall(stmt);
      const rawStmtText = textOf(stmt);
      if (
        callee &&
        (ts.isExpressionStatement(stmt) || ts.isVariableStatement(stmt)) &&
        !['setState', 'push', 'pop', 'add', 'set', 'delete', 'log', 'warn', 'error'].includes(callee)
      ) {
        flushSteps();
        const cId = b.addNode('call', rawStmtText, lineOf(stmt), {
          code: rawStmtText,
          endLine: endLineOf(stmt),
          calleeName: callee,
        });
        b.connectAll(cur, cId);
        cur = [{ id: cId }];
        continue;
      }

      // Merge consecutive simple assignments/declarations into one compact step node
      if (!pendingSteps) {
        pendingSteps = {
          lines: [shortText(rawStmtText, 38)],
          startLine: lineOf(stmt),
          endLine: endLineOf(stmt),
        };
      } else {
        pendingSteps.lines.push(shortText(rawStmtText, 38));
        pendingSteps.endLine = endLineOf(stmt);
        if (pendingSteps.lines.length >= 3) flushSteps();
      }
    }

    flushSteps();
    return cur;
  }

  function processSingle(stmt: ts.Statement, incoming: ExitRef[]): ExitRef[] {
    if (ts.isBlock(stmt)) return processStatements(stmt.statements, incoming);
    return processStatements([stmt], incoming);
  }

  if (ts.isBlock(body)) {
    processStatements(body.statements, [{ id: entryId }]);
  } else {
    const retId = b.addNode('return', `=> ${textOf(body)}`, lineOf(body), {
      code: textOf(body),
      calleeName: findPrimaryCall(body),
    });
    b.connect(entryId, retId, 'normal');
  }

  const summary = `L${startLine}-L${endLine} · ${b.branchCount} 个分支 · ${b.loopCount} 个循环`;
  return {
    id: fnId,
    filePath,
    name,
    qualifiedName,
    startLine,
    endLine,
    summary,
    branchCount: b.branchCount,
    loopCount: b.loopCount,
    nodes: b.nodes,
    edges: b.edges,
    source: 'static',
  };
}

function extractTsFileLogic(filePath: string, source: string, ext: string): FunctionLogicFlow[] {
  const scriptKind =
    ext === '.tsx'
      ? ts.ScriptKind.TSX
      : ext === '.jsx'
        ? ts.ScriptKind.JSX
        : ext === '.js' || ext === '.mjs' || ext === '.cjs'
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKind);
  const fns: FunctionLogicFlow[] = [];

  const visit = (node: ts.Node, className?: string) => {
    if (fns.length >= MAX_FUNCTIONS_PER_FILE) return;

    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      fns.push(extractTsFunctionCfg(filePath, sf, node.name.text, node.name.text, node, node.body));
      return;
    }

    if (ts.isClassDeclaration(node) && node.name) {
      const cName = node.name.text;
      for (const m of node.members) {
        if (fns.length >= MAX_FUNCTIONS_PER_FILE) break;
        if (ts.isMethodDeclaration(m) && m.body && ts.isIdentifier(m.name)) {
          fns.push(
            extractTsFunctionCfg(filePath, sf, m.name.text, `${cName}.${m.name.text}`, m, m.body)
          );
        }
      }
      return;
    }

    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (fns.length >= MAX_FUNCTIONS_PER_FILE) break;
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) &&
          decl.initializer.body
        ) {
          const lineSpan =
            sf.getLineAndCharacterOfPosition(decl.initializer.getEnd()).line -
            sf.getLineAndCharacterOfPosition(decl.initializer.getStart(sf)).line;
          if (lineSpan >= 2 || ts.isBlock(decl.initializer.body)) {
            fns.push(
              extractTsFunctionCfg(
                filePath,
                sf,
                decl.name.text,
                decl.name.text,
                decl,
                decl.initializer.body
              )
            );
          }
        }
      }
      return;
    }

    if (ts.isExportAssignment(node) && ts.isFunctionExpression(node.expression) && node.expression.body) {
      fns.push(
        extractTsFunctionCfg(filePath, sf, 'default', 'default', node.expression, node.expression.body)
      );
      return;
    }

    ts.forEachChild(node, (child) => visit(child, className));
  };

  visit(sf);

  if (fns.length === 0 && sf.statements.length > 0) {
    const fakeBlock = ts.factory.createBlock(sf.statements);
    // Use real source lines by parsing top-level statements directly
    const b = new CfgBuilder(`${filePath}::top`);
    const entryId = b.addNode('entry', `入口 · ${path.posix.basename(filePath)}`, 1);
    let prev = entryId;
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) {
        continue;
      }
      if (b.isFull) break;
      const ln = sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1;
      const txt = st.getText(sf).replace(/\s+/g, ' ').trim();
      const id = b.addNode(
        ts.isIfStatement(st) ? 'branch' : 'step',
        txt,
        ln,
        { code: txt, calleeName: findPrimaryCall(st) }
      );
      b.connect(prev, id);
      prev = id;
    }
    void fakeBlock;
    if (b.nodes.length > 1) {
      fns.push({
        id: `${filePath}::fn:<top>@1`,
        filePath,
        name: '<顶层逻辑>',
        qualifiedName: '<顶层逻辑>',
        startLine: 1,
        endLine: source.split(/\r?\n/).length,
        summary: `顶层执行逻辑 · ${b.branchCount} 个分支`,
        branchCount: b.branchCount,
        loopCount: b.loopCount,
        nodes: b.nodes,
        edges: b.edges,
        source: 'static',
      });
    }
  }

  return fns;
}

/** Indentation-based CFG parser for Python / GDScript */
function extractIndentFileLogic(filePath: string, source: string): FunctionLogicFlow[] {
  const lines = source.split(/\r?\n/);
  const fns: FunctionLogicFlow[] = [];
  const fnRe = /^(\s*)(?:async\s+)?(?:def|func)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/;

  const indentOf = (ln: string) => {
    let n = 0;
    for (const ch of ln) {
      if (ch === ' ') n++;
      else if (ch === '\t') n += 4;
      else break;
    }
    return n;
  };

  for (let i = 0; i < lines.length && fns.length < MAX_FUNCTIONS_PER_FILE; i++) {
    const m = fnRe.exec(lines[i]);
    if (!m) continue;
    const baseIndent = indentOf(lines[i]);
    const name = m[2];
    const startLine = i + 1;

    let endIdx = i + 1;
    while (endIdx < lines.length) {
      const t = lines[endIdx].trim();
      if (t && !t.startsWith('#') && indentOf(lines[endIdx]) <= baseIndent) break;
      endIdx++;
    }
    const fnId = `${filePath}::fn:${name}@${startLine}`;
    const b = new CfgBuilder(fnId);
    const entryId = b.addNode('entry', `入口 · ${name}()`, startLine, { code: lines[i].trim() });

    const parseRange = (from: number, to: number, incoming: ExitRef[]): ExitRef[] => {
      let cur = incoming;
      let idx = from;
      while (idx < to && cur.length > 0 && !b.isFull) {
        const raw = lines[idx];
        const t = raw.trim();
        if (!t || t.startsWith('#') || t.startsWith('"""') || t.startsWith("'''")) {
          idx++;
          continue;
        }
        const curIndent = indentOf(raw);
        let blockEnd = idx + 1;
        while (blockEnd < to) {
          const bt = lines[blockEnd].trim();
          if (bt && !bt.startsWith('#') && indentOf(lines[blockEnd]) <= curIndent) break;
          blockEnd++;
        }

        if (/^(if|elif|match)\b/.test(t)) {
          const brId = b.addNode('branch', t.replace(/:$/, ''), idx + 1, { code: t });
          b.connectAll(cur, brId);
          const bodyExits = parseRange(idx + 1, blockEnd, [{ id: brId, kind: 'true', label: '是' }]);

          // Check optional matching `else:` or `elif`
          let nextIdx = blockEnd;
          while (nextIdx < to && (!lines[nextIdx].trim() || lines[nextIdx].trim().startsWith('#'))) {
            nextIdx++;
          }
          let elseExits: ExitRef[] = [{ id: brId, kind: 'false', label: '否' }];
          if (nextIdx < to && indentOf(lines[nextIdx]) === curIndent) {
            const nt = lines[nextIdx].trim();
            if (/^else\s*:/.test(nt)) {
              let eEnd = nextIdx + 1;
              while (eEnd < to) {
                const et = lines[eEnd].trim();
                if (et && !et.startsWith('#') && indentOf(lines[eEnd]) <= curIndent) break;
                eEnd++;
              }
              elseExits = parseRange(nextIdx + 1, eEnd, [{ id: brId, kind: 'false', label: '否' }]);
              blockEnd = eEnd;
            }
          }
          cur = [...bodyExits, ...elseExits];
          idx = blockEnd;
          continue;
        }

        if (/^(for|while)\b/.test(t)) {
          const loopId = b.addNode('loop', t.replace(/:$/, ''), idx + 1, {
            code: t,
            endLine: blockEnd,
          });
          b.connectAll(cur, loopId);
          const bodyExits = parseRange(idx + 1, blockEnd, [
            { id: loopId, kind: 'loop_body', label: '循环体' },
          ]);
          for (const be of bodyExits) b.connect(be.id, loopId, 'loop_back', '下一轮');
          cur = [{ id: loopId, kind: 'loop_exit', label: '结束' }];
          idx = blockEnd;
          continue;
        }

        if (/^try\s*:/.test(t)) {
          const tryId = b.addNode('try', 'try 尝试执行', idx + 1, { code: t });
          b.connectAll(cur, tryId);
          const tExits = parseRange(idx + 1, blockEnd, [{ id: tryId }]);
          let nextIdx = blockEnd;
          const allExits = [...tExits];
          while (nextIdx < to) {
            const nt = lines[nextIdx].trim();
            if (!nt || nt.startsWith('#')) {
              nextIdx++;
              continue;
            }
            if (indentOf(lines[nextIdx]) === curIndent && /^except\b/.test(nt)) {
              let eEnd = nextIdx + 1;
              while (eEnd < to) {
                const et = lines[eEnd].trim();
                if (et && !et.startsWith('#') && indentOf(lines[eEnd]) <= curIndent) break;
                eEnd++;
              }
              const cId = b.addNode('catch', nt.replace(/:$/, ''), nextIdx + 1, { code: nt });
              b.connect(tryId, cId, 'exception', '异常');
              allExits.push(...parseRange(nextIdx + 1, eEnd, [{ id: cId }]));
              blockEnd = eEnd;
              nextIdx = eEnd;
              continue;
            }
            break;
          }
          cur = allExits;
          idx = blockEnd;
          continue;
        }

        if (/^return\b/.test(t)) {
          const rId = b.addNode('return', t, idx + 1, { code: t });
          b.connectAll(cur, rId);
          return [];
        }
        if (/^raise\b/.test(t)) {
          const thId = b.addNode('throw', t, idx + 1, { code: t });
          b.connectAll(cur, thId);
          return [];
        }

        const callM = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(t);
        const id = b.addNode(callM ? 'call' : 'step', t, idx + 1, {
          code: t,
          calleeName: callM?.[1],
        });
        b.connectAll(cur, id);
        cur = [{ id }];
        idx = blockEnd;
      }
      return cur;
    };

    parseRange(i + 1, endIdx, [{ id: entryId }]);
    fns.push({
      id: fnId,
      filePath,
      name,
      qualifiedName: name,
      startLine,
      endLine: Math.max(startLine, endIdx),
      summary: `L${startLine}-L${endIdx} · ${b.branchCount} 个分支 · ${b.loopCount} 个循环`,
      branchCount: b.branchCount,
      loopCount: b.loopCount,
      nodes: b.nodes,
      edges: b.edges,
      source: 'static',
    });
  }

  return fns;
}

/** Lightweight brace-based CFG parser for Go / Rust / Java / Kotlin / C# / C++ / PHP / Swift */
function extractBraceFileLogic(filePath: string, source: string): FunctionLogicFlow[] {
  const lines = source.split(/\r?\n/);
  const fns: FunctionLogicFlow[] = [];
  const fnRe =
    /(?:func\s+(?:\([^)]+\)\s+)?|fn\s+|(?:public|private|protected|internal|static|virtual|override|async|\s)+[A-Za-z0-9_<>,[\]?]+\s+)([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:->\s*[^{]+)?\{/;

  for (let i = 0; i < lines.length && fns.length < MAX_FUNCTIONS_PER_FILE; i++) {
    const m = fnRe.exec(lines[i]);
    if (!m) continue;
    const name = m[1];
    if (['if', 'for', 'while', 'switch', 'match', 'catch', 'return'].includes(name)) continue;

    let depth = 0;
    let started = false;
    let endIdx = i;
    for (let j = i; j < lines.length; j++) {
      for (const ch of lines[j]) {
        if (ch === '{') {
          depth++;
          started = true;
        } else if (ch === '}') {
          depth--;
        }
      }
      endIdx = j;
      if (started && depth <= 0) break;
    }

    const fnId = `${filePath}::fn:${name}@${i + 1}`;
    const b = new CfgBuilder(fnId);
    const entryId = b.addNode('entry', `入口 · ${name}()`, i + 1, { code: lines[i].trim() });
    let cur: ExitRef[] = [{ id: entryId }];

    for (let j = i + 1; j < endIdx && !b.isFull; j++) {
      const t = lines[j].trim();
      if (!t || t.startsWith('//') || t === '{' || t === '}') continue;
      if (/^(if|else if|switch|match)\b/.test(t)) {
        const brId = b.addNode('branch', t.replace(/\{$/, ''), j + 1, { code: t });
        b.connectAll(cur, brId);
        cur = [{ id: brId, kind: 'true', label: '是' }, { id: brId, kind: 'false', label: '否' }];
      } else if (/^(for|while|loop)\b/.test(t)) {
        const loopId = b.addNode('loop', t.replace(/\{$/, ''), j + 1, { code: t });
        b.connectAll(cur, loopId);
        b.connect(loopId, loopId, 'loop_back', '下一轮');
        cur = [{ id: loopId, kind: 'loop_exit', label: '结束' }];
      } else if (/^try\b/.test(t)) {
        const tId = b.addNode('try', 'try', j + 1, { code: t });
        b.connectAll(cur, tId);
        cur = [{ id: tId }];
      } else if (/^catch\b/.test(t)) {
        const cId = b.addNode('catch', t.replace(/\{$/, ''), j + 1, { code: t });
        b.connectAll(cur, cId);
        cur = [{ id: cId }];
      } else if (/^return\b/.test(t)) {
        const rId = b.addNode('return', t, j + 1, { code: t });
        b.connectAll(cur, rId);
        cur = [];
      } else if (/^throw\b/.test(t)) {
        const thId = b.addNode('throw', t, j + 1, { code: t });
        b.connectAll(cur, thId);
        cur = [];
      } else {
        const callM = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(t);
        if (callM && !['if', 'for', 'while', 'switch'].includes(callM[1])) {
          const cId = b.addNode('call', t, j + 1, { code: t, calleeName: callM[1] });
          b.connectAll(cur, cId);
          cur = [{ id: cId }];
        }
      }
    }

    fns.push({
      id: fnId,
      filePath,
      name,
      qualifiedName: name,
      startLine: i + 1,
      endLine: endIdx + 1,
      summary: `L${i + 1}-L${endIdx + 1} · ${b.branchCount} 个分支 · ${b.loopCount} 个循环`,
      branchCount: b.branchCount,
      loopCount: b.loopCount,
      nodes: b.nodes,
      edges: b.edges,
      source: 'static',
    });
    i = endIdx;
  }

  return fns;
}

export async function extractFileLogicGraph(
  repoPath: string,
  filePath: string
): Promise<FileLogicGraph> {
  const resolvedRoot = path.resolve(repoPath);
  const absTarget = path.resolve(resolvedRoot, filePath);
  if (!absTarget.startsWith(resolvedRoot + path.sep) && absTarget !== resolvedRoot) {
    throw new Error('不允许访问目标仓库之外的文件');
  }
  const source = await fs.readFile(absTarget, 'utf8');
  const contentHash = hashContent(source);
  const ext = path.posix.extname(filePath).toLowerCase();
  const lang: SupportedLanguage = detectUniversalLanguage(filePath) || 'other';

  let functions: FunctionLogicFlow[] = [];
  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'].includes(ext)) {
    functions = extractTsFileLogic(filePath, source, ext);
  } else if (ext === '.py' || ext === '.pyi' || ext === '.gd') {
    functions = extractIndentFileLogic(filePath, source);
  } else {
    functions = extractBraceFileLogic(filePath, source);
  }

  // Build intra-file call graph across extracted functions
  const fnByName = new Map<string, FunctionLogicFlow>();
  for (const fn of functions) {
    if (!fnByName.has(fn.name)) fnByName.set(fn.name, fn);
  }

  const functionCalls: Array<{ source: string; target: string; label?: string }> = [];
  const seenCalls = new Set<string>();
  for (const fn of functions) {
    for (const node of fn.nodes) {
      if (!node.calleeName) continue;
      const calleeFn = fnByName.get(node.calleeName);
      if (!calleeFn || calleeFn.id === fn.id) continue;
      const key = `${fn.id}->${calleeFn.id}`;
      if (seenCalls.has(key)) continue;
      seenCalls.add(key);
      functionCalls.push({
        source: fn.id,
        target: calleeFn.id,
        label: `调用 ${calleeFn.name}()`,
      });
    }
  }

  return {
    filePath,
    fileName: path.posix.basename(filePath),
    language: lang,
    contentHash,
    functions,
    functionCalls,
  };
}
