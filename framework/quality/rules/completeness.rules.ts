/**
 * Dimension: Architecture Completeness (policy weight 25%).
 *
 * Authoritative inputs: `planning.selectedCapabilities`, `capabilities[]`
 * (execution results), the capability→section map shared with the
 * orchestrator, `informationGaps[]`, `planning.unresolvedGaps`, `requirements[]`.
 * The absence of an OPTIONAL capability is never a defect.
 */

import type { ArchitectureQualityRule, FindingDraft } from "../engine/rule.types.js";
import type { SolutionBlueprint } from "../../schemas/solution-blueprint/solution-blueprint.types.js";
import { capabilityForSection, expectedSectionsFor, SINGLE_FIELD_SECTIONS, SECURITY_GOVERNANCE_SECTIONS } from "../../core/registry/capability-sections.js";
import { applicable, capRef, gapRef, listIds, notApplicable, passed, policyWeight, reqRef, unknownResult, byId } from "./rule-helpers.js";

/** Capabilities the plan selected; falls back to "ran at all" for historical blueprints without `planning`. */
function selectedIds(ctx: Parameters<ArchitectureQualityRule["evaluate"]>[0]): { ids: string[]; fromPlan: boolean } {
  if (ctx.index.selectedCapabilities) return { ids: [...ctx.index.selectedCapabilities].sort(), fromPlan: true };
  return { ids: [...ctx.index.capabilityResults.values()].filter((c) => c.status !== "skipped").map((c) => c.capabilityId).sort(), fromPlan: false };
}

/** Q-AC-001 — a selected capability must have executed successfully. */
export const selectedCapabilityExecution: ArchitectureQualityRule = {
  id: "Q-AC-001",
  version: "1.0.0",
  name: "Selected capability execution",
  description: "Every capability selected by the solution plan has an execution result of `executed` and success.",
  dimension: "architecture-completeness",
  severity: "critical",
  weight: policyWeight("Q-AC-001"),
  appliesTo: (ctx) => (selectedIds(ctx).ids.length > 0 ? applicable() : notApplicable("No capability was selected or executed.")),
  evaluate: (ctx) => {
    const { ids, fromPlan } = selectedIds(ctx);
    const findings: FindingDraft[] = [];
    for (const id of ids) {
      const result = ctx.index.capabilityResults.get(id);
      let problem: { title: string; description: string } | undefined;
      if (!result) problem = { title: `Selected capability ${id} has no execution result`, description: `Capability "${id}" was selected by the plan but the blueprint records no execution result for it.` };
      else if (result.status === "failed") problem = { title: `Selected capability ${id} failed`, description: `Capability "${id}" failed to execute${result.error ? `: ${result.error}` : "."}` };
      else if (result.status === "skipped") problem = { title: `Selected capability ${id} was skipped`, description: `Capability "${id}" was selected by the plan but its execution result is "skipped".` };
      else if (!result.success) problem = { title: `Selected capability ${id} reported failure`, description: `Capability "${id}" has status "executed" but success is false.` };
      if (problem) {
        findings.push({
          subjectKey: id,
          ...problem,
          classification: "confirmed-deficiency",
          qualityRefs: [capRef(id)],
          remediation: {
            title: `Resolve the execution problem of capability ${id}`,
            action: `Inspect the "${id}" capability result, fix its input or its blocking cause, and re-run the solution pipeline so the capability produces its architecture section.`,
            justification: "The architecture is incomplete without the output of a capability that the plan decided the solution needs.",
          },
          verification: `Capability "${id}" has status "executed" with success true and its section is present in the blueprint.`,
        });
      }
    }
    const qualityRefs = ids.map(capRef);
    const basis = fromPlan ? "selected by the solution plan" : "executed (the blueprint has no planning section)";
    if (findings.length === 0) return passed(`All ${ids.length} capability(ies) ${basis} executed successfully.`, { qualityRefs });
    return { status: "fail", rationale: `${findings.length} of ${ids.length} capability(ies) ${basis} did not execute successfully (${listIds(findings.map((f) => f.subjectKey))}).`, qualityRefs, findings };
  },
};

/** Q-AC-002 — execution status and generated sections must agree. */
export const capabilityOutputConsistency: ArchitectureQualityRule = {
  id: "Q-AC-002",
  version: "1.0.0",
  name: "Capability output consistency",
  description: "An executed capability produced its blueprint section(s); no section exists for a capability that did not execute; status and success flags agree.",
  dimension: "architecture-completeness",
  severity: "major",
  weight: policyWeight("Q-AC-002"),
  appliesTo: ({ blueprint, index }) => {
    if (index.capabilityResults.size === 0) return notApplicable("The blueprint records no capability execution results.");
    const checkable = [...index.capabilityResults.values()].some(
      (c) => expectedSectionsFor(c.capabilityId).length > 0 || (c.status === "executed" && !c.success) || (c.status === "failed" && c.success)
    );
    const anySection = [...Object.keys(SINGLE_FIELD_SECTIONS), "security-governance"].some((cap) => expectedSectionsFor(cap).some((s) => blueprint[s] !== undefined));
    return checkable || anySection ? applicable() : notApplicable("There is nothing to cross-check: no executed capability maps to a blueprint section.");
  },
  evaluate: ({ blueprint, index }) => {
    const findings: FindingDraft[] = [];
    let checks = 0;
    const present = (section: keyof SolutionBlueprint) => blueprint[section] !== undefined;

    for (const result of [...index.capabilityResults.values()].sort((a, b) => (a.capabilityId < b.capabilityId ? -1 : 1))) {
      const id = result.capabilityId;
      const sections = expectedSectionsFor(id);
      if (result.status === "executed" && !result.success) {
        checks++;
        findings.push(inconsistency(`${id}-STATUS`, `Capability ${id} is "executed" but reports success=false`, `Capability "${id}" has status "executed" while success is false; the execution record contradicts itself.`, id));
      } else if (result.status === "failed" && result.success) {
        checks++;
        findings.push(inconsistency(`${id}-STATUS`, `Capability ${id} is "failed" but reports success=true`, `Capability "${id}" has status "failed" while success is true; the execution record contradicts itself.`, id));
      }
      for (const section of sections) {
        checks++;
        if (result.status === "executed" && result.success && !present(section)) {
          findings.push(inconsistency(`${id}-${String(section).toUpperCase()}-MISSING`, `Executed capability ${id} produced no "${String(section)}" section`, `Capability "${id}" executed successfully but the blueprint has no "${String(section)}" section.`, id));
        } else if (result.status !== "executed" && present(section)) {
          findings.push(inconsistency(`${id}-${String(section).toUpperCase()}-UNEXPECTED`, `Section "${String(section)}" exists although capability ${id} did not execute`, `The blueprint contains a "${String(section)}" section but capability "${id}" has status "${result.status}".`, id));
        }
      }
    }
    // Sections present with no execution record at all.
    const sectionKeys = new Set<keyof SolutionBlueprint>([...(Object.values(SINGLE_FIELD_SECTIONS) as (keyof SolutionBlueprint)[]), ...SECURITY_GOVERNANCE_SECTIONS]);
    for (const section of [...sectionKeys].sort()) {
      const owner = capabilityForSection(section);
      if (owner && present(section) && !index.capabilityResults.has(owner)) {
        checks++;
        findings.push(inconsistency(`${owner}-${String(section).toUpperCase()}-NORECORD`, `Section "${String(section)}" exists without an execution record for ${owner}`, `The blueprint contains a "${String(section)}" section but no capability result for "${owner}".`, owner));
      }
    }

    if (findings.length === 0) return passed(`${checks} execution/section check(s) are mutually consistent.`);
    return { status: "fail", rationale: `${findings.length} inconsistency(ies) found across ${checks} execution/section check(s).`, findings };
  },
};

function inconsistency(subjectKey: string, title: string, description: string, capabilityId: string): FindingDraft {
  return {
    subjectKey,
    title,
    description,
    classification: "confirmed-deficiency",
    qualityRefs: [capRef(capabilityId)],
    remediation: {
      title: `Reconcile the execution record and output of ${capabilityId}`,
      action: `Re-run the solution pipeline for this input; if the inconsistency persists, inspect how "${capabilityId}" results are merged into the blueprint.`,
      justification: "Consumers rely on the execution record and the generated sections agreeing; a mismatch makes either one untrustworthy.",
    },
    verification: `The execution status of "${capabilityId}" and the presence of its blueprint section(s) agree.`,
  };
}

/** Q-AC-003 — blocking information gaps must not remain open. */
export const blockingInformationGaps: ArchitectureQualityRule = {
  id: "Q-AC-003",
  version: "1.0.0",
  name: "Blocking information gaps",
  description: "No information gap marked `blocking` remains in the blueprint. The v1 blueprint has no gap-resolution status, so every blocking gap present is treated as unresolved.",
  dimension: "architecture-completeness",
  severity: "major",
  weight: policyWeight("Q-AC-003"),
  appliesTo: ({ blueprint }) =>
    blueprint.informationGaps !== undefined || (blueprint.planning?.unresolvedGaps.length ?? 0) > 0 ? applicable() : notApplicable("The blueprint records neither information gaps nor planning gaps."),
  evaluate: ({ blueprint }) => {
    const gaps = blueprint.informationGaps;
    const unresolved = new Set(blueprint.planning?.unresolvedGaps ?? []);
    if (gaps === undefined && unresolved.size === 0) {
      return unknownResult("The blueprint does not include its information gaps, so blocking gaps cannot be checked.");
    }
    const blocking = new Map((gaps ?? []).filter((g) => g.blocking).map((g) => [g.id, g] as const));
    const ids = [...new Set([...blocking.keys(), ...unresolved])].sort();

    if (ids.length === 0) return passed(`${gaps?.length ?? 0} information gap(s) recorded; none is blocking.`);

    const findings: FindingDraft[] = ids.map((id) => {
      const gap = blocking.get(id) ?? (gaps ?? []).find((g) => g.id === id);
      return {
        subjectKey: id,
        title: `Blocking information gap ${id} is unresolved`,
        description: gap
          ? `Blocking gap ${id} (${gap.topic}) remains open: ${gap.question}`
          : `The solution plan lists ${id} as an unresolved blocking gap, but the blueprint does not include the gap itself.`,
        classification: "confirmed-deficiency",
        evidenceRefs: [gapRef(id)],
        remediation: {
          title: `Resolve information gap ${id}`,
          action: `Obtain the missing information${gap ? ` ("${gap.question}")` : ""} from the business owner, add it to the input requirements and re-run the pipeline.`,
          justification: "A blocking gap means the information needed to specify part of the architecture is missing.",
        },
        verification: `Gap ${id} is no longer reported as blocking after the input is updated and the solution is regenerated.`,
      };
    });
    return { status: "fail", rationale: `${ids.length} blocking information gap(s) remain unresolved (${listIds(ids)}).`, evidenceRefs: ids.map(gapRef), findings };
  },
};

const REQUIREMENT_TYPE_SECTIONS: Record<string, { section: keyof SolutionBlueprint; capability: string }> = {
  integration: { section: "integrations", capability: "integrations" },
  automation: { section: "automation", capability: "workflow-automation" },
  ai: { section: "ai", capability: "ai-agents" },
};

/** Q-AC-004 — an explicit requirement of an architecture-bearing type needs the matching section. */
export const explicitRequirementCoverage: ArchitectureQualityRule = {
  id: "Q-AC-004",
  version: "1.0.0",
  name: "Explicit requirement coverage",
  description:
    "Each explicit requirement classified as integration, automation or ai has the matching architecture section. The requirement `type` is keyword-classified by discovery, so findings are potential issues for human review. Security and operational types are covered by Q-SG-001 and Q-OP-001.",
  dimension: "architecture-completeness",
  severity: "minor",
  weight: policyWeight("Q-AC-004"),
  appliesTo: ({ blueprint }) => (candidates(blueprint).length > 0 ? applicable() : notApplicable("No explicit integration, automation or ai requirement exists.")),
  evaluate: ({ blueprint }) => {
    const reqs = candidates(blueprint);
    const missing = reqs.filter((r) => blueprint[REQUIREMENT_TYPE_SECTIONS[r.type].section] === undefined);
    const evidenceRefs = reqs.map((r) => reqRef(r.id));
    if (missing.length === 0) return passed(`All ${reqs.length} explicit integration/automation/ai requirement(s) have a matching architecture section.`, { evidenceRefs });
    return {
      status: "warning",
      rationale: `${missing.length} of ${reqs.length} requirement(s) have no matching architecture section (${listIds(missing.map((r) => r.id))}).`,
      evidenceRefs,
      findings: missing.map((r) => {
        const target = REQUIREMENT_TYPE_SECTIONS[r.type];
        return {
          subjectKey: r.id,
          title: `${r.id} (${r.type}) has no "${String(target.section)}" architecture`,
          description: `Requirement ${r.id} is classified as "${r.type}" but the blueprint has no "${String(target.section)}" section (capability "${target.capability}").`,
          classification: "needs-human-review" as const,
          evidenceRefs: [reqRef(r.id)],
          qualityRefs: [capRef(target.capability)],
          remediation: {
            title: `Confirm how ${r.id} is addressed`,
            action: `Check whether ${r.id} really requires ${r.type} architecture. If so, supply the input the "${target.capability}" capability needs; if the classification is wrong, rewrite the requirement.`,
            justification: "Requirement types are assigned by keyword classification, so a human must confirm that the missing section is a real gap.",
          },
          verification: `Either the "${String(target.section)}" section exists, or ${r.id} has been reviewed and judged not to need it.`,
        };
      }),
    };
  },
};

function candidates(blueprint: Readonly<SolutionBlueprint>) {
  return (blueprint.requirements ?? [])
    .filter((r) => r.priority !== "wont" && r.metadata.sources.some((s) => s.sourceType === "input") && r.type in REQUIREMENT_TYPE_SECTIONS)
    .sort(byId);
}

export const COMPLETENESS_RULES: ArchitectureQualityRule[] = [selectedCapabilityExecution, capabilityOutputConsistency, blockingInformationGaps, explicitRequirementCoverage];
