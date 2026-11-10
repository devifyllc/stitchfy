/**
 * Rule-level tests: for every rule in the built-in catalog a positive (pass),
 * a negative (warning/fail) and an ambiguous (not-applicable / unknown) case,
 * plus rule-specific edge cases. Run with `npm run test`.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { requiredRequirementTraceability, acceptanceCriteriaCoverage, referenceIntegrity } from "../../framework/quality/rules/traceability.rules.js";
import { selectedCapabilityExecution, capabilityOutputConsistency, blockingInformationGaps, explicitRequirementCoverage } from "../../framework/quality/rules/completeness.rules.js";
import { securityRequirementCoverage, sensitiveDataProtection, aiToolAuthorization, humanApprovalCoverage } from "../../framework/quality/rules/security-governance.rules.js";
import { observabilityCoverage, deploymentCoverage, reliabilityCoverage } from "../../framework/quality/rules/operations.rules.js";
import { integrationContractReadiness, modernizationPlanning, exporterReadiness } from "../../framework/quality/rules/implementation.rules.js";
import { BUILT_IN_RULES } from "../../framework/quality/rules/index.js";
import { QUALITY_POLICY_V1 } from "../../framework/quality/policies/quality-policy.v1.js";
import { agent, capResult, cloudSection, evidenceRef, integration, integrationsSection, minimalBlueprint, planning, req, run, tool } from "./quality-fixtures.js";

const status = (r: ReturnType<typeof run>) => (r.applicability.applicable ? r.evaluation!.status : "not-applicable");

describe("catalog", () => {
  test("every rule has a policy weight, a version, and a stable id", () => {
    assert.equal(BUILT_IN_RULES.length, 17);
    for (const rule of BUILT_IN_RULES) {
      assert.match(rule.id, /^Q-(TR|AC|SG|OP|IM)-\d{3}$/);
      assert.equal(rule.weight, QUALITY_POLICY_V1.ruleWeights[rule.id]);
      assert.ok(rule.version);
    }
    assert.equal(new Set(BUILT_IN_RULES.map((r) => r.id)).size, 17);
  });
});

describe("Q-TR-001 required requirement traceability", () => {
  const linkedByIntegration = (id: string) => integrationsSection([integration("INT-001", { relatedRequirementIds: [id] })]);
  test("pass: every must requirement referenced by an architecture entity", () => {
    assert.equal(status(run(requiredRequirementTraceability, minimalBlueprint({ requirements: [req("REQ-001")], integrations: linkedByIntegration("REQ-001") }))), "pass");
  });
  test("fail: no must requirement has any link", () => {
    const r = run(requiredRequirementTraceability, minimalBlueprint({ requirements: [req("REQ-001")], integrations: integrationsSection([integration("INT-001")]) }));
    assert.equal(r.evaluation!.status, "fail");
    assert.equal(r.evaluation!.findings[0].subjectKey, "REQ-001");
    assert.deepEqual(r.evaluation!.findings[0].evidenceRefs, [{ entityType: "requirement", entityId: "REQ-001" }]);
  });
  test("warning: some linked, some not; plan-only is partial", () => {
    const bp = minimalBlueprint({
      requirements: [req("REQ-001"), req("REQ-002"), req("REQ-003")],
      integrations: integrationsSection([integration("INT-001", { relatedRequirementIds: ["REQ-001"] })], { plan: { requirementIds: ["REQ-002"], candidates: [] } }),
    });
    const r = run(requiredRequirementTraceability, bp);
    assert.equal(r.evaluation!.status, "warning");
    const bySubject = Object.fromEntries(r.evaluation!.findings.map((f) => [f.subjectKey, f.severity]));
    assert.equal(bySubject["REQ-002"], "minor"); // plan-only
    assert.ok(r.evaluation!.findings.some((f) => f.subjectKey === "REQ-003"));
  });
  test("not-applicable: no must requirement; should/could and inferred ones do not count", () => {
    assert.equal(status(run(requiredRequirementTraceability, minimalBlueprint({ requirements: [req("REQ-001", { priority: "should" })] }))), "not-applicable");
    assert.equal(status(run(requiredRequirementTraceability, minimalBlueprint({ requirements: [req("REQ-001", { metadata: { confidence: 0.5, sources: [{ sourceType: "derived" }], inferred: true } })] }))), "not-applicable");
  });
  test("unknown: must requirements exist but there is no architecture section to trace into", () => {
    assert.equal(status(run(requiredRequirementTraceability, minimalBlueprint({ requirements: [req("REQ-001")] }))), "unknown");
  });
  test("a risk record that cites a requirement is not architecture coverage", () => {
    const risk = { id: "RISK-001", category: "security", description: "d", evidenceRefs: [evidenceRef("requirement", "REQ-001")], relatedArchitectureRefs: [] };
    const onlyRisk = minimalBlueprint({ requirements: [req("REQ-001")], risks: [risk], security: { requirements: [], risks: [risk] }, integrations: integrationsSection([integration("INT-001")]) });
    const r = run(requiredRequirementTraceability, onlyRisk);
    assert.equal(r.evaluation!.status, "fail");
    assert.equal(r.evaluation!.findings[0].subjectKey, "REQ-001");
    // ...while a real architecture entity next to the risk does cover it
    const both = minimalBlueprint({ requirements: [req("REQ-001")], risks: [risk], integrations: integrationsSection([integration("INT-001", { relatedRequirementIds: ["REQ-001"] })]) });
    assert.equal(run(requiredRequirementTraceability, both).evaluation!.status, "pass");
  });
  test("keyword similarity is never traceability", () => {
    const bp = minimalBlueprint({
      requirements: [req("REQ-001", { description: "Send customer notification emails" })],
      integrations: integrationsSection([integration("INT-001", { name: "Customer notification email integration", purpose: "Send customer notification emails" })]),
    });
    assert.equal(run(requiredRequirementTraceability, bp).evaluation!.status, "fail");
  });
});

describe("Q-TR-002 acceptance criteria coverage", () => {
  test("pass: every must requirement has criteria", () => assert.equal(status(run(acceptanceCriteriaCoverage, minimalBlueprint({ requirements: [req("REQ-001", { acceptanceCriteria: ["Given…"] })] }))), "pass"));
  test("warning (one finding per requirement) once ANY requirement shows criteria can be captured", () => {
    const r = run(acceptanceCriteriaCoverage, minimalBlueprint({ requirements: [req("REQ-001"), req("REQ-002", { acceptanceCriteria: ["x"] })] }));
    assert.equal(r.evaluation!.status, "warning");
    assert.deepEqual(r.evaluation!.findings.map((f) => f.subjectKey), ["REQ-001"]);
  });
  test("a non-must requirement carrying criteria is enough proof that criteria can be captured", () => {
    const r = run(acceptanceCriteriaCoverage, minimalBlueprint({ requirements: [req("REQ-001"), req("REQ-002", { priority: "should", acceptanceCriteria: ["x"] })] }));
    assert.equal(r.evaluation!.status, "warning");
  });
  test("unknown (no finding, no score penalty) when no requirement in the blueprint has criteria — omission is indistinguishable from an uncaptured field", () => {
    const r = run(acceptanceCriteriaCoverage, minimalBlueprint({ requirements: [req("REQ-001"), req("REQ-002"), req("REQ-003", { priority: "should" })] }));
    assert.equal(r.evaluation!.status, "unknown");
    assert.deepEqual(r.evaluation!.findings, []);
    assert.match(r.evaluation!.rationale, /extractor/);
    assert.deepEqual(r.evaluation!.evidenceRefs!.map((e) => e.entityId), ["REQ-001", "REQ-002"]);
  });
  test("not-applicable without must requirements", () => assert.equal(status(run(acceptanceCriteriaCoverage, minimalBlueprint())), "not-applicable"));
  test("rule version records the applicability change", () => assert.equal(acceptanceCriteriaCoverage.version, "1.0.1"));
});

describe("Q-TR-003 reference integrity", () => {
  test("pass: references resolve", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], integrations: integrationsSection([integration("INT-001", { evidenceRefs: [evidenceRef("requirement", "REQ-001")] })]) });
    assert.equal(status(run(referenceIntegrity, bp)), "pass");
  });
  test("fail: dangling reference is recorded, not discarded", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], integrations: integrationsSection([integration("INT-001", { evidenceRefs: [evidenceRef("requirement", "REQ-999")], relatedRequirementIds: ["REQ-998"] })]) });
    const r = run(referenceIntegrity, bp);
    assert.equal(r.evaluation!.status, "fail");
    assert.deepEqual(r.evaluation!.findings.map((f) => f.subjectKey).sort(), ["evidence-requirement-REQ-999", "related-requirement-ids-requirement-REQ-998"]);
  });
  test("dangling architecture reference (ai-tool) is detected", () => {
    const bp = minimalBlueprint({ ai: { implemented: true, agents: [agent("AIAGENT-001", { permissions: [{ id: "P", action: "read", appliesTo: [{ entityType: "ai-tool", entityId: "AITOOL-404" }], evidenceRefs: [] }] })], toolCatalog: [], artifacts: [], notes: [] } });
    assert.equal(run(referenceIntegrity, bp).evaluation!.status, "fail");
  });
  test("fail: a traceability link to a missing carried-type endpoint (e.g. REQ-404) is reported, not lost", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], processes: [{ id: "PROC-001" }], traceability: [{ fromId: "PROC-001", toId: "REQ-001", relationship: "addresses" }, { fromId: "PROC-001", toId: "REQ-404", relationship: "addresses" }, { fromId: "PROC-001", toId: "OUTCOME-9", relationship: "addresses" }] });
    const r = run(referenceIntegrity, bp);
    assert.equal(r.evaluation!.status, "fail");
    assert.deepEqual(r.evaluation!.findings.map((f) => f.subjectKey), ["traceability-requirement-REQ-404"]);
    assert.deepEqual(r.evaluation!.findings[0].evidenceRefs, [{ entityType: "requirement", entityId: "REQ-404" }]);
  });
  test("the same missing target seen through two channels yields two findings (nothing is silently merged)", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], traceability: [{ fromId: "REQ-001", toId: "REQ-404", relationship: "addresses" }], integrations: integrationsSection([integration("INT-001", { evidenceRefs: [evidenceRef("requirement", "REQ-404")] })]) });
    const r = run(referenceIntegrity, bp);
    assert.deepEqual(r.evaluation!.findings.map((f) => f.subjectKey).sort(), ["evidence-requirement-REQ-404", "traceability-requirement-REQ-404"]);
  });
  test("unknown when only unverifiable references exist; not-applicable when none", () => {
    const bp = minimalBlueprint({ integrations: integrationsSection([integration("INT-001", { evidenceRefs: [evidenceRef("outcome", "OUTCOME-001"), evidenceRef("integration", "INTNEED-001")] })]) });
    assert.equal(status(run(referenceIntegrity, bp)), "unknown");
    assert.equal(status(run(referenceIntegrity, minimalBlueprint())), "not-applicable");
  });
});

describe("Q-AC-001 selected capability execution", () => {
  test("pass", () => assert.equal(status(run(selectedCapabilityExecution, minimalBlueprint({ planning: planning(["cloud"]), capabilities: [capResult("cloud")] }))), "pass"));
  test("fail: failed, missing, and skipped-though-selected capabilities", () => {
    const r = run(selectedCapabilityExecution, minimalBlueprint({ planning: planning(["cloud", "integrations", "observability"]), capabilities: [capResult("cloud", "failed", { error: "boom" }), capResult("observability", "skipped")] }));
    assert.equal(r.evaluation!.status, "fail");
    assert.deepEqual(r.evaluation!.findings.map((f) => f.subjectKey).sort(), ["cloud", "integrations", "observability"]);
    assert.match(r.evaluation!.findings.find((f) => f.subjectKey === "cloud")!.description, /boom/);
  });
  test("not-applicable when nothing was selected or executed; non-selected skipped capability is fine", () => {
    assert.equal(status(run(selectedCapabilityExecution, minimalBlueprint())), "not-applicable");
    assert.equal(status(run(selectedCapabilityExecution, minimalBlueprint({ planning: planning(["cloud"]), capabilities: [capResult("cloud"), capResult("modernization", "skipped")] }))), "pass");
  });
});

describe("Q-AC-002 capability output consistency", () => {
  test("pass", () => assert.equal(status(run(capabilityOutputConsistency, minimalBlueprint({ capabilities: [capResult("integrations")], integrations: integrationsSection([]) }))), "pass"));
  test("fail: executed without its section", () => {
    const r = run(capabilityOutputConsistency, minimalBlueprint({ capabilities: [capResult("integrations")] }));
    assert.equal(r.evaluation!.status, "fail");
    assert.match(r.evaluation!.findings[0].subjectKey, /integrations-INTEGRATIONS-MISSING/);
  });
  test("fail: section present although capability skipped or has no record; contradictory flags", () => {
    assert.equal(run(capabilityOutputConsistency, minimalBlueprint({ capabilities: [capResult("integrations", "skipped")], integrations: integrationsSection([]) })).evaluation!.status, "fail");
    assert.equal(run(capabilityOutputConsistency, minimalBlueprint({ capabilities: [capResult("cloud")], cloud: undefined, architecture: cloudSection(), integrations: integrationsSection([]) })).evaluation!.status, "fail");
    assert.equal(run(capabilityOutputConsistency, minimalBlueprint({ capabilities: [capResult("website", "executed", { success: false })] })).evaluation!.status, "fail");
  });
  test("not-applicable without execution results; website alone is nothing to cross-check", () => {
    assert.equal(status(run(capabilityOutputConsistency, minimalBlueprint())), "not-applicable");
    assert.equal(status(run(capabilityOutputConsistency, minimalBlueprint({ capabilities: [capResult("website")] }))), "not-applicable");
  });
  test("security-governance requires both sections", () => {
    const r = run(capabilityOutputConsistency, minimalBlueprint({ capabilities: [capResult("security-governance")], security: {} }));
    assert.equal(r.evaluation!.status, "fail");
    assert.equal(r.evaluation!.findings.length, 1);
  });
});

describe("Q-AC-003 blocking information gaps", () => {
  const gap = (id: string, blocking: boolean) => ({ id, topic: "t", question: "q?", importance: "high", blocking, relatedCapabilityIds: [] });
  test("pass: no blocking gap", () => assert.equal(status(run(blockingInformationGaps, minimalBlueprint({ informationGaps: [gap("GAP-001", false)] }))), "pass"));
  test("pass for an explicit empty list", () => assert.equal(status(run(blockingInformationGaps, minimalBlueprint({ informationGaps: [] }))), "pass"));
  test("fail: blocking gap, and planning.unresolvedGaps without the gap itself", () => {
    assert.equal(run(blockingInformationGaps, minimalBlueprint({ informationGaps: [gap("GAP-001", true)] })).evaluation!.status, "fail");
    const r = run(blockingInformationGaps, minimalBlueprint({ planning: planning([], ["GAP-009"]) }));
    assert.equal(r.evaluation!.status, "fail");
    assert.equal(r.evaluation!.findings[0].subjectKey, "GAP-009");
  });
  test("unknown: planning exists but gaps are not serialized; not-applicable: neither", () => {
    assert.equal(status(run(blockingInformationGaps, minimalBlueprint({ planning: planning([]) }))), "not-applicable");
    assert.equal(status(run(blockingInformationGaps, minimalBlueprint())), "not-applicable");
  });
});

describe("Q-AC-004 explicit requirement coverage", () => {
  test("pass", () => assert.equal(status(run(explicitRequirementCoverage, minimalBlueprint({ requirements: [req("REQ-001", { type: "integration" })], integrations: integrationsSection([]) }))), "pass"));
  test("warning (needs human review, never fail) when the matching section is absent", () => {
    const r = run(explicitRequirementCoverage, minimalBlueprint({ requirements: [req("REQ-001", { type: "ai" })] }));
    assert.equal(r.evaluation!.status, "warning");
    assert.equal(r.evaluation!.findings[0].classification, "needs-human-review");
  });
  test("not-applicable: other types, wont priority, or derived requirements", () => {
    assert.equal(status(run(explicitRequirementCoverage, minimalBlueprint({ requirements: [req("REQ-001", { type: "functional" }), req("REQ-002", { type: "ai", priority: "wont" })] }))), "not-applicable");
    assert.equal(status(run(explicitRequirementCoverage, minimalBlueprint({ requirements: [req("REQ-001", { type: "ai", metadata: { confidence: 0.5, sources: [{ sourceType: "derived" }], inferred: false } })] }))), "not-applicable");
  });
});

describe("Q-SG-001 security requirement coverage", () => {
  const sec = (extra: Record<string, unknown> = {}) => ({ requirements: [], dataProtection: [], integrationSecurity: [], evidenceRefs: [], ...extra });
  test("pass when a security entity references the requirement", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001", { type: "security" })], security: sec({ requirements: [{ id: "SECREQ-001", evidenceRefs: [evidenceRef("requirement", "REQ-001")] }] }) });
    assert.equal(status(run(securityRequirementCoverage, bp)), "pass");
  });
  test("warning when unreferenced (or no security section)", () => {
    assert.equal(run(securityRequirementCoverage, minimalBlueprint({ requirements: [req("REQ-001", { type: "security" })], security: sec() })).evaluation!.status, "warning");
    assert.equal(run(securityRequirementCoverage, minimalBlueprint({ requirements: [req("REQ-001", { type: "security" })] })).evaluation!.status, "warning");
  });
  test("a reference from a capability plan or non-security section does not count", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001", { type: "security" })], integrations: integrationsSection([integration("INT-001", { relatedRequirementIds: ["REQ-001"] })]) });
    assert.equal(run(securityRequirementCoverage, bp).evaluation!.status, "warning");
  });
  test("a risk record inside the security section is not security coverage", () => {
    const risk = { id: "RISK-001", category: "security", description: "d", evidenceRefs: [evidenceRef("requirement", "REQ-001")], relatedArchitectureRefs: [] };
    const bp = minimalBlueprint({ requirements: [req("REQ-001", { type: "security" })], security: sec({ risks: [risk] }) });
    assert.equal(run(securityRequirementCoverage, bp).evaluation!.status, "warning");
  });
  test("not-applicable without security requirements", () => assert.equal(status(run(securityRequirementCoverage, minimalBlueprint({ requirements: [req("REQ-001")] }))), "not-applicable"));
});

describe("Q-SG-002 sensitive-data protection", () => {
  const confidential = (extra: Record<string, unknown> = {}) =>
    integration("INT-001", { dataContracts: [{ id: "CONTRACT-001", name: "c", direction: "request", fields: [], sensitivity: "confidential", evidenceRefs: [], ...extra }] });
  test("pass: a data-protection requirement covers the contract", () => {
    const bp = minimalBlueprint({ integrations: integrationsSection([confidential()]), security: { dataProtection: [{ id: "DP-1", dataContractIds: ["CONTRACT-001"], dataEntityIds: [], classification: "confidential", encryptionInTransit: true, encryptionAtRest: true }], integrationSecurity: [] } });
    assert.equal(status(run(sensitiveDataProtection, bp)), "pass");
  });
  test("fail: sensitive contract without protection (also when security section is absent)", () => {
    assert.equal(run(sensitiveDataProtection, minimalBlueprint({ integrations: integrationsSection([confidential()]) })).evaluation!.status, "fail");
  });
  test("warning: covered but controls unknown", () => {
    const bp = minimalBlueprint({ integrations: integrationsSection([confidential()]), security: { dataProtection: [{ id: "DP-1", dataContractIds: ["CONTRACT-001"], dataEntityIds: [], classification: "unknown", encryptionInTransit: "unknown", encryptionAtRest: "unknown" }], integrationSecurity: [] } });
    const r = run(sensitiveDataProtection, bp);
    assert.equal(r.evaluation!.status, "warning");
    assert.equal(r.evaluation!.findings[0].classification, "needs-human-review");
  });
  test("integration flag and AI memory subjects", () => {
    const flagged = integration("INT-002", { security: { containsSensitiveData: true } });
    const covered = minimalBlueprint({ integrations: integrationsSection([flagged]), security: { dataProtection: [], integrationSecurity: [{ integrationId: "INT-002", relatedSecurityRequirementIds: ["SECREQ-1"] }] } });
    assert.equal(status(run(sensitiveDataProtection, covered)), "pass");
    const memory = minimalBlueprint({ ai: { agents: [agent("AIAGENT-001", { memory: { mode: "session", dataEntityIds: ["DATA-1"], dataContractIds: [], containsSensitiveData: true } })], toolCatalog: [] } });
    assert.equal(run(sensitiveDataProtection, memory).evaluation!.status, "fail");
  });
  test("not-applicable: unclassified ('unknown') data is not treated as sensitive", () => {
    assert.equal(status(run(sensitiveDataProtection, minimalBlueprint({ integrations: integrationsSection([integration("INT-001", { dataContracts: [{ id: "C", sensitivity: "unknown" }] })]) }))), "not-applicable");
  });
});

describe("Q-SG-003 AI tool authorization", () => {
  const withAgent = (a: unknown) => minimalBlueprint({ ai: { agents: [a], toolCatalog: [] } });
  test("pass: permission covers the tool", () => {
    const a = agent("AIAGENT-001", { tools: [tool("AITOOL-001", { sideEffect: "write" })], permissions: [{ id: "P", action: "write", appliesTo: [{ entityType: "ai-tool", entityId: "AITOOL-001" }] }] });
    assert.equal(status(run(aiToolAuthorization, withAgent(a))), "pass");
  });
  test("pass via integration-scoped permission or tool-scoped guardrail", () => {
    const viaIntegration = agent("A", { tools: [tool("T", { integrationId: "INT-001" })], permissions: [{ id: "P", action: "read", appliesTo: [{ entityType: "integration", entityId: "INT-001" }] }] });
    const viaGuardrail = agent("B", { tools: [tool("T2")], guardrails: [{ id: "G", type: "tool-use", appliesToToolIds: ["T2"] }] });
    assert.equal(status(run(aiToolAuthorization, withAgent(viaIntegration))), "pass");
    assert.equal(status(run(aiToolAuthorization, withAgent(viaGuardrail))), "pass");
  });
  test("fail: unbounded write tool; warning: unbounded read tool", () => {
    assert.equal(run(aiToolAuthorization, withAgent(agent("A", { tools: [tool("T", { sideEffect: "write" })] }))).evaluation!.status, "fail");
    const r = run(aiToolAuthorization, withAgent(agent("A", { tools: [tool("T", { sideEffect: "read" })] })));
    assert.equal(r.evaluation!.status, "warning");
    assert.equal(r.evaluation!.findings[0].severity, "minor");
  });
  test("unclassified side effect is a potential issue, not a confirmed one", () => {
    const r = run(aiToolAuthorization, withAgent(agent("A", { tools: [tool("T", { sideEffect: "unknown" })] })));
    assert.equal(r.evaluation!.findings[0].classification, "needs-human-review");
  });
  test("not-applicable without tools", () => assert.equal(status(run(aiToolAuthorization, withAgent(agent("A")))), "not-applicable"));
});

describe("Q-SG-004 human approval coverage", () => {
  const touchpoint = (id: string, approvalId: string, required = true) => ({ id, trigger: "t", reason: "r", approval: { id: approvalId, approvalRequired: required, approverRole: "Manager" }, evidenceRefs: [] });
  const workflow = (approvalId: string) => ({ id: "WF-001", steps: [], approvals: [{ id: "APPROVAL-001", stepId: "S", approval: { id: approvalId }, evidenceRefs: [] }] });
  test("pass: workflow approval (matched by approval identity) and governance control exist", () => {
    const bp = minimalBlueprint({ automation: { plan: { humanTouchpoints: [touchpoint("TOUCHPOINT-001", "approval-1")] }, workflows: [workflow("approval-1")] }, governance: { humanOversight: [{ id: "GOVCTRL-001", approvalId: "APPROVAL-001" }] } });
    assert.equal(status(run(humanApprovalCoverage, bp)), "pass");
  });
  test("fail: required approval not represented in any workflow", () => {
    const bp = minimalBlueprint({ automation: { plan: { humanTouchpoints: [touchpoint("TOUCHPOINT-001", "approval-1")] }, workflows: [workflow("approval-OTHER")] } });
    const r = run(humanApprovalCoverage, bp);
    assert.equal(r.evaluation!.status, "fail");
    assert.equal(r.evaluation!.findings[0].subjectKey, "TOUCHPOINT-001"); // stable id, never the volatile approval id
  });
  test("warning: represented in the workflow but missing a governance control", () => {
    const bp = minimalBlueprint({ automation: { plan: { humanTouchpoints: [touchpoint("TOUCHPOINT-001", "approval-1")] }, workflows: [workflow("approval-1")] }, governance: { humanOversight: [] } });
    assert.equal(run(humanApprovalCoverage, bp).evaluation!.status, "warning");
  });
  test("AI tool that requires approval needs a human-oversight entry", () => {
    const needs = agent("A", { tools: [tool("T", { approvalRequired: true })] });
    assert.equal(run(humanApprovalCoverage, minimalBlueprint({ ai: { agents: [needs], toolCatalog: [] } })).evaluation!.status, "fail");
    const covered = agent("A", { tools: [tool("T", { approvalRequired: true })], humanOversight: [{ id: "O", approval: { approvalRequired: false }, appliesToToolIds: ["T"] }] });
    assert.equal(status(run(humanApprovalCoverage, minimalBlueprint({ ai: { agents: [covered], toolCatalog: [] } }))), "pass");
  });
  test("not-applicable: no required approval declared (approvalRequired=false is not a requirement)", () => {
    assert.equal(status(run(humanApprovalCoverage, minimalBlueprint({ automation: { plan: { humanTouchpoints: [touchpoint("T", "a", false)] }, workflows: [] } }))), "not-applicable");
  });
});

describe("Q-OP-001 observability coverage", () => {
  const obs = (ids: string[], extra: Record<string, unknown> = {}) => ({ plan: { explicitOperationalRequirementIds: ids }, architecture: { telemetryRequirements: [], ...extra } });
  test("pass: an observability entity references the requirement", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], observability: { ...obs(["REQ-001"]), architecture: { telemetryRequirements: [{ id: "TELREQ-1", evidenceRefs: [evidenceRef("requirement", "REQ-001")] }] } } });
    assert.equal(status(run(observabilityCoverage, bp)), "pass");
  });
  test("fail: not referenced, or plan lists a requirement that does not exist", () => {
    assert.equal(run(observabilityCoverage, minimalBlueprint({ requirements: [req("REQ-001")], observability: obs(["REQ-001"]) })).evaluation!.status, "fail");
    assert.equal(run(observabilityCoverage, minimalBlueprint({ requirements: [], observability: obs(["REQ-404"]) })).evaluation!.status, "fail");
  });
  test("a reference from outside the observability section does not count", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], observability: obs(["REQ-001"]), integrations: integrationsSection([integration("INT-001", { relatedRequirementIds: ["REQ-001"] })]) });
    assert.equal(run(observabilityCoverage, bp).evaluation!.status, "fail");
  });
  test("not-applicable: no explicit operational requirement; no invented thresholds are required", () => {
    assert.equal(status(run(observabilityCoverage, minimalBlueprint({ observability: obs([]) }))), "not-applicable");
    assert.equal(status(run(observabilityCoverage, minimalBlueprint())), "not-applicable");
  });
});

describe("Q-OP-002 deployment coverage", () => {
  test("pass: units defined and complete", () => assert.equal(status(run(deploymentCoverage, minimalBlueprint({ architecture: cloudSection() }))), "pass"));
  test("fail: no deployment unit", () => assert.equal(run(deploymentCoverage, minimalBlueprint({ architecture: cloudSection({ deploymentUnits: [] }) })).evaluation!.status, "fail"));
  test("warning: units defined but status needs-review", () => {
    const r = run(deploymentCoverage, minimalBlueprint({ architecture: cloudSection({ status: "needs-review", statusReasons: ["why"] }) }));
    assert.equal(r.evaluation!.status, "warning");
    assert.equal(r.evaluation!.findings[0].classification, "needs-human-review");
  });
  test("unknown: cloud selected but no section; not-applicable: not required", () => {
    assert.equal(status(run(deploymentCoverage, minimalBlueprint({ planning: planning(["cloud"]) }))), "unknown");
    assert.equal(status(run(deploymentCoverage, minimalBlueprint())), "not-applicable");
  });
});

describe("Q-OP-003 reliability coverage", () => {
  const relInt = (overrides: Record<string, unknown>) => integration("INT-001", { reliability: { retryRequired: true, idempotencyRequired: "unknown", timeoutRequired: "unknown", notes: [] }, ...overrides });
  test("pass: declared retry with a documented failure scenario", () => {
    assert.equal(status(run(reliabilityCoverage, minimalBlueprint({ integrations: integrationsSection([relInt({ failureScenarios: [{ id: "F", condition: "c", handling: "retry" }] })]) }))), "pass");
  });
  test("fail: declared retry with no failure scenario", () => {
    assert.equal(run(reliabilityCoverage, minimalBlueprint({ integrations: integrationsSection([relInt({})]) })).evaluation!.status, "fail");
  });
  test("an unspecified resilience strategy is a warning for human review, never a fail", () => {
    const r = run(reliabilityCoverage, minimalBlueprint({ architecture: cloudSection({ resilienceRequirements: [{ id: "RESILIENCE-001", target: [], concern: "dependency-failure", description: "d", strategy: "unspecified" }] }) }));
    assert.equal(r.evaluation!.status, "warning");
    assert.equal(r.evaluation!.findings[0].classification, "needs-human-review");
  });
  test("not-applicable when nothing declared ('unknown' flags are not declarations)", () => {
    assert.equal(status(run(reliabilityCoverage, minimalBlueprint({ integrations: integrationsSection([integration("INT-001")]) }))), "not-applicable");
  });
});

describe("Q-IM-001 integration contract readiness", () => {
  test("pass: complete integration", () => assert.equal(status(run(integrationContractReadiness, minimalBlueprint({ integrations: integrationsSection([integration("INT-001")]) }))), "pass"));
  test("warning: has contract but status needs-review", () => {
    const r = run(integrationContractReadiness, minimalBlueprint({ integrations: integrationsSection([integration("INT-001", { status: "needs-review" })]) }));
    assert.equal(r.evaluation!.status, "warning");
    assert.equal(r.evaluation!.findings[0].severity, "minor");
  });
  test("fail: every integration lacks operations/contracts; warning when only some do", () => {
    const empty = integration("INT-001", { operations: [], dataContracts: [] });
    assert.equal(run(integrationContractReadiness, minimalBlueprint({ integrations: integrationsSection([empty]) })).evaluation!.status, "fail");
    assert.equal(run(integrationContractReadiness, minimalBlueprint({ integrations: integrationsSection([empty, integration("INT-002")]) })).evaluation!.status, "warning");
  });
  test("not-applicable without integrations", () => assert.equal(status(run(integrationContractReadiness, minimalBlueprint())), "not-applicable"));
});

describe("Q-IM-002 modernization planning", () => {
  const mod = (overrides: Record<string, unknown> = {}) => ({
    implemented: true,
    artifacts: [],
    notes: [],
    architecture: {
      profiles: [{ id: "MODPROFILE-001", systemId: "SYS-001", status: "candidate" }],
      migrationCandidates: [{ id: "CANDIDATE-001", systemId: "SYS-001", status: "candidate", strategyOptions: [{ strategy: "replatform", status: "explicit" }] }],
      roadmap: { candidateIds: ["CANDIDATE-001"], workstreams: [] },
      ...overrides,
    },
  });
  test("pass", () => assert.equal(status(run(modernizationPlanning, minimalBlueprint({ modernization: mod() }))), "pass"));
  test("fail: candidate without usable strategy / blocked / not in roadmap", () => {
    const noStrategy = mod({ migrationCandidates: [{ id: "CANDIDATE-001", systemId: "SYS-001", status: "candidate", strategyOptions: [{ strategy: "unknown", status: "needs-review" }] }] });
    assert.equal(run(modernizationPlanning, minimalBlueprint({ modernization: noStrategy })).evaluation!.status, "fail");
    const blocked = mod({ migrationCandidates: [{ id: "CANDIDATE-001", systemId: "SYS-001", status: "blocked", strategyOptions: [{ strategy: "replatform", status: "explicit" }] }] });
    assert.equal(run(modernizationPlanning, minimalBlueprint({ modernization: blocked })).evaluation!.status, "fail");
    const noRoadmap = mod({ roadmap: { candidateIds: [], workstreams: [] } });
    assert.equal(run(modernizationPlanning, minimalBlueprint({ modernization: noRoadmap })).evaluation!.findings[0].severity, "minor");
  });
  test("fail: candidate profile without any migration candidate", () => {
    assert.equal(run(modernizationPlanning, minimalBlueprint({ modernization: mod({ migrationCandidates: [] }) })).evaluation!.status, "fail");
  });
  test("warning: selected but identifies nothing to migrate; unknown: selected without section; not-applicable: not required", () => {
    assert.equal(run(modernizationPlanning, minimalBlueprint({ modernization: mod({ profiles: [], migrationCandidates: [] }) })).evaluation!.status, "warning");
    assert.equal(status(run(modernizationPlanning, minimalBlueprint({ planning: planning(["modernization"]) }))), "unknown");
    assert.equal(status(run(modernizationPlanning, minimalBlueprint())), "not-applicable");
  });
});

describe("Q-IM-003 exporter readiness", () => {
  const bundle = (statusValue: string, id = "INT-001") => ({ id: `B-${id}`, integrationId: id, exporterId: "generic-rest-typescript", readiness: { status: statusValue, reasons: [{ code: "c", description: "why", severity: "warning" }] }, files: [], artifacts: [], notes: [] });
  test("pass: ready", () => assert.equal(status(run(exporterReadiness, minimalBlueprint({ integrations: integrationsSection([], { exports: [bundle("ready")] }) }))), "pass"));
  test("warning: needs-review; fail: blocked", () => {
    assert.equal(run(exporterReadiness, minimalBlueprint({ integrations: integrationsSection([], { exports: [bundle("needs-review")] }) })).evaluation!.status, "warning");
    const r = run(exporterReadiness, minimalBlueprint({ integrations: integrationsSection([], { exports: [bundle("blocked"), bundle("ready", "INT-002")] }) }));
    assert.equal(r.evaluation!.status, "fail");
    assert.equal(r.evaluation!.findings[0].severity, "major");
  });
  test("unknown: only 'unsupported' bundles; not-applicable: exporters are opt-in and none ran", () => {
    assert.equal(status(run(exporterReadiness, minimalBlueprint({ integrations: integrationsSection([], { exports: [bundle("unsupported")] }) }))), "unknown");
    assert.equal(status(run(exporterReadiness, minimalBlueprint())), "not-applicable");
  });
});
