/**
 * Synthetic blueprint builders for the quality-engine tests. These build
 * the MINIMUM structure each rule reads (cast at the boundary); tests that
 * need a schema-valid document use the real reference blueprints instead.
 */

import type { SolutionBlueprint } from "../../framework/schemas/solution-blueprint/solution-blueprint.types.js";
import type { RequirementItem } from "../../framework/discovery/requirements/requirement.types.js";
import type { CapabilityExecutionResult } from "../../framework/schemas/capability/capability-result.types.js";
import type { ArchitectureQualityRule, QualityContext } from "../../framework/quality/engine/rule.types.js";
import { buildEvidenceIndex } from "../../framework/quality/engine/evidence-index.js";

export function minimalBlueprint(overrides: Record<string, unknown> = {}): SolutionBlueprint {
  return {
    project: { schemaVersion: "1.0", generatedAt: "2026-01-01T00:00:00.000Z", sourceFile: "synthetic.md", frameworkVersion: "2.3.0" },
    business: {
      businessName: "Synthetic Co",
      industry: "test",
      goals: [],
      users: [],
      processes: [],
      painPoints: [],
      existingSystems: [],
      businessRules: [],
      integrations: [],
      data: [],
      constraints: [],
      desiredOutcomes: [],
      missingInformation: [],
    },
    ...overrides,
  } as unknown as SolutionBlueprint;
}

export function req(id: string, overrides: Partial<RequirementItem> = {}): RequirementItem {
  return {
    id,
    description: `Requirement ${id}`,
    type: "functional",
    priority: "must",
    relatedGoalIds: [],
    relatedPainPointIds: [],
    relatedProcessIds: [],
    relatedOutcomeIds: [],
    acceptanceCriteria: [],
    metadata: { confidence: 1, sources: [{ sourceType: "input", section: "requirements" }], inferred: false },
    ...overrides,
  };
}

export function capResult(capabilityId: string, status: "executed" | "skipped" | "failed" = "executed", extra: Partial<CapabilityExecutionResult> = {}): CapabilityExecutionResult {
  return { capabilityId, capabilityName: capabilityId, status, success: status !== "failed", ...extra };
}

export function planning(selected: string[], unresolvedGaps: string[] = []) {
  return { generatedAt: "x", assessments: [], selectedCapabilities: selected, decisions: [], unresolvedGaps };
}

export const evidenceRef = (entityType: string, entityId: string) => ({ entityType, entityId });

export function integration(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Integration ${id}`,
    version: "1.0",
    purpose: "test",
    direction: "outbound",
    interactionPattern: "request-response",
    protocol: "https",
    operations: [{ id: `${id}-OP`, name: "op", description: "op", type: "read", evidenceRefs: [] }],
    dataContracts: [{ id: `${id}-C1`, name: "c", direction: "request", fields: [], sensitivity: "internal", evidenceRefs: [] }],
    reliability: { retryRequired: "unknown", idempotencyRequired: "unknown", timeoutRequired: "unknown", notes: [] },
    failureScenarios: [],
    security: { encryptionInTransit: "unknown", containsSensitiveData: "unknown", secretsRequired: "unknown", auditRequired: "unknown" },
    relatedWorkflowIds: [],
    relatedProcessIds: [],
    relatedRequirementIds: [],
    informationGaps: [],
    evidenceRefs: [],
    status: "complete",
    statusReasons: [],
    ...overrides,
  };
}

export function integrationsSection(integrations: unknown[], extra: Record<string, unknown> = {}) {
  return { implemented: true, integrations, exports: [], artifacts: [], notes: [], ...extra };
}

export function agent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    version: "1.0",
    tools: [],
    permissions: [],
    guardrails: [],
    humanOversight: [],
    memory: { mode: "none", dataEntityIds: [], dataContractIds: [], containsSensitiveData: false, evidenceRefs: [] },
    ...overrides,
  };
}

export const tool = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: id,
  description: id,
  kind: "integration-operation",
  sideEffect: "read",
  inputContractIds: [],
  outputContractIds: [],
  approvalRequired: false,
  evidenceRefs: [],
  ...overrides,
});

export const cloudSection = (overrides: Record<string, unknown> = {}) => ({
  implemented: true,
  artifacts: [],
  notes: [],
  architecture: { version: "1", deploymentUnits: [{ id: "DEPLOYUNIT-001" }], resilienceRequirements: [], status: "complete", statusReasons: [], ...overrides },
});

/** Builds a QualityContext for calling one rule directly. */
export function ctx(blueprint: SolutionBlueprint): QualityContext {
  return { blueprint, index: buildEvidenceIndex(blueprint) };
}

/** Applicability + evaluation of one rule against one blueprint. */
export function run(rule: ArchitectureQualityRule, blueprint: SolutionBlueprint) {
  const c = ctx(blueprint);
  const applicability = rule.appliesTo(c);
  return { applicability, evaluation: applicability.applicable ? rule.evaluate(c) : undefined };
}
