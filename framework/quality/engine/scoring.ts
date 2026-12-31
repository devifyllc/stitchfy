/**
 * Pure scoring + quality-gate arithmetic (docs/reference/QUALITY_SCORING.md).
 * No rule logic, no I/O.
 *
 * Exact vs stored numbers: every threshold decision (minimum evidence
 * coverage, blocked / pass score) is made on the UNROUNDED values. Stored
 * numbers are display values: scores are rounded to 2 decimals, evidence
 * coverage is TRUNCATED to 4 decimals — so a stored coverage can never
 * look like it meets the minimum when the exact value does not. Float noise
 * is absorbed by a 1e-9 tolerance, nothing more.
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
import { formatPercent } from "./format.js";

const EPSILON = 1e-9;
export const round2 = (x: number) => Math.round(x * 100) / 100;
/** Truncates (never rounds up) to 4 decimals; EPSILON only absorbs float representation error. */
export const floor4 = (x: number) => Math.floor(x * 10000 + EPSILON) / 10000;
/** True when `value` meets `minimum` apart from float noise. */
export const meets = (value: number, minimum: number) => value >= minimum - EPSILON;

export function countStatuses(results: readonly ArchitectureQualityRuleResult[]): QualityRuleCounts {
  const counts: QualityRuleCounts = { pass: 0, warning: 0, fail: 0, unknown: 0, notApplicable: 0 };
  for (const r of results) {
    if (r.status === "not-applicable") counts.notApplicable++;
    else counts[r.status]++;
  }
  return counts;
}

/** A persisted dimension result plus the exact (unrounded) numbers it was derived from. */
export interface DimensionDetail {
  result: ArchitectureQualityDimensionResult;
  exactScore: number | null;
  exactCoverage: number | null;
}

export function computeDimensionResults(ruleResults: readonly ArchitectureQualityRuleResult[], policy: QualityPolicy): ArchitectureQualityDimensionResult[] {
  return computeDimensionDetails(ruleResults, policy).map((d) => d.result);
}

export function computeDimensionDetails(ruleResults: readonly ArchitectureQualityRuleResult[], policy: QualityPolicy): DimensionDetail[] {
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
    let exactScore: number | null = null;
    let exactCoverage: number | null = null;
    let explanation: string;

    if (applicableWeight === 0) {
      status = "not-applicable";
      explanation = rules.length === 0 ? "No rules are registered for this dimension." : "Every rule in this dimension is not applicable to this solution; the dimension is excluded from the overall score.";
    } else {
      exactCoverage = assessableWeight / applicableWeight;
      evidenceCoverage = floor4(exactCoverage);
      if (assessableWeight === 0) {
        status = "insufficiently-evaluated";
        explanation = "Rules apply to this solution but the blueprint lacks the evidence to evaluate any of them; no score is reported.";
      } else {
        exactScore = (100 * assessable.reduce((s, r) => s + r.weight * policy.statusValues[r.status as "pass" | "warning" | "fail"], 0)) / assessableWeight;
        score = round2(exactScore);
        if (unknown.length > 0) {
          status = "partially-evaluated";
          explanation = `${unknown.length} applicable rule(s) could not be evaluated for lack of evidence; the score covers ${formatPercent(evidenceCoverage)} of the applicable rule weight.`;
        } else {
          status = "scored";
          explanation = "All applicable rules were evaluated.";
        }
      }
    }

    return {
      result: {
        dimension,
        name: policy.dimensionNames[dimension],
        policyWeight: policy.dimensionWeights[dimension],
        status,
        score,
        evidenceCoverage,
        ruleCounts: counts,
        ruleIds: rules.map((r) => r.ruleId).sort(),
        explanation,
      },
      exactScore,
      exactCoverage,
    };
  });
}

export interface OverallScoring {
  /** Stored (rounded) score; null when evidence coverage is insufficient. */
  overallScore: number | null;
  /** Stored (truncated) coverage; null when no dimension is applicable. */
  evidenceCoverage: number | null;
  /** Unrounded values the gate decides on (the exact score is kept even when the stored one is null). */
  exactScore: number | null;
  exactCoverage: number | null;
  /** True when at least one dimension is applicable. */
  anyApplicable: boolean;
}

export function computeOverall(details: readonly DimensionDetail[], policy: QualityPolicy): OverallScoring {
  const active = details.filter((d) => d.exactCoverage !== null);
  if (active.length === 0) return { overallScore: null, evidenceCoverage: null, exactScore: null, exactCoverage: null, anyApplicable: false };

  const weightOf = (d: DimensionDetail) => policy.dimensionWeights[d.result.dimension as QualityDimensionId];
  const activeWeight = active.reduce((s, d) => s + weightOf(d), 0);
  const exactCoverage = active.reduce((s, d) => s + weightOf(d) * (d.exactCoverage as number), 0) / activeWeight;

  const scored = active.filter((d) => d.exactScore !== null);
  const scoredWeight = scored.reduce((s, d) => s + weightOf(d), 0);
  const exactScore = scored.length === 0 ? null : scored.reduce((s, d) => s + weightOf(d) * (d.exactScore as number), 0) / scoredWeight;

  const sufficient = meets(exactCoverage, policy.minimumEvidenceCoverage) && exactScore !== null;
  return {
    overallScore: sufficient ? round2(exactScore as number) : null,
    evidenceCoverage: floor4(exactCoverage),
    exactScore,
    exactCoverage,
    anyApplicable: true,
  };
}

export interface GateInput {
  ruleResults: readonly ArchitectureQualityRuleResult[];
  /** UNROUNDED overall score, or null when no defensible score exists. */
  overallScore: number | null;
  /** UNROUNDED overall evidence coverage, or null when no dimension applies. */
  evidenceCoverage: number | null;
  /** True when a capability the plan selected has an execution result of `failed`. */
  selectedCapabilityFailed: boolean;
}

export interface GateDecision {
  status: QualityGateStatus;
  reasons: string[];
}

/** The 2-decimal score, or the 4-decimal exact value when rounding would make it look like it reaches `threshold`. */
function shown(exact: number, threshold: number): string {
  return round2(exact) >= threshold ? `${Number(exact.toFixed(4))} (unrounded; displayed as ${round2(exact)})` : String(round2(exact));
}

/**
 * Boundary disclosure: when the DISPLAYED (2-decimal) score reaches a gate threshold that the UNROUNDED score
 * does not, say so explicitly — otherwise "score 60, blocked" or "score 85, needs-review" would look like a bug.
 * Returns null when the displayed score is not misleading.
 */
export function scoreBoundaryDisclosure(exactScore: number | null, policy: QualityPolicy): string | null {
  if (exactScore === null) return null;
  const displayed = round2(exactScore);
  const crossed = [
    { name: "blocking", value: policy.blockedScoreThreshold },
    { name: "pass", value: policy.passScoreThreshold },
  ].find((t) => displayed >= t.value && exactScore < t.value && !meets(exactScore, t.value));
  if (!crossed) return null;
  return `The displayed score ${displayed} is rounded from an unrounded value of ${Number(exactScore.toFixed(4))}, which is below the ${crossed.name} threshold of ${crossed.value}; the quality gate decides on the unrounded value.`;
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
  if (!meets(evidenceCoverage, policy.minimumEvidenceCoverage)) {
    return {
      status: "insufficient-evidence",
      reasons: [`Evidence coverage ${formatPercent(floor4(evidenceCoverage))} is below the ${formatPercent(policy.minimumEvidenceCoverage)} minimum required to report a score.`],
    };
  }
  if (overallScore === null) return { status: "insufficient-evidence", reasons: ["No defensible overall score could be computed from the assessable rules."] };

  if (overallScore < policy.blockedScoreThreshold) {
    return { status: "blocked", reasons: [`Overall score ${shown(overallScore, policy.blockedScoreThreshold)} is below the blocking threshold of ${policy.blockedScoreThreshold}.`] };
  }

  const reasons: string[] = [];
  if (overallScore < policy.passScoreThreshold) reasons.push(`Overall score ${shown(overallScore, policy.passScoreThreshold)} is below the pass threshold of ${policy.passScoreThreshold}.`);
  const attention = ruleResults.filter((r) => r.status === "warning" || r.status === "fail" || r.status === "unknown");
  if (attention.length > 0) {
    reasons.push(`${attention.length} applicable rule(s) reported warning, failure or unknown: ${attention.map((r) => r.ruleId).sort().join(", ")}.`);
  }
  if (reasons.length > 0) return { status: "needs-review", reasons };

  return {
    status: "pass",
    reasons: [
      `Overall score ${round2(overallScore)} meets the pass threshold of ${policy.passScoreThreshold} and every applicable rule passed. This is not an approval to deploy and does not imply the solution is secure, compliant or production-ready.`,
    ],
  };
}
