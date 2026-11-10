/**
 * Projection of the persisted `SolutionBlueprint.quality` section for the
 * HTML report. Pure re-shaping: this module never evaluates a rule, never
 * recomputes a score, coverage ratio or gate status, and never filters a
 * finding out of existence — it only groups and orders what the persisted
 * assessment already says (docs/architecture/ARCHITECTURE_QUALITY.md
 * "Reporting").
 */

import type { ArchitectureQualityAssessment, ArchitectureQualityFinding, ArchitectureQualityRecommendation, ArchitectureQualityRuleResult } from "../../quality/schemas/architecture-quality.types.js";

export interface QualityReportView {
  assessment: ArchitectureQualityAssessment;
  /** Rules that were assessed (pass / warning / fail), in persisted order. */
  assessedRules: ArchitectureQualityRuleResult[];
  /** Rules whose evidence was insufficient. */
  unknownRules: ArchitectureQualityRuleResult[];
  notApplicableRules: ArchitectureQualityRuleResult[];
  /** Critical and major findings, in persisted (severity-first) order. */
  priorityFindings: ArchitectureQualityFinding[];
  otherFindings: ArchitectureQualityFinding[];
  /** The persisted top-priority recommendation ids, resolved to their recommendations. */
  topRecommendations: ArchitectureQualityRecommendation[];
  /** All recommendations in persisted (severity-first) order. */
  recommendations: ArchitectureQualityRecommendation[];
}

export function buildQualityView(assessment: ArchitectureQualityAssessment): QualityReportView {
  const byId = new Map(assessment.recommendations.map((r) => [r.id, r] as const));
  return {
    assessment,
    assessedRules: assessment.ruleResults.filter((r) => r.status === "pass" || r.status === "warning" || r.status === "fail"),
    unknownRules: assessment.ruleResults.filter((r) => r.status === "unknown"),
    notApplicableRules: assessment.ruleResults.filter((r) => r.status === "not-applicable"),
    priorityFindings: assessment.findings.filter((f) => f.severity === "critical" || f.severity === "major"),
    otherFindings: assessment.findings.filter((f) => f.severity === "minor" || f.severity === "informational"),
    topRecommendations: assessment.summary.topPriorityRecommendationIds.map((id) => byId.get(id)).filter((r): r is ArchitectureQualityRecommendation => r !== undefined),
    recommendations: assessment.recommendations,
  };
}
