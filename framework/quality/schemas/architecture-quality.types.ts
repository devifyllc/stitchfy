/**
 * Architecture Quality Assessment — persisted contracts (v2.3.0).
 *
 * These interfaces describe the OPTIONAL `SolutionBlueprint.quality` section.
 * They are the serialized, semantic result of evaluating a completed,
 * structurally valid blueprint against the deterministic rules in
 * framework/quality/rules/. Nothing here contains timestamps, random IDs or
 * any other volatile value: evaluating the same blueprint twice yields a
 * byte-identical object (see docs/architecture/ARCHITECTURE_QUALITY.md).
 *
 * The Zod mirror lives in architecture-quality.schema.ts and must stay in
 * sync with this file.
 *
 * IMPORTANT interpretation boundary: a quality score describes the
 * completeness and consistency of a PROPOSED architecture SPECIFICATION. It
 * is never evidence that a system is secure, compliant, or production-ready.
 */

import type { EvidenceReference } from "../../core/contracts/evidence.js";
import type { ArchitectureReference } from "../../core/contracts/architecture-reference.js";

/** Version of the serialized assessment shape (independent of the framework, blueprint-schema and policy versions). */
export const ASSESSMENT_VERSION = "1.0";

export type QualityDimensionId =
  | "requirements-traceability"
  | "architecture-completeness"
  | "security-governance"
  | "operational-readiness"
  | "implementation-readiness";

export const QUALITY_DIMENSION_IDS: readonly QualityDimensionId[] = [
  "requirements-traceability",
  "architecture-completeness",
  "security-governance",
  "operational-readiness",
  "implementation-readiness",
];

export type QualitySeverity = "informational" | "minor" | "major" | "critical";
export const QUALITY_SEVERITIES: readonly QualitySeverity[] = ["informational", "minor", "major", "critical"];

/**
 * pass            — verified condition satisfied.
 * warning         — partially satisfied, or a non-critical deficiency.
 * fail            — confirmed condition not satisfied.
 * not-applicable  — the condition is irrelevant to this solution (never a failure).
 * unknown         — applicable, but the blueprint lacks trustworthy evidence to decide.
 */
export type QualityRuleStatus = "pass" | "warning" | "fail" | "not-applicable" | "unknown";
export const QUALITY_RULE_STATUSES: readonly QualityRuleStatus[] = ["pass", "warning", "fail", "not-applicable", "unknown"];

export type QualityGateStatus = "pass" | "needs-review" | "blocked" | "insufficient-evidence";
export const QUALITY_GATE_STATUSES: readonly QualityGateStatus[] = ["pass", "needs-review", "blocked", "insufficient-evidence"];

/**
 * scored                    — every applicable rule was assessable.
 * partially-evaluated       — has assessable AND unknown applicable rules.
 * insufficiently-evaluated  — has applicable rules but none was assessable (score is null).
 * not-applicable            — every rule in the dimension was not-applicable (score is null).
 */
export type QualityDimensionStatus = "scored" | "partially-evaluated" | "insufficiently-evaluated" | "not-applicable";

/**
 * confirmed-deficiency — the structured blueprint data demonstrates the problem.
 * needs-human-review   — a potential issue; the blueprint data alone cannot confirm it
 *                        (e.g. it depends on a keyword-classified requirement type).
 */
export type QualityFindingClassification = "confirmed-deficiency" | "needs-human-review";

/**
 * References to blueprint entities that EvidenceReference/ArchitectureReference
 * cannot express (their unions are frozen contracts — see
 * docs/architecture/COMPATIBILITY.md). A distinct, specifically typed
 * reference rather than a repurposed existing one.
 */
export type QualityEntityKind =
  | "capability"
  | "security-requirement"
  | "data-protection"
  | "telemetry-requirement"
  | "resilience-requirement"
  | "integration-export"
  | "modernization-candidate"
  | "governance-control"
  | "workflow-approval"
  | "risk"
  | "information-gap"
  | "traceability-link";

export const QUALITY_ENTITY_KINDS: readonly QualityEntityKind[] = [
  "capability",
  "security-requirement",
  "data-protection",
  "telemetry-requirement",
  "resilience-requirement",
  "integration-export",
  "modernization-candidate",
  "governance-control",
  "workflow-approval",
  "risk",
  "information-gap",
  "traceability-link",
];

export interface QualityEntityReference {
  kind: QualityEntityKind;
  id: string;
}

export interface ArchitectureQualityFinding {
  /** Deterministic: `QF-<ruleId>-<subject>`. */
  id: string;
  ruleId: string;
  title: string;
  description: string;
  severity: QualitySeverity;
  classification: QualityFindingClassification;
  /** References to discovery entities (why the architecture should address something). */
  evidenceRefs: EvidenceReference[];
  /** References to generated architecture entities (what was inspected). */
  architectureRefs: ArchitectureReference[];
  /** References to blueprint entities outside the two frozen reference unions. */
  qualityRefs: QualityEntityReference[];
  /** Actionable remediation (see the matching ArchitectureQualityRecommendation). */
  recommendation: string;
  /** Condition under which the issue can be considered resolved. */
  verification: string;
  requiresHumanReview: boolean;
}

export interface ArchitectureQualityRuleResult {
  ruleId: string;
  ruleVersion: string;
  ruleName: string;
  status: QualityRuleStatus;
  dimension: QualityDimensionId;
  severity: QualitySeverity;
  weight: number;
  rationale: string;
  evidenceRefs: EvidenceReference[];
  architectureRefs: ArchitectureReference[];
  qualityRefs: QualityEntityReference[];
  /** IDs of findings in `ArchitectureQualityAssessment.findings` produced by this rule. */
  findingIds: string[];
}

export interface ArchitectureQualityRecommendation {
  /** Deterministic: `QR-<ruleId>-<subject>`, parallel to the finding id. */
  id: string;
  findingId: string;
  ruleId: string;
  title: string;
  /** The architectural issue being addressed. */
  issue: string;
  /** The recommended action. */
  action: string;
  justification: string;
  severity: QualitySeverity;
  evidenceRefs: EvidenceReference[];
  architectureRefs: ArchitectureReference[];
  qualityRefs: QualityEntityReference[];
  verification: string;
  requiresHumanReview: boolean;
}

export interface QualityRuleCounts {
  pass: number;
  warning: number;
  fail: number;
  unknown: number;
  notApplicable: number;
}

export interface ArchitectureQualityDimensionResult {
  dimension: QualityDimensionId;
  name: string;
  /** The dimension's weight in the policy (not normalized). */
  policyWeight: number;
  status: QualityDimensionStatus;
  /** 0–100, or null when the dimension has no assessable rules. */
  score: number | null;
  /** assessableApplicableWeight / totalApplicableWeight in [0,1]; null when not applicable. */
  evidenceCoverage: number | null;
  ruleCounts: QualityRuleCounts;
  ruleIds: string[];
  explanation: string;
}

export interface QualityAssessmentSummary {
  totalRules: number;
  ruleCounts: QualityRuleCounts;
  findingCountsBySeverity: Record<QualitySeverity, number>;
  /** IDs of the highest-priority recommendations (bounded, deterministic order). */
  topPriorityRecommendationIds: string[];
  /** Plain-language, fixed-template statements — never a claim of security/compliance/readiness. */
  statements: string[];
}

export interface ArchitectureQualityAssessment {
  assessmentVersion: string;
  policyVersion: string;
  /** 0–100, or null when evidence is insufficient to justify a number. Never 100 merely because nothing was found. */
  overallScore: number | null;
  /** Weighted evidence coverage over active dimensions, in [0,1]; null when no dimension is applicable. */
  evidenceCoverage: number | null;
  gateStatus: QualityGateStatus;
  /** Why the gate has this status (deterministic, human-readable). */
  gateReasons: string[];
  dimensions: ArchitectureQualityDimensionResult[];
  ruleResults: ArchitectureQualityRuleResult[];
  findings: ArchitectureQualityFinding[];
  recommendations: ArchitectureQualityRecommendation[];
  summary: QualityAssessmentSummary;
  limitations: string[];
}
