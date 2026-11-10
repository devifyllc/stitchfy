/**
 * Summary-level helpers over the deterministic recommendations produced by
 * the rule runner. Recommendations themselves come from per-rule remediation
 * templates (see rules/*.rules.ts); there is no separate recommendation
 * engine and no model involved.
 */

import type { ArchitectureQualityFinding, ArchitectureQualityRecommendation, QualityAssessmentSummary, ArchitectureQualityRuleResult, QualitySeverity } from "../schemas/architecture-quality.types.js";
import { QUALITY_SEVERITIES } from "../schemas/architecture-quality.types.js";
import { countStatuses } from "./scoring.js";

export const TOP_RECOMMENDATION_LIMIT = 5;

export function buildSummary(
  ruleResults: readonly ArchitectureQualityRuleResult[],
  findings: readonly ArchitectureQualityFinding[],
  recommendations: readonly ArchitectureQualityRecommendation[],
  statements: string[]
): QualityAssessmentSummary {
  const bySeverity = Object.fromEntries(QUALITY_SEVERITIES.map((s) => [s, 0])) as Record<QualitySeverity, number>;
  for (const f of findings) bySeverity[f.severity]++;

  // `recommendations` is already ordered by severity (critical first) then rule/finding id.
  const top = recommendations.filter((r) => r.severity === "critical" || r.severity === "major").slice(0, TOP_RECOMMENDATION_LIMIT);
  const topPriorityRecommendationIds = (top.length > 0 ? top : recommendations.slice(0, TOP_RECOMMENDATION_LIMIT)).map((r) => r.id);

  return {
    totalRules: ruleResults.length,
    ruleCounts: countStatuses(ruleResults),
    findingCountsBySeverity: bySeverity,
    topPriorityRecommendationIds,
    statements,
  };
}
