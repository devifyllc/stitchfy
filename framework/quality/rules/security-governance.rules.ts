/**
 * Dimension: Security & Governance (policy weight 20%).
 *
 * A passing result here means the SPECIFICATION documents a control; it never
 * means the control exists, works, or satisfies any regulation or standard.
 */

import type { ArchitectureQualityRule, FindingDraft } from "../engine/rule.types.js";
import type { AIAgentDefinition, AIAgentToolSpecification } from "../../capabilities/ai-agents/schemas/ai-agents.types.js";
import { aggregateStatus, applicable, archRef, byId, listIds, notApplicable, passed, policyWeight, reqRef } from "./rule-helpers.js";

/** Q-SG-001 — explicit security requirements need a trace into the security/governance architecture. */
export const securityRequirementCoverage: ArchitectureQualityRule = {
  id: "Q-SG-001",
  version: "1.0.1", // 1.0.1: references inside risk records no longer count as security coverage
  name: "Security requirement coverage",
  description:
    "Each explicit requirement classified as `security` is referenced by an entity in the generated security or governance architecture. Requirement types are keyword-classified, so findings are potential issues for human review.",
  dimension: "security-governance",
  severity: "major",
  weight: policyWeight("Q-SG-001"),
  appliesTo: ({ blueprint }) => (securityRequirements(blueprint.requirements).length > 0 ? applicable() : notApplicable("No explicit requirement is classified as security.")),
  evaluate: ({ blueprint, index }) => {
    const reqs = securityRequirements(blueprint.requirements);
    const missing = reqs.filter((r) => !index.requirementLinks(r.id).some((l) => l.level === "entity" && (l.section === "security" || l.section === "governance")));
    const evidenceRefs = reqs.map((r) => reqRef(r.id));
    if (missing.length === 0) return passed(`All ${reqs.length} security-classified requirement(s) are referenced by security or governance architecture entities.`, { evidenceRefs });
    return {
      status: "warning",
      rationale: `${missing.length} of ${reqs.length} security-classified requirement(s) are not referenced by the security/governance architecture (${listIds(missing.map((r) => r.id))}).`,
      evidenceRefs,
      findings: missing.map((r) => ({
        subjectKey: r.id,
        title: `${r.id} (security) is not covered by the security architecture`,
        description: `Requirement ${r.id} is classified as "security" but no security or governance entity references it.`,
        classification: "needs-human-review" as const,
        evidenceRefs: [reqRef(r.id)],
        remediation: {
          title: `Confirm the security treatment of ${r.id}`,
          action: `Review ${r.id}. If it is a real security need, add or link the security requirement, control or trust boundary that addresses it; if the classification is wrong, reword the requirement.`,
          justification: "The requirement type is assigned by keyword classification, so a human must confirm the gap before the architecture changes.",
        },
        verification: `${r.id} is referenced by a security or governance entity, or has been reviewed and reclassified.`,
      })),
    };
  },
};

function securityRequirements(requirements: ReadonlyArray<import("../../discovery/requirements/requirement.types.js").RequirementItem> | undefined) {
  return (requirements ?? []).filter((r) => r.type === "security" && r.priority !== "wont" && r.metadata.sources.some((s) => s.sourceType === "input")).sort(byId);
}

type SensitiveSubject = { key: string; label: string; covered: boolean; weakProtection?: string; refs: FindingDraft["architectureRefs"] };

/** Q-SG-002 — sensitive data must have documented protection. */
export const sensitiveDataProtection: ArchitectureQualityRule = {
  id: "Q-SG-002",
  version: "1.0.0",
  name: "Sensitive-data protection",
  description:
    "Where the blueprint explicitly marks data as sensitive (a confidential/restricted data contract, an integration or AI memory flagged as containing sensitive data), a corresponding data-protection or integration-security specification exists. Unclassified (`unknown`) data is not treated as sensitive.",
  dimension: "security-governance",
  severity: "major",
  weight: policyWeight("Q-SG-002"),
  appliesTo: (ctx) => (collectSensitive(ctx).length > 0 ? applicable() : notApplicable("The blueprint carries no explicit sensitive-data evidence (confidential/restricted contracts or sensitive-data flags).")),
  evaluate: (ctx) => {
    const subjects = collectSensitive(ctx);
    const uncovered = subjects.filter((s) => !s.covered);
    const weak = subjects.filter((s) => s.covered && s.weakProtection);
    const findings: FindingDraft[] = [];

    for (const s of uncovered) {
      findings.push({
        subjectKey: s.key,
        title: `${s.label} handles sensitive data without a protection specification`,
        description: `${s.label} is marked as handling sensitive data, but no data-protection or integration-security specification covers it.`,
        classification: "confirmed-deficiency",
        architectureRefs: s.refs,
        remediation: {
          title: `Specify protection for ${s.label}`,
          action: `Add a data-protection requirement (classification, encryption in transit/at rest, retention) covering ${s.label}, and link it to the affected data contract or integration.`,
          justification: "Data flagged as sensitive in the architecture needs an explicit, reviewable protection requirement before implementation planning.",
        },
        verification: `A data-protection or integration-security requirement references ${s.label}.`,
      });
    }
    for (const s of weak) {
      findings.push({
        subjectKey: `${s.key}-DETAIL`,
        title: `Protection for ${s.label} does not state its controls`,
        description: `${s.label} has a protection specification, but ${s.weakProtection}.`,
        severity: "minor",
        classification: "needs-human-review",
        architectureRefs: s.refs,
        remediation: {
          title: `Complete the protection details for ${s.label}`,
          action: `Have the data owner state the classification and the encryption expectations for ${s.label} and record them in its data-protection requirement.`,
          justification: "A protection requirement with unknown classification and encryption cannot be reviewed or implemented.",
        },
        verification: `The data-protection requirement for ${s.label} states its classification and encryption expectations.`,
      });
    }

    const rationale = `${subjects.length} sensitive-data subject(s): ${subjects.length - uncovered.length} with a documented protection specification, ${uncovered.length} without; ${weak.length} specified without stating controls.`;
    if (findings.length === 0) return passed(rationale);
    return { status: uncovered.length > 0 ? aggregateStatus(subjects.length, uncovered.length) : "warning", rationale, findings };
  },
};

function collectSensitive({ blueprint }: Parameters<ArchitectureQualityRule["evaluate"]>[0]): SensitiveSubject[] {
  const protection = blueprint.security?.dataProtection ?? [];
  const integrationSecurity = blueprint.security?.integrationSecurity ?? [];
  const subjects: SensitiveSubject[] = [];

  for (const integration of blueprint.integrations?.integrations ?? []) {
    for (const contract of integration.dataContracts) {
      if (contract.sensitivity !== "confidential" && contract.sensitivity !== "restricted") continue;
      const matches = protection.filter((p) => p.dataContractIds.includes(contract.id));
      const weak = matches.length > 0 && matches.every((p) => p.classification === "unknown" || (p.encryptionInTransit === "unknown" && p.encryptionAtRest === "unknown"));
      subjects.push({
        key: `${integration.id}-${contract.id}`,
        label: `data contract ${contract.id} (${contract.sensitivity}) of integration ${integration.id}`,
        covered: matches.length > 0,
        weakProtection: weak ? "its classification or encryption expectations are unknown" : undefined,
        refs: [archRef("integration", integration.id), archRef("data-contract", contract.id)],
      });
    }
    if (integration.security.containsSensitiveData === true) {
      const contractIds = new Set(integration.dataContracts.map((c) => c.id));
      const viaIntegration = integrationSecurity.some((s) => s.integrationId === integration.id && s.relatedSecurityRequirementIds.length > 0);
      const matches = protection.filter((p) => p.dataContractIds.some((id) => contractIds.has(id)));
      subjects.push({ key: `${integration.id}-FLAG`, label: `integration ${integration.id}`, covered: viaIntegration || matches.length > 0, refs: [archRef("integration", integration.id)] });
    }
  }

  for (const agent of blueprint.ai?.agents ?? []) {
    if (agent.memory.containsSensitiveData !== true) continue;
    const entityIds = new Set(agent.memory.dataEntityIds);
    const viaData = protection.some((p) => p.dataEntityIds.some((id) => entityIds.has(id)));
    const viaGovernance = (blueprint.governance?.aiAgentControls ?? []).some((c) => c.agentId === agent.id && c.type === "memory");
    subjects.push({ key: `${agent.id}-MEMORY`, label: `memory of AI agent ${agent.id}`, covered: viaData || viaGovernance, refs: [archRef("ai-agent", agent.id)] });
  }

  return subjects.sort((a, b) => (a.key < b.key ? -1 : 1));
}

function toolHasBoundary(agent: AIAgentDefinition, tool: AIAgentToolSpecification): boolean {
  const covers = (refs: ReadonlyArray<{ entityType: string; entityId: string }>) =>
    refs.some(
      (a) =>
        (a.entityType === "ai-tool" && a.entityId === tool.id) ||
        (tool.integrationId !== undefined && a.entityType === "integration" && a.entityId === tool.integrationId) ||
        (tool.workflowId !== undefined && a.entityType === "workflow" && a.entityId === tool.workflowId)
    );
  return (
    agent.permissions.some((p) => covers(p.appliesTo)) ||
    agent.guardrails.some((g) => g.appliesToToolIds.includes(tool.id)) ||
    agent.humanOversight.some((h) => h.appliesToToolIds.includes(tool.id))
  );
}

/** Q-SG-003 — every AI tool needs a documented authorization boundary. */
export const aiToolAuthorization: ArchitectureQualityRule = {
  id: "Q-SG-003",
  version: "1.0.0",
  name: "AI tool authorization",
  description:
    "Every tool of every generated AI agent is covered by a permission, tool-scoped guardrail or human-oversight entry. Missing boundaries on write/notify tools are failures; on read-only or unclassified tools they are warnings.",
  dimension: "security-governance",
  severity: "major",
  weight: policyWeight("Q-SG-003"),
  appliesTo: ({ blueprint }) => ((blueprint.ai?.agents ?? []).some((a) => a.tools.length > 0) ? applicable() : notApplicable("The blueprint defines no AI agent tools.")),
  evaluate: ({ blueprint }) => {
    const findings: FindingDraft[] = [];
    let total = 0;
    let impactful = 0;
    for (const agent of [...(blueprint.ai?.agents ?? [])].sort(byId)) {
      for (const tool of [...agent.tools].sort(byId)) {
        total++;
        if (toolHasBoundary(agent, tool)) continue;
        const writes = tool.sideEffect === "write" || tool.sideEffect === "notify";
        if (writes) impactful++;
        findings.push({
          subjectKey: `${agent.id}-${tool.id}`,
          title: `Tool ${tool.id} of ${agent.id} has no documented authorization boundary`,
          description: `Tool ${tool.id} (${tool.name}, side effect: ${tool.sideEffect}) of AI agent ${agent.id} is not covered by any permission, tool-scoped guardrail or human-oversight entry.`,
          severity: writes ? "major" : "minor",
          classification: tool.sideEffect === "unknown" ? "needs-human-review" : "confirmed-deficiency",
          architectureRefs: [archRef("ai-agent", agent.id), archRef("ai-tool", tool.id)],
          remediation: {
            title: `Document what ${agent.id} may do with ${tool.id}`,
            action: `Add a permission (allowed action and conditions) for tool ${tool.id}, and a tool-scoped guardrail or human-oversight step if it has side effects.`,
            justification: "Without a stated boundary, the specification does not say what the agent is allowed to do with the tool.",
          },
          verification: `Tool ${tool.id} is referenced by a permission, a tool-scoped guardrail or a human-oversight entry of agent ${agent.id}.`,
        });
      }
    }
    const rationale = `${total} AI tool(s) inspected; ${findings.length} without a documented authorization boundary (${impactful} with write/notify side effects).`;
    if (findings.length === 0) return passed(rationale);
    return { status: impactful > 0 ? "fail" : "warning", rationale, findings };
  },
};

/** Q-SG-004 — required human approvals must be represented in workflows and governance. */
export const humanApprovalCoverage: ArchitectureQualityRule = {
  id: "Q-SG-004",
  version: "1.0.0",
  name: "Human approval coverage",
  description:
    "Every human touchpoint that requires approval is represented by a workflow approval (matched on the approval identity) and by a governance control; every AI tool or oversight entry that requires approval is covered by human oversight / governance controls.",
  dimension: "security-governance",
  severity: "major",
  weight: policyWeight("Q-SG-004"),
  appliesTo: (ctx) => (collect(ctx).total > 0 ? applicable() : notApplicable("No human approval requirement is declared by the workflow plan or AI agents.")),
  evaluate: (ctx) => {
    const { total, failing, findings } = collect(ctx);
    const rationale = `${total} required human approval(s) checked; ${failing} not represented in the architecture, ${findings.length - failing} governance detail(s) missing.`;
    if (findings.length === 0) return passed(rationale);
    return { status: failing === 0 ? "warning" : aggregateStatus(total, failing), rationale, findings };
  },
};

function collect({ blueprint }: Parameters<ArchitectureQualityRule["evaluate"]>[0]): { total: number; failing: number; findings: FindingDraft[] } {
  const findings: FindingDraft[] = [];
  let total = 0;
  let failing = 0;

  const workflows = blueprint.automation?.workflows ?? [];
  const controls = blueprint.governance?.humanOversight ?? [];
  for (const tp of [...(blueprint.automation?.plan?.humanTouchpoints ?? [])].sort(byId)) {
    if (tp.approval.approvalRequired !== true) continue;
    total++;
    const match = workflows.flatMap((w) => w.approvals.map((a) => ({ wf: w, approval: a }))).find((x) => x.approval.approval.id === tp.approval.id);
    if (!match) {
      failing++;
      findings.push({
        subjectKey: tp.id,
        title: `Required approval ${tp.id} is not represented in any workflow`,
        description: `Human touchpoint ${tp.id} requires approval by ${tp.approval.approverRole} (${tp.reason}), but no workflow approval step corresponds to it.`,
        classification: "confirmed-deficiency",
        qualityRefs: [{ kind: "workflow-approval", id: tp.id }],
        remediation: {
          title: `Add the ${tp.id} approval step to the workflow`,
          action: `Add a human-approval step for ${tp.approval.approverRole} to the relevant workflow so that ${tp.id} is enforced before the automated path continues.`,
          justification: "An approval the plan marks as required but the workflow does not contain would let the automated path proceed unreviewed.",
        },
        verification: `A workflow approval step corresponds to touchpoint ${tp.id}.`,
      });
    } else if (!controls.some((c) => c.approvalId === match.approval.id)) {
      findings.push({
        subjectKey: `${tp.id}-GOVERNANCE`,
        title: `Approval ${match.approval.id} has no governance control`,
        description: `Workflow ${match.wf.id} contains approval ${match.approval.id}, but the governance plan has no human-oversight control referencing it.`,
        severity: "minor",
        classification: "confirmed-deficiency",
        architectureRefs: [archRef("workflow", match.wf.id), archRef("approval", match.approval.id)],
        qualityRefs: [{ kind: "workflow-approval", id: tp.id }],
        remediation: {
          title: `Record a governance control for ${match.approval.id}`,
          action: `Add a human-oversight control to the governance plan that references approval ${match.approval.id} and workflow ${match.wf.id}.`,
          justification: "Governance should list the approvals the workflows rely on so they can be reviewed independently of the workflow.",
        },
        verification: `The governance plan contains a human-oversight control referencing approval ${match.approval.id}.`,
      });
    }
  }

  for (const agent of [...(blueprint.ai?.agents ?? [])].sort(byId)) {
    for (const tool of [...agent.tools].sort(byId)) {
      if (tool.approvalRequired !== true) continue;
      total++;
      if (!agent.humanOversight.some((h) => h.appliesToToolIds.includes(tool.id))) {
        failing++;
        findings.push({
          subjectKey: `${agent.id}-${tool.id}`,
          title: `Tool ${tool.id} requires approval but has no human-oversight entry`,
          description: `Tool ${tool.id} of AI agent ${agent.id} is marked approvalRequired, yet no human-oversight entry of the agent applies to it.`,
          classification: "confirmed-deficiency",
          architectureRefs: [archRef("ai-agent", agent.id), archRef("ai-tool", tool.id)],
          remediation: {
            title: `Add human oversight for ${tool.id}`,
            action: `Add a human-oversight entry for agent ${agent.id} that applies to tool ${tool.id} and names the approver role.`,
            justification: "A tool declared as requiring approval must have a stated approval step in the agent specification.",
          },
          verification: `A human-oversight entry of agent ${agent.id} applies to tool ${tool.id}.`,
        });
      }
    }
    for (const oversight of [...agent.humanOversight].sort(byId)) {
      if (oversight.approval.approvalRequired !== true) continue;
      total++;
      if (!(blueprint.governance?.aiAgentControls ?? []).some((c) => c.agentId === agent.id && c.type === "human-approval")) {
        findings.push({
          subjectKey: `${agent.id}-${oversight.id}`,
          title: `Oversight ${oversight.id} has no governance control`,
          description: `AI agent ${agent.id} requires human approval (${oversight.id}) but the governance plan has no human-approval control for the agent.`,
          severity: "minor",
          classification: "confirmed-deficiency",
          architectureRefs: [archRef("ai-agent", agent.id)],
          remediation: {
            title: `Record a governance control for ${oversight.id}`,
            action: `Add a human-approval AI agent control for ${agent.id} to the governance plan.`,
            justification: "Governance should enumerate the human approvals that constrain an AI agent.",
          },
          verification: `The governance plan contains a human-approval control for agent ${agent.id}.`,
        });
      }
    }
  }
  return { total, failing, findings };
}

export const SECURITY_GOVERNANCE_RULES: ArchitectureQualityRule[] = [securityRequirementCoverage, sensitiveDataProtection, aiToolAuthorization, humanApprovalCoverage];
