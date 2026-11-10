/**
 * Engine tests: rule registry, rule runner contract, scoring mathematics,
 * evidence coverage, quality-gate precedence, schema validation, evidence
 * index, determinism and non-mutation. Uses stub rules so every scoring edge
 * case from the release spec can be constructed exactly. `npm run test`.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { RuleRegistry, validateRuleDefinition } from "../../framework/quality/engine/rule-registry.js";
import { runRules } from "../../framework/quality/engine/rule-runner.js";
import { evaluateArchitectureQuality, withQualityAssessment } from "../../framework/quality/engine/evaluate-architecture.js";
import { decideGate, computeDimensionResults, computeOverall } from "../../framework/quality/engine/scoring.js";
import { buildEvidenceIndex } from "../../framework/quality/engine/evidence-index.js";
import { QUALITY_POLICY_V1, validateQualityPolicy, type QualityPolicy } from "../../framework/quality/policies/quality-policy.v1.js";
import { ArchitectureQualityAssessmentSchema } from "../../framework/quality/schemas/architecture-quality.schema.js";
import { QualityEngineError } from "../../framework/quality/engine/quality-errors.js";
import { validateSolutionBlueprint } from "../../framework/schemas/solution-blueprint/solution-blueprint.schema.js";
import type { ArchitectureQualityRule, FindingDraft, RuleEvaluation } from "../../framework/quality/engine/rule.types.js";
import type { QualityDimensionId, QualityRuleStatus } from "../../framework/quality/schemas/architecture-quality.types.js";
import { agent, capResult, evidenceRef, integration, integrationsSection, minimalBlueprint, planning, req } from "./quality-fixtures.js";

// ─── Stub-rule helpers ──────────────────────────────────────────────────────

type StubStatus = QualityRuleStatus;
const draft = (subject: string, classification: FindingDraft["classification"] = "confirmed-deficiency"): FindingDraft => ({
  subjectKey: subject,
  title: `Problem ${subject}`,
  description: `Description ${subject}`,
  classification,
  remediation: { title: "Fix", action: "Do the fix", justification: "Because" },
  verification: "Verified",
});

function stub(id: string, dimension: QualityDimensionId, status: StubStatus, weight = 1, severity: ArchitectureQualityRule["severity"] = "major"): ArchitectureQualityRule {
  return {
    id,
    version: "1.0.0",
    name: `Stub ${id}`,
    description: "stub",
    dimension,
    severity,
    weight,
    appliesTo: () => (status === "not-applicable" ? { applicable: false, reason: "n/a for test" } : { applicable: true }),
    evaluate: (): RuleEvaluation => ({
      status: status as RuleEvaluation["status"],
      rationale: `stub ${status}`,
      findings: status === "warning" ? [draft(id, "needs-human-review")] : status === "fail" ? [draft(id)] : [],
    }),
  };
}

const evaluateWith = (rules: ArchitectureQualityRule[], blueprint = minimalBlueprint(), policy?: QualityPolicy) =>
  evaluateArchitectureQuality(blueprint, { registry: new RuleRegistry().registerAll(rules), policy });

const TR: QualityDimensionId = "requirements-traceability";
const AC: QualityDimensionId = "architecture-completeness";
const SG: QualityDimensionId = "security-governance";

// ─── Registry ───────────────────────────────────────────────────────────────

describe("RuleRegistry", () => {
  test("rejects duplicate rule ids", () => {
    const registry = new RuleRegistry().register(stub("Q-XX-001", TR, "pass"));
    assert.throws(() => registry.register(stub("Q-XX-001", AC, "pass")), (e: unknown) => e instanceof QualityEngineError && e.code === "duplicate-rule");
  });
  test("rejects invalid rule definitions with actionable messages", () => {
    assert.throws(() => new RuleRegistry().register(stub("q-bad", TR, "pass")), /must match/);
    assert.throws(() => new RuleRegistry().register(stub("Q-XX-002", TR, "pass", 0)), /positive finite/);
    assert.throws(() => new RuleRegistry().register(stub("Q-XX-003", TR, "pass", Number.NaN)), /positive finite/);
    assert.throws(() => new RuleRegistry().register(stub("Q-XX-004", TR, "pass", Number.POSITIVE_INFINITY)), /positive finite/);
    assert.throws(() => new RuleRegistry().register({ ...stub("Q-XX-005", TR, "pass"), dimension: "nope" as QualityDimensionId }), /not a known dimension/);
    assert.ok(validateRuleDefinition({ ...stub("Q-XX-006", TR, "pass"), severity: "huge" as never }).length > 0);
  });
  test("iteration order is deterministic regardless of registration order", () => {
    const a = new RuleRegistry().registerAll([stub("Q-ZZ-002", AC, "pass"), stub("Q-ZZ-001", TR, "pass"), stub("Q-ZZ-003", AC, "pass")]);
    const b = new RuleRegistry().registerAll([stub("Q-ZZ-003", AC, "pass"), stub("Q-ZZ-001", TR, "pass"), stub("Q-ZZ-002", AC, "pass")]);
    assert.deepEqual(a.getAll().map((r) => r.id), b.getAll().map((r) => r.id));
    assert.deepEqual(a.getAll().map((r) => r.id), ["Q-ZZ-001", "Q-ZZ-002", "Q-ZZ-003"]);
  });
});

// ─── Runner contract ────────────────────────────────────────────────────────

describe("rule runner contract", () => {
  test("a throwing rule aborts the assessment and names the rule (never a silent pass)", () => {
    const boom: ArchitectureQualityRule = { ...stub("Q-XX-010", TR, "pass"), evaluate: () => { throw new Error("kaboom"); } };
    assert.throws(() => evaluateWith([boom]), (e: unknown) => e instanceof QualityEngineError && e.code === "rule-failed" && /Q-XX-010/.test(e.message) && /kaboom/.test(e.message));
  });
  test("rejects 'pass' that carries findings, 'fail'/'warning' without findings, and 'fail' without a confirmed finding", () => {
    const wrap = (r: Partial<RuleEvaluation>): ArchitectureQualityRule => ({ ...stub("Q-XX-011", TR, "pass"), evaluate: () => ({ status: "pass", rationale: "r", findings: [], ...r }) });
    assert.throws(() => evaluateWith([wrap({ status: "pass", findings: [draft("A")] })]), /passing rule must not report/);
    assert.throws(() => evaluateWith([wrap({ status: "fail", findings: [] })]), /without any finding/);
    assert.throws(() => evaluateWith([wrap({ status: "warning", findings: [] })]), /without any finding/);
    assert.throws(() => evaluateWith([wrap({ status: "fail", findings: [draft("A", "needs-human-review")] })]), /confirmed-deficiency/);
    assert.throws(() => evaluateWith([wrap({ status: "not-applicable" as never })]), /unsupported status/);
  });
  test("duplicate findings for the same rule+subject are collapsed (idempotent, never double counted)", () => {
    const dup: ArchitectureQualityRule = { ...stub("Q-XX-012", TR, "fail"), evaluate: () => ({ status: "fail", rationale: "r", findings: [draft("REQ-1"), draft("REQ-1"), draft("req 1")] }) };
    const a = evaluateWith([dup]);
    assert.equal(a.findings.length, 1);
    assert.equal(a.findings[0].id, "QF-Q-XX-012-REQ-1");
    assert.equal(a.recommendations.length, 1);
    assert.equal(a.recommendations[0].id, "QR-Q-XX-012-REQ-1");
    assert.equal(a.recommendations[0].findingId, a.findings[0].id);
  });
  test("findings and recommendations are ordered critical → major → minor → informational, then by id", () => {
    const sev = (id: string, severity: FindingDraft["severity"]): ArchitectureQualityRule => ({
      ...stub(id, TR, "fail"),
      evaluate: () => ({ status: "fail", rationale: "r", findings: [{ ...draft("S"), severity }] }),
    });
    const a = evaluateWith([sev("Q-XX-020", "informational"), sev("Q-XX-021", "critical"), sev("Q-XX-022", "minor"), sev("Q-XX-023", "major"), sev("Q-XX-019", "major")]);
    assert.deepEqual(a.findings.map((f) => f.ruleId), ["Q-XX-021", "Q-XX-019", "Q-XX-023", "Q-XX-022", "Q-XX-020"]);
    assert.deepEqual(a.recommendations.map((r) => r.findingId), a.findings.map((f) => f.id));
    assert.deepEqual(a.summary.topPriorityRecommendationIds, ["QR-Q-XX-021-S", "QR-Q-XX-019-S", "QR-Q-XX-023-S"]);
  });
  test("not-applicable rules never carry findings and keep their reason", () => {
    const a = evaluateWith([stub("Q-XX-030", TR, "not-applicable")]);
    assert.equal(a.ruleResults[0].status, "not-applicable");
    assert.equal(a.ruleResults[0].rationale, "n/a for test");
    assert.deepEqual(a.ruleResults[0].findingIds, []);
  });
  test("runRules can be called directly with an index", () => {
    const bp = minimalBlueprint();
    const out = runRules([stub("Q-XX-040", TR, "pass")], { blueprint: bp, index: buildEvidenceIndex(bp) });
    assert.equal(out.ruleResults[0].status, "pass");
  });
});

// ─── Scoring ────────────────────────────────────────────────────────────────

describe("scoring", () => {
  test("all rules pass → 100 and (with no unknown) gate pass", () => {
    const a = evaluateWith([stub("Q-XX-100", TR, "pass"), stub("Q-XX-101", AC, "pass")]);
    assert.equal(a.overallScore, 100);
    assert.equal(a.evidenceCoverage, 1);
    assert.equal(a.gateStatus, "pass");
    assert.ok(a.gateReasons[0].includes("not an approval to deploy"));
  });
  test("dimension score = 100 × Σ(weight × value) / Σ(assessable weight)", () => {
    const a = evaluateWith([stub("Q-XX-110", TR, "pass", 3), stub("Q-XX-111", TR, "warning", 1), stub("Q-XX-112", TR, "fail", 2)]);
    // (3×1 + 1×0.5 + 2×0) / 6 = 0.58333…
    assert.equal(a.dimensions.find((d) => d.dimension === TR)!.score, 58.33);
    assert.equal(a.overallScore, 58.33); // only one active dimension → weights renormalized to it
    assert.equal(a.gateStatus, "blocked"); // < 60
  });
  test("weights are normalized over applicable dimensions only", () => {
    const a = evaluateWith([stub("Q-XX-120", TR, "pass"), stub("Q-XX-121", SG, "fail")]);
    // TR 100 (w .25), SG 0 (w .20) → (25×100 + 20×0)/45 = 55.56
    assert.equal(a.overallScore, 55.56);
  });
  test("warnings count 0.5; a warning alone keeps the gate at needs-review", () => {
    const a = evaluateWith([stub("Q-XX-130", TR, "warning"), stub("Q-XX-131", AC, "pass", 10)]);
    assert.equal(a.dimensions.find((d) => d.dimension === TR)!.score, 50);
    assert.equal(a.gateStatus, "needs-review");
  });
  test("a lack of findings is never reported as 100 when nothing is applicable", () => {
    const a = evaluateWith([stub("Q-XX-140", TR, "not-applicable"), stub("Q-XX-141", AC, "not-applicable")]);
    assert.equal(a.overallScore, null);
    assert.equal(a.evidenceCoverage, null);
    assert.equal(a.gateStatus, "insufficient-evidence");
    assert.ok(a.dimensions.every((d) => d.status === "not-applicable" && d.score === null && d.evidenceCoverage === null));
  });
  test("no registered rules at all → insufficient-evidence, not a perfect score", () => {
    const a = evaluateWith([]);
    assert.equal(a.overallScore, null);
    assert.equal(a.gateStatus, "insufficient-evidence");
  });
  test("all applicable rules unknown → null score, insufficiently-evaluated, coverage 0", () => {
    const a = evaluateWith([stub("Q-XX-150", TR, "unknown"), stub("Q-XX-151", AC, "unknown")]);
    assert.equal(a.overallScore, null);
    assert.equal(a.evidenceCoverage, 0);
    assert.equal(a.gateStatus, "insufficient-evidence");
    assert.ok(a.dimensions.filter((d) => d.evidenceCoverage !== null).every((d) => d.status === "insufficiently-evaluated" && d.score === null));
  });
  test("evidence coverage exactly 75% is sufficient; just below is not", () => {
    const at = evaluateWith([stub("Q-XX-160", TR, "pass", 75), stub("Q-XX-161", TR, "unknown", 25)]);
    assert.equal(at.evidenceCoverage, 0.75);
    assert.equal(at.overallScore, 100);
    assert.equal(at.gateStatus, "needs-review"); // unknown rule keeps it out of "pass"
    assert.equal(at.dimensions.find((d) => d.dimension === TR)!.status, "partially-evaluated");

    const below = evaluateWith([stub("Q-XX-162", TR, "pass", 74), stub("Q-XX-163", TR, "unknown", 26)]);
    assert.equal(below.evidenceCoverage, 0.74);
    assert.equal(below.overallScore, null);
    assert.equal(below.gateStatus, "insufficient-evidence");
  });
  test("overall coverage is the policy-weighted average of active-dimension coverage", () => {
    // TR fully assessed (cov 1, w .25); AC half assessed (cov .5, w .25) → (0.25×1 + 0.25×0.5)/0.5 = 0.75
    const a = evaluateWith([stub("Q-XX-170", TR, "pass"), stub("Q-XX-171", AC, "pass"), stub("Q-XX-172", AC, "unknown")]);
    assert.equal(a.evidenceCoverage, 0.75);
    assert.notEqual(a.overallScore, null);
  });
  test("a dimension with only unknown rules lowers coverage but is excluded from the score", () => {
    const a = evaluateWith([stub("Q-XX-180", TR, "pass"), stub("Q-XX-181", AC, "unknown")]);
    assert.equal(a.evidenceCoverage, 0.5);
    assert.equal(a.overallScore, null);
    assert.equal(a.gateStatus, "insufficient-evidence");
  });
  test("scores are finite and within range for every combination", () => {
    const statuses: StubStatus[] = ["pass", "warning", "fail", "unknown", "not-applicable"];
    for (const s1 of statuses) for (const s2 of statuses) {
      const a = evaluateWith([stub("Q-XX-190", TR, s1, 2), stub("Q-XX-191", SG, s2, 3)]);
      if (a.overallScore !== null) assert.ok(Number.isFinite(a.overallScore) && a.overallScore >= 0 && a.overallScore <= 100);
      assert.ok(ArchitectureQualityAssessmentSchema.safeParse(a).success);
    }
  });
});

// ─── Gate precedence ────────────────────────────────────────────────────────

describe("quality gate", () => {
  test("a critical rule with a confirmed failure blocks even when the score is high and coverage is complete", () => {
    const a = evaluateWith([stub("Q-XX-200", TR, "fail", 1, "critical"), stub("Q-XX-201", TR, "pass", 100)]);
    assert.ok(a.overallScore! >= 85, `expected a high score, got ${a.overallScore}`);
    assert.equal(a.gateStatus, "blocked");
    assert.match(a.gateReasons[0], /Critical rule Q-XX-200/);
  });
  test("blocked takes precedence over insufficient-evidence (critical failure + low coverage)", () => {
    const a = evaluateWith([stub("Q-XX-210", TR, "fail", 1, "critical"), stub("Q-XX-211", TR, "unknown", 100)]);
    assert.equal(a.overallScore, null);
    assert.equal(a.gateStatus, "blocked"); // blocked may coexist with a null score
  });
  test("a non-critical failure does not itself block; it needs review", () => {
    const a = evaluateWith([stub("Q-XX-220", TR, "fail", 1, "major"), stub("Q-XX-221", TR, "pass", 100)]);
    assert.ok(a.overallScore! >= 85);
    assert.equal(a.gateStatus, "needs-review");
  });
  test("score below 60 blocks; exactly 60 does not; 85 passes only if every rule passed", () => {
    const gate = (score: number | null, cov: number | null, statuses: StubStatus[] = ["pass"]) =>
      decideGate(
        { ruleResults: statuses.map((status, i) => ({ ruleId: `R${i}`, ruleName: "n", status, severity: "major" } as never)), overallScore: score, evidenceCoverage: cov, selectedCapabilityFailed: false },
        QUALITY_POLICY_V1
      ).status;
    assert.equal(gate(59.99, 1), "blocked");
    assert.equal(gate(60, 1), "needs-review");
    assert.equal(gate(84.99, 1), "needs-review");
    assert.equal(gate(85, 1), "pass");
    assert.equal(gate(100, 1, ["pass", "warning"]), "needs-review");
    assert.equal(gate(100, 1, ["pass", "unknown"]), "needs-review");
    assert.equal(gate(100, 0.7499), "insufficient-evidence");
    assert.equal(gate(null, 1), "insufficient-evidence");
    assert.equal(gate(null, null), "insufficient-evidence");
  });
  test("selected capability failure → blocked (via the real catalog)", () => {
    const bp = minimalBlueprint({ planning: planning(["integrations"]), capabilities: [capResult("integrations", "failed", { error: "no input" })] });
    const a = evaluateArchitectureQuality(bp);
    assert.equal(a.gateStatus, "blocked");
    assert.equal(a.ruleResults.find((r) => r.ruleId === "Q-AC-001")!.status, "fail");
    assert.ok(a.gateReasons.some((r) => /failed to execute/.test(r)));
  });
  test("a failed capability that was NOT selected does not block via precedence 1", () => {
    const bp = minimalBlueprint({ planning: planning(["cloud"]), capabilities: [capResult("cloud"), capResult("integrations", "failed")] });
    const failedNotSelected = decideGate({ ruleResults: [], overallScore: 100, evidenceCoverage: 1, selectedCapabilityFailed: false }, QUALITY_POLICY_V1);
    assert.equal(failedNotSelected.status, "pass");
    assert.ok(evaluateArchitectureQuality(bp));
  });
});

// ─── Policy ─────────────────────────────────────────────────────────────────

describe("quality policy", () => {
  test("v1 is valid, versioned and weights sum to 1", () => {
    assert.deepEqual(validateQualityPolicy(QUALITY_POLICY_V1), { ok: true, errors: [] });
    assert.equal(QUALITY_POLICY_V1.version, "quality-policy.v1");
    assert.equal(Object.values(QUALITY_POLICY_V1.dimensionWeights).reduce((a, b) => a + b, 0), 1);
    assert.equal(QUALITY_POLICY_V1.minimumEvidenceCoverage, 0.75);
    assert.deepEqual(QUALITY_POLICY_V1.dimensionWeights, { "requirements-traceability": 0.25, "architecture-completeness": 0.25, "security-governance": 0.2, "operational-readiness": 0.15, "implementation-readiness": 0.15 });
  });
  test("invalid policies are rejected before any evaluation", () => {
    const bad = (mutate: (p: QualityPolicy) => void) => { const p = structuredClone(QUALITY_POLICY_V1); mutate(p); return p; };
    assert.equal(validateQualityPolicy(bad((p) => { p.dimensionWeights[TR] = 0.5; })).ok, false);
    assert.equal(validateQualityPolicy(bad((p) => { p.dimensionWeights[TR] = Number.NaN; })).ok, false);
    assert.equal(validateQualityPolicy(bad((p) => { p.minimumEvidenceCoverage = 0; })).ok, false);
    assert.equal(validateQualityPolicy(bad((p) => { p.minimumEvidenceCoverage = 1.5; })).ok, false);
    assert.equal(validateQualityPolicy(bad((p) => { p.blockedScoreThreshold = 90; })).ok, false);
    assert.equal(validateQualityPolicy(bad((p) => { p.statusValues.warning = 2; })).ok, false);
    assert.equal(validateQualityPolicy(bad((p) => { p.ruleWeights["Q-TR-001"] = -1; })).ok, false);
    assert.throws(() => evaluateWith([], minimalBlueprint(), bad((p) => { p.dimensionWeights[TR] = 0.9; })), (e: unknown) => e instanceof QualityEngineError && e.code === "invalid-policy");
  });
  test("the assessment records the policy version", () => {
    assert.equal(evaluateWith([stub("Q-XX-300", TR, "pass")]).policyVersion, "quality-policy.v1");
  });
});

// ─── Dimension math, directly ───────────────────────────────────────────────

describe("computeDimensionResults / computeOverall", () => {
  const rr = (ruleId: string, dimension: QualityDimensionId, status: QualityRuleStatus, weight: number) =>
    ({ ruleId, ruleVersion: "1", ruleName: ruleId, status, dimension, severity: "major", weight, rationale: "r", evidenceRefs: [], architectureRefs: [], qualityRefs: [], findingIds: [] }) as never;
  test("a dimension with no rules is not-applicable with null score and coverage", () => {
    const dims = computeDimensionResults([], QUALITY_POLICY_V1);
    assert.equal(dims.length, 5);
    assert.ok(dims.every((d) => d.status === "not-applicable" && d.score === null && d.evidenceCoverage === null));
    assert.deepEqual(computeOverall(dims, QUALITY_POLICY_V1), { overallScore: null, evidenceCoverage: null, anyApplicable: false });
  });
  test("mixed assessable/unknown rules: score over assessable weight, coverage = assessable/applicable", () => {
    const dims = computeDimensionResults([rr("A", TR, "pass", 3), rr("B", TR, "unknown", 1), rr("C", TR, "not-applicable", 5)], QUALITY_POLICY_V1);
    const d = dims.find((x) => x.dimension === TR)!;
    assert.equal(d.score, 100);
    assert.equal(d.evidenceCoverage, 0.75);
    assert.equal(d.status, "partially-evaluated");
    assert.deepEqual(d.ruleCounts, { pass: 1, warning: 0, fail: 0, unknown: 1, notApplicable: 1 });
  });
});

// ─── Schema ─────────────────────────────────────────────────────────────────

describe("assessment schema", () => {
  const valid = () => evaluateWith([stub("Q-XX-400", TR, "fail"), stub("Q-XX-401", AC, "pass")]);
  test("accepts an engine-produced assessment", () => assert.ok(ArchitectureQualityAssessmentSchema.safeParse(valid()).success));
  const rejects = (mutate: (a: any) => void, pattern: RegExp) => {
    const a = structuredClone(valid());
    mutate(a);
    const r = ArchitectureQualityAssessmentSchema.safeParse(a);
    assert.equal(r.success, false);
    assert.match(JSON.stringify(r.error!.issues), pattern);
  };
  test("rejects unknown status / gate / severity values", () => {
    rejects((a) => { a.ruleResults[0].status = "maybe"; }, /status/);
    rejects((a) => { a.gateStatus = "approved"; }, /gateStatus/);
    rejects((a) => { a.findings[0].severity = "huge"; }, /severity/);
  });
  test("rejects out-of-range, NaN and infinite numbers", () => {
    rejects((a) => { a.overallScore = 101; }, /overallScore/);
    rejects((a) => { a.overallScore = -1; }, /overallScore/);
    rejects((a) => { a.overallScore = Number.NaN; }, /overallScore/);
    rejects((a) => { a.evidenceCoverage = Number.POSITIVE_INFINITY; }, /evidenceCoverage/);
    rejects((a) => { a.evidenceCoverage = 1.2; }, /evidenceCoverage/);
    rejects((a) => { a.ruleResults[0].weight = 0; }, /weight/);
    rejects((a) => { a.ruleResults[0].weight = Number.NaN; }, /weight/);
  });
  test("rejects duplicate ids and dangling cross-references", () => {
    rejects((a) => { a.ruleResults.push({ ...a.ruleResults[0] }); }, /duplicate rule id/);
    rejects((a) => { a.findings.push({ ...a.findings[0] }); }, /duplicate finding id/);
    rejects((a) => { a.recommendations.push({ ...a.recommendations[0] }); }, /duplicate recommendation id/);
    rejects((a) => { a.findings[0].ruleId = "Q-NOPE-999"; }, /unknown rule/);
    rejects((a) => { a.ruleResults[0].findingIds.push("QF-missing"); }, /unknown finding/);
    rejects((a) => { a.recommendations[0].findingId = "QF-missing"; }, /unknown finding/);
    rejects((a) => { a.summary.topPriorityRecommendationIds = ["QR-missing"]; }, /unknown recommendation/);
  });
  test("rejects a numeric score without coverage, 'pass' without a score, and missing required identifiers", () => {
    rejects((a) => { a.evidenceCoverage = null; }, /overallScore must be null/);
    rejects((a) => { a.gateStatus = "pass"; a.overallScore = null; a.evidenceCoverage = null; }, /requires a numeric overallScore/);
    rejects((a) => { delete a.policyVersion; }, /policyVersion/);
    rejects((a) => { a.findings[0].id = ""; }, /id/);
    rejects((a) => { a.findings[0].evidenceRefs = [{ entityType: "not-a-type", entityId: "X" }]; }, /entityType/);
    rejects((a) => { a.findings[0].qualityRefs = [{ kind: "made-up", id: "X" }]; }, /kind/);
  });
  test("null score is valid when evidence is insufficient", () => {
    const a = evaluateWith([stub("Q-XX-410", TR, "unknown")]);
    assert.equal(a.overallScore, null);
    assert.ok(ArchitectureQualityAssessmentSchema.safeParse(a).success);
  });
});

// ─── Evidence index ─────────────────────────────────────────────────────────

describe("EvidenceIndex", () => {
  const bp = () =>
    minimalBlueprint({
      requirements: [req("REQ-001"), req("REQ-002")],
      processes: [{ id: "PROC-001" }],
      systems: [{ id: "SYS-001" }],
      integrations: integrationsSection(
        [integration("INT-001", { relatedRequirementIds: ["REQ-001", "REQ-404"], evidenceRefs: [evidenceRef("requirement", "REQ-002"), evidenceRef("system", "SYS-404"), evidenceRef("outcome", "OUTCOME-001")] })],
        { plan: { requirementIds: ["REQ-002"] } }
      ),
      ai: { agents: [agent("AIAGENT-001", { permissions: [{ id: "P", appliesTo: [{ entityType: "integration", entityId: "INT-001" }, { entityType: "ai-tool", entityId: "AITOOL-404" }] }] })], toolCatalog: [] },
    });

  test("resolves, flags dangling, and separates unverifiable references", () => {
    const idx = buildEvidenceIndex(bp());
    assert.ok(idx.has("requirement", "REQ-001"));
    assert.ok(!idx.has("requirement", "REQ-404"));
    assert.deepEqual(idx.danglingReferences.map((r) => `${r.entityType}:${r.entityId}`).sort(), ["ai-tool:AITOOL-404", "requirement:REQ-404", "system:SYS-404"]);
    assert.deepEqual(idx.unverifiableReferences.map((r) => r.entityId), ["OUTCOME-001"]);
  });
  test("integration evidence refs name discovery needs (unverifiable) while architecture refs name definitions (resolved)", () => {
    const idx = buildEvidenceIndex(bp());
    assert.equal(idx.resolve("integration", "INT-001", "architecture"), "resolved");
    assert.equal(idx.resolve("integration", "INT-001", "evidence"), "unverifiable");
  });
  test("distinguishes entity-level links from plan-level links; dangling targets never count as links", () => {
    const idx = buildEvidenceIndex(bp());
    assert.deepEqual(idx.requirementLinks("REQ-001").map((l) => l.level), ["entity"]);
    assert.deepEqual(idx.requirementLinks("REQ-002").map((l) => l.level).sort(), ["entity", "plan"]);
    assert.deepEqual(idx.requirementLinks("REQ-404"), []);
  });
  test("is deterministic and ignores any existing quality section", () => {
    const a = buildEvidenceIndex(bp());
    const withQuality = { ...bp(), quality: evaluateWith([stub("Q-XX-500", TR, "fail")]) } as never;
    const b = buildEvidenceIndex(withQuality);
    assert.deepEqual(a.references, b.references);
  });
  test("does not mutate the blueprint", () => {
    const input = bp();
    const before = JSON.stringify(input);
    buildEvidenceIndex(input);
    assert.equal(JSON.stringify(input), before);
  });
});

// ─── Determinism, purity, historical compatibility ──────────────────────────

describe("purity and determinism", () => {
  const rich = () =>
    minimalBlueprint({
      requirements: [req("REQ-001"), req("REQ-002", { acceptanceCriteria: ["ok"] })],
      planning: planning(["integrations"]),
      capabilities: [capResult("integrations")],
      integrations: integrationsSection([integration("INT-001", { relatedRequirementIds: ["REQ-001"], status: "needs-review" })]),
      informationGaps: [],
    });
  test("same input → byte-identical assessment; input is not mutated", () => {
    const input = rich();
    const before = JSON.stringify(input);
    const a = evaluateArchitectureQuality(input);
    const b = evaluateArchitectureQuality(rich());
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(JSON.stringify(input), before);
  });
  test("contains no timestamps or random ids", () => {
    const json = JSON.stringify(evaluateArchitectureQuality(rich()));
    assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(json));
    assert.ok(!/(artifact|approval|run)-\d{10,}/.test(json));
  });
  test("re-evaluating a blueprint that already carries a quality section does not recurse or append", () => {
    const first = evaluateArchitectureQuality(rich());
    const enriched = withQualityAssessment(rich(), first);
    const second = evaluateArchitectureQuality(enriched);
    assert.equal(JSON.stringify(second), JSON.stringify(first));
    const third = evaluateArchitectureQuality(withQualityAssessment(enriched, second));
    assert.equal(JSON.stringify(third), JSON.stringify(first));
    assert.equal(third.findings.length, first.findings.length);
  });
  test("withQualityAssessment returns a new object and never mutates its input", () => {
    const input = rich();
    const out = withQualityAssessment(input, evaluateArchitectureQuality(input));
    assert.notEqual(out, input);
    assert.equal((input as { quality?: unknown }).quality, undefined);
  });
  test("empty / historical blueprints (no optional sections) are assessable without throwing", () => {
    const a = evaluateArchitectureQuality(minimalBlueprint());
    assert.ok(ArchitectureQualityAssessmentSchema.safeParse(a).success);
    assert.equal(a.overallScore, null); // nothing applicable → no invented score
    assert.equal(a.gateStatus, "insufficient-evidence");
    const empty = evaluateArchitectureQuality(minimalBlueprint({ requirements: [], capabilities: [], integrations: integrationsSection([]), informationGaps: [] }));
    assert.ok(ArchitectureQualityAssessmentSchema.safeParse(empty).success);
  });
  test("a blueprint with and without `quality` both validate structurally", () => {
    const base = rich();
    assert.equal(validateSolutionBlueprint(base).ok, true);
    assert.equal(validateSolutionBlueprint(withQualityAssessment(base, evaluateArchitectureQuality(base))).ok, true);
  });
  test("rejects input that is not a structurally valid blueprint", () => {
    assert.throws(() => evaluateArchitectureQuality({} as never), (e: unknown) => e instanceof QualityEngineError && e.code === "invalid-input");
    assert.throws(() => evaluateArchitectureQuality(null as never), QualityEngineError);
  });
  test("unexpected capability output shapes do not crash the engine", () => {
    const weird = minimalBlueprint({ capabilities: [capResult("integrations", "executed", { output: "not-an-object" })], integrations: integrationsSection([]) });
    assert.ok(ArchitectureQualityAssessmentSchema.safeParse(evaluateArchitectureQuality(weird)).success);
  });
});
