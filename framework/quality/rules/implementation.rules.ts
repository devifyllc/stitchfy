/**
 * Dimension: Implementation Readiness (policy weight 15%).
 *
 * Assesses whether the SPECIFICATION gives a developer enough to start
 * implementation planning. It never measures implementation completeness.
 */

import type { ArchitectureQualityRule, FindingDraft } from "../engine/rule.types.js";
import { aggregateStatus, applicable, archRef, byId, listIds, notApplicable, passed, policyWeight, unknownResult } from "./rule-helpers.js";

/** Q-IM-001 — integration contracts must be specified well enough to implement. */
export const integrationContractReadiness: ArchitectureQualityRule = {
  id: "Q-IM-001",
  version: "1.0.0",
  name: "Integration contract readiness",
  description:
    "Each integration defines at least one operation and one data contract (otherwise nothing can be implemented), and reports a `complete` status (otherwise open questions remain).",
  dimension: "implementation-readiness",
  severity: "major",
  weight: policyWeight("Q-IM-001"),
  appliesTo: ({ blueprint }) => ((blueprint.integrations?.integrations.length ?? 0) > 0 ? applicable() : notApplicable("The blueprint defines no integration.")),
  evaluate: ({ blueprint }) => {
    const integrations = [...(blueprint.integrations?.integrations ?? [])].sort(byId);
    const findings: FindingDraft[] = [];
    let blocking = 0;
    for (const i of integrations) {
      const missing = [i.operations.length === 0 && "operations", i.dataContracts.length === 0 && "data contracts"].filter(Boolean) as string[];
      if (missing.length > 0) {
        blocking++;
        findings.push({
          subjectKey: i.id,
          title: `Integration ${i.id} lacks ${missing.join(" and ")}`,
          description: `Integration ${i.id} (${i.name}) defines no ${missing.join(" and no ")}, so its contract cannot be implemented from this specification (status: ${i.status}, ${i.informationGaps.length} open information gap(s)).`,
          classification: "confirmed-deficiency",
          architectureRefs: [archRef("integration", i.id)],
          remediation: {
            title: `Specify the contract of integration ${i.id}`,
            action: `Obtain the missing ${missing.join(" and ")} for ${i.id} (operations, request/response payloads) from the system owner and add them to the integration requirements.`,
            justification: "An integration without operations or data contracts gives a developer nothing to implement.",
          },
          verification: `Integration ${i.id} defines at least one operation and one data contract.`,
        });
      } else if (i.status !== "complete") {
        findings.push({
          subjectKey: i.id,
          title: `Integration ${i.id} contract is "${i.status}"`,
          description: `Integration ${i.id} has operations and data contracts but reports status "${i.status}" with ${i.informationGaps.length} open information gap(s)${i.statusReasons.length ? `: ${i.statusReasons.slice(0, 3).join(" | ")}` : "."}`,
          severity: "minor",
          classification: "needs-human-review",
          architectureRefs: [archRef("integration", i.id)],
          remediation: {
            title: `Close the open points of integration ${i.id}`,
            action: `Resolve the listed information gaps for ${i.id} (for example authentication and payload details) and regenerate the specification.`,
            justification: "The capability itself marked the contract as not final.",
          },
          verification: `Integration ${i.id} reports status complete, or each open point has been reviewed and accepted by a human.`,
        });
      }
    }
    const rationale = `${integrations.length} integration(s) checked; ${blocking} cannot be implemented as specified, ${findings.length - blocking} have open points.`;
    if (findings.length === 0) return passed(rationale);
    return { status: blocking === integrations.length ? "fail" : "warning", rationale, findings };
  },
};

/** Q-IM-002 — a modernization need must lead to a proposed, reviewable strategy. */
export const modernizationPlanning: ArchitectureQualityRule = {
  id: "Q-IM-002",
  version: "1.0.0",
  name: "Modernization planning",
  description:
    "Every non-retained modernization profile has a migration candidate; every candidate is not blocked, offers at least one explicit or candidate strategy, and appears in the roadmap.",
  dimension: "implementation-readiness",
  severity: "major",
  weight: policyWeight("Q-IM-002"),
  appliesTo: ({ blueprint, index }) =>
    blueprint.modernization !== undefined || index.selectedCapabilities?.has("modernization") ? applicable() : notApplicable("The solution has no modernization requirement."),
  evaluate: ({ blueprint }) => {
    const arch = blueprint.modernization?.architecture;
    if (!arch) return unknownResult("Modernization was selected but the blueprint has no modernization architecture to assess; see Q-AC-001/Q-AC-002 for the execution problem.");

    const findings: FindingDraft[] = [];
    const candidates = arch.migrationCandidates.filter((c) => c.status !== "retain");
    const candidateSystems = new Set(arch.migrationCandidates.map((c) => c.systemId));
    const roadmapped = new Set([...arch.roadmap.candidateIds, ...arch.roadmap.workstreams.flatMap((w) => w.candidateIds)]);
    const failingSystems = new Set<string>();

    for (const p of [...arch.profiles].sort(byId)) {
      if (p.status === "candidate" && !candidateSystems.has(p.systemId)) {
        failingSystems.add(p.systemId);
        findings.push({
          subjectKey: p.id,
          title: `Modernization profile ${p.id} has no migration candidate`,
          description: `System ${p.systemId} is a modernization candidate (profile ${p.id}) but no migration candidate was produced for it.`,
          classification: "confirmed-deficiency",
          architectureRefs: [archRef("system", p.systemId)],
          qualityRefs: [{ kind: "modernization-candidate", id: p.id }],
          remediation: {
            title: `Produce a migration candidate for ${p.systemId}`,
            action: `Provide the drivers and constraints for ${p.systemId} in the modernization input so a strategy can be proposed, or mark the system as retained.`,
            justification: "A modernization need with no proposed strategy leaves nothing to plan against.",
          },
          verification: `System ${p.systemId} has a migration candidate with a proposed strategy, or is explicitly retained.`,
        });
      }
    }

    for (const c of [...candidates].sort(byId)) {
      const usable = c.strategyOptions.some((s) => s.status === "explicit" || s.status === "candidate");
      const problems: string[] = [];
      if (c.status === "blocked") problems.push("it is blocked");
      if (!usable) problems.push("no explicit or candidate strategy is proposed");
      if (!roadmapped.has(c.id)) problems.push("it is absent from the roadmap");
      if (problems.length === 0) continue;
      failingSystems.add(c.systemId);
      findings.push({
        subjectKey: c.id,
        title: `Migration candidate ${c.id} is not ready for planning`,
        description: `Migration candidate ${c.id} (system ${c.systemId}) is not ready: ${problems.join("; ")}.`,
        severity: !usable || c.status === "blocked" ? "major" : "minor",
        classification: "confirmed-deficiency",
        architectureRefs: [archRef("system", c.systemId)],
        qualityRefs: [{ kind: "modernization-candidate", id: c.id }],
        remediation: {
          title: `Make migration candidate ${c.id} plannable`,
          action: `Resolve the blocking information gaps for ${c.id}, confirm a target strategy with the system owner, and ensure the roadmap includes the candidate.`,
          justification: "Implementation planning needs a candidate with a stated strategy and a place in the roadmap.",
        },
        verification: `Candidate ${c.id} is not blocked, has an explicit or candidate strategy, and is part of the roadmap.`,
      });
    }

    if (candidates.length === 0 && arch.profiles.every((p) => p.status !== "candidate")) {
      return {
        status: "warning",
        rationale: "Modernization architecture exists but identifies no migration candidate.",
        findings: [
          {
            subjectKey: "NO-CANDIDATE",
            title: "Modernization architecture identifies no migration candidate",
            description: "Modernization was selected, yet no system was identified as a migration candidate.",
            classification: "needs-human-review",
            remediation: {
              title: "Confirm the modernization scope",
              action: "Check that the input names the legacy system(s) and the modernization drivers, or confirm that no system needs migration.",
              justification: "Selecting modernization without any candidate suggests missing input.",
            },
            verification: "At least one migration candidate exists, or a reviewer has confirmed that none is needed.",
          },
        ],
      };
    }

    // A system with both a profile and a candidate is ONE subject, not two.
    const systems = new Set([...candidates.map((c) => c.systemId), ...arch.profiles.filter((p) => p.status === "candidate").map((p) => p.systemId)]);
    const rationale = `${systems.size} modernization system(s) checked; ${failingSystems.size} not ready for planning.`;
    if (findings.length === 0) return passed(rationale);
    return { status: aggregateStatus(systems.size, failingSystems.size), rationale, findings };
  },
};

/** Q-IM-003 — exporters must not be blocked. */
export const exporterReadiness: ArchitectureQualityRule = {
  id: "Q-IM-003",
  version: "1.0.0",
  name: "Exporter readiness",
  description:
    "Surfaces implementation exporters whose readiness is `blocked` (fail) or `needs-review` (warning). `unsupported` exporters are not deficiencies. Exporters are opt-in, so the rule does not apply when none produced a bundle.",
  dimension: "implementation-readiness",
  severity: "major",
  weight: policyWeight("Q-IM-003"),
  appliesTo: ({ blueprint }) => (bundles(blueprint).length > 0 ? applicable() : notApplicable("No implementation exporter produced a bundle.")),
  evaluate: ({ blueprint }) => {
    const all = bundles(blueprint);
    const assessed = all.filter((b) => b.status !== "unsupported");
    if (assessed.length === 0) return unknownResult(`${all.length} exporter bundle(s) exist but all report readiness "unsupported"; there is no readiness to assess.`);
    const findings: FindingDraft[] = [];
    let blockedCount = 0;
    for (const b of assessed) {
      if (b.status === "ready") continue;
      const blocked = b.status === "blocked";
      if (blocked) blockedCount++;
      findings.push({
        subjectKey: b.key,
        title: `Exporter ${b.exporterId} is ${b.status} for ${b.targetId}`,
        description: `Exporter ${b.exporterId} reports readiness "${b.status}" for ${b.kind} ${b.targetId}${b.reasons.length ? `: ${b.reasons.slice(0, 3).join(" | ")}` : "."}`,
        severity: blocked ? "major" : "minor",
        classification: blocked ? "confirmed-deficiency" : "needs-human-review",
        architectureRefs: b.kind === "integration" ? [archRef("integration", b.targetId)] : [],
        qualityRefs: [{ kind: "integration-export", id: b.key }],
        remediation: {
          title: `Resolve the readiness issues of exporter ${b.exporterId}`,
          action: `Address the readiness reasons for ${b.targetId} (missing contracts, open gaps, unresolved conflicts) and regenerate the export; review the proposed files before use.`,
          justification: "Exporter output is a proposal; a blocked or review-required readiness means it cannot be used as an implementation starting point yet.",
        },
        verification: `Exporter ${b.exporterId} reports readiness "ready" for ${b.targetId}, or a human has reviewed and accepted the remaining reasons.`,
      });
    }
    const rationale = `${assessed.length} exporter bundle(s) assessed: ${assessed.filter((b) => b.status === "ready").length} ready, ${assessed.filter((b) => b.status === "needs-review").length} needs-review, ${blockedCount} blocked.`;
    if (findings.length === 0) return passed(rationale);
    return { status: blockedCount > 0 ? "fail" : "warning", rationale, findings };
  },
};

function bundles(blueprint: Parameters<ArchitectureQualityRule["evaluate"]>[0]["blueprint"]) {
  const out: Array<{ key: string; kind: "integration" | "modernization-candidate"; targetId: string; exporterId: string; status: string; reasons: string[] }> = [];
  for (const b of blueprint.integrations?.exports ?? []) {
    out.push({ key: `${b.exporterId}-${b.integrationId}`, kind: "integration", targetId: b.integrationId, exporterId: b.exporterId, status: b.readiness.status, reasons: b.readiness.reasons.filter((r) => r.severity !== "info").map((r) => r.description) });
  }
  for (const b of blueprint.modernization?.exports ?? []) {
    out.push({ key: `${b.exporterId}-${b.candidateId}`, kind: "modernization-candidate", targetId: b.candidateId, exporterId: b.exporterId, status: b.readiness.status, reasons: b.readiness.reasons.filter((r) => r.severity !== "info").map((r) => r.description) });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

export const IMPLEMENTATION_RULES: ArchitectureQualityRule[] = [integrationContractReadiness, modernizationPlanning, exporterReadiness];
