import type {
  ComparePlansConstraints,
  ComparisonSummaryJson,
  Fact,
  SourceRef,
} from '../types.ts';

export interface EvaluateComparePlansInput {
  taskId: string;
  runId: string;
  artifactId: string;
  allSources: SourceRef[];
  verifiedSourceIds: string[];
  facts: Fact[];
  constraints: ComparePlansConstraints;
}

export interface EvaluateComparePlansResult {
  summaryJson: ComparisonSummaryJson;
  markdown: string;
  usedFactIds: string[];
}

function getFact(facts: Fact[], sourceId: string, fieldName: string): Fact | undefined {
  return facts.find((f) => f.sourceId === sourceId && f.fieldName === fieldName);
}

/**
 * Deterministic rule engine for `compare_plans.v1`.
 * Performs zero LLM calls: normalizes pricing, enforces minSeats, checks billing cycle
 * and required features (treating null/unknown conservatively without guessing).
 */
export function evaluateComparePlans(
  input: EvaluateComparePlansInput,
): EvaluateComparePlansResult {
  const { taskId, runId, artifactId, allSources, verifiedSourceIds, facts, constraints } = input;
  const verifiedSet = new Set(verifiedSourceIds);
  const missingSources = allSources
    .map((s) => s.sourceId)
    .filter((id) => !verifiedSet.has(id));
  const scope: 'all_selected_sources' | 'verified_sources_only' =
    missingSources.length === 0 ? 'all_selected_sources' : 'verified_sources_only';

  const candidates: ComparisonSummaryJson['candidates'] = [];
  const eligible: NonNullable<ComparisonSummaryJson['recommendation']>[] = [];
  const excluded: ComparisonSummaryJson['excluded'] = [];
  const unresolved: string[] = [];
  const usedFactIds: string[] = [];

  for (const sourceId of verifiedSourceIds) {
    const planNameFact = getFact(facts, sourceId, 'plan_name');
    const monthlyPriceFact = getFact(facts, sourceId, 'unit_price_monthly');
    const annualEqPriceFact = getFact(facts, sourceId, 'annual_equivalent_monthly_price');
    const minSeatsFact = getFact(facts, sourceId, 'min_seats');
    const monthlySupportedFact = getFact(facts, sourceId, 'monthly_supported');
    const annualSupportedFact = getFact(facts, sourceId, 'annual_supported');
    const guestsFact = getFact(facts, sourceId, 'supports_guests');

    const sourceFacts = [
      planNameFact,
      monthlyPriceFact,
      annualEqPriceFact,
      minSeatsFact,
      monthlySupportedFact,
      annualSupportedFact,
      guestsFact,
    ].filter((f): f is Fact => Boolean(f));

    for (const f of sourceFacts) usedFactIds.push(f.id);
    const evidenceRefs = [...new Set(sourceFacts.flatMap((f) => f.evidenceIds))];

    const planName =
      typeof planNameFact?.value === 'string' ? planNameFact.value : sourceId;
    const minSeats =
      typeof minSeatsFact?.value === 'number' && minSeatsFact.value > 0
        ? minSeatsFact.value
        : 1;
    const effectiveSeats = Math.max(constraints.seats, minSeats);

    const monthlySupported =
      typeof monthlySupportedFact?.value === 'boolean' ? monthlySupportedFact.value : null;
    const annualSupported =
      typeof annualSupportedFact?.value === 'boolean' ? annualSupportedFact.value : null;

    let billingSupported: 'monthly_and_annual' | 'monthly_only' | 'annual_only' | 'unknown' =
      'unknown';
    if (monthlySupported === true && annualSupported === true) {
      billingSupported = 'monthly_and_annual';
    } else if (monthlySupported === true) {
      billingSupported = 'monthly_only';
    } else if (annualSupported === true && monthlySupported === false) {
      billingSupported = 'annual_only';
    }

    // Select price strictly matching requested billing cycle (T05)
    const rawMonthlyUnit =
      typeof monthlyPriceFact?.value === 'number' ? monthlyPriceFact.value : null;
    const rawAnnualEqUnit =
      typeof annualEqPriceFact?.value === 'number' ? annualEqPriceFact.value : null;

    // With an annual-only plan the sole quoted rate is already normalized by month.
    // For dual-cycle plans the annual rate must come from a separate quote.
    const unitForAnnual =
      annualSupported === true
        ? rawAnnualEqUnit ?? (monthlySupported === false ? rawMonthlyUnit : null)
        : null;

    const monthlyCny =
      monthlySupported === true && rawMonthlyUnit !== null
        ? Number((effectiveSeats * rawMonthlyUnit).toFixed(2))
        : null;
    const annualMonthlyCny =
      unitForAnnual !== null ? Number((effectiveSeats * unitForAnnual).toFixed(2)) : null;
    const annualCny = annualMonthlyCny !== null ? Number((annualMonthlyCny * 12).toFixed(2)) : null;
    const cheaperCycle =
      annualMonthlyCny !== null && (monthlyCny === null || annualMonthlyCny < monthlyCny)
        ? 'annual'
        : 'monthly';
    const selectedBilling = constraints.billing === 'any' ? cheaperCycle : constraints.billing;
    const effectiveMonthlyCost = selectedBilling === 'annual' ? annualMonthlyCny : monthlyCny;

    const supportsGuests =
      typeof guestsFact?.value === 'boolean' ? guestsFact.value : null;

    let calculation = '价格信息不完整';
    if ((selectedBilling === 'annual' || monthlySupported === false) && annualCny !== null) {
      calculation = `${effectiveSeats} * ${unitForAnnual} * 12 = ${annualCny}/year`;
    } else if (selectedBilling === 'monthly' && monthlyCny !== null) {
      calculation = `${effectiveSeats} * ${rawMonthlyUnit}`;
    }

    let verdict: 'eligible' | 'excluded' | 'unknown' = 'eligible';
    let reason = 'eligible';
    let excludeCode = '';

    if (constraints.billing === 'monthly' && monthlySupported === false) {
      verdict = 'excluded';
      reason = '仅按年付费，不满足按月付款';
      excludeCode = 'annual_only';
    } else if (constraints.billing === 'monthly' && monthlySupported === null) {
      verdict = 'unknown';
      reason = '未明确是否支持按月付款';
      unresolved.push(`确认 ${planName}（${sourceId}）是否支持按月付款及对应月付单价。`);
    } else if (constraints.billing === 'annual' && annualSupported === false) {
      verdict = 'excluded';
      reason = '不支持按年付款';
      excludeCode = 'annual_unsupported';
    } else if (constraints.billing === 'annual' && annualSupported === null) {
      verdict = 'unknown';
      reason = '未明确是否支持按年付款';
      unresolved.push(`确认 ${planName}（${sourceId}）是否支持按年付款及对应年付单价。`);
    } else {
      if (effectiveMonthlyCost === null) {
        verdict = 'unknown';
        reason = '缺少公开单价';
        unresolved.push(`向销售确认 ${planName}（${sourceId}）的公开单价。`);
      } else if (effectiveMonthlyCost > constraints.monthly_budget_cny) {
        verdict = 'excluded';
        const diff = Math.round(effectiveMonthlyCost - constraints.monthly_budget_cny);
        reason = `超预算 ${diff} 元`;
        excludeCode = 'over_budget';
      } else if (constraints.required_features.includes('guests')) {
        if (supportsGuests === false) {
          verdict = 'excluded';
          reason = '不支持访客权限';
          excludeCode = 'missing_required_feature_guests';
        } else if (supportsGuests === null) {
          verdict = 'unknown';
          reason = '未说明访客权限，待确认';
          unresolved.push(`向销售确认 ${planName}（${sourceId}）是否包含外部访客权限。`);
        } else {
          const surplus = Math.round(constraints.monthly_budget_cny - effectiveMonthlyCost);
          reason = `满足条件，余 ${surplus} 元`;
        }
      } else {
        const surplus = Math.round(constraints.monthly_budget_cny - effectiveMonthlyCost);
        reason = `满足条件，余 ${surplus} 元`;
      }
    }

    const unchecked = constraints.required_features.filter((feature) => feature !== 'guests');
    if (verdict !== 'excluded' && unchecked.length) {
      verdict = 'unknown';
      reason = `待核实必选功能：${unchecked.join('、')}`;
      unresolved.push(`确认 ${planName}（${sourceId}）是否支持 ${unchecked.join('、')}。`);
    }

    if (verdict === 'excluded') {
      excluded.push({ source: sourceId, reason: excludeCode || reason });
    } else if (verdict === 'eligible' && effectiveMonthlyCost !== null) {
      eligible.push({
        source: sourceId,
        billing: selectedBilling,
        monthly_cny: effectiveMonthlyCost,
        ...(selectedBilling === 'annual' && annualCny !== null ? { annual_cny: annualCny } : {}),
        calculation,
        evidence_refs: evidenceRefs,
      });
    }

    candidates.push({
      source: sourceId,
      plan_name: planName,
      effective_seats: effectiveSeats,
      monthly_cny: monthlyCny,
      annual_cny: annualCny,
      selected_billing: selectedBilling,
      billing_supported: billingSupported,
      supports_guests: supportsGuests,
      verdict,
      reason,
      calculation,
      evidence_refs: evidenceRefs,
    });
  }

  if (missingSources.length > 0) {
    unresolved.push(`以下来源未能成功采集，未纳入本次比较：${missingSources.join(', ')}`);
  }

  eligible.sort(
    (a, b) =>
      a.monthly_cny - b.monthly_cny || Number(a.billing === 'annual') - Number(b.billing === 'annual'),
  );
  const recommendation = eligible[0] ?? null;

  const summaryJson: ComparisonSummaryJson = {
    task_id: taskId,
    run_id: runId,
    status: missingSources.length === 0 ? 'succeeded' : 'partial',
    artifact_id: artifactId,
    scope,
    verified_sources: [...verifiedSourceIds],
    missing_sources: missingSources,
    recommendation,
    candidates,
    excluded,
    unresolved,
  };

  const scopeNote =
    scope === 'verified_sources_only'
      ? `（部分结果：仅在已核实候选 ${verifiedSourceIds.join(', ')} 中比较，缺失：${missingSources.join(', ')}）`
      : '（全部选中来源已核实）';

  let headline = '**暂无已确认符合条件的方案**';
  if (recommendation) {
    const price = recommendation.billing === 'annual'
      ? `年费 ${recommendation.annual_cny} 元，折合每月 ${recommendation.monthly_cny} 元`
      : `月费 ${recommendation.monthly_cny} 元`;
    headline = `推荐 **${recommendation.source}**（${price}，计算：\`${recommendation.calculation}\`）`;
  }

  const tableRows = candidates
    .map((c) => {
      const costStr =
        c.selected_billing === 'monthly' && c.monthly_cny !== null
          ? `${c.monthly_cny} 元/月`
          : c.annual_cny !== null
            ? `${c.annual_cny} 元/年`
            : '未知';
      const guestStr =
        c.supports_guests === true ? '是' : c.supports_guests === false ? '否' : '未写明';
      return `| ${c.source} (${c.plan_name}) | ${c.effective_seats} | ${costStr} | ${guestStr} | ${c.reason} |`;
    })
    .join('\n');

  const unresolvedMd =
    unresolved.length > 0
      ? `\n\n### 待确认问题\n${unresolved.map((q) => `- ${q}`).join('\n')}`
      : '';

  const markdown = [
    `## 选型结论 ${scopeNote}`,
    '',
    headline,
    '',
    '| 候选 | 计费席位 | 归一化费用 | 访客权限 | 判断 |',
    '|---|---:|---:|---|---|',
    tableRows,
    unresolvedMd,
  ]
    .join('\n')
    .trim();

  return { summaryJson, markdown, usedFactIds };
}
