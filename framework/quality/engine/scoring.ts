/**
 * Pure scoring + quality-gate arithmetic (docs/reference/QUALITY_SCORING.md).
 * No rule logic, no I/O. Every stored number is rounded so that the
 * persisted assessment can be re-derived exactly from the persisted rule
 * results and the policy: scores to 2 decimals, coverage ratios to 4.
 */

import type {
  ArchitectureQualityDimensionResult,
  ArchitectureQualityRuleResult,
  QualityDimensionId,
  QualityGateStatus,
  QualityRuleCounts,
} from "../schemas/architecture-quality.types.js";
import { QUALITY_DIMENSION_IDS } from "../schemas/architecture-quality.types.js";
import type { QualityPolicy } from "../policies/quality-policy.v1.js";

export const round2 = (x: number) => Math.round(x * 100) / 100;
export const round4 = (x: number) => Math.round(x * 10000) / 10000;

export function countStatuses(results: readonly ArchitectureQualityRuleResult[]): QualityRuleCounts {
  const counts: QualityRuleCounts = { pass: 0, warning: 0, fail: 0, unknown: 0, notApplicable: 0 };
  for (const r of results) {
    if (r.status === "not-applicable") counts.notApplicable++;
    else counts[r.status]++;
  }
  return counts;
}

export function computeDimensionResults(ruleResults: readonly ArchitectureQualityRuleResult[], policy: QualityPolicy): ArchitectureQualityDimensionResult[] {
  return QUALITY_DIMENSION_IDS.map((dimension) => {
    const rules = ruleResults.filter((r) => r.dimension === dimension);
    const counts = countStatuses(rules);
    const assessable = rules.filter((r) => r.status === "pass" || r.status === "warning" || r.status === "fail");
    const unknown = rules.filter((r) => r.status === "unknown");
    const assessableWeight = assessable.reduce((s, r) => s + r.weight, 0);
    const applicableWeight = assessableWeight + unknown.reduce((s, r) => s + r.weight, 0);

    let status: ArchitectureQualityDimensionResult["status"];
    let score: number | null = null;
    let evidenceCoverage: number | null = null;
    let explanation: string;

    if (applicableWeight === 0) {
      status = "not-applicable";
      explanation = rules.length === 0 ? "No rules are registered for this dimension." : "Every rule in this dimension is not applicable to this solution; the dimension is excluded from the overall score.";
    } else {
      evidenceCoverage = round4(assessableWeight / applicableWeight);
      if (assessableWeight === 0) {
        status = "insufficiently-evaluated";
        explanation = "Rules apply to this solution but the blueprint lacks the evidence to evaluate any of them; no score is reported.";
      } else {
        score = round2((100 * assessable.reduce((s, r) => s + r.weight * policy.statusValues[r.status as "pass" | "warning" | "fail"], 0)) / assessableWeight);
        if (unknown.length > 0) {
          status = "partially-evaluated";
          explanation = `${unknown.length} applicable rule(s) could not be evaluated for lack of evidence; the score covers ${(evidenceCoverage * 100).toFixed(1)}% of the applicable rule weight.`;
        } else {
          status = "scored";
          explanation = "All applicable rules were evaluated.";
        }
      }
    }

    return {
      dimension,
      name: policy.dimensionNames[dimension],
      policyWeight: policy.dimensionWeights[dimension],
      status,
      score,
      evidenceCoverage,
      ruleCounts: counts,
      ruleIds: rules.map((r) => r.ruleId).sort(),
      explanation,
    };
  });
}

export interface OverallScoring {
  overallScore: number | null;
  evidenceCoverage: number | null;
  /** True when at least one dimension is applicable. */
  anyApplicable: boolean;
}

export function computeOverall(dimensions: readonly ArchitectureQualityDimensionResult[], policy: QualityPolicy): OverallScoring {
  const active = dimensions.filter((d) => d.evidenceCoverage !== null);
  if (active.length === 0) return { overallScore: null, evidenceCoverage: null, anyApplicable: false };

  const weightOf = (d: ArchitectureQualityDimensionResult) => policy.dimensionWeights[d.dimension as QualityDimensionId];
  const activeWeight = active.reduce((s, d) => s + weightOf(d), 0);
  const coverage = round4(active.reduce((s, d) => s + weightOf(d) * (d.evidenceCoverage as number), 0) / activeWeight);

  const scored = active.filter((d) => d.score !== null);
  const scoredWeight = scored.reduce((s, d) => s + weightOf(d), 0);
  const rawScore = scored.length === 0 ? null : scored.reduce((s, d) => s + weightOf(d) * (d.score as number), 0) / scoredWeight;

  const sufficient = coverage >= policy.minimumEvidenceCoverage && rawScore !== null;
  return { overallScore: sufficient ? round2(rawScore as number) : null, evidenceCoverage: coverage, anyApplicable: true };
}

export interface GateInput {
  ruleResults: readonly ArchitectureQualityRuleResult[];
  overallScore: number | null;
  evidenceCoverage: number | null;
  /** True when a capability the plan selected has an execution result of `failed`. */
  selectedCapabilityFailed: boolean;
}

export interface GateDecision {
  status: QualityGateStatus;
  reasons: string[];
}

/**
 * Gate precedence (policy v1):
 *  1. selected capability failed, or a critical rule has a confirmed failure → blocked
 *  2. evidence coverage < minimum, or no defensible score                      → insufficient-evidence
 *  3. score < blocked threshold                                                → blocked
 *  4. score < pass threshold, or any applicable rule warned/failed/was unknown → needs-review
 *  5. otherwise                                                                → pass
 */
export function decideGate(input: GateInput, policy: QualityPolicy): GateDecision {
  const { ruleResults, overallScore, evidenceCoverage, selectedCapabilityFailed } = input;

  const blockers: string[] = [];
  if (selectedCapabilityFailed) blockers.push("A capability selected for this solution failed to execute.");
  for (const r of ruleResults) {
    if (r.severity === "critical" && r.status === "fail") blockers.push(`Critical rule ${r.ruleId} (${r.ruleName}) has a confirmed failure.`);
  }
  if (blockers.length > 0) return { status: "blocked", reasons: blockers };

  if (evidenceCoverage === null) return { status: "insufficient-evidence", reasons: ["No quality dimension is applicable to this solution, so no defensible assessment exists."] };
  if (evidenceCoverage < policy.minimumEvidenceCoverage) {
    return {
      status: "insufficient-evidence",
      reasons: [`Evidence coverage ${(evidenceCoverage * 100).toFixed(1)}% is below the ${(policy.minimumEvidenceCoverage * 100).toFixed(0)}% minimum required to report a score.`],
    };
  }
  if (overallScore === null) return { status: "insufficient-evidence", reasons: ["No defensible overall score could be computed from the assessable rules."] };

  if (overallScore < policy.blockedScoreThreshold) {
    return { status: "blocked", reasons: [`Overall score ${overallScore} is below the blocking threshold of ${policy.blockedScoreThreshold}.`] };
  }

  const reasons: string[] = [];
  if (overallScore < policy.passScoreThreshold) reasons.push(`Overall score ${overallScore} is below the pass threshold of ${policy.passScoreThreshold}.`);
  const attention = ruleResults.filter((r) => r.status === "warning" || r.status === "fail" || r.status === "unknown");
  if (attention.length > 0) {
    reasons.push(`${attention.length} applicable rule(s) reported warning, failure or unknown: ${attention.map((r) => r.ruleId).sort().join(", ")}.`);
  }
  if (reasons.length > 0) return { status: "needs-review", reasons };

  return {
    status: "pass",
    reasons: [
      `Overall score ${overallScore} meets the pass threshold of ${policy.passScoreThreshold} and every applicable rule passed. This is not an approval to deploy and does not imply the solution is secure, compliant or production-ready.`,
    ],
  };
}
