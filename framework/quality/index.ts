/**
 * Architecture Quality Engine — public surface (framework v2.3.0).
 *
 * Stable (serialized) contract: ./schemas/architecture-quality.types.ts and
 * its Zod mirror. Experimental (TypeScript) API: everything else — see
 * docs/architecture/ARCHITECTURE_QUALITY.md "Stability".
 */

export * from "./schemas/architecture-quality.types.js";
export { ArchitectureQualityAssessmentSchema } from "./schemas/architecture-quality.schema.js";
export { QUALITY_POLICY_V1, validateQualityPolicy, type QualityPolicy } from "./policies/quality-policy.v1.js";
export { evaluateArchitectureQuality, withQualityAssessment, type EvaluateOptions } from "./engine/evaluate-architecture.js";
export { buildEvidenceIndex, type EvidenceIndex } from "./engine/evidence-index.js";
export { RuleRegistry } from "./engine/rule-registry.js";
export { QualityEngineError } from "./engine/quality-errors.js";
export type { ArchitectureQualityRule, QualityContext, RuleEvaluation, FindingDraft, Applicability } from "./engine/rule.types.js";
export { BUILT_IN_RULES, createDefaultRuleRegistry } from "./rules/index.js";
export { renderQualityMarkdown } from "./reporting/quality-markdown.js";
export { writeQualityReports, serializeAssessment } from "./reporting/write-quality-reports.js";
export { assessBlueprintFile, defaultReportsDir, type AssessFileResult } from "./assess-blueprint-file.js";
