import path from 'node:path';
import type {
  DependencyEdge,
  FileMetrics,
  FileNode,
  HealthDelta,
  InternalCallEdge,
  ModuleCluster,
  RepoHealthSummary,
  SymbolMetrics,
  SymbolNode,
} from '../../shared/types.js';
import type { RawFileAnalysis, RawImport, RawSymbol } from './jsAnalyzer.js';
import { isNonCodeFile } from './universalAnalyzer.js';

/**
 * Score a single symbol (function/method/class) on 0..100 Shishan (spaghetti) scale.
 */
export function scoreSymbol(raw: RawSymbol): SymbolMetrics {
  let score = 0;
  const reasons: string[] = [];

  if (raw.kind === 'variable') {
    const highSec = raw.findings.filter((f) => f.severity === 'high').length;
    if (highSec > 0) {
      score += 45;
      reasons.push('关键变量存在高危安全隐患（如硬编码密钥）');
    }
    return {
      loc: raw.loc,
      cyclomatic: 1,
      maxNesting: 0,
      paramCount: 0,
      shishanScore: Math.min(100, score),
      reasons,
    };
  }

  if (raw.kind !== 'class') {
    if (raw.cyclomatic > 15) {
      score += 36;
      reasons.push(`圈复杂度极高 (${raw.cyclomatic})`);
    } else if (raw.cyclomatic > 10) {
      score += 22;
      reasons.push(`圈复杂度偏高 (${raw.cyclomatic})`);
    } else if (raw.cyclomatic > 6) {
      score += 10;
    }

    if (raw.maxNesting >= 5) {
      score += 24;
      reasons.push(`嵌套过深 (${raw.maxNesting}层)`);
    } else if (raw.maxNesting >= 4) {
      score += 14;
      reasons.push(`嵌套较深 (${raw.maxNesting}层)`);
    }

    if (raw.loc > 100) {
      score += 24;
      reasons.push(`超长函数 (${raw.loc}行)`);
    } else if (raw.loc > 60) {
      score += 14;
      reasons.push(`函数偏长 (${raw.loc}行)`);
    }

    if (raw.paramCount >= 7) {
      score += 16;
      reasons.push(`参数过多 (${raw.paramCount}个)`);
    } else if (raw.paramCount >= 5) {
      score += 8;
      reasons.push(`参数偏多 (${raw.paramCount}个)`);
    }
  } else {
    if (raw.loc > 300) {
      score += 28;
      reasons.push(`上帝类 (${raw.loc}行)`);
    } else if (raw.loc > 180) {
      score += 14;
      reasons.push(`类体积偏大 (${raw.loc}行)`);
    }
    if (raw.paramCount > 15) {
      score += 18;
      reasons.push(`方法过多 (${raw.paramCount}个)`);
    }
  }

  const highSec = raw.findings.filter((f) => f.severity === 'high').length;
  const lazy = raw.findings.filter((f) => f.category === 'laziness').length;
  if (highSec > 0) {
    score += Math.min(30, highSec * 18);
    reasons.push(`存在 ${highSec} 处高危安全/异常隐患`);
  }
  if (lazy > 0) {
    score += Math.min(20, lazy * 10);
    reasons.push(`存在 ${lazy} 处偷懒/占位代码`);
  }

  return {
    loc: raw.loc,
    cyclomatic: raw.cyclomatic,
    maxNesting: raw.maxNesting,
    paramCount: raw.paramCount,
    shishanScore: Math.min(100, Math.round(score)),
    reasons,
  };
}

/**
 * Resolve Python imports to normalized posix file paths within the repository.
 */
export function resolvePythonImports(
  filePath: string,
  imports: RawImport[],
  allFileSet: Set<string>
): string[] {
  const resolved = new Set<string>();
  const fileDir = path.posix.dirname(filePath);

  // Detect potential source roots like "src" or "app"
  const prefixes = [''];
  for (const candidate of allFileSet) {
    if (candidate.startsWith('src/')) {
      prefixes.push('src');
      break;
    }
  }

  const tryMatchModulePath = (modParts: string[]): string | null => {
    const clean = modParts.filter(Boolean);
    if (clean.length === 0) return null;
    const joined = clean.join('/');
    for (const prefix of prefixes) {
      const base = prefix ? `${prefix}/${joined}` : joined;
      if (allFileSet.has(`${base}.py`)) return `${base}.py`;
      if (allFileSet.has(`${base}/__init__.py`)) return `${base}/__init__.py`;
    }
    return null;
  };

  for (const imp of imports) {
    if (imp.level > 0) {
      // Relative import: level 1 = same dir, level 2 = parent dir, etc.
      let baseDir = fileDir === '.' ? '' : fileDir;
      for (let up = 1; up < imp.level; up++) {
        baseDir = path.posix.dirname(baseDir);
        if (baseDir === '.') baseDir = '';
      }
      const baseParts = baseDir ? baseDir.split('/') : [];
      const modParts = imp.module ? imp.module.split('.') : [];
      const direct = tryMatchModulePath([...baseParts, ...modParts]);
      if (direct && direct !== filePath) {
        resolved.add(direct);
      }
      // Also check `from . import foo` where foo is a sibling module
      for (const name of imp.names) {
        if (name === '*') continue;
        const sub = tryMatchModulePath([...baseParts, ...modParts, name]);
        if (sub && sub !== filePath) {
          resolved.add(sub);
        }
      }
    } else {
      const modParts = imp.module ? imp.module.split('.') : [];
      const direct = tryMatchModulePath(modParts);
      if (direct && direct !== filePath) {
        resolved.add(direct);
      } else if (imp.kind === 'from') {
        for (const name of imp.names) {
          if (name === '*') continue;
          const sub = tryMatchModulePath([...modParts, name]);
          if (sub && sub !== filePath) {
            resolved.add(sub);
          }
        }
      }
      // Try progressively shorter module prefixes (e.g. from pkg.sub.mod import sym -> pkg/sub.py)
      if (!direct && modParts.length > 1) {
        const parent = tryMatchModulePath(modParts.slice(0, -1));
        if (parent && parent !== filePath) {
          resolved.add(parent);
        }
      }
    }
  }

  return Array.from(resolved);
}

/**
 * Resolve JS/TS relative imports to normalized posix file paths.
 */
export function resolveJsImports(
  filePath: string,
  imports: RawImport[],
  allFileSet: Set<string>
): string[] {
  const resolved = new Set<string>();
  const dir = path.posix.dirname(filePath);
  const exts = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

  for (const imp of imports) {
    if (!imp.module.startsWith('.')) continue;
    const rawTarget = path.posix.normalize(path.posix.join(dir, imp.module)).replace(/\.(js|jsx|ts|tsx)$/, '');
    for (const ext of exts) {
      const cand = `${rawTarget}${ext}`;
      if (allFileSet.has(cand) && cand !== filePath) {
        resolved.add(cand);
        break;
      }
    }
  }

  return Array.from(resolved);
}

/**
 * Find circular dependency chains using Tarjan's Strongly Connected Components algorithm.
 */
export function findCircularDependencies(
  nodeIds: string[],
  edges: Array<{ source: string; target: string }>
): { chains: string[][]; nodesInCycles: Set<string>; cycleEdgeIds: Set<string> } {
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) adj.set(id, []);
  for (const e of edges) {
    adj.get(e.source)?.push(e.target);
  }

  let index = 0;
  const stack: string[] = [];
  const onStack = new Set<string>();
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const sccs: string[][] = [];

  function strongConnect(v: string) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) || []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      if (component.length > 1) {
        sccs.push(component.reverse());
      }
    }
  }

  for (const id of nodeIds) {
    if (!indices.has(id)) {
      strongConnect(id);
    }
  }

  const nodesInCycles = new Set<string>();
  const cycleEdgeIds = new Set<string>();
  for (const scc of sccs) {
    const sccSet = new Set(scc);
    for (const n of scc) nodesInCycles.add(n);
    for (const e of edges) {
      if (sccSet.has(e.source) && sccSet.has(e.target)) {
        cycleEdgeIds.add(`${e.source}->${e.target}`);
      }
    }
  }

  return { chains: sccs, nodesInCycles, cycleEdgeIds };
}

/**
 * Build internal call edges for a file (Level 2 drill-down graph).
 */
export function buildInternalEdges(
  raw: RawFileAnalysis,
  symbols: SymbolNode[],
  resolvedImports: string[]
): InternalCallEdge[] {
  const edges: InternalCallEdge[] = [];
  const seen = new Set<string>();

  const byQName = new Map<string, SymbolNode>();
  const bySimpleName = new Map<string, SymbolNode>();
  for (const sym of symbols) {
    byQName.set(sym.qualifiedName, sym);
    if (!bySimpleName.has(sym.name)) {
      bySimpleName.set(sym.name, sym);
    }
  }

  // Link class -> methods structurally so class drill-down looks crisp
  for (const sym of symbols) {
    if (sym.parentClass) {
      const parent = byQName.get(sym.parentClass);
      if (parent) {
        const eid = `${parent.id}=>${sym.id}`;
        if (!seen.has(eid)) {
          seen.add(eid);
          edges.push({
            id: eid,
            source: parent.id,
            target: sym.id,
            targetLabel: sym.kind === 'variable' ? '状态变量' : '包含方法',
            edgeKind: 'contains',
            isExternal: false,
            diffStatus: sym.diffStatus,
          });
        }
      }
    }
  }

  const aliasMap = raw.importAliasMap || {};

  // Map module short name -> resolved local file
  const modToFile = new Map<string, string>();
  for (const targetFile of resolvedImports) {
    const base = path.posix.basename(targetFile, path.posix.extname(targetFile));
    modToFile.set(base, targetFile);
    const modPath = targetFile.replace(/\.py$/, '').replace(/\/__init__$/, '').replace(/\//g, '.');
    modToFile.set(modPath, targetFile);
  }

  for (const sym of symbols) {
    for (const callee of sym.calls) {
      if (callee === sym.name || callee === sym.qualifiedName) continue;

      const localTarget = byQName.get(callee) || bySimpleName.get(callee);
      if (localTarget && localTarget.id !== sym.id) {
        const eid = `${sym.id}->${localTarget.id}`;
        if (!seen.has(eid)) {
          seen.add(eid);
          edges.push({
            id: eid,
            source: sym.id,
            target: localTarget.id,
            targetLabel: '调用',
            edgeKind: 'calls',
            isExternal: false,
            diffStatus: 'unchanged',
          });
        }
        continue;
      }

      // Check if callee refers to an imported local module/symbol
      const rootName = callee.split('.')[0];
      const importedTarget = Object.prototype.hasOwnProperty.call(aliasMap, rootName)
        ? aliasMap[rootName]
        : undefined;
      if (typeof importedTarget === 'string' && importedTarget) {
        const cleaned = importedTarget.replace(/^\.+/, '');
        let matchedFile: string | undefined;
        for (const [modKey, fpath] of modToFile.entries()) {
          if (cleaned === modKey || cleaned.startsWith(`${modKey}.`) || modKey.endsWith(`.${cleaned}`)) {
            matchedFile = fpath;
            break;
          }
        }
        if (matchedFile) {
          const extNodeId = `external::${matchedFile}::${callee}`;
          const eid = `${sym.id}->${extNodeId}`;
          if (!seen.has(eid)) {
            seen.add(eid);
            edges.push({
              id: eid,
              source: sym.id,
              target: extNodeId,
              targetLabel: callee,
              edgeKind: 'external',
              isExternal: true,
              externalFile: matchedFile,
              diffStatus: 'unchanged',
            });
          }
        }
      }
    }
  }

  return edges;
}

/**
 * Compute file-level Shishan score & health metrics after coupling & cycles are known.
 */
export function computeFileMetrics(
  raw: RawFileAnalysis,
  symbols: SymbolNode[],
  fanIn: number,
  fanOut: number,
  inCycle: boolean
): FileMetrics {
  const funcs = symbols.filter((s) => s.kind !== 'class' && s.kind !== 'variable');
  const classes = symbols.filter((s) => s.kind === 'class');
  const vars = symbols.filter((s) => s.kind === 'variable');

  const avgComplexity =
    funcs.length > 0
      ? Number((funcs.reduce((acc, f) => acc + f.metrics.cyclomatic, 0) / funcs.length).toFixed(2))
      : 1;
  const maxComplexity = funcs.length > 0 ? Math.max(...funcs.map((f) => f.metrics.cyclomatic)) : 1;
  const maxNesting = funcs.length > 0 ? Math.max(...funcs.map((f) => f.metrics.maxNesting)) : 0;
  const instability = fanIn + fanOut > 0 ? Number((fanOut / (fanIn + fanOut)).toFixed(2)) : 0;

  let score = 0;
  const reasons: string[] = [];

  // Pure docs / non-code text files should never trigger fake "Shishan" code-complexity alarms
  if (isNonCodeFile(raw.filePath)) {
    return {
      loc: raw.loc,
      codeLines: raw.codeLines,
      symbolCount: symbols.length,
      classCount: classes.length,
      functionCount: funcs.length,
      variableCount: vars.length,
      avgComplexity: 1,
      maxComplexity: 1,
      maxNesting: 0,
      fanIn,
      fanOut,
      instability,
      inCycle: false,
      shishanScore: 0,
      shishanLevel: 'healthy',
      shishanReasons: [],
    };
  }

  // 1. Complexity penalty (calibrated so normal code stays green/calm and only true outliers turn red)
  if (maxComplexity >= 24) {
    score += 34;
    reasons.push(`极高圈复杂度 (峰值 ${maxComplexity})`);
  } else if (maxComplexity >= 16) {
    score += 22;
    reasons.push(`圈复杂度偏高 (峰值 ${maxComplexity})`);
  } else if (maxComplexity >= 11) {
    score += 10;
  }

  if (avgComplexity >= 9) {
    score += 14;
    reasons.push(`平均复杂度过高 (${avgComplexity})`);
  } else if (avgComplexity >= 6.5) {
    score += 6;
  }

  // 2. Nesting depth penalty
  if (maxNesting >= 6) {
    score += 18;
    reasons.push(`嵌套层级过深 (${maxNesting}层)`);
  } else if (maxNesting >= 5) {
    score += 10;
    reasons.push(`存在深层嵌套 (${maxNesting}层)`);
  }

  // 3. God-file size penalty
  if (raw.loc >= 700) {
    score += 22;
    reasons.push(`超大文件 (${raw.loc}行)`);
  } else if (raw.loc >= 450) {
    score += 11;
    reasons.push(`文件偏大 (${raw.loc}行)`);
  }

  // 4. Coupling penalty
  if (fanOut >= 10) {
    score += 18;
    reasons.push(`对外依赖过多 (${fanOut} 个文件)`);
  } else if (fanOut >= 7) {
    score += 8;
    reasons.push(`对外耦合偏高 (${fanOut} 个依赖)`);
  }

  if (fanIn >= 10 && maxComplexity >= 14) {
    score += 10;
    reasons.push(`高核心被依赖点 (${fanIn} 处引用) 且内部复杂`);
  }

  // 5. Circular dependency heavy penalty
  if (inCycle) {
    score += 28;
    reasons.push('处于循环依赖环中');
  }

  // 6. Security & laziness penalties
  const highFindings = raw.findings.filter((f) => f.severity === 'high').length;
  const lazyFindings = raw.findings.filter((f) => f.category === 'laziness').length;
  if (highFindings > 0) {
    score += Math.min(28, highFindings * 15);
    reasons.push(`发现 ${highFindings} 处高危安全/异常隐患`);
  }
  if (lazyFindings >= 3) {
    score += Math.min(18, lazyFindings * 5);
    reasons.push(`发现 ${lazyFindings} 处偷懒/占位代码`);
  } else if (lazyFindings >= 1) {
    score += lazyFindings * 4;
  }

  const finalScore = Math.min(100, Math.round(score));
  const shishanLevel: FileMetrics['shishanLevel'] =
    finalScore >= 65 ? 'danger' : finalScore >= 38 ? 'warning' : 'healthy';

  return {
    loc: raw.loc,
    codeLines: raw.codeLines,
    symbolCount: symbols.length,
    classCount: classes.length,
    functionCount: funcs.length,
    variableCount: vars.length,
    avgComplexity,
    maxComplexity,
    maxNesting,
    fanIn,
    fanOut,
    instability,
    inCycle,
    shishanScore: finalScore,
    shishanLevel,
    shishanReasons: reasons,
  };
}

/**
 * Aggregate repository-wide health summary & module clusters.
 */
export function buildHealthAndClusters(
  files: FileNode[],
  edges: DependencyEdge[],
  circularChains: string[][]
): { health: RepoHealthSummary; clusters: ModuleCluster[] } {
  const activeFiles = files.filter((f) => f.diffStatus !== 'deleted');
  const totalFiles = activeFiles.length;
  const totalLoc = activeFiles.reduce((s, f) => s + f.metrics.loc, 0);
  const totalSymbols = activeFiles.reduce((s, f) => s + f.metrics.symbolCount, 0);

  const avgComplexity =
    totalFiles > 0
      ? Number(
          (activeFiles.reduce((s, f) => s + f.metrics.avgComplexity, 0) / totalFiles).toFixed(2)
        )
      : 0;
  const maxComplexity =
    totalFiles > 0 ? Math.max(...activeFiles.map((f) => f.metrics.maxComplexity)) : 0;

  const avgCoupling =
    totalFiles > 0
      ? Number((activeFiles.reduce((s, f) => s + f.metrics.fanOut, 0) / totalFiles).toFixed(2))
      : 0;
  const maxCoupling = totalFiles > 0 ? Math.max(...activeFiles.map((f) => f.metrics.fanOut)) : 0;

  const dangerFiles = activeFiles
    .filter((f) => f.metrics.shishanLevel === 'danger')
    .sort((a, b) => b.metrics.shishanScore - a.metrics.shishanScore)
    .map((f) => f.id);
  const warningFiles = activeFiles
    .filter((f) => f.metrics.shishanLevel === 'warning')
    .sort((a, b) => b.metrics.shishanScore - a.metrics.shishanScore)
    .map((f) => f.id);

  // Weighted overall shishan score: average + top-3 hotspot boost + circular dependency penalty
  const avgFileScore =
    totalFiles > 0
      ? activeFiles.reduce((s, f) => s + f.metrics.shishanScore, 0) / totalFiles
      : 0;
  const topScores = [...activeFiles]
    .sort((a, b) => b.metrics.shishanScore - a.metrics.shishanScore)
    .slice(0, 3);
  const topAvg =
    topScores.length > 0
      ? topScores.reduce((s, f) => s + f.metrics.shishanScore, 0) / topScores.length
      : 0;
  const overallShishanScore = Math.min(
    100,
    Math.round(avgFileScore * 0.55 + topAvg * 0.35 + circularChains.length * 8)
  );

  let securityFindingsCount = 0;
  let lazinessFindingsCount = 0;
  for (const f of activeFiles) {
    for (const finding of f.findings) {
      if (finding.category === 'security') securityFindingsCount++;
      if (finding.category === 'laziness') lazinessFindingsCount++;
    }
  }

  // Group into directory clusters
  const dirMap = new Map<string, FileNode[]>();
  for (const f of activeFiles) {
    const dir = f.directory || '(root)';
    if (!dirMap.has(dir)) dirMap.set(dir, []);
    dirMap.get(dir)!.push(f);
  }

  const clusters: ModuleCluster[] = Array.from(dirMap.entries())
    .map(([dir, list]) => ({
      id: dir,
      name: dir === '(root)' ? '根目录' : dir,
      fileIds: list.map((f) => f.id),
      avgShishan: Math.round(list.reduce((s, f) => s + f.metrics.shishanScore, 0) / list.length),
      maxShishan: Math.max(...list.map((f) => f.metrics.shishanScore)),
      totalLoc: list.reduce((s, f) => s + f.metrics.loc, 0),
      modifiedCount: list.filter((f) => f.diffStatus !== 'unchanged').length,
    }))
    .sort((a, b) => b.maxShishan - a.maxShishan);

  // Silence unused edges warning by keeping parameter for future cluster-edge stats
  void edges;

  return {
    health: {
      totalFiles,
      totalLoc,
      totalSymbols,
      avgComplexity,
      maxComplexity,
      avgCoupling,
      maxCoupling,
      circularChains,
      overallShishanScore,
      dangerFiles,
      warningFiles,
      securityFindingsCount,
      lazinessFindingsCount,
    },
    clusters,
  };
}

/**
 * Compute before -> after health delta between a baseline graph and the current graph.
 */
export function computeHealthDelta(
  prevHealth: RepoHealthSummary,
  currHealth: RepoHealthSummary,
  prevFileMap: Map<string, { shishanScore: number }>,
  currFiles: FileNode[]
): HealthDelta {
  const degradedFiles: HealthDelta['degradedFiles'] = [];
  const improvedFiles: HealthDelta['improvedFiles'] = [];

  for (const f of currFiles) {
    if (f.diffStatus === 'deleted') continue;
    const prev = prevFileMap.get(f.id);
    const prevScore = prev ? prev.shishanScore : 0;
    const delta = f.metrics.shishanScore - prevScore;
    if (delta >= 5 || (!prev && f.metrics.shishanScore >= 40)) {
      degradedFiles.push({
        filePath: f.id,
        previousScore: prevScore,
        currentScore: f.metrics.shishanScore,
        delta,
        reasons: f.metrics.shishanReasons,
      });
    } else if (prev && delta <= -5) {
      improvedFiles.push({
        filePath: f.id,
        previousScore: prevScore,
        currentScore: f.metrics.shishanScore,
        delta,
      });
    }
  }

  degradedFiles.sort((a, b) => b.delta - a.delta);
  improvedFiles.sort((a, b) => a.delta - b.delta);

  return {
    avgComplexityDelta: Number((currHealth.avgComplexity - prevHealth.avgComplexity).toFixed(2)),
    maxComplexityDelta: currHealth.maxComplexity - prevHealth.maxComplexity,
    avgCouplingDelta: Number((currHealth.avgCoupling - prevHealth.avgCoupling).toFixed(2)),
    overallShishanDelta: currHealth.overallShishanScore - prevHealth.overallShishanScore,
    newCircularChains: currHealth.circularChains.length - prevHealth.circularChains.length,
    degradedFiles,
    improvedFiles,
  };
}
