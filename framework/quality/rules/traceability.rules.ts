/**
 * Dimension: Requirements & Traceability (policy weight 25%).
 *
 * Authoritative inputs: `requirements[]` and the structured references
 * collected by the EvidenceIndex. Traceability is NEVER inferred by
 * comparing words in a requirement with words in the architecture.
 */

import type { ArchitectureQualityRule, FindingDraft } from "../engine/rule.types.js";
import type { EvidenceReference } from "../../core/contracts/evidence.js";
import type { ArchitectureReference } from "../../core/contracts/architecture-reference.js";
import { applicable, listIds, mustRequirements, notApplicable, passed, policyWeight, reqRef, unknownResult } from "./rule-helpers.js";

/** Q-TR-001 — must-have requirements need a verifiable link into the generated architecture. */
export const requiredRequirementTraceability: ArchitectureQualityRule = {
  id: "Q-TR-001",
  version: "1.0.1", // 1.0.1: references inside risk records no longer count as architecture coverage
  name: "Required requirement traceability",
  description:
    "Every must-have requirement is referenced by at least one generated architecture entity (via a structured EvidenceReference or relatedRequirementIds field). A requirement that is only listed in a capability plan is treated as partially traced.",
  dimension: "requirements-traceability",
  severity: "major",
  weight: policyWeight("Q-TR-001"),
  appliesTo: ({ blueprint }) => (mustRequirements(blueprint.requirements).length > 0 ? applicable() : notApplicable("The blueprint has no explicit must-have requirements.")),
  evaluate: ({ blueprint, index }) => {
    const musts = mustRequirements(blueprint.requirements);
    if (!index.hasArchitectureSections) {
      return unknownResult("Must-have requirements exist, but the blueprint contains no generated architecture section to trace them into.", { evidenceRefs: musts.map((r) => reqRef(r.id)) });
    }

    const linked: string[] = [];
    const planOnly: string[] = [];
    const unlinked: string[] = [];
    const findings: FindingDraft[] = [];

    for (const req of musts) {
      const links = index.requirementLinks(req.id);
      if (links.some((l) => l.level === "entity")) {
        linked.push(req.id);
      } else if (links.length > 0) {
        planOnly.push(req.id);
        findings.push({
          subjectKey: req.id,
          title: `${req.id} is only referenced by a capability plan`,
          description: `Must-have requirement ${req.id} appears in a capability plan (${[...new Set(links.map((l) => l.section))].sort().join(", ")}) but no generated architecture entity references it, so its realization cannot be verified.`,
          severity: "minor",
          classification: "confirmed-deficiency",
          evidenceRefs: [reqRef(req.id)],
          remediation: {
            title: `Link ${req.id} to the architecture element that realizes it`,
            action: `Review ${req.id} and reference it from the workflow, integration, control or telemetry specification that implements it, or add that specification if it is missing.`,
            justification: "Capability plans record what a capability considered; only a reference from a generated entity shows the requirement shaped the architecture.",
          },
          verification: `At least one generated architecture entity references ${req.id} outside of a capability plan.`,
        });
      } else {
        unlinked.push(req.id);
        findings.push({
          subjectKey: req.id,
          title: `${req.id} has no architecture linkage`,
          description: `Must-have requirement ${req.id} is not referenced by any generated architecture entity or capability plan.`,
          classification: "confirmed-deficiency",
          evidenceRefs: [reqRef(req.id)],
          remediation: {
            title: `Trace ${req.id} into the architecture`,
            action: `Review ${req.id} and either link it to an existing workflow, integration, security control or telemetry specification, or add the missing specification.`,
            justification: "A must-have requirement without a verifiable architectural counterpart may be silently unmet.",
          },
          verification: `${req.id} is referenced by at least one valid generated architecture entity.`,
        });
      }
    }

    const evidenceRefs: EvidenceReference[] = musts.map((r) => reqRef(r.id));
    const summary = `${musts.length} must-have requirement(s): ${linked.length} traced to architecture entities, ${planOnly.length} only in capability plans, ${unlinked.length} without any link.`;

    if (unlinked.length === 0 && planOnly.length === 0) return passed(summary, { evidenceRefs });
    if (linked.length === 0 && planOnly.length === 0) {
      return { status: "fail", rationale: `${summary} None could be traced (${listIds(unlinked)}).`, evidenceRefs, findings };
    }
    return { status: "warning", rationale: `${summary} Needs attention: ${listIds([...unlinked, ...planOnly])}.`, evidenceRefs, findings };
  },
};

/**
 * Q-TR-002 — important requirements should state how they will be verified.
 *
 * Applicability decision (v1.0.1): the v2.2 requirement extractor never populates `acceptanceCriteria`, so
 * "every requirement has an empty list" cannot distinguish "the author omitted criteria" from "this pipeline
 * has no way to capture them". In that situation the evidence is insufficient and the rule reports `unknown`
 * (lowering evidence coverage, never penalizing the score for a producer limitation, never producing a finding
 * nobody can act on). As soon as ANY requirement in the blueprint carries criteria — proof that the producer
 * can record them — a must-have requirement without criteria is a real, actionable gap and warns.
 */
export const acceptanceCriteriaCoverage: ArchitectureQualityRule = {
  id: "Q-TR-002",
  version: "1.0.1",
  name: "Acceptance criteria coverage",
  description:
    "Every explicit must-have requirement carries at least one acceptance criterion. When no requirement in the blueprint carries any criteria at all (as with blueprints generated by the v2.2 extractor, which cannot capture them), the rule cannot tell an omission from a producer limitation and reports `unknown`.",
  dimension: "requirements-traceability",
  severity: "minor",
  weight: policyWeight("Q-TR-002"),
  appliesTo: ({ blueprint }) => (mustRequirements(blueprint.requirements).length > 0 ? applicable() : notApplicable("The blueprint has no explicit must-have requirements.")),
  evaluate: ({ blueprint }) => {
    const musts = mustRequirements(blueprint.requirements);
    const evidenceRefs: EvidenceReference[] = musts.map((r) => reqRef(r.id));

    const anyCriteria = (blueprint.requirements ?? []).some((r) => r.acceptanceCriteria.length > 0);
    if (!anyCriteria) {
      return unknownResult(
        `${musts.length} must-have requirement(s) exist, but no requirement in the blueprint defines acceptance criteria, so a missing criterion cannot be told apart from criteria the pipeline never captures (the v2.2 requirement extractor does not populate acceptanceCriteria from Markdown).`,
        { evidenceRefs }
      );
    }

    const missing = musts.filter((r) => r.acceptanceCriteria.length === 0);
    if (missing.length === 0) return passed(`All ${musts.length} must-have requirement(s) define acceptance criteria.`, { evidenceRefs });

    const findings: FindingDraft[] = missing.map((r) => ({
      subjectKey: r.id,
      title: `${r.id} has no acceptance criteria`,
      description: `Must-have requirement ${r.id} defines no acceptance criteria while other requirements in this blueprint do, so there is no stated condition for deciding that the architecture satisfies it.`,
      classification: "confirmed-deficiency",
      evidenceRefs: [reqRef(r.id)],
      remediation: {
        title: `Define acceptance criteria for ${r.id}`,
        action: `Agree with the requirement owner on observable acceptance criteria for ${r.id} and record them in the requirement's acceptanceCriteria.`,
        justification: "Acceptance criteria turn a must-have statement into something a reviewer can verify against the proposed architecture.",
      },
      verification: `${r.id} lists at least one acceptance criterion that a reviewer could check.`,
    }));
    return {
      status: "warning",
      rationale: `${missing.length} of ${musts.length} must-have requirement(s) have no acceptance criteria although others do (${listIds(missing.map((r) => r.id))}).`,
      evidenceRefs,
      findings,
    };
  },
};

/** Q-TR-003 — every typed reference must point at an entity that exists. */
export const referenceIntegrity: ArchitectureQualityRule = {
  id: "Q-TR-003",
  version: "1.0.1", // 1.0.1: traceability-link endpoints of carried discovery types are checked
  name: "Reference integrity",
  description:
    "Every EvidenceReference, ArchitectureReference and requirement-id reference in the generated architecture resolves to an entity in the blueprint. References to entity kinds the blueprint does not serialize are counted as unverifiable, not as errors.",
  dimension: "requirements-traceability",
  severity: "major",
  weight: policyWeight("Q-TR-003"),
  appliesTo: ({ index }) => (index.references.length > 0 ? applicable() : notApplicable("The blueprint contains no structured references to verify.")),
  evaluate: ({ index }) => {
    const resolved = index.references.filter((r) => r.resolution === "resolved").length;
    const dangling = index.danglingReferences;
    const unverifiable = index.unverifiableReferences.length;
    const distinctTargets = new Set(dangling.map((r) => `${r.entityType}\u0000${r.entityId}`)).size;
    const danglingText = dangling.length === 0 ? "0 dangling" : `${dangling.length} dangling occurrence(s) of ${distinctTargets} distinct target(s)`;
    const counts = `${index.references.length} reference(s) inspected: ${resolved} resolved, ${danglingText}, ${unverifiable} unverifiable (entity kinds the blueprint does not carry).`;

    if (dangling.length === 0) {
      if (resolved === 0) return unknownResult(`${counts} No reference could be verified.`);
      return passed(counts);
    }

    const groups = new Map<string, typeof dangling[number][]>();
    for (const ref of dangling) {
      const key = `${ref.channel}|${ref.entityType}|${ref.entityId}`;
      groups.set(key, [...(groups.get(key) ?? []), ref]);
    }
    const findings: FindingDraft[] = [...groups.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, refs]) => {
        const first = refs[0];
        const where = refs.map((r) => r.path).sort().slice(0, 3).join("; ");
        const isArchitecture = first.channel === "architecture";
        return {
          subjectKey: `${first.channel}-${first.entityType}-${first.entityId}`,
          title: `Dangling reference to ${first.entityType} ${first.entityId}`,
          description: `${refs.length} reference(s) point at ${first.entityType} "${first.entityId}", which does not exist in the blueprint (e.g. ${where}).`,
          classification: "confirmed-deficiency" as const,
          evidenceRefs: isArchitecture ? [] : [{ entityType: (first.channel === "related-requirement-ids" ? "requirement" : first.entityType) as EvidenceReference["entityType"], entityId: first.entityId }],
          architectureRefs: isArchitecture ? [{ entityType: first.entityType as ArchitectureReference["entityType"], entityId: first.entityId }] : [],
          remediation: {
            title: `Repair the reference to ${first.entityId}`,
            action: `Restore ${first.entityType} "${first.entityId}" or correct the referencing field(s) so that every reference points at an existing entity.`,
            justification: "A dangling reference means traceability or a dependency claimed by the architecture cannot be followed.",
          },
          verification: `Every reference to ${first.entityId} resolves to an existing ${first.entityType}.`,
        };
      });
    // Scoring depends only on this rule's single status (fail), never on how many references or channels reach a
    // missing target: 1 or 500 occurrences cost the same. Findings stay per channel+target so each path is fixable.
    return { status: "fail", rationale: `${counts} Unresolved targets: ${listIds([...new Set([...groups.values()].map((g) => g[0].entityId))])}.`, findings };
  },
};

export const TRACEABILITY_RULES: ArchitectureQualityRule[] = [requiredRequirementTraceability, acceptanceCriteriaCoverage, referenceIntegrity];
