/**
 * Architecture Quality (v2.3.0) contract tests — proves the new capability is
 * ADDITIVE: the optional `quality` section does not alter any existing
 * serialized field, historical v1 blueprints stay valid, framework/schema
 * versions stay independent, and the stable CLI surface is untouched.
 * Companion to docs/architecture/COMPATIBILITY.md.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { REFERENCE_SOLUTIONS } from "../reference/reference-solutions.js";
import { runReferenceScenario } from "../reference/reference-runner.js";
import { validateSolutionBlueprint } from "../../framework/schemas/solution-blueprint/solution-blueprint.schema.js";
import { evaluateArchitectureQuality, withQualityAssessment } from "../../framework/quality/engine/evaluate-architecture.js";
import { STITCHFY_VERSION, SOLUTION_BLUEPRINT_SCHEMA_VERSION, WEBSITE_BLUEPRINT_SCHEMA_VERSION } from "../../framework/core/version.js";
import { BUILT_IN_RULES } from "../../framework/quality/rules/index.js";
import { QUALITY_POLICY_V1 } from "../../framework/quality/policies/quality-policy.v1.js";
import { ASSESSMENT_VERSION, QUALITY_DIMENSION_IDS, QUALITY_GATE_STATUSES, QUALITY_RULE_STATUSES } from "../../framework/quality/schemas/architecture-quality.types.js";

const REPO_ROOT = process.cwd();
let tmp: string;
let raw: Record<string, any>;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stitchfy-quality-contract-"));
  const def = REFERENCE_SOLUTIONS.find((d) => d.id === "appointment-automation-ai")!;
  await runReferenceScenario(def, path.join(tmp, "run"));
  raw = JSON.parse(fs.readFileSync(path.join(tmp, "run", "blueprints", "solution-blueprint.v1.json"), "utf-8"));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("SolutionBlueprint v1 + optional `quality` section", () => {
  test("blueprint schemaVersion stays 1.0 and is independent of the framework version", () => {
    assert.equal(SOLUTION_BLUEPRINT_SCHEMA_VERSION, "1.0");
    assert.equal(WEBSITE_BLUEPRINT_SCHEMA_VERSION, "1.0");
    assert.equal(raw.project.schemaVersion, "1.0");
    assert.equal(raw.project.frameworkVersion, STITCHFY_VERSION);
    assert.notEqual(STITCHFY_VERSION, SOLUTION_BLUEPRINT_SCHEMA_VERSION);
  });

  test("a historical v1 blueprint without `quality` remains valid", () => {
    const historical = JSON.parse(JSON.stringify(raw));
    delete historical.quality;
    assert.equal(validateSolutionBlueprint(historical).ok, true);
  });

  test("the enriched blueprint validates, and every pre-existing field is byte-identical", () => {
    const historical = JSON.parse(JSON.stringify(raw));
    delete historical.quality;
    const validated = validateSolutionBlueprint(historical);
    assert.ok(validated.ok);
    const enriched = withQualityAssessment(validated.blueprint, evaluateArchitectureQuality(validated.blueprint));
    const enrichedValidation = validateSolutionBlueprint(JSON.parse(JSON.stringify(enriched)));
    assert.ok(enrichedValidation.ok);
    const { quality, ...rest } = enrichedValidation.blueprint;
    assert.ok(quality);
    assert.equal(JSON.stringify(rest), JSON.stringify(validated.blueprint));
  });

  test("the pipeline output keeps every previously documented top-level key", () => {
    for (const key of ["project", "business", "requirements", "processes", "actors", "systems", "constraints", "businessRules", "informationGaps", "traceability", "planning", "capabilities", "architecture", "integrations", "automation", "ai", "security", "governance", "observability", "risks", "artifacts", "qa"]) {
      assert.ok(key in raw, `top-level "${key}" must still be serialized`);
    }
    assert.equal(raw.deployment, undefined); // deprecated field is still never populated
  });

  test("`quality` is optional in the schema and rejects a malformed section", () => {
    const bad = JSON.parse(JSON.stringify(raw));
    bad.quality = { ...bad.quality, gateStatus: "approved-for-production" };
    assert.equal(validateSolutionBlueprint(bad).ok, false);
    const none = JSON.parse(JSON.stringify(raw));
    delete none.quality;
    assert.equal(validateSolutionBlueprint(none).ok, true);
  });
});

describe("assessment contract", () => {
  test("carries assessment, policy and per-rule versions", () => {
    const q = raw.quality;
    assert.equal(q.assessmentVersion, ASSESSMENT_VERSION);
    assert.equal(q.policyVersion, QUALITY_POLICY_V1.version);
    assert.equal(q.ruleResults.length, BUILT_IN_RULES.length);
    for (const r of q.ruleResults) {
      assert.match(r.ruleVersion, /^\d+\.\d+\.\d+$/);
      assert.ok(QUALITY_RULE_STATUSES.includes(r.status));
    }
    assert.ok(QUALITY_GATE_STATUSES.includes(q.gateStatus));
    assert.deepEqual(q.dimensions.map((d: { dimension: string }) => d.dimension), [...QUALITY_DIMENSION_IDS]);
  });

  test("exposes the documented top-level properties", () => {
    for (const key of ["assessmentVersion", "policyVersion", "overallScore", "evidenceCoverage", "gateStatus", "dimensions", "ruleResults", "findings", "recommendations", "summary", "limitations"]) {
      assert.ok(key in raw.quality, `quality.${key}`);
    }
  });

  test("states what a score does not mean", () => {
    const text = JSON.stringify(raw.quality.limitations).toLowerCase();
    assert.ok(text.includes("not a measurement of any implemented"));
    assert.ok(text.includes("secure, compliant"));
  });
});

describe("comparability: policy version, rule versions and applicability", () => {
  /** Locks every rule's version. Changing a rule's behaviour requires bumping its version HERE and in the rule, consciously. */
  const EXPECTED_RULE_VERSIONS: Record<string, string> = {
    "Q-TR-001": "1.0.1", "Q-TR-002": "1.0.1", "Q-TR-003": "1.0.1",
    "Q-AC-001": "1.0.0", "Q-AC-002": "1.0.0", "Q-AC-003": "1.0.0", "Q-AC-004": "1.0.0",
    "Q-SG-001": "1.0.1", "Q-SG-002": "1.0.0", "Q-SG-003": "1.0.0", "Q-SG-004": "1.0.0",
    "Q-OP-001": "1.0.0", "Q-OP-002": "1.0.0", "Q-OP-003": "1.0.0",
    "Q-IM-001": "1.0.0", "Q-IM-002": "1.0.0", "Q-IM-003": "1.0.0",
  };
  test("rule versions are locked", () => {
    assert.deepEqual(Object.fromEntries(BUILT_IN_RULES.map((r) => [r.id, r.version])), EXPECTED_RULE_VERSIONS);
  });
  test("the persisted assessment carries every rule's version so two assessments can be compared on policy + rule versions + applicability", () => {
    assert.deepEqual(Object.fromEntries(raw.quality.ruleResults.map((r: { ruleId: string; ruleVersion: string }) => [r.ruleId, r.ruleVersion])), EXPECTED_RULE_VERSIONS);
    assert.ok(raw.quality.ruleResults.every((r: { status: string }) => typeof r.status === "string")); // not-applicable is persisted, so applicability is comparable
    assert.ok(raw.quality.limitations.some((l: string) => /comparable only when their policyVersion, the version of every rule/.test(l)));
  });
  test("the quality contracts are still CANDIDATE (not promoted to STABLE)", () => {
    const content = fs.readFileSync(path.join(REPO_ROOT, "docs", "architecture", "PUBLIC_CONTRACTS.md"), "utf-8");
    const stable = content.slice(content.indexOf("## STABLE"), content.indexOf("## CANDIDATE"));
    assert.ok(!stable.includes("quality:assess") && !stable.includes("SolutionBlueprint.quality"));
    const candidate = content.slice(content.indexOf("## CANDIDATE"));
    assert.ok(candidate.includes("`npm run quality:assess`") && candidate.includes("SolutionBlueprint.quality"));
  });
});

describe("CLI contract", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8"));

  test("quality:assess is added and every pre-existing command is retained", () => {
    assert.ok(pkg.scripts["quality:assess"]);
    for (const cmd of ["stitchfy", "solution", "analyze:codebase", "reference:validate", "rc:validate", "release:validate", "test", "test:contracts", "typecheck", "build:site", "build:site:stitch", "audit", "validate"]) {
      assert.ok(pkg.scripts[cmd], `"${cmd}" must still exist`);
    }
  });

  test("`solution` keeps its documented flags and gains none that change its exit semantics", () => {
    const content = fs.readFileSync(path.join(REPO_ROOT, "scripts", "run-solution.ts"), "utf-8");
    for (const flag of ["--input", "--output", "--codebase", "--system-id", "--modernization-export"]) assert.ok(content.includes(`"${flag}"`), flag);
    assert.ok(!content.includes("--strict"), "strict gate enforcement belongs to quality:assess only");
    assert.match(content, /context\.stage === "complete" \? 0 : 1/);
  });

  test("quality:assess documents its flags and exit codes", () => {
    const content = fs.readFileSync(path.join(REPO_ROOT, "scripts", "quality-assess.ts"), "utf-8");
    for (const flag of ["--blueprint", "--output", "--strict"]) assert.ok(content.includes(`"${flag}"`), flag);
    assert.match(content, /0 {2}assessment completed/);
    assert.match(content, /1 {2}invalid input/);
    assert.match(content, /2 {2}--strict only/);
  });

  test("the orchestrator never lets the quality stage change the success criterion", () => {
    const content = fs.readFileSync(path.join(REPO_ROOT, "framework", "orchestrator", "solution-orchestrator.ts"), "utf-8");
    assert.ok(!/gateStatus\s*(!==|===)/.test(content), "pipeline must not branch on the quality gate");
  });
});
