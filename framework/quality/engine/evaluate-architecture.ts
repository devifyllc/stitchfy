/**
 * evaluateArchitectureQuality — the single entry point of the Architecture
 * Quality Engine.
 *
 *   structurally valid SolutionBlueprint
 *     → EvidenceIndex → rules (rule-runner) → dimension/overall scoring
 *     → quality gate → ArchitectureQualityAssessment
 *
 * The function is PURE and SYNCHRONOUS: no file I/O, no network, no clock, no
 * randomness, no mutation of its input, and no consultation of any existing
 * `blueprint.quality` section (so re-evaluation never recurses or appends).
 * Callers that need to validate untrusted JSON first use
 * ../assess-blueprint-file.ts or validateSolutionBlueprint().
 */

import type { SolutionBlueprint } from "../../schemas/solution-blueprint/solution-blueprint.types.js";
import { ASSESSMENT_VERSION, type ArchitectureQualityAssessment } from "../schemas/architecture-quality.types.js";
import { QUALITY_POLICY_V1, validateQualityPolicy, type QualityPolicy } from "../policies/quality-policy.v1.js";
import { createDefaultRuleRegistry } from "../rules/index.js";
import { buildEvidenceIndex, type EvidenceIndex } from "./evidence-index.js";
import { RuleRegistry } from "./rule-registry.js";
import { runRules } from "./rule-runner.js";
import { computeDimensionDetails, computeOverall, decideGate, scoreBoundaryDisclosure } from "./scoring.js";
import { formatPercent } from "./format.js";
import { buildSummary } from "./recommendations.js";
import { QualityEngineError } from "./quality-errors.js";
import { ArchitectureQualityAssessmentSchema } from "../schemas/architecture-quality.schema.js";

export interface EvaluateOptions {
  /** Defaults to the built-in catalog. */
  registry?: RuleRegistry;
  /** Defaults to QUALITY_POLICY_V1. */
  policy?: QualityPolicy;
}

function selectedCapabilityFailed(index: EvidenceIndex): boolean {
  const selected = index.selectedCapabilities;
  for (const result of index.capabilityResults.values()) {
    if (result.status === "failed" && (selected === undefined || selected.has(result.capabilityId))) return true;
  }
  return false;
}

export function evaluateArchitectureQuality(blueprint: Readonly<SolutionBlueprint>, options: EvaluateOptions = {}): ArchitectureQualityAssessment {
  const policy = options.policy ?? QUALITY_POLICY_V1;
  const policyCheck = validateQualityPolicy(policy);
  if (!policyCheck.ok) throw new QualityEngineError("invalid-policy", `Invalid quality policy "${policy.version}": ${policyCheck.errors.join("; ")}`);

  if (!blueprint || typeof blueprint !== "object" || !blueprint.project || !blueprint.business) {
    throw new QualityEngineError("invalid-input", "A structurally valid SolutionBlueprint (with project and business) is required for quality assessment.");
  }

  const registry = options.registry ?? createDefaultRuleRegistry();
  const index = buildEvidenceIndex(blueprint);
  const { ruleResults, findings, recommendations } = runRules(registry.getAll(), { blueprint, index });

  const details = computeDimensionDetails(ruleResults, policy);
  const dimensions = details.map((d) => d.result);
  const overall = computeOverall(details, policy);
  // The gate decides on the UNROUNDED numbers; the persisted ones are display values (see scoring.ts).
  const gate = decideGate({ ruleResults, overallScore: overall.exactScore, evidenceCoverage: overall.exactCoverage, selectedCapabilityFailed: selectedCapabilityFailed(index) }, policy);

  const assessment: ArchitectureQualityAssessment = {
    assessmentVersion: ASSESSMENT_VERSION,
    policyVersion: policy.version,
    overallScore: overall.overallScore,
    evidenceCoverage: overall.evidenceCoverage,
    gateStatus: gate.status,
    gateReasons: gate.reasons,
    dimensions,
    ruleResults,
    findings,
    recommendations,
    summary: buildSummary(ruleResults, findings, recommendations, buildStatements(overall.overallScore, overall.evidenceCoverage, overall.exactScore, policy)),
    limitations: [...policy.limitations],
  };

  // Self-validation: the engine never emits an assessment that violates its own persisted contract (this
  // also fixes the serialized key order to the schema's, so a re-parse of the persisted blueprint is byte-identical).
  const checked = ArchitectureQualityAssessmentSchema.safeParse(assessment);
  if (!checked.success) {
    throw new QualityEngineError("invalid-rule-output", `The computed assessment violates its schema: ${checked.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return checked.data as ArchitectureQualityAssessment;
}

function buildStatements(score: number | null, coverage: number | null, exactScore: number | null, policy: QualityPolicy): string[] {
  const statements: string[] = [];
  if (score === null) {
    statements.push(
      coverage === null
        ? "No quality dimension applies to this solution, so no score is reported."
        : `No score is reported: evidence coverage (${formatPercent(coverage)}) is below the ${formatPercent(policy.minimumEvidenceCoverage)} minimum.`
    );
  } else {
    statements.push(`The score of ${score}/100 describes the completeness and consistency of the proposed architecture specification, based on ${formatPercent(coverage ?? 0)} evidence coverage.`);
    const disclosure = scoreBoundaryDisclosure(exactScore, policy);
    if (disclosure) statements.push(disclosure);
  }
  statements.push("The assessment is deterministic and uses no language model; it does not establish that the solution is secure, compliant or production-ready.");
  return statements;
}

/** Returns a NEW blueprint carrying the assessment; the input is never mutated. Any previous `quality` section is replaced, never appended to. */
export function withQualityAssessment(blueprint: SolutionBlueprint, assessment: ArchitectureQualityAssessment): SolutionBlueprint {
  return { ...blueprint, quality: assessment };
}
