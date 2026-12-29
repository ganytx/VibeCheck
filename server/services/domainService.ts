import path from 'node:path';
import type {
  DependencyEdge,
  DomainEdge,
  FileNode,
  FunctionalDomain,
  InternalCallEdge,
  SymbolGroup,
  SymbolGroupEdge,
  SymbolNode,
} from '../../shared/types.js';
import { findCircularDependencies } from '../analyzers/scoring.js';
import { isNonCodeFile } from '../analyzers/universalAnalyzer.js';

interface DomainRule {
  id: string;
  name: string;
  summary: string;
  category: FunctionalDomain['category'];
  match: (f: FileNode) => boolean;
}

const SEMANTIC_RULES: DomainRule[] = [
  {
    id: 'domain-docs',
    name: '文档与非代码文件',
    summary: '存放项目文档、说明、许可证、忽略规则及其他非代码文本文件',
    category: 'infra',
    match: (f) => isNonCodeFile(f.id),
  },
  {
    id: 'domain-ui',
    name: '前端界面与交互渲染',
    summary: '负责页面布局、画布星图渲染、交互组件与样式呈现',
    category: 'ui',
    match: (f) =>
      /\.(tsx|jsx|vue|svelte|css|html)$/i.test(f.id) ||
      /(^|\/)(components|pages|views|ui|frontend|client)(\/|$)/i.test(f.id) ||
      /(palette|theme|style|api\.ts)$/i.test(f.id),
  },
  {
    id: 'domain-infra',
    name: '桌面壳与工程配置',
    summary: '负责桌面窗口外壳、构建工具、依赖清单与运行配置',
    category: 'infra',
    match: (f) =>
      /(^|\/)(electron|build|scripts|config|deploy|docker)(\/|$)/i.test(f.id) ||
      f.language === 'config' ||
      /^(vite|webpack|tsconfig|package|eslint|prettier|pyproject|setup|cargo|makefile|dockerfile)/i.test(
        path.posix.basename(f.id)
      ),
  },
  {
    id: 'domain-ai',
    name: 'AI / LLM 智能体与审查',
    summary: '负责调用大模型、执行语义建图、代码核验与智能问答',
    category: 'ai',
    match: (f) =>
      /(llm|agent|audit|prompt|openai|gemini|claude|(^|\/|_)ai([_-]|$))/i.test(f.id),
  },
  {
    id: 'domain-storage',
    name: '数据持久化与历史存储',
    summary: '负责本地/数据库读写、快照缓存、历史记录与仓库层',
    category: 'data',
    match: (f) =>
      !/(demo)/i.test(f.id) &&
      /(storage|store|repository|repositories|_repo\.|db|database|cache|persist|snapshot|(^|\/)models?(\/|$)|schema)/i.test(
        f.id
      ),
  },
  {
    id: 'domain-analyzer',
    name: '代码解析与静态分析引擎',
    summary: '负责 AST 语法解析、依赖提取、复杂度与健康度计算',
    category: 'engine',
    match: (f) => /(analyz|parser|ast|scor|metric|lint|scanner|compiler)/i.test(f.id),
  },
  {
    id: 'domain-shared',
    name: '共享类型与基础工具',
    summary: '提供跨模块共享的数据契约、类型定义与通用工具函数',
    category: 'shared',
    match: (f) =>
      /(^|\/)(shared|types|common|utils|helpers|lib|constants)(\/|$)/i.test(f.id) ||
      /types\.(ts|py)$/i.test(f.id),
  },
  {
    id: 'domain-api',
    name: '服务编排与接口调度',
    summary: '负责后端路由接入、Git 增量调度与核心业务流程编排',
    category: 'api',
    match: (f) =>
      /(^|\/)(server|api|routes|controllers|handlers|services|core|app)(\/|$)/i.test(f.id),
  },
];

/**
 * Compute DomainEdges between FunctionalDomains by aggregating underlying file edges.
 */
export function buildDomainEdges(
  domains: FunctionalDomain[],
  fileEdges: DependencyEdge[]
): DomainEdge[] {
  const fileToDomain = new Map<string, string>();
  for (const d of domains) {
    for (const fid of d.fileIds) {
      fileToDomain.set(fid, d.id);
    }
  }

  const agg = new Map<string, { source: string; target: string; weight: number; labels: Set<string> }>();
  for (const e of fileEdges) {
    if (e.diffStatus === 'deleted') continue;
    const sd = fileToDomain.get(e.source);
    const td = fileToDomain.get(e.target);
    if (!sd || !td || sd === td) continue;
    const id = `${sd}->${td}`;
    const existing = agg.get(id);
    if (existing) {
      existing.weight++;
      if (e.relation) existing.labels.add(e.relation);
    } else {
      const labels = new Set<string>();
      if (e.relation) labels.add(e.relation);
      agg.set(id, { source: sd, target: td, weight: 1, labels });
    }
  }

  const rawPairs = Array.from(agg.values());
  const { cycleEdgeIds } = findCircularDependencies(
    domains.map((d) => d.id),
    rawPairs
  );

  return rawPairs.map((item) => {
    const id = `${item.source}->${item.target}`;
    const firstLabel = Array.from(item.labels)[0];
    return {
      id,
      source: item.source,
      target: item.target,
      label: firstLabel || `${item.weight} 处调用`,
      weight: item.weight,
      isCircular: cycleEdgeIds.has(id),
    };
  });
}

function hydrateDomainMetrics(
  raw: Array<{
    id: string;
    name: string;
    summary: string;
    category: FunctionalDomain['category'];
    fileIds: string[];
    source: 'agent' | 'static';
  }>,
  fileMap: Map<string, FileNode>
): FunctionalDomain[] {
  return raw
    .filter((d) => d.fileIds.length > 0)
    .map((d) => {
      const members = d.fileIds.map((id) => fileMap.get(id)).filter((x): x is FileNode => Boolean(x));
      const avgShishan =
        members.length > 0
          ? Math.round(members.reduce((s, f) => s + f.metrics.shishanScore, 0) / members.length)
          : 0;
      const maxShishan =
        members.length > 0 ? Math.max(...members.map((f) => f.metrics.shishanScore)) : 0;
      const totalLoc = members.reduce((s, f) => s + f.metrics.loc, 0);
      const modifiedCount = members.filter((f) => f.diffStatus !== 'unchanged').length;

      return {
        ...d,
        fileIds: members.map((m) => m.id),
        avgShishan,
        maxShishan,
        totalLoc,
        modifiedCount,
      };
    })
    .filter((d) => d.fileIds.length > 0)
    .sort((a, b) => b.fileIds.length - a.fileIds.length);
}

/**
 * Group files into 4~7 crisp, human-meaningful Functional Domains (Level 0).
 * Uses semantic domain rules first; falls back to top-level directory buckets for
 * domain-specific apps (e.g. e-commerce services) so every project stays cleanly grouped.
 */
export function buildFunctionalDomains(
  files: FileNode[],
  fileEdges: DependencyEdge[],
  cachedAgentDomains?: Array<{
    id: string;
    name: string;
    summary: string;
    category?: FunctionalDomain['category'];
    fileIds: string[];
  }>
): { domains: FunctionalDomain[]; domainEdges: DomainEdge[] } {
  const activeFiles = files.filter((f) => f.diffStatus !== 'deleted');
  const fileMap = new Map<string, FileNode>(activeFiles.map((f) => [f.id, f]));

  // 1. If Agent has explicitly grouped domains and covers >= 50% of active files, use & smartly assign new files!
  if (cachedAgentDomains && cachedAgentDomains.length >= 2) {
    const assigned = new Set<string>();
    const agentRaw = cachedAgentDomains.map((d, idx) => {
      const validIds = d.fileIds.filter((fid) => fileMap.has(fid) && !assigned.has(fid));
      validIds.forEach((fid) => assigned.add(fid));
      return {
        id: d.id || `agent-domain-${idx + 1}`,
        name: d.name,
        summary: d.summary,
        category: d.category || ('feature' as const),
        fileIds: validIds,
        source: 'agent' as 'agent' | 'static',
      };
    });

    // Smartly assign any newly added files into the best matching existing domain by:
    // (a) import/dependency neighbors, (b) same directory siblings, (c) semantic category rule.
    // Avoid dumping new files into a generic "未归类 / 新增模块" junk drawer!
    const unassigned = activeFiles.filter((f) => !assigned.has(f.id));
    if (unassigned.length > 0 && assigned.size >= activeFiles.length * 0.4) {
      const fileToDomIdx = new Map<string, number>();
      const dirToDomCounts = new Map<string, Map<number, number>>();

      agentRaw.forEach((dom, idx) => {
        for (const fid of dom.fileIds) {
          fileToDomIdx.set(fid, idx);
          const dir = path.posix.dirname(fid);
          const map = dirToDomCounts.get(dir) || new Map<number, number>();
          map.set(idx, (map.get(idx) || 0) + 1);
          dirToDomCounts.set(dir, map);
        }
      });

      const neighborMap = new Map<string, string[]>();
      for (const e of fileEdges) {
        if (e.diffStatus === 'deleted') continue;
        const sList = neighborMap.get(e.source) || [];
        sList.push(e.target);
        neighborMap.set(e.source, sList);
        const tList = neighborMap.get(e.target) || [];
        tList.push(e.source);
        neighborMap.set(e.target, tList);
      }

      const nonCodeUnassigned: FileNode[] = [];

      for (const uf of unassigned) {
        // Keep non-code files (README, LICENSE, .gitignore, docs, etc.) cleanly separated in their own module
        if (isNonCodeFile(uf.id)) {
          nonCodeUnassigned.push(uf);
          assigned.add(uf.id);
          continue;
        }

        const scores = new Map<number, number>();
        const addScore = (idx: number, pts: number) =>
          scores.set(idx, (scores.get(idx) || 0) + pts);

        // (a) Direct import/call neighbors already in a domain
        for (const nb of neighborMap.get(uf.id) || []) {
          const domIdx = fileToDomIdx.get(nb);
          if (domIdx !== undefined) addScore(domIdx, 3);
        }

        // (b) Sibling files in the exact same directory (or parent directory)
        const dir = path.posix.dirname(uf.id);
        const dirCounts = dirToDomCounts.get(dir);
        if (dirCounts) {
          for (const [domIdx, cnt] of dirCounts.entries()) {
            addScore(domIdx, Math.min(6, cnt * 2));
          }
        }

        // (c) Semantic category alignment
        const matchedRule = SEMANTIC_RULES.find((r) => r.match(uf));
        if (matchedRule) {
          agentRaw.forEach((dom, idx) => {
            if (dom.category === matchedRule.category) addScore(idx, 2.5);
          });
        }

        let bestIdx = -1;
        let bestScore = 0;
        for (const [idx, sc] of scores.entries()) {
          if (sc > bestScore) {
            bestScore = sc;
            bestIdx = idx;
          }
        }

        if (bestIdx >= 0 && bestScore >= 2) {
          agentRaw[bestIdx].fileIds.push(uf.id);
          fileToDomIdx.set(uf.id, bestIdx);
          assigned.add(uf.id);
        } else {
          // Truly independent file with no affinity -> standalone single-file domain (rendered directly without a circle!)
          agentRaw.push({
            id: `standalone-${uf.id}`,
            name: uf.role || uf.name,
            summary: uf.aiSummary || uf.summary,
            category: matchedRule?.category || 'feature',
            fileIds: [uf.id],
            source: 'static',
          });
          assigned.add(uf.id);
        }
      }

      if (nonCodeUnassigned.length > 0) {
        const existingDocs = agentRaw.find((d) => d.id === 'domain-docs' || /文档|非代码/.test(d.name));
        if (existingDocs) {
          nonCodeUnassigned.forEach((f) => existingDocs.fileIds.push(f.id));
        } else {
          agentRaw.push({
            id: 'domain-docs',
            name: '文档与非代码文件',
            summary: '存放项目文档、说明、忽略规则及其他非代码文本文件',
            category: 'infra',
            fileIds: nonCodeUnassigned.map((f) => f.id),
            source: 'static',
          });
        }
      }
    }

    if (assigned.size >= activeFiles.length * 0.4) {
      const domains = hydrateDomainMetrics(agentRaw, fileMap);
      const domainEdges = buildDomainEdges(domains, fileEdges);
      return { domains, domainEdges };
    }
  }

  // 2. Deterministic semantic domain grouping (offline / default)
  const buckets = new Map<
    string,
    { id: string; name: string; summary: string; category: FunctionalDomain['category']; fileIds: string[] }
  >();

  for (const f of activeFiles) {
    let matchedRule: DomainRule | null = null;
    for (const rule of SEMANTIC_RULES) {
      if (rule.match(f)) {
        matchedRule = rule;
        break;
      }
    }

    if (matchedRule) {
      const existing = buckets.get(matchedRule.id);
      if (existing) {
        existing.fileIds.push(f.id);
      } else {
        buckets.set(matchedRule.id, {
          id: matchedRule.id,
          name: matchedRule.name,
          summary: matchedRule.summary,
          category: matchedRule.category,
          fileIds: [f.id],
        });
      }
    } else {
      // Group remaining by top meaningful folder segment
      const seg = f.directory === '(root)' ? 'root' : f.directory.split('/')[0];
      const bid = `domain-dir-${seg}`;
      const existing = buckets.get(bid);
      if (existing) {
        existing.fileIds.push(f.id);
      } else {
        buckets.set(bid, {
          id: bid,
          name: seg === 'root' ? '根目录核心模块' : `${seg} 业务模块`,
          summary: `位于 ${seg} 目录下的核心业务与功能实现`,
          category: 'feature',
          fileIds: [f.id],
        });
      }
    }
  }

  const domains = hydrateDomainMetrics(
    Array.from(buckets.values()).map((b) => ({ ...b, source: 'static' as const })),
    fileMap
  );
  const domainEdges = buildDomainEdges(domains, fileEdges);
  return { domains, domainEdges };
}

interface InternalSymbolRule {
  id: string;
  name: string;
  summary: string;
  match: (s: SymbolNode) => boolean;
}

const INTERNAL_SYMBOL_RULES: InternalSymbolRule[] = [
  {
    id: 'sg-state',
    name: '核心状态与配置变量',
    summary: '保存模块运行时的关键配置常量、缓存容器或对象状态字段',
    match: (s) => s.kind === 'variable',
  },
  {
    id: 'sg-validate',
    name: '校验、风控与安全检查',
    summary: '负责参数合法性检查、权限鉴权、安全规则扫描或风险拦截',
    match: (s) => /(check|valid|verify|auth|guard|risk|fraud|sec|lint|finding|audit|stub)/i.test(s.name),
  },
  {
    id: 'sg-io',
    name: '数据读写与持久化',
    summary: '负责读取、保存、缓存、查询数据或与本地/数据库交互',
    match: (s) => /(load|save|read|write|store|fetch|query|find|get|set|cache|persist|db|sql|file|snippet)/i.test(s.name),
  },
  {
    id: 'sg-parse',
    name: '解析、计算与结构转换',
    summary: '负责语法解析、指标计算、图谱组装或数据格式转换',
    match: (s) => /(parse|analyz|extract|compute|calc|score|build|format|resolve|transform|convert|count|detect|layout|hull|draw|render)/i.test(s.name),
  },
  {
    id: 'sg-lifecycle',
    name: '初始化与主流程调度',
    summary: '负责模块启动入口、对象初始化以及串联各子步骤的主控制流',
    match: (s) => /^(__init__|main|init|start|run|create|handle|process|execute|app|setup|bootstrap)/i.test(s.name),
  },
];

export function buildSymbolGroupEdges(
  groups: SymbolGroup[],
  internalEdges: InternalCallEdge[]
): SymbolGroupEdge[] {
  const symToGroup = new Map<string, string>();
  for (const g of groups) {
    for (const sid of g.symbolIds) symToGroup.set(sid, g.id);
  }

  const agg = new Map<string, { source: string; target: string; weight: number; labels: Set<string> }>();
  for (const e of internalEdges) {
    if (e.isExternal) continue;
    const sg = symToGroup.get(e.source);
    const tg = symToGroup.get(e.target);
    if (!sg || !tg || sg === tg) continue;
    const id = `${sg}->${tg}`;
    const existing = agg.get(id);
    if (existing) {
      existing.weight++;
      if (e.targetLabel) existing.labels.add(e.targetLabel);
    } else {
      const labels = new Set<string>();
      if (e.targetLabel) labels.add(e.targetLabel);
      agg.set(id, { source: sg, target: tg, weight: 1, labels });
    }
  }

  return Array.from(agg.values()).map((item) => ({
    id: `${item.source}->${item.target}`,
    source: item.source,
    target: item.target,
    label: Array.from(item.labels)[0] || `${item.weight} 处交互`,
    weight: item.weight,
  }));
}

/**
 * Group a file's internal classes, functions, methods, and key variables into 2~5
 * crisp Functional Groups (same mental model as Level 0 Project Domains!).
 */
export function buildSymbolGroups(
  symbols: SymbolNode[],
  internalEdges: InternalCallEdge[],
  cachedAgentGroups?: SymbolGroup[]
): { symbolGroups: SymbolGroup[]; symbolGroupEdges: SymbolGroupEdge[] } {
  const validSymIds = new Set(symbols.map((s) => s.id));

  if (cachedAgentGroups && cachedAgentGroups.length >= 2) {
    const assigned = new Set<string>();
    const cleaned: SymbolGroup[] = cachedAgentGroups
      .map((g, idx) => {
        const ids = g.symbolIds.filter((id) => validSymIds.has(id) && !assigned.has(id));
        ids.forEach((id) => assigned.add(id));
        return {
          id: g.id || `agent-sg-${idx + 1}`,
          name: g.name,
          summary: g.summary,
          symbolIds: ids,
          source: 'agent' as const,
        };
      })
      .filter((g) => g.symbolIds.length > 0);

    const rest = symbols.filter((s) => !assigned.has(s.id));
    if (rest.length > 0 && cleaned.length > 0) {
      cleaned.push({
        id: 'sg-other',
        name: '其他辅助定义',
        summary: '该文件内其余辅助函数、方法或变量',
        symbolIds: rest.map((s) => s.id),
        source: 'static',
      });
    }
    if (cleaned.length >= 2) {
      return {
        symbolGroups: cleaned,
        symbolGroupEdges: buildSymbolGroupEdges(cleaned, internalEdges),
      };
    }
  }

  // Deterministic static grouping: if multiple classes exist, group by class + module vars;
  // otherwise group by functional responsibility rules!
  const classes = symbols.filter((s) => s.kind === 'class');
  const buckets = new Map<string, { id: string; name: string; summary: string; symbolIds: string[] }>();

  if (classes.length >= 2) {
    for (const cls of classes) {
      buckets.set(`sg-cls-${cls.name}`, {
        id: `sg-cls-${cls.name}`,
        name: `${cls.name} 对象模块`,
        summary: cls.aiSummary || cls.summary || `围绕 ${cls.name} 类封装的方法与状态字段`,
        symbolIds: [cls.id],
      });
    }
    for (const s of symbols) {
      if (s.kind === 'class') continue;
      if (s.parentClass && buckets.has(`sg-cls-${s.parentClass}`)) {
        buckets.get(`sg-cls-${s.parentClass}`)!.symbolIds.push(s.id);
      } else if (s.kind === 'variable') {
        const key = 'sg-module-vars';
        if (!buckets.has(key)) {
          buckets.set(key, {
            id: key,
            name: '模块常量与全局状态',
            summary: '文件顶层定义的配置常量或共享变量',
            symbolIds: [],
          });
        }
        buckets.get(key)!.symbolIds.push(s.id);
      } else {
        const key = 'sg-module-funcs';
        if (!buckets.has(key)) {
          buckets.set(key, {
            id: key,
            name: '模块级功能函数',
            summary: '直接暴露在模块顶层的工具或入口函数',
            symbolIds: [],
          });
        }
        buckets.get(key)!.symbolIds.push(s.id);
      }
    }
  } else {
    for (const s of symbols) {
      let matched: InternalSymbolRule | null = null;
      for (const r of INTERNAL_SYMBOL_RULES) {
        if (r.match(s)) {
          matched = r;
          break;
        }
      }
      const key = matched ? matched.id : 'sg-core-logic';
      if (!buckets.has(key)) {
        buckets.set(key, {
          id: key,
          name: matched ? matched.name : '核心业务与辅助逻辑',
          summary: matched ? matched.summary : '实现该文件主要业务能力的函数与方法',
          symbolIds: [],
        });
      }
      buckets.get(key)!.symbolIds.push(s.id);
    }
  }

  const symbolGroups: SymbolGroup[] = Array.from(buckets.values())
    .filter((b) => b.symbolIds.length > 0)
    .map((b) => ({ ...b, source: 'static' as const }))
    .sort((a, b) => b.symbolIds.length - a.symbolIds.length);

  return {
    symbolGroups,
    symbolGroupEdges: buildSymbolGroupEdges(symbolGroups, internalEdges),
  };
}
