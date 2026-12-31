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
import { decideGate, computeDimensionResults, computeDimensionDetails, computeOverall, floor4 } from "../../framework/quality/engine/scoring.js";
import { subjectSlug } from "../../framework/quality/engine/rule-runner.js";
import { formatPercent } from "../../framework/quality/engine/format.js";
import { buildEvidenceIndex } from "../../framework/quality/engine/evidence-index.js";
import { QUALITY_POLICY_V1, validateQualityPolicy, type QualityPolicy } from "../../framework/quality/policies/quality-policy.v1.js";
import { ArchitectureQualityAssessmentSchema } from "../../framework/quality/schemas/architecture-quality.schema.js";
import { QualityEngineError } from "../../framework/quality/engine/quality-errors.js";
import { validateSolutionBlueprint } from "../../framework/schemas/solution-blueprint/solution-blueprint.schema.js";
import type { ArchitectureQualityRule, FindingDraft, RuleEvaluation } from "../../framework/quality/engine/rule.types.js";
import type { QualityDimensionId, QualityRuleStatus } from "../../framework/quality/schemas/architecture-quality.types.js";
import { agent, capResult, cloudSection, evidenceRef, integration, integrationsSection, minimalBlueprint, planning, req } from "./quality-fixtures.js";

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
  test("an identical repeated finding for the same rule+subject is collapsed (idempotent, never double counted)", () => {
    const dup: ArchitectureQualityRule = { ...stub("Q-XX-012", TR, "fail"), evaluate: () => ({ status: "fail", rationale: "r", findings: [draft("REQ-1"), draft("REQ-1")] }) };
    const a = evaluateWith([dup]);
    assert.equal(a.findings.length, 1);
    assert.equal(a.findings[0].id, "QF-Q-XX-012-REQ-1");
    assert.equal(a.recommendations.length, 1);
    assert.equal(a.recommendations[0].id, "QR-Q-XX-012-REQ-1");
    assert.equal(a.recommendations[0].findingId, a.findings[0].id);
  });
  test("distinct subject keys NEVER collapse into one id (REQ-1, 'REQ 1', 'req-1', 'REQ_1' stay four findings)", () => {
    const keys = ["REQ-1", "REQ 1", "req-1", "REQ_1", "REQ/1", ""];
    const many: ArchitectureQualityRule = { ...stub("Q-XX-013", TR, "fail"), evaluate: () => ({ status: "fail", rationale: "r", findings: keys.map((k) => draft(k)) }) };
    const a = evaluateWith([many]);
    assert.equal(a.findings.length, keys.length);
    assert.equal(new Set(a.findings.map((f) => f.id)).size, keys.length);
    assert.equal(new Set(a.recommendations.map((r) => r.id)).size, keys.length);
    assert.ok(ArchitectureQualityAssessmentSchema.safeParse(a).success);
  });
  test("subjectSlug is injective over a mixed alphabet and leaves plain ids readable", () => {
    assert.equal(subjectSlug("REQ-001"), "REQ-001");
    assert.equal(subjectSlug("REQ 1"), "REQ_20_1");
    assert.equal(subjectSlug("a_b"), "a_5F_b");
    const alphabet = ["A", "a", "1", "-", "_", " ", ".", "/", "é"];
    const seen = new Map<string, string>();
    const gen = (n: number, prefix: string) => {
      if (n === 0) { const slug = subjectSlug(prefix); assert.equal(seen.get(slug) ?? prefix, prefix, `collision on "${prefix}"`); seen.set(slug, prefix); return; }
      for (const c of alphabet) gen(n - 1, prefix + c);
    };
    for (let n = 0; n <= 3; n++) gen(n, "");
  });
  test("two DIFFERENT findings for one subject is a rule bug and fails loudly instead of silently dropping one", () => {
    const clash: ArchitectureQualityRule = { ...stub("Q-XX-014", TR, "fail"), evaluate: () => ({ status: "fail", rationale: "r", findings: [draft("REQ-1"), { ...draft("REQ-1"), title: "A different problem" }] }) };
    assert.throws(() => evaluateWith([clash]), (e: unknown) => e instanceof QualityEngineError && e.code === "invalid-rule-output" && /Q-XX-014/.test(e.message) && /REQ-1/.test(e.message));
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
  test("a failed capability that was NOT selected does not trigger precedence 1 (but a selected one does)", () => {
    const notSelected = evaluateArchitectureQuality(minimalBlueprint({ planning: planning(["cloud"]), capabilities: [capResult("cloud"), capResult("integrations", "failed", { error: "x" })], architecture: cloudSection() }));
    assert.ok(!notSelected.gateReasons.some((r) => /failed to execute/.test(r)), notSelected.gateReasons.join("|"));
    assert.equal(notSelected.ruleResults.find((r) => r.ruleId === "Q-AC-001")!.status, "pass");
    const selected = evaluateArchitectureQuality(minimalBlueprint({ planning: planning(["cloud", "integrations"]), capabilities: [capResult("cloud"), capResult("integrations", "failed", { error: "x" })], architecture: cloudSection() }));
    assert.equal(selected.gateStatus, "blocked");
    assert.ok(selected.gateReasons.some((r) => /failed to execute/.test(r)));
  });
});

// ─── Threshold decisions use unrounded values ───────────────────────────────

describe("unrounded threshold decisions", () => {
  test("floor4 truncates and never rounds up across a threshold", () => {
    assert.equal(floor4(0.74996), 0.7499);
    assert.equal(floor4(0.75), 0.75);
    assert.equal(floor4(0.7499999999999999), 0.75); // float noise only
    assert.equal(floor4(0.99999), 0.9999);
  });
  test("coverage 74.996% would round to 75.00% but is insufficient: no score, stored coverage 0.7499", () => {
    const a = evaluateWith([stub("Q-XX-600", TR, "pass", 74996), stub("Q-XX-601", TR, "unknown", 25004)]);
    assert.equal(a.evidenceCoverage, 0.7499);
    assert.equal(a.overallScore, null);
    assert.equal(a.gateStatus, "insufficient-evidence");
    assert.match(a.gateReasons[0], /74\.99%/);
  });
  test("coverage 75.004% is sufficient; stored coverage 0.75", () => {
    const a = evaluateWith([stub("Q-XX-602", TR, "pass", 75004), stub("Q-XX-603", TR, "unknown", 24996)]);
    assert.equal(a.evidenceCoverage, 0.75);
    assert.notEqual(a.overallScore, null);
  });
  test("a stored coverage of 0.75 always implies the exact coverage met the minimum", () => {
    for (const unknownWeight of [24999, 25000, 25001]) {
      const a = evaluateWith([stub("Q-XX-604", TR, "pass", 100000 - unknownWeight), stub("Q-XX-605", TR, "unknown", unknownWeight)]);
      if (a.evidenceCoverage !== null && a.evidenceCoverage >= 0.75) assert.notEqual(a.overallScore, null, `unknown weight ${unknownWeight}`);
      else assert.equal(a.overallScore, null);
    }
  });
  test("score 59.996 is blocked even though it displays as 60 (the blocked threshold uses the unrounded score)", () => {
    const a = evaluateWith([stub("Q-XX-610", TR, "pass", 59996), stub("Q-XX-611", TR, "fail", 40004, "major")]);
    assert.equal(a.overallScore, 60);
    assert.equal(a.gateStatus, "blocked");
    assert.match(a.gateReasons[0], /59\.996 \(unrounded; displayed as 60\)/);
  });
  test("score 84.996 needs review even though it displays as 85; exactly 85 with all rules passing is pass", () => {
    const a = evaluateWith([stub("Q-XX-620", TR, "pass", 84996), stub("Q-XX-621", TR, "fail", 15004, "major")]);
    assert.equal(a.overallScore, 85);
    assert.equal(a.gateStatus, "needs-review");
    assert.match(a.gateReasons.join(" "), /84\.996 \(unrounded; displayed as 85\)/);
  });
  test("overall score is derived from unrounded dimension scores (no compounding of display rounding)", () => {
    // TR 66.666…, AC 100 → exact (66.6667×25 + 100×25)/50 = 83.3333; from rounded 66.67 it would be 83.335 → 83.34
    const a = evaluateWith([stub("Q-XX-630", TR, "pass", 2), stub("Q-XX-631", TR, "fail", 1, "major"), stub("Q-XX-632", AC, "pass", 1)]);
    assert.equal(a.dimensions.find((d) => d.dimension === TR)!.score, 66.67);
    assert.equal(a.overallScore, 83.33);
  });
});

describe("boundary disclosure (displayed vs unrounded values)", () => {
  test("a displayed 60 with a blocked gate discloses the underlying 59.996 in the gate reason AND the summary", () => {
    const a = evaluateWith([stub("Q-XX-700", TR, "pass", 59996), stub("Q-XX-701", TR, "fail", 40004, "major")]);
    assert.equal(a.overallScore, 60);
    assert.equal(a.gateStatus, "blocked");
    assert.match(a.gateReasons[0], /59\.996 \(unrounded; displayed as 60\)/);
    assert.ok(a.summary.statements.some((t) => /displayed score 60 is rounded from an unrounded value of 59\.996.*below the blocking threshold of 60/.test(t)), a.summary.statements.join(" | "));
  });
  test("a displayed 85 that needs review discloses 84.996", () => {
    const a = evaluateWith([stub("Q-XX-710", TR, "pass", 84996), stub("Q-XX-711", TR, "fail", 15004, "major")]);
    assert.equal(a.overallScore, 85);
    assert.equal(a.gateStatus, "needs-review");
    assert.ok(a.gateReasons.some((r) => /84\.996 \(unrounded; displayed as 85\)/.test(r)));
    assert.ok(a.summary.statements.some((t) => /below the pass threshold of 85/.test(t)));
  });
  test("no disclosure when the displayed score is not misleading (exactly 60, exactly 85, or far from a threshold)", () => {
    for (const [pass, fail] of [[60, 40], [85, 15], [72, 28]]) {
      const a = evaluateWith([stub("Q-XX-720", TR, "pass", pass), stub("Q-XX-721", TR, "fail", fail, "major")]);
      assert.ok(!a.summary.statements.some((t) => /displayed score/.test(t)), `${pass}/${fail}`);
      assert.ok(!a.gateReasons.some((t) => /unrounded/.test(t)));
    }
  });
  test("coverage 74.996% is DISPLAYED as 74.99% (never 75.0%) next to an insufficient-evidence gate", () => {
    const a = evaluateWith([stub("Q-XX-730", TR, "pass", 74996), stub("Q-XX-731", TR, "unknown", 25004)]);
    assert.equal(a.gateStatus, "insufficient-evidence");
    assert.match(a.gateReasons[0], /74\.99% is below the 75\.00% minimum/);
    assert.match(a.dimensions.find((d) => d.dimension === TR)!.explanation, /74\.99%/);
    assert.ok(a.summary.statements.some((t) => /74\.99%/.test(t)));
    assert.ok(![...a.gateReasons, ...a.summary.statements].some((t) => /75\.0%/.test(t)));
  });
  test("formatPercent is exact for 4-decimal ratios and never rounds up", () => {
    assert.equal(formatPercent(0.7499), "74.99%");
    assert.equal(formatPercent(0.75), "75.00%");
    assert.equal(formatPercent(0.9583), "95.83%");
    assert.equal(formatPercent(1), "100.00%");
    assert.equal(formatPercent(0), "0.00%");
    assert.equal(formatPercent(0.9999), "99.99%");
  });
});

describe("repeated references to one missing target do not multiply the penalty", () => {
  const withDangling = (occurrences: number, channels: "one" | "many") => {
    const refs = Array.from({ length: occurrences }, () => evidenceRef("requirement", "REQ-404"));
    return minimalBlueprint({
      requirements: [req("REQ-001", { acceptanceCriteria: ["x"] })],
      planning: planning(["integrations"]),
      capabilities: [capResult("integrations")],
      informationGaps: [],
      integrations: integrationsSection(
        [integration("INT-001", { relatedRequirementIds: ["REQ-001"], evidenceRefs: refs, ...(channels === "many" ? {} : {}) })],
        channels === "many" ? { plan: { requirementIds: Array.from({ length: occurrences }, () => "REQ-404") } } : {}
      ),
      traceability: channels === "many" ? Array.from({ length: occurrences }, () => ({ fromId: "REQ-001", toId: "REQ-404", relationship: "addresses" })) : [],
    });
  };
  test("1 vs 50 occurrences through one channel: identical rule result, dimension scores, overall score and gate", () => {
    const one = evaluateArchitectureQuality(withDangling(1, "one"));
    const many = evaluateArchitectureQuality(withDangling(50, "one"));
    const tr3 = (a: typeof one) => a.ruleResults.find((r) => r.ruleId === "Q-TR-003")!;
    assert.equal(tr3(one).status, "fail");
    assert.equal(tr3(many).status, "fail");
    assert.equal(one.overallScore, many.overallScore);
    assert.deepEqual(one.dimensions.map((d) => d.score), many.dimensions.map((d) => d.score));
    assert.equal(one.gateStatus, many.gateStatus);
    assert.equal(one.findings.length, many.findings.length); // findings track distinct channel+target, not occurrences
    assert.match(tr3(many).rationale, /50 dangling occurrence\(s\) of 1 distinct target\(s\)/);
  });
  test("several channels reaching the same target: separate findings per channel, same score as a single channel", () => {
    const single = evaluateArchitectureQuality(withDangling(1, "one"));
    const multi = evaluateArchitectureQuality(withDangling(10, "many"));
    const tr3Findings = (a: typeof single) => a.findings.filter((f) => f.ruleId === "Q-TR-003");
    assert.equal(tr3Findings(single).length, 1);
    assert.deepEqual(tr3Findings(multi).map((f) => f.id).sort(), ["QF-Q-TR-003-evidence-requirement-REQ-404", "QF-Q-TR-003-traceability-requirement-REQ-404"].sort().concat(tr3Findings(multi).map((f) => f.id).filter((id) => /related-requirement-ids/.test(id))).sort());
    assert.equal(single.overallScore, multi.overallScore);
    assert.equal(single.ruleResults.find((r) => r.ruleId === "Q-TR-003")!.weight, multi.ruleResults.find((r) => r.ruleId === "Q-TR-003")!.weight);
  });
  test("a second distinct missing target adds a finding but still costs the rule exactly one fail", () => {
    const bp = withDangling(1, "one");
    (bp.integrations as { integrations: Array<{ evidenceRefs: unknown[] }> }).integrations[0].evidenceRefs.push(evidenceRef("requirement", "REQ-405"));
    const a = evaluateArchitectureQuality(bp);
    const b = evaluateArchitectureQuality(withDangling(1, "one"));
    assert.equal(a.findings.filter((f) => f.ruleId === "Q-TR-003").length, 2);
    assert.equal(a.overallScore, b.overallScore);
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
    assert.deepEqual(computeOverall(computeDimensionDetails([], QUALITY_POLICY_V1), QUALITY_POLICY_V1), { overallScore: null, evidenceCoverage: null, exactScore: null, exactCoverage: null, anyApplicable: false });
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

describe("EvidenceIndex — traceability endpoints (finding 1)", () => {
  const link = (fromId: string, toId: string) => ({ fromId, toId, relationship: "addresses" });
  const refs = (bp: ReturnType<typeof minimalBlueprint>) => buildEvidenceIndex(bp).references.filter((r) => r.channel === "traceability");

  test("a missing endpoint of a CARRIED type (REQ-/PROC-/ACTOR-/SYS-/CONSTR-/BR-/GAP-) is dangling", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], processes: [{ id: "PROC-001" }], traceability: [link("REQ-404", "PROC-001"), link("PROC-001", "SYS-404"), link("ACTOR-9", "BR-9"), link("CONSTR-1", "GAP-7")] });
    const dangling = refs(bp).filter((r) => r.resolution === "dangling").map((r) => `${r.entityType}:${r.entityId}`).sort();
    assert.deepEqual(dangling, ["actor:ACTOR-9", "business-rule:BR-9", "constraint:CONSTR-1", "information-gap:GAP-7", "requirement:REQ-404", "system:SYS-404"]);
  });
  test("a missing endpoint of an UNCARRIED type (goal, pain point, outcome, data entity, ...) stays unverifiable", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], traceability: [link("REQ-001", "OUTCOME-001"), link("REQ-001", "PP-003"), link("GOAL-001", "DATA-002"), link("REQ-001", "free-text-id")] });
    const rs = refs(bp);
    assert.deepEqual(rs.filter((r) => r.resolution === "unverifiable").map((r) => r.entityId), ["OUTCOME-001", "PP-003", "GOAL-001", "DATA-002", "free-text-id"]);
    assert.equal(rs.filter((r) => r.resolution === "dangling").length, 0);
  });
  test("existing endpoints resolve; an id with a carried prefix but a malformed shape is unverifiable, not dangling", () => {
    const bp = minimalBlueprint({ requirements: [req("REQ-001")], processes: [{ id: "PROC-001" }], traceability: [link("REQ-001", "PROC-001"), link("REQ-abc", "req-1")] });
    const rs = refs(bp);
    assert.deepEqual(rs.map((r) => r.resolution), ["resolved", "resolved", "unverifiable", "unverifiable"]);
  });
});

describe("EvidenceIndex — risk records are not architecture coverage (finding 2)", () => {
  const riskCiting = (id: string) => ({ id: "RISK-001", category: "security", description: "d", evidenceRefs: [evidenceRef("requirement", id)], relatedArchitectureRefs: [] });
  test("requirement references inside top-level, security and modernization risk records are integrity-checked but create no coverage link", () => {
    const bp = minimalBlueprint({
      requirements: [req("REQ-001"), req("REQ-002"), req("REQ-003")],
      risks: [riskCiting("REQ-001")],
      security: { risks: [riskCiting("REQ-002")], requirements: [] },
      modernization: { architecture: { risks: [riskCiting("REQ-003")] } },
    });
    const idx = buildEvidenceIndex(bp);
    for (const id of ["REQ-001", "REQ-002", "REQ-003"]) assert.deepEqual(idx.requirementLinks(id), [], `${id} must not be covered by a risk`);
    const riskRefs = idx.references.filter((r) => r.inRiskRecord);
    assert.equal(riskRefs.length, 3);
    assert.ok(riskRefs.every((r) => r.resolution === "resolved"));
  });
  test("a dangling reference inside a risk record is still reported for integrity", () => {
    const idx = buildEvidenceIndex(minimalBlueprint({ requirements: [req("REQ-001")], risks: [riskCiting("REQ-404")] }));
    assert.equal(idx.danglingReferences.length, 1);
    assert.equal(idx.danglingReferences[0].inRiskRecord, true);
  });
  test("a non-risk entity in the same section still counts (the exclusion is path-precise)", () => {
    const idx = buildEvidenceIndex(minimalBlueprint({ requirements: [req("REQ-001")], security: { risks: [riskCiting("REQ-001")], requirements: [{ id: "SECREQ-1", evidenceRefs: [evidenceRef("requirement", "REQ-001")] }] } }));
    assert.deepEqual(idx.requirementLinks("REQ-001").map((l) => l.path), ["security.requirements[0].evidenceRefs[0]"]);
  });
});

describe("EvidenceIndex — quality reference resolution (finding 5)", () => {
  const bp = () =>
    minimalBlueprint({
      planning: { generatedAt: "x", assessments: [{ capabilityId: "modernization" }], selectedCapabilities: ["cloud"], decisions: [{ capabilityId: "ai-agents" }], unresolvedGaps: [] },
      capabilities: [capResult("cloud")],
      security: { requirements: [{ id: "SECREQ-001" }], dataProtection: [{ id: "DATAPROT-001" }], risks: [{ id: "RISK-001" }] },
      informationGaps: [{ id: "GAP-001" }],
      integrations: integrationsSection([], { exports: [{ exporterId: "generic-rest-typescript", integrationId: "INT-001" }] }),
      automation: { plan: { humanTouchpoints: [{ id: "TOUCHPOINT-001" }] }, workflows: [{ id: "WF-001", approvals: [{ id: "APPROVAL-001" }], steps: [] }] },
      governance: { humanOversight: [{ id: "GOVCTRL-001" }] },
      modernization: { architecture: { profiles: [{ id: "MODPROFILE-001" }], migrationCandidates: [{ id: "CANDIDATE-001" }], risks: [] } },
    });
  test("resolves real entities and flags absent ones, per kind", () => {
    const idx = buildEvidenceIndex(bp());
    const cases: Array<[Parameters<typeof idx.resolveQualityRef>[0], string, string]> = [
      ["capability", "cloud", "resolved"], ["capability", "modernization", "resolved"], ["capability", "ai-agents", "resolved"], ["capability", "nope", "dangling"],
      ["security-requirement", "SECREQ-001", "resolved"], ["security-requirement", "SECREQ-9", "dangling"],
      ["data-protection", "DATAPROT-001", "resolved"], ["risk", "RISK-001", "resolved"], ["risk", "RISK-9", "dangling"],
      ["information-gap", "GAP-001", "resolved"], ["information-gap", "GAP-9", "dangling"],
      ["integration-export", "generic-rest-typescript-INT-001", "resolved"], ["integration-export", "generic-rest-typescript-INT-9", "dangling"],
      ["workflow-approval", "TOUCHPOINT-001", "resolved"], ["workflow-approval", "APPROVAL-001", "resolved"], ["workflow-approval", "TOUCHPOINT-9", "dangling"],
      ["governance-control", "GOVCTRL-001", "resolved"], ["modernization-candidate", "CANDIDATE-001", "resolved"], ["modernization-candidate", "MODPROFILE-001", "resolved"], ["modernization-candidate", "X", "dangling"],
      ["telemetry-requirement", "TELREQ-1", "dangling"], ["resilience-requirement", "RESILIENCE-1", "dangling"],
      ["traceability-link", "anything", "unverifiable"],
    ];
    for (const [kind, id, expected] of cases) assert.equal(idx.resolveQualityRef(kind, id), expected, `${kind}:${id}`);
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
