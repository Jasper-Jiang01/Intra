import type {
  Fact,
  SourceRef,
  TaskTemplate,
  WebResearchSummaryJson,
} from '../types.ts';

export function inferTemplateAndDimensions(goal: string): {
  template: TaskTemplate;
  dimensions: string[];
} {
  const g = goal.toLowerCase();
  const isPricingSelection =
    /(预算|月付|年付|席位|最低价|定价页|套餐选型|元\/月|budget|pricing|per\s*seat)/.test(g);

  if (isPricingSelection) {
    return {
      template: 'compare_plans.v1',
      dimensions: ['单价与门槛', '计费周期', '核心权限与限制'],
    };
  }

  if (/(开源|github|仓库|技术|架构|sdk|框架|repo)/.test(g)) {
    return {
      template: 'web_research.v1',
      dimensions: ['核心定位', '架构与关键特性', '生态与适用场景'],
    };
  }

  if (/(文章|新闻|观点|报告|论文|博客)/.test(g)) {
    return {
      template: 'web_research.v1',
      dimensions: ['核心论点', '关键事实与论据', '分歧或局限性'],
    };
  }

  return {
    template: 'web_research.v1',
    dimensions: ['核心定位', '关键能力与亮点', '限制与注意事项'],
  };
}

export interface EvaluateWebResearchInput {
  taskId: string;
  runId: string;
  artifactId: string;
  goal: string;
  allSources: SourceRef[];
  verifiedSourceIds: string[];
  facts: Fact[];
  dimensions: string[];
}

export interface EvaluateWebResearchResult {
  researchJson: WebResearchSummaryJson;
  markdown: string;
  usedFactIds: string[];
}

export function evaluateWebResearch(input: EvaluateWebResearchInput): EvaluateWebResearchResult {
  const { taskId, runId, artifactId, goal, allSources, verifiedSourceIds, facts } = input;
  const dims =
    input.dimensions.length > 0
      ? input.dimensions
      : ['核心定位', '关键能力与亮点', '限制与注意事项'];

  const verifiedSet = new Set(verifiedSourceIds);
  const missingSources = allSources
    .map((s) => s.sourceId)
    .filter((id) => !verifiedSet.has(id));
  const scope: 'all_selected_sources' | 'verified_sources_only' =
    missingSources.length === 0 ? 'all_selected_sources' : 'verified_sources_only';

  const usedFactIds: string[] = [];
  const unresolved: string[] = [];

  const pages: WebResearchSummaryJson['pages'] = verifiedSourceIds.map((sourceId) => {
    const srcMeta = allSources.find((s) => s.sourceId === sourceId);
    const sourceFacts = facts.filter((f) => f.sourceId === sourceId);
    for (const f of sourceFacts) usedFactIds.push(f.id);

    const titleFact = sourceFacts.find((f) => f.fieldName === 'research_title');
    const overviewFact = sourceFacts.find((f) => f.fieldName === 'research_overview');

    const questionFacts = sourceFacts.filter((f) => f.fieldName === 'research_question');
    for (const qf of questionFacts) {
      if (typeof qf.value === 'string' && qf.value.trim()) {
        unresolved.push(qf.value.trim());
      }
    }

    const findings = dims.map((dim) => {
      const dimFact = sourceFacts.find((f) => f.fieldName === `research_dim:${dim}`);
      return {
        dimension: dim,
        summary:
          typeof dimFact?.value === 'string' && dimFact.value.trim()
            ? dimFact.value.trim()
            : '页面未明确提及',
        evidence_refs: dimFact?.evidenceIds ?? [],
      };
    });

    return {
      source: sourceId,
      title:
        typeof titleFact?.value === 'string' && titleFact.value.trim()
          ? titleFact.value.trim()
          : srcMeta?.title || sourceId,
      url: srcMeta?.url || '',
      overview:
        typeof overviewFact?.value === 'string' && overviewFact.value.trim()
          ? overviewFact.value.trim()
          : '已完成页面结构化提取。',
      overview_evidence_refs: overviewFact?.evidenceIds ?? [],
      findings,
    };
  });

  if (missingSources.length > 0) {
    unresolved.push(`以下标签页未能完成采集：${missingSources.join('、')}`);
  }

  const headline =
    pages.length === 1
      ? `已完成「${pages[0]?.title}」的单页深度提炼与原文取证`
      : `已完成 ${pages.length} 个网页来源的横向对照（围绕 ${dims.join(' / ')}）`;

  const researchJson: WebResearchSummaryJson = {
    task_id: taskId,
    run_id: runId,
    status: missingSources.length === 0 ? 'succeeded' : 'partial',
    artifact_id: artifactId,
    scope,
    verified_sources: [...verifiedSourceIds],
    missing_sources: missingSources,
    headline,
    dimensions: dims,
    pages,
    unresolved,
  };

  // Build Markdown deliverable
  const headerCols = ['维度', ...pages.map((p) => p.title)].join(' | ');
  const sepCols = ['---', ...pages.map(() => '---')].join(' | ');
  const dimRows = dims
    .map((dim) => {
      const cells = pages.map((p) => {
        const f = p.findings.find((x) => x.dimension === dim);
        return (f?.summary ?? '—').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
      });
      return `| ${dim} | ${cells.join(' | ')} |`;
    })
    .join('\n');

  const overviewMd = pages
    .map((p) => `- **${p.title}**：${p.overview}`)
    .join('\n');

  const unresolvedMd =
    unresolved.length > 0
      ? `\n\n### 待跟进与核实问题\n${unresolved.map((u) => `- ${u}`).join('\n')}`
      : '';

  const markdown = [
    `# ${goal}`,
    '',
    `> ${headline}`,
    '',
    '## 来源概览',
    overviewMd,
    '',
    '## 多维横向对比',
    `| ${headerCols} |`,
    `| ${sepCols} |`,
    dimRows,
    unresolvedMd,
  ]
    .join('\n')
    .trim();

  return { researchJson, markdown, usedFactIds };
}
