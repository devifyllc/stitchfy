/**
 * Dimension: Operational Readiness (policy weight 15%).
 *
 * Rules only compare what is explicitly declared with what is specified.
 * They never invent latency thresholds, SLAs, availability percentages or
 * cloud costs, and never require a number the input did not state.
 */

import type { ArchitectureQualityRule, FindingDraft } from "../engine/rule.types.js";
import { aggregateStatus, applicable, archRef, byId, listIds, notApplicable, passed, policyWeight, reqRef, unknownResult } from "./rule-helpers.js";

/** Q-OP-001 — operational requirements recognized by the observability capability need observability architecture. */
export const observabilityCoverage: ArchitectureQualityRule = {
  id: "Q-OP-001",
  version: "1.0.0",
  name: "Observability coverage",
  description:
    "Every requirement the observability capability itself recognized as an explicit operational requirement (observability.plan.explicitOperationalRequirementIds) is referenced by an entity in the observability architecture.",
  dimension: "operational-readiness",
  severity: "major",
  weight: policyWeight("Q-OP-001"),
  appliesTo: ({ blueprint }) =>
    (blueprint.observability?.plan?.explicitOperationalRequirementIds.length ?? 0) > 0 ? applicable() : notApplicable("The observability plan records no explicit operational requirement."),
  evaluate: ({ blueprint, index }) => {
    const ids = [...new Set(blueprint.observability?.plan?.explicitOperationalRequirementIds ?? [])].sort();
    const evidenceRefs = ids.map(reqRef);
    const findings: FindingDraft[] = [];
    let failing = 0;
    for (const id of ids) {
      if (!index.requirements.has(id)) {
        failing++;
        findings.push(finding(id, `The observability plan lists ${id} as an explicit operational requirement, but no such requirement exists in the blueprint.`, "Repair the observability plan so it references an existing requirement."));
        continue;
      }
      const links = index.requirementLinks(id).filter((l) => l.section === "observability" && l.level === "entity");
      if (links.length === 0) {
        failing++;
        findings.push(finding(id, `Requirement ${id} is an explicit operational requirement, but no signal, alert, health, log, metric or objective in the observability architecture references it.`, `Add the telemetry, alert or health specification that realizes ${id} and reference the requirement from it.`));
      }
    }
    const rationale = `${ids.length} explicit operational requirement(s) checked; ${ids.length - failing} referenced by the observability architecture.`;
    if (failing === 0) return passed(rationale, { evidenceRefs });
    return { status: aggregateStatus(ids.length, failing), rationale, evidenceRefs, findings };

    function finding(reqId: string, description: string, action: string): FindingDraft {
      return {
        subjectKey: reqId,
        title: `${reqId} has no observability coverage`,
        description,
        classification: "confirmed-deficiency",
        evidenceRefs: [reqRef(reqId)],
        remediation: { title: `Cover ${reqId} in the observability architecture`, action, justification: "An explicitly requested operational need that no telemetry specification references cannot be monitored as specified." },
        verification: `${reqId} is referenced by at least one entity of the observability architecture.`,
      };
    }
  },
};

/** Q-OP-002 — selected deployment architecture must describe deployment units. */
export const deploymentCoverage: ArchitectureQualityRule = {
  id: "Q-OP-002",
  version: "1.0.0",
  name: "Deployment coverage",
  description:
    "When the cloud/deployment capability was selected (or its section exists), the architecture defines at least one deployment unit and is not left in a draft/needs-review state without explanation.",
  dimension: "operational-readiness",
  severity: "major",
  weight: policyWeight("Q-OP-002"),
  appliesTo: ({ blueprint, index }) =>
    blueprint.architecture !== undefined || index.selectedCapabilities?.has("cloud") ? applicable() : notApplicable("Deployment architecture was not required by this solution."),
  evaluate: ({ blueprint }) => {
    const section = blueprint.architecture;
    if (!section) return unknownResult("The cloud capability was selected but the blueprint has no deployment architecture to assess; see Q-AC-001/Q-AC-002 for the execution problem.");
    const arch = section.architecture;
    const findings: FindingDraft[] = [];

    if (arch.deploymentUnits.length === 0) {
      findings.push({
        subjectKey: "NO-UNITS",
        title: "Deployment architecture defines no deployment unit",
        description: "The deployment architecture was generated but contains no deployment unit, so there is nothing to implement or review.",
        classification: "confirmed-deficiency",
        remediation: {
          title: "Identify the deployable units",
          action: "Provide the runtime components (web frontend, API, worker, workflow runtime, ...) the solution needs in the deployment requirements, then regenerate the architecture.",
          justification: "Deployment planning requires at least the units that will be deployed.",
        },
        verification: "The deployment architecture lists at least one deployment unit traced to the solution's workflows, integrations or agents.",
      });
      return { status: "fail", rationale: `Deployment architecture has 0 deployment units (status: ${arch.status}).`, findings };
    }

    if (arch.status !== "complete") {
      findings.push({
        subjectKey: "STATUS",
        title: `Deployment architecture status is "${arch.status}"`,
        description: `The deployment architecture reports status "${arch.status}"${arch.statusReasons.length ? `: ${arch.statusReasons.slice(0, 3).join(" | ")}` : "."}`,
        classification: "needs-human-review",
        architectureRefs: arch.deploymentUnits.map((u) => archRef("deployment-unit", u.id)),
        remediation: {
          title: "Review the open points of the deployment architecture",
          action: "Work through the listed status reasons and information gaps with the platform owner, then regenerate the architecture.",
          justification: "The capability itself marked the specification as not final.",
        },
        verification: "The deployment architecture status is complete, or each remaining status reason has been reviewed and accepted by a human.",
      });
      return { status: "warning", rationale: `Deployment architecture defines ${arch.deploymentUnits.length} unit(s) but its status is "${arch.status}".`, architectureRefs: arch.deploymentUnits.map((u) => archRef("deployment-unit", u.id)), findings };
    }
    return passed(`Deployment architecture defines ${arch.deploymentUnits.length} unit(s) and reports status "complete".`, { architectureRefs: arch.deploymentUnits.map((u) => archRef("deployment-unit", u.id)) });
  },
};

/** Q-OP-003 — declared reliability expectations need a stated treatment. */
export const reliabilityCoverage: ArchitectureQualityRule = {
  id: "Q-OP-003",
  version: "1.0.0",
  name: "Reliability coverage",
  description:
    "Integrations that declare retry, timeout or idempotency needs document at least one failure scenario, and resilience requirements carry an explicit strategy. No threshold or target is ever required or invented.",
  dimension: "operational-readiness",
  severity: "minor",
  weight: policyWeight("Q-OP-003"),
  appliesTo: ({ blueprint }) => (subjects(blueprint).length > 0 ? applicable() : notApplicable("No reliability need is declared by integrations or resilience requirements.")),
  evaluate: ({ blueprint }) => {
    const subs = subjects(blueprint);
    const findings: FindingDraft[] = [];
    for (const s of subs) if (s.finding) findings.push(s.finding);
    const rationale = `${subs.length} declared reliability need(s) checked; ${findings.length} without a stated treatment.`;
    if (findings.length === 0) return passed(rationale);
    // A potential issue that needs human review can warn but never "fail": only confirmed deficiencies fail a rule.
    const confirmed = findings.filter((f) => f.classification === "confirmed-deficiency").length;
    return { status: confirmed === 0 ? "warning" : aggregateStatus(subs.length, confirmed), rationale, findings };
  },
};

function subjects(blueprint: Parameters<ArchitectureQualityRule["evaluate"]>[0]["blueprint"]): Array<{ finding?: FindingDraft }> {
  const out: Array<{ finding?: FindingDraft }> = [];
  for (const i of [...(blueprint.integrations?.integrations ?? [])].sort(byId)) {
    const r = i.reliability;
    if (r.retryRequired !== true && r.timeoutRequired !== true && r.idempotencyRequired !== true) continue;
    const declared = [r.retryRequired === true && "retry", r.timeoutRequired === true && "timeout", r.idempotencyRequired === true && "idempotency"].filter(Boolean).join(", ");
    out.push(
      i.failureScenarios.length > 0
        ? {}
        : {
            finding: {
              subjectKey: i.id,
              title: `Integration ${i.id} declares ${declared} but no failure scenario`,
              description: `Integration ${i.id} requires ${declared} yet documents no failure scenario describing what happens when a call fails.`,
              classification: "confirmed-deficiency",
              architectureRefs: [archRef("integration", i.id)],
              remediation: {
                title: `Document failure handling for ${i.id}`,
                action: `Add the failure scenarios (condition and handling: retry, human review, fail) for integration ${i.id}.`,
                justification: "Declared reliability behavior is only reviewable if the failure it protects against is described.",
              },
              verification: `Integration ${i.id} lists at least one failure scenario with a handling decision.`,
            },
          }
    );
  }
  for (const r of [...(blueprint.architecture?.architecture.resilienceRequirements ?? [])].sort(byId)) {
    out.push(
      r.strategy === "explicit"
        ? {}
        : {
            finding: {
              subjectKey: r.id,
              title: `Resilience requirement ${r.id} has no explicit strategy`,
              description: `Resilience requirement ${r.id} (${r.concern}) is recorded without an explicit strategy: ${r.description}`,
              classification: "needs-human-review",
              architectureRefs: r.target.map((t) => ({ ...t })),
              qualityRefs: [{ kind: "resilience-requirement", id: r.id }],
              remediation: {
                title: `Decide the resilience strategy for ${r.id}`,
                action: `Agree with the platform owner how ${r.concern} is to be handled and state it in the deployment requirements; do not assume a strategy.`,
                justification: "The capability deliberately left the strategy unspecified because the input did not state one.",
              },
              verification: `Resilience requirement ${r.id} carries an explicit strategy stated by the business or has been consciously accepted as unspecified.`,
            },
          }
    );
  }
  return out;
}

export const OPERATIONS_RULES: ArchitectureQualityRule[] = [observabilityCoverage, deploymentCoverage, reliabilityCoverage];
