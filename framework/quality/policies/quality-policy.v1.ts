/**
 * Quality policy v1 — the ONLY place scoring weights, thresholds and
 * interpretation limits are defined (docs/reference/QUALITY_SCORING.md
 * documents the same values).
 *
 * Published policies are immutable: any change to a weight, threshold or
 * status value that alters evaluation semantics MUST ship as a new policy
 * file (`quality-policy.v2.ts`) with a new `version`, never an edit here.
 *
 * These weights are an initial, project-defined policy. They are NOT an
 * industry-certified standard, and nothing in them implies compliance with
 * any regulation or framework.
 */

import type { QualityDimensionId, QualityRuleStatus } from "../schemas/architecture-quality.types.js";
import { QUALITY_DIMENSION_IDS } from "../schemas/architecture-quality.types.js";

export interface QualityPolicy {
  version: string;
  dimensionNames: Record<QualityDimensionId, string>;
  /** Fractions that must sum to 1. */
  dimensionWeights: Record<QualityDimensionId, number>;
  /** Score contribution of each ASSESSABLE status. not-applicable / unknown are excluded from the denominator. */
  statusValues: { pass: number; warning: number; fail: number };
  /** Minimum overall evidence coverage (0–1) required before a numeric score is reported. */
  minimumEvidenceCoverage: number;
  /** Below this overall score the gate is `blocked`. */
  blockedScoreThreshold: number;
  /** At or above this score (and with no warning/fail/unknown rule) the gate may be `pass`. */
  passScoreThreshold: number;
  /** Weights for the built-in rule catalog (rules read their weight from here). */
  ruleWeights: Record<string, number>;
  /** Fixed, honest statements attached to every assessment produced under this policy. */
  limitations: string[];
}

export const QUALITY_POLICY_V1: QualityPolicy = {
  version: "quality-policy.v1",
  dimensionNames: {
    "requirements-traceability": "Requirements & Traceability",
    "architecture-completeness": "Architecture Completeness",
    "security-governance": "Security & Governance",
    "operational-readiness": "Operational Readiness",
    "implementation-readiness": "Implementation Readiness",
  },
  dimensionWeights: {
    "requirements-traceability": 0.25,
    "architecture-completeness": 0.25,
    "security-governance": 0.2,
    "operational-readiness": 0.15,
    "implementation-readiness": 0.15,
  },
  statusValues: { pass: 1, warning: 0.5, fail: 0 },
  minimumEvidenceCoverage: 0.75,
  blockedScoreThreshold: 60,
  passScoreThreshold: 85,
  ruleWeights: {
    "Q-TR-001": 3,
    "Q-TR-002": 1,
    "Q-TR-003": 2,
    "Q-AC-001": 3,
    "Q-AC-002": 2,
    "Q-AC-003": 2,
    "Q-AC-004": 1,
    "Q-SG-001": 2,
    "Q-SG-002": 3,
    "Q-SG-003": 3,
    "Q-SG-004": 2,
    "Q-OP-001": 2,
    "Q-OP-002": 2,
    "Q-OP-003": 2,
    "Q-IM-001": 3,
    "Q-IM-002": 2,
    "Q-IM-003": 2,
  },
  limitations: [
    "The score describes the completeness and consistency of a proposed architecture specification. It is not a measurement of any implemented or deployed system.",
    "A high score does not imply that the solution is secure, compliant with any regulation or standard, or production-ready.",
    "The absence of findings does not prove architectural quality: rules only evaluate conditions that the blueprint's structured data can demonstrate.",
    "Rules that depend on keyword-classified requirement types report potential issues for human review, never confirmed deficiencies.",
    "Dimension weights and thresholds are an initial project policy, not an industry-certified standard.",
    "Evidence the blueprint does not carry (for example goals, desired outcomes and data entities) cannot be resolved by the evaluator and is reported as unverifiable rather than as an error.",
    "Findings and recommendations are decision-support information for human reviewers; they are never an approval to deploy.",
    "Two assessments are comparable only when their policyVersion, the version of every rule (ruleVersion) and the set of applicable rules all match; a change in any of these can move a score without any change to the architecture.",
  ],
};

export interface PolicyValidationResult {
  ok: boolean;
  errors: string[];
}

function finiteIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** Validates a policy before it is used. Never throws; returns every problem found. */
export function validateQualityPolicy(policy: QualityPolicy): PolicyValidationResult {
  const errors: string[] = [];

  if (typeof policy.version !== "string" || policy.version.length === 0) errors.push("policy.version must be a non-empty string");

  let weightSum = 0;
  for (const dim of QUALITY_DIMENSION_IDS) {
    const w = policy.dimensionWeights?.[dim];
    if (typeof w !== "number" || !Number.isFinite(w) || w <= 0) errors.push(`dimensionWeights.${dim} must be a positive finite number`);
    else weightSum += w;
    if (!policy.dimensionNames?.[dim]) errors.push(`dimensionNames.${dim} is required`);
  }
  if (errors.length === 0 && Math.abs(weightSum - 1) > 1e-9) errors.push(`dimensionWeights must sum to 1 (got ${weightSum})`);

  for (const status of ["pass", "warning", "fail"] as const satisfies readonly QualityRuleStatus[]) {
    if (!finiteIn(policy.statusValues?.[status], 0, 1)) errors.push(`statusValues.${status} must be a finite number in [0,1]`);
  }
  if (!finiteIn(policy.minimumEvidenceCoverage, 0, 1) || policy.minimumEvidenceCoverage === 0) errors.push("minimumEvidenceCoverage must be in (0,1]");
  if (!finiteIn(policy.blockedScoreThreshold, 0, 100)) errors.push("blockedScoreThreshold must be in [0,100]");
  if (!finiteIn(policy.passScoreThreshold, 0, 100)) errors.push("passScoreThreshold must be in [0,100]");
  if (finiteIn(policy.blockedScoreThreshold, 0, 100) && finiteIn(policy.passScoreThreshold, 0, 100) && policy.blockedScoreThreshold >= policy.passScoreThreshold) {
    errors.push("blockedScoreThreshold must be lower than passScoreThreshold");
  }
  for (const [ruleId, weight] of Object.entries(policy.ruleWeights ?? {})) {
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) errors.push(`ruleWeights.${ruleId} must be a positive finite number`);
  }

  return { ok: errors.length === 0, errors };
}
