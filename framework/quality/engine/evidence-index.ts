/**
 * EvidenceIndex — a single, deterministic, read-only pass over a
 * SolutionBlueprint that every quality rule shares (O(N + E) to build, then
 * O(1) lookups), so no rule re-scans the whole document.
 *
 * Responsibilities (docs/architecture/ARCHITECTURE_QUALITY.md "Evidence
 * resolution"):
 *  - index discovery entities (requirements, processes, systems, actors,
 *    constraints, business rules, information gaps) and generated
 *    architecture entities (workflows, steps, approvals, integrations, data
 *    contracts, AI agents/tools, deployment units);
 *  - collect every structured reference (EvidenceReference /
 *    ArchitectureReference / `related*RequirementIds`) found inside the
 *    generated architecture sections, with the path where it was found;
 *  - resolve each reference as `resolved`, `dangling` or `unverifiable`;
 *  - answer "which architecture entities reference requirement X?".
 *
 * It reads ONLY the blueprint object it is given: no files, no network, no
 * inference from free text. A reference that cannot be resolved is recorded,
 * never discarded and never counted as supporting evidence.
 */

import type { SolutionBlueprint } from "../../schemas/solution-blueprint/solution-blueprint.types.js";
import type { RequirementItem } from "../../discovery/requirements/requirement.types.js";
import type { CapabilityExecutionResult } from "../../schemas/capability/capability-result.types.js";
import type { QualityEntityKind } from "../schemas/architecture-quality.types.js";

/** Generated-architecture sections that are walked for references. `planning`, `capabilities[].output` and `artifacts` are deliberately not walked (they duplicate or merely describe the sections below). */
export const ARCHITECTURE_SECTIONS = [
  "automation",
  "ai",
  "integrations",
  "architecture",
  "security",
  "governance",
  "observability",
  "modernization",
  "risks",
] as const;
export type ArchitectureSectionName = (typeof ARCHITECTURE_SECTIONS)[number];

export type ReferenceChannel = "evidence" | "architecture" | "related-requirement-ids" | "traceability";
export type ReferenceResolution = "resolved" | "dangling" | "unverifiable";

export interface IndexedReference {
  channel: ReferenceChannel;
  /** The reference's entityType (or `requirement` for requirement-id arrays). */
  entityType: string;
  entityId: string;
  section: string;
  /** JSON path within the blueprint where the reference was found, e.g. `automation.workflows[0].approvals[0].evidenceRefs[1]`. */
  path: string;
  /** True when found inside a capability `plan` (an input to generation) rather than a generated architecture entity. */
  inPlan: boolean;
  /**
   * True when found inside a RiskAssessment record (the top-level `risks`, `security.risks`,
   * `modernization.architecture.risks`). A risk that cites a requirement is still checked for
   * integrity (Q-TR-003) but is NOT evidence that the requirement is covered by the architecture.
   */
  inRiskRecord: boolean;
  resolution: ReferenceResolution;
}

export interface RequirementLink {
  section: string;
  path: string;
  /** `entity` = referenced from a generated architecture entity; `plan` = only listed in a capability plan. */
  level: "entity" | "plan";
}

export interface EvidenceIndex {
  readonly requirements: ReadonlyMap<string, RequirementItem>;
  readonly capabilityResults: ReadonlyMap<string, CapabilityExecutionResult>;
  /** Capabilities the plan selected; `undefined` when the blueprint has no `planning` section. */
  readonly selectedCapabilities: ReadonlySet<string> | undefined;
  /** Every indexed reference, in deterministic document order. */
  readonly references: readonly IndexedReference[];
  readonly danglingReferences: readonly IndexedReference[];
  readonly unverifiableReferences: readonly IndexedReference[];
  /** Whether the blueprint contains at least one generated architecture section. */
  readonly hasArchitectureSections: boolean;
  has(kind: string, id: string): boolean;
  /** Resolves a QualityEntityReference against the blueprint (`unverifiable` for kinds that carry no ids, e.g. traceability links). */
  resolveQualityRef(kind: QualityEntityKind, id: string): ReferenceResolution;
  /** Links from generated architecture to a requirement (empty array = none found). */
  requirementLinks(requirementId: string): readonly RequirementLink[];
  resolve(entityType: string, entityId: string, channel?: "evidence" | "architecture"): ReferenceResolution;
}

// ─── Resolution tables ──────────────────────────────────────────────────────

/** Discovery entity types the blueprint carries a collection for → collection key in the entity table. */
const RESOLVABLE_EVIDENCE_TYPES = new Set(["requirement", "process", "system", "constraint", "business-rule", "information-gap", "actor"]);

/** Generated-architecture entity types the blueprint carries. */
const RESOLVABLE_ARCHITECTURE_TYPES = new Set([
  "workflow",
  "workflow-step",
  "integration",
  "system",
  "data-contract",
  "process",
  "requirement",
  "approval",
  "ai-agent",
  "ai-tool",
  "deployment-unit",
]);

/**
 * Evidence types the blueprint does NOT carry a collection for (goal,
 * pain-point, outcome, data-entity, ai-agent-need, deployment-need,
 * modernization-need, and `integration`, which in an EvidenceReference names a
 * discovery IntegrationNeed rather than an IntegrationDefinition). These are
 * `unverifiable`, never `dangling`.
 */

/**
 * Traceability links name endpoints by bare id. An endpoint missing from every collection the blueprint
 * carries is `dangling` only when its id prefix identifies a carried discovery type — the prefixes below are
 * the deterministic `makeIdGenerator()` prefixes of the discovery extractors (see PUBLIC_CONTRACTS.md "ID
 * semantics"). Any other prefix (PP-, GOAL-, OUTCOME-, DATA-, ...) names an entity the blueprint does not
 * serialize and stays `unverifiable`.
 */
const DISCOVERY_ID_PREFIXES: Readonly<Record<string, string>> = {
  REQ: "requirement",
  PROC: "process",
  ACTOR: "actor",
  SYS: "system",
  CONSTR: "constraint",
  BR: "business-rule",
  GAP: "information-gap",
};

function discoveryTypeFromPrefix(id: string): string | undefined {
  const match = /^([A-Z]+)-\d+$/.exec(id);
  return match ? DISCOVERY_ID_PREFIXES[match[1]] : undefined;
}

const isRiskRecordPath = (path: string) => path.split(".").some((segment) => segment.replace(/\[\d+\]$/, "") === "risks");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addAll(set: Set<string>, items: ReadonlyArray<{ id?: unknown }> | undefined) {
  for (const item of items ?? []) if (typeof item?.id === "string") set.add(item.id);
}

function buildEntityTable(blueprint: SolutionBlueprint): Map<string, Set<string>> {
  const table = new Map<string, Set<string>>();
  const bucket = (kind: string) => {
    let s = table.get(kind);
    if (!s) table.set(kind, (s = new Set()));
    return s;
  };

  addAll(bucket("requirement"), blueprint.requirements);
  addAll(bucket("process"), blueprint.processes);
  addAll(bucket("system"), blueprint.systems);
  addAll(bucket("actor"), blueprint.actors);
  addAll(bucket("constraint"), blueprint.constraints);
  addAll(bucket("business-rule"), blueprint.businessRules);
  addAll(bucket("information-gap"), blueprint.informationGaps);

  for (const wf of blueprint.automation?.workflows ?? []) {
    bucket("workflow").add(wf.id);
    addAll(bucket("workflow-step"), wf.steps);
    for (const approval of wf.approvals ?? []) {
      bucket("approval").add(approval.id);
      if (approval.approval?.id) bucket("approval").add(approval.approval.id);
    }
  }
  for (const integration of blueprint.integrations?.integrations ?? []) {
    bucket("integration").add(integration.id);
    addAll(bucket("data-contract"), integration.dataContracts);
  }
  for (const agent of blueprint.ai?.agents ?? []) {
    bucket("ai-agent").add(agent.id);
    addAll(bucket("ai-tool"), agent.tools);
  }
  addAll(bucket("ai-tool"), blueprint.ai?.toolCatalog);
  addAll(bucket("deployment-unit"), blueprint.architecture?.architecture?.deploymentUnits);

  return table;
}

function buildQualityEntityTable(blueprint: SolutionBlueprint): Map<QualityEntityKind, Set<string>> {
  const table = new Map<QualityEntityKind, Set<string>>();
  const bucket = (kind: QualityEntityKind) => {
    let s = table.get(kind);
    if (!s) table.set(kind, (s = new Set()));
    return s;
  };

  const capabilities = bucket("capability");
  for (const c of blueprint.capabilities ?? []) capabilities.add(c.capabilityId);
  for (const id of blueprint.planning?.selectedCapabilities ?? []) capabilities.add(id);
  for (const d of blueprint.planning?.decisions ?? []) capabilities.add(d.capabilityId);
  for (const a of blueprint.planning?.assessments ?? []) capabilities.add(a.capabilityId);

  addAll(bucket("security-requirement"), blueprint.security?.requirements);
  addAll(bucket("data-protection"), blueprint.security?.dataProtection);
  addAll(bucket("telemetry-requirement"), blueprint.observability?.architecture?.telemetryRequirements);
  addAll(bucket("resilience-requirement"), blueprint.architecture?.architecture?.resilienceRequirements);

  const exports = bucket("integration-export");
  for (const b of blueprint.integrations?.exports ?? []) exports.add(`${b.exporterId}-${b.integrationId}`);
  for (const b of blueprint.modernization?.exports ?? []) exports.add(`${b.exporterId}-${b.candidateId}`);

  const candidates = bucket("modernization-candidate");
  addAll(candidates, blueprint.modernization?.architecture?.profiles);
  addAll(candidates, blueprint.modernization?.architecture?.migrationCandidates);

  const governance = bucket("governance-control");
  addAll(governance, blueprint.governance?.humanOversight);
  addAll(governance, blueprint.governance?.policies);
  addAll(governance, blueprint.governance?.decisionControls);
  addAll(governance, blueprint.governance?.aiAgentControls);

  const approvals = bucket("workflow-approval");
  addAll(approvals, blueprint.automation?.plan?.humanTouchpoints);
  for (const wf of blueprint.automation?.workflows ?? []) addAll(approvals, wf.approvals);

  const risks = bucket("risk");
  addAll(risks, blueprint.risks);
  addAll(risks, blueprint.security?.risks);
  addAll(risks, blueprint.modernization?.architecture?.risks);

  addAll(bucket("information-gap"), blueprint.informationGaps);
  // "traceability-link": links have no ids → not registered → `unverifiable`.
  return table;
}

// ─── Builder ────────────────────────────────────────────────────────────────

export function buildEvidenceIndex(blueprint: Readonly<SolutionBlueprint>): EvidenceIndex {
  const bp = blueprint as SolutionBlueprint;
  const entities = buildEntityTable(bp);

  const requirements = new Map<string, RequirementItem>();
  for (const r of bp.requirements ?? []) requirements.set(r.id, r);

  const capabilityResults = new Map<string, CapabilityExecutionResult>();
  for (const c of bp.capabilities ?? []) capabilityResults.set(c.capabilityId, c);

  const selectedCapabilities = bp.planning ? new Set(bp.planning.selectedCapabilities) : undefined;

  const references: IndexedReference[] = [];
  const reqLinks = new Map<string, RequirementLink[]>();

  const resolve = (entityType: string, entityId: string, channel: ReferenceChannel): ReferenceResolution => {
    const resolvable = channel === "architecture" ? RESOLVABLE_ARCHITECTURE_TYPES.has(entityType) : RESOLVABLE_EVIDENCE_TYPES.has(entityType);
    if (!resolvable) return "unverifiable";
    return entities.get(entityType)?.has(entityId) ? "resolved" : "dangling";
  };

  const record = (channel: ReferenceChannel, entityType: string, entityId: string, section: string, path: string, inPlan: boolean) => {
    const resolution = channel === "related-requirement-ids" ? resolve("requirement", entityId, "evidence") : resolve(entityType, entityId, channel);
    const inRiskRecord = isRiskRecordPath(path);
    references.push({ channel, entityType, entityId, section, path, inPlan, inRiskRecord, resolution });
    if (entityType === "requirement" && resolution === "resolved" && !inRiskRecord) {
      const list = reqLinks.get(entityId) ?? [];
      list.push({ section, path, level: inPlan ? "plan" : "entity" });
      reqLinks.set(entityId, list);
    }
  };

  const REQUIREMENT_ID_ARRAYS = new Set(["relatedRequirementIds", "requirementIds"]);
  /** Properties whose entityType/entityId objects are ArchitectureReferences (everything else is an EvidenceReference). */
  const ARCHITECTURE_REFERENCE_KEYS = new Set(["appliesTo", "source", "target", "architecturePath", "sourceArchitectureRefs", "architectureRefs", "relatedArchitectureRefs"]);

  const walk = (node: unknown, path: string, section: string, inPlan: boolean): void => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`, section, inPlan));
      return;
    }
    if (!isRecord(node)) return;

    if (typeof node.entityType === "string" && typeof node.entityId === "string") {
      // EvidenceReference and ArchitectureReference share a wire shape; the property that holds the reference tells which one it is.
      const holder = path.replace(/\[\d+\]$/, "").split(".").pop() ?? "";
      record(ARCHITECTURE_REFERENCE_KEYS.has(holder) ? "architecture" : "evidence", node.entityType, node.entityId, section, path, inPlan);
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === "artifacts" || key === "exports") continue; // generated file content, not architecture entities
      if (REQUIREMENT_ID_ARRAYS.has(key) && Array.isArray(value)) {
        value.forEach((id, i) => {
          if (typeof id === "string") record("related-requirement-ids", "requirement", id, section, `${path}.${key}[${i}]`, inPlan);
        });
        continue;
      }
      walk(value, path ? `${path}.${key}` : key, section, inPlan || key === "plan");
    }
  };

  let hasArchitectureSections = false;
  for (const section of ARCHITECTURE_SECTIONS) {
    const value = (bp as unknown as Record<string, unknown>)[section];
    if (value === undefined) continue;
    hasArchitectureSections = true;
    walk(value, section, section, false);
  }

  // Traceability links: an endpoint is resolved if any carried collection has it; otherwise it is dangling when its
  // id prefix names a carried discovery type, and unverifiable when it names a type the blueprint does not serialize.
  const discoveryIdKinds: Array<[string, Set<string>]> = ["requirement", "process", "system", "actor", "constraint", "business-rule", "information-gap"].map((k) => [k, entities.get(k) ?? new Set<string>()]);
  (bp.traceability ?? []).forEach((link, i) => {
    for (const end of ["fromId", "toId"] as const) {
      const id = link[end];
      const found = discoveryIdKinds.find(([, ids]) => ids.has(id));
      const prefixType = found ? undefined : discoveryTypeFromPrefix(id);
      references.push({
        channel: "traceability",
        entityType: found?.[0] ?? prefixType ?? "unknown",
        entityId: id,
        section: "traceability",
        path: `traceability[${i}].${end}`,
        inPlan: false,
        inRiskRecord: false,
        resolution: found ? "resolved" : prefixType ? "dangling" : "unverifiable",
      });
    }
  });

  // QualityEntityReference resolution (kinds the frozen reference unions cannot express).
  const qualityEntities = buildQualityEntityTable(bp);
  const resolveQualityRef = (kind: QualityEntityKind, id: string): ReferenceResolution => {
    const ids = qualityEntities.get(kind);
    if (ids === undefined) return "unverifiable";
    return ids.has(id) ? "resolved" : "dangling";
  };

  const dangling = references.filter((r) => r.resolution === "dangling");
  const unverifiable = references.filter((r) => r.resolution === "unverifiable");

  return {
    requirements,
    capabilityResults,
    selectedCapabilities,
    references,
    danglingReferences: dangling,
    unverifiableReferences: unverifiable,
    hasArchitectureSections,
    has: (kind, id) => entities.get(kind)?.has(id) ?? false,
    resolveQualityRef,
    requirementLinks: (id) => reqLinks.get(id) ?? [],
    resolve: (entityType, entityId, channel = "architecture") => resolve(entityType, entityId, channel),
  };
}
