/**
 * Integration tests: the quality engine inside the real Solution Pipeline,
 * against the three canonical reference scenarios. Does not edit any input
 * requirement to improve a score — weaknesses the evaluator reports are the
 * point. `npm run test`.
 */

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after } from "node:test";

import { REFERENCE_SOLUTIONS } from "../reference/reference-solutions.js";
import { runReferenceScenario } from "../reference/reference-runner.js";
import { validateSolutionBlueprint } from "../../framework/schemas/solution-blueprint/solution-blueprint.schema.js";
import type { SolutionBlueprint } from "../../framework/schemas/solution-blueprint/solution-blueprint.types.js";
import { evaluateArchitectureQuality } from "../../framework/quality/engine/evaluate-architecture.js";
import { buildEvidenceIndex } from "../../framework/quality/engine/evidence-index.js";
import { createDefaultRegistry } from "../../framework/core/registry/default-capabilities.js";
import { ArchitectureQualityAssessmentSchema } from "../../framework/quality/schemas/architecture-quality.schema.js";

const REPO_ROOT = process.cwd();

// Each scenario runs once into its OWN temp directory so these tests never race with other test files
// that regenerate output/reference/<id>.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "stitchfy-quality-pipeline-"));
after(() => fs.rmSync(TMP_ROOT, { recursive: true, force: true }));
const scenarios = new Map<string, ReturnType<typeof runReferenceScenario>>();
function scenario(def: (typeof REFERENCE_SOLUTIONS)[number]) {
  let p = scenarios.get(def.id);
  if (!p) scenarios.set(def.id, (p = runReferenceScenario(def, path.join(TMP_ROOT, def.id))));
  return p;
}

function load(id: string) {
  const outDir = path.join(TMP_ROOT, id);
  const blueprintPath = path.join(outDir, "blueprints", "solution-blueprint.v1.json");
  const raw = JSON.parse(fs.readFileSync(blueprintPath, "utf-8"));
  const validation = validateSolutionBlueprint(raw);
  assert.ok(validation.ok, "persisted blueprint must validate");
  return { outDir, raw, blueprint: (validation as { ok: true; blueprint: SolutionBlueprint }).blueprint };
}

/** Regression snapshot of policy v1 over the canonical examples — an intentional change to a rule, a weight or the generators must update these consciously. */
const EXPECTED: Record<string, { score: number; coverage: number; gate: string; statuses: Record<string, string> }> = {
  "appointment-automation-ai": {
    score: 62.5,
    coverage: 0.9583,
    gate: "needs-review",
    statuses: {
      "Q-TR-001": "warning", "Q-TR-002": "unknown", "Q-TR-003": "pass", "Q-AC-001": "pass", "Q-AC-002": "pass", "Q-AC-003": "pass", "Q-AC-004": "pass",
      "Q-SG-001": "not-applicable", "Q-SG-002": "pass", "Q-SG-003": "pass", "Q-SG-004": "pass",
      "Q-OP-001": "not-applicable", "Q-OP-002": "fail", "Q-OP-003": "not-applicable",
      "Q-IM-001": "fail", "Q-IM-002": "not-applicable", "Q-IM-003": "not-applicable",
    },
  },
  "order-platform": {
    score: 72.5,
    coverage: 0.9479,
    gate: "needs-review",
    statuses: {
      "Q-TR-001": "warning", "Q-TR-002": "unknown", "Q-TR-003": "pass", "Q-AC-001": "pass", "Q-AC-002": "pass", "Q-AC-003": "pass", "Q-AC-004": "pass",
      "Q-SG-001": "not-applicable", "Q-SG-002": "not-applicable", "Q-SG-003": "not-applicable", "Q-SG-004": "not-applicable",
      "Q-OP-001": "fail", "Q-OP-002": "warning", "Q-OP-003": "warning",
      "Q-IM-001": "warning", "Q-IM-002": "not-applicable", "Q-IM-003": "pass",
    },
  },
  "legacy-java-modernization": {
    score: 86.81,
    coverage: 1,
    gate: "needs-review",
    statuses: {
      "Q-TR-001": "not-applicable", "Q-TR-002": "not-applicable", "Q-TR-003": "pass", "Q-AC-001": "pass", "Q-AC-002": "pass", "Q-AC-003": "pass", "Q-AC-004": "not-applicable",
      "Q-SG-001": "not-applicable", "Q-SG-002": "not-applicable", "Q-SG-003": "not-applicable", "Q-SG-004": "not-applicable",
      "Q-OP-001": "not-applicable", "Q-OP-002": "not-applicable", "Q-OP-003": "not-applicable",
      "Q-IM-001": "fail", "Q-IM-002": "pass", "Q-IM-003": "warning",
    },
  },
};

for (const def of REFERENCE_SOLUTIONS) {
  describe(`${def.name} — architecture quality`, () => {
    before(async () => { await scenario(def); });
    test("pipeline completes; a non-passing quality gate does not fail the command", async () => {
      const context = await scenario(def);
      assert.equal(context.stage, "complete");
      assert.equal(context.error, undefined);
      assert.notEqual(context.solutionBlueprint.quality?.gateStatus, "pass"); // these examples have real weaknesses; the run still succeeds
      assert.ok(context.solutionBlueprint.quality);
    });

    test("capability selection and execution are unchanged by the quality stage", async () => {
      const context = await scenario(def);
      assert.deepEqual([...(context.solutionBlueprint.planning?.selectedCapabilities ?? [])].sort(), [...def.expectedSelectedCapabilities].sort());
      for (const id of def.expectedSelectedCapabilities) {
        const result = context.capabilityResults.find((c) => c.capabilityId === id);
        assert.equal(result?.status, "executed", `${id} should still execute`);
      }
    });

    test("persisted blueprint carries a schema-valid quality section", () => {
      const { raw, blueprint } = load(def.id);
      assert.ok(raw.quality, "quality section persisted");
      assert.ok(ArchitectureQualityAssessmentSchema.safeParse(raw.quality).success);
      assert.equal(blueprint.quality?.policyVersion, "quality-policy.v1");
      assert.equal(raw.project.schemaVersion, "1.0");
    });

    test("rule outcomes, score and gate match the policy-v1 snapshot", () => {
      const { blueprint } = load(def.id);
      const q = blueprint.quality!;
      const expected = EXPECTED[def.id];
      assert.equal(q.overallScore, expected.score);
      assert.equal(q.gateStatus, expected.gate);
      assert.deepEqual(Object.fromEntries(q.ruleResults.map((r) => [r.ruleId, r.status])), expected.statuses);
      assert.equal(q.evidenceCoverage, expected.coverage);
    });

    test("re-evaluating the persisted blueprint reproduces the persisted assessment byte-for-byte", () => {
      const { blueprint } = load(def.id);
      const again = evaluateArchitectureQuality(blueprint);
      assert.equal(JSON.stringify(again), JSON.stringify(blueprint.quality));
      assert.equal(JSON.stringify(evaluateArchitectureQuality(blueprint)), JSON.stringify(again));
    });

    test("evaluation does not mutate the blueprint", () => {
      const { blueprint } = load(def.id);
      const before = JSON.stringify(blueprint);
      evaluateArchitectureQuality(blueprint);
      assert.equal(JSON.stringify(blueprint), before);
    });

    test("every finding reference resolves to a real entity (evidence, architecture AND quality references)", () => {
      const { blueprint } = load(def.id);
      const index = buildEvidenceIndex(blueprint);
      const registryCapabilities = new Set(createDefaultRegistry().getAll().map((c) => c.id));
      let checked = 0;
      for (const f of blueprint.quality!.findings) {
        for (const r of f.evidenceRefs) {
          const resolution = index.resolve(r.entityType, r.entityId, "evidence");
          assert.notEqual(resolution, "dangling", `${f.id}: evidence ${r.entityType}:${r.entityId}`);
          if (r.entityType === "requirement") assert.ok(index.requirements.has(r.entityId), `${f.id}: ${r.entityId}`);
          if (r.entityType === "information-gap") assert.ok(index.has("information-gap", r.entityId) || (blueprint.planning?.unresolvedGaps ?? []).includes(r.entityId), `${f.id}: ${r.entityId}`);
          checked++;
        }
        for (const r of f.architectureRefs) {
          assert.equal(index.resolve(r.entityType, r.entityId, "architecture"), "resolved", `${f.id}: architecture ${r.entityType}:${r.entityId}`);
          checked++;
        }
        for (const r of f.qualityRefs) {
          const resolution = index.resolveQualityRef(r.kind, r.id);
          const known = resolution === "resolved" || (r.kind === "capability" && registryCapabilities.has(r.id));
          assert.ok(known, `${f.id}: quality ref ${r.kind}:${r.id} is ${resolution} and is not a registered capability`);
          checked++;
        }
        assert.ok(f.recommendation && f.verification);
      }
      assert.ok(checked > 0 || blueprint.quality!.findings.length === 0, "at least some references were verified");
    });

    test("no finding or coverage link is built on a risk record", () => {
      const { blueprint } = load(def.id);
      const index = buildEvidenceIndex(blueprint);
      for (const req of blueprint.requirements ?? []) {
        for (const link of index.requirementLinks(req.id)) assert.ok(!/(^|\.)risks(\[|\.)/.test(link.path), `${req.id} linked via ${link.path}`);
      }
    });

    test("generated reports exist and the JSON report is the persisted assessment", () => {
      const { outDir, blueprint } = load(def.id);
      const jsonPath = path.join(outDir, "reports", "architecture-quality.json");
      const mdPath = path.join(outDir, "reports", "architecture-quality.md");
      assert.ok(fs.existsSync(jsonPath) && fs.existsSync(mdPath));
      assert.deepEqual(JSON.parse(fs.readFileSync(jsonPath, "utf-8")), JSON.parse(JSON.stringify(blueprint.quality)));
      const md = fs.readFileSync(mdPath, "utf-8");
      assert.match(md, /^# Architecture Quality Report/);
      assert.match(md, /quality-policy\.v1/);
      assert.match(md, /not an approval to deploy/);
    });

    test("HTML report has an Architecture Quality section, is offline-capable and renders the persisted values", () => {
      const { outDir, blueprint } = load(def.id);
      const html = fs.readFileSync(path.join(outDir, "reports", "solution-report.html"), "utf-8");
      assert.match(html, /id="panel-quality"/);
      assert.match(html, /Architecture Quality/);
      assert.ok(html.includes(String(blueprint.quality!.overallScore)));
      assert.ok(html.includes(blueprint.quality!.gateStatus));
      assert.ok(!/<script[^>]+src=/i.test(html), "no external scripts");
      assert.ok(!/(src|href)="https?:\/\//i.test(html), "no remote assets");
      assert.ok(!/<link[^>]+rel="stylesheet"/i.test(html));
    });

    test("no absolute private filesystem paths leak into quality artifacts", () => {
      const { outDir, blueprint } = load(def.id);
      const texts = [
        JSON.stringify(blueprint.quality),
        fs.readFileSync(path.join(outDir, "reports", "architecture-quality.md"), "utf-8"),
        fs.readFileSync(path.join(outDir, "reports", "architecture-quality.json"), "utf-8"),
      ];
      for (const t of texts) {
        assert.ok(!t.includes(REPO_ROOT), "repo root path leaked");
        assert.ok(!/\/Users\/|\/home\/|[A-Z]:\\\\/.test(t), "absolute path leaked");
      }
    });

    test("the assessment contains no volatile values", () => {
      const { blueprint } = load(def.id);
      const json = JSON.stringify(blueprint.quality);
      assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(json));
      assert.ok(!/(artifact|approval|run)-\d{10,}/.test(json));
    });

    test("evaluation is fast (documented performance target)", () => {
      const { blueprint } = load(def.id);
      const start = performance.now();
      for (let i = 0; i < 20; i++) evaluateArchitectureQuality(blueprint);
      const perRun = (performance.now() - start) / 20;
      console.log(`    [perf] ${def.id}: ${perRun.toFixed(2)} ms per assessment (avg of 20)`);
      assert.ok(perRun < 250, `expected well under 250ms, got ${perRun}`);
    });
  });
}

describe("historical blueprints", () => {
  test("a v2.2.1-style blueprint (no quality section) validates and can be assessed without being modified", async () => {
    await scenario(REFERENCE_SOLUTIONS.find((d) => d.id === "order-platform")!);
    const { raw } = load("order-platform");
    const historical = JSON.parse(JSON.stringify(raw));
    delete historical.quality;
    const validation = validateSolutionBlueprint(historical);
    assert.equal(validation.ok, true);
    const before = JSON.stringify(historical);
    const assessment = evaluateArchitectureQuality((validation as { ok: true; blueprint: SolutionBlueprint }).blueprint);
    assert.equal(JSON.stringify(assessment), JSON.stringify(raw.quality));
    assert.equal(JSON.stringify(historical), before);
  });
});
