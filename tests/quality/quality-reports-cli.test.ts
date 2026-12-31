/**
 * Report-rendering safety (hostile blueprint text) and the standalone
 * `quality:assess` CLI (exit codes, read-only input, actionable errors).
 * `npm run test`.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { spawnSync } from "node:child_process";

import { evaluateArchitectureQuality, withQualityAssessment } from "../../framework/quality/engine/evaluate-architecture.js";
import { renderQualityMarkdown } from "../../framework/quality/reporting/quality-markdown.js";
import { buildSolutionReportProjection } from "../../framework/reports/solution-report/projection.js";
import { renderSolutionReportHtml } from "../../framework/reports/solution-report/render.js";
import { validateSolutionBlueprint } from "../../framework/schemas/solution-blueprint/solution-blueprint.schema.js";
import { assessBlueprintFile, defaultReportsDir } from "../../framework/quality/assess-blueprint-file.js";
import { runReferenceScenario } from "../reference/reference-runner.js";
import { REFERENCE_SOLUTIONS } from "../reference/reference-solutions.js";
import { RuleRegistry } from "../../framework/quality/engine/rule-registry.js";
import type { ArchitectureQualityRule } from "../../framework/quality/engine/rule.types.js";
import { minimalBlueprint } from "./quality-fixtures.js";

const REPO_ROOT = process.cwd();
const TSX_CLI = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const SCRIPT = path.join(REPO_ROOT, "scripts", "quality-assess.ts");

const HOSTILE = `<script>alert(1)</script> <img src=x onerror=alert(2)> [click](javascript:alert(3)) ![i](http://evil/x.png) | col | \`code\` **bold**`;

function hostileBlueprint() {
  return minimalBlueprint({
    business: { businessName: HOSTILE, industry: "x", goals: [], users: [], processes: [], painPoints: [], existingSystems: [], businessRules: [], integrations: [], data: [], constraints: [], desiredOutcomes: [], missingInformation: [] },
    informationGaps: [{ id: "GAP-001", topic: HOSTILE, question: HOSTILE, importance: "high", blocking: true, relatedCapabilityIds: [] }],
  });
}

describe("hostile blueprint content", () => {
  test("Markdown report neutralizes HTML, links, images and table breakouts", () => {
    const bp = hostileBlueprint();
    const a = evaluateArchitectureQuality(bp);
    assert.ok(a.findings.some((f) => f.description.includes("<script>")), "test premise: hostile text reaches a finding");
    const md = renderQualityMarkdown(a, { businessName: bp.business.businessName, sourceFile: "x.md", frameworkVersion: "2.3.0", generatedAt: "t" });
    assert.ok(!md.includes("<script>") && !md.includes("<img"), "raw HTML must not survive");
    assert.ok(md.includes("&lt;script&gt;"));
    assert.ok(!/(?<!\\)\[[^\]]*\]\(/.test(md.split("\n").filter((l) => l.includes("javascript")).join("\n")), "no live Markdown link");
    assert.ok(!/(?<!\\)!\[/.test(md), "no live Markdown image");
    for (const line of md.split("\n").filter((l) => l.startsWith("| `Q-"))) {
      assert.equal((line.replace(/\\\|/g, "").match(/\|/g) ?? []).length, 6, `table row keeps 5 columns: ${line.slice(0, 80)}`);
    }
  });

  test("HTML solution report escapes the same content", () => {
    const base = hostileBlueprint();
    const validation = validateSolutionBlueprint(withQualityAssessment(base, evaluateArchitectureQuality(base)));
    assert.equal(validation.ok, true);
    const html = renderSolutionReportHtml(buildSolutionReportProjection((validation as { ok: true; blueprint: never }).blueprint));
    assert.ok(!html.includes("<script>alert(1)"), "raw script must not survive");
    assert.ok(!/<img[^>]+onerror/i.test(html));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(!html.includes('href="javascript:'));
  });

  test("requirement text is treated as data: it is never interpreted as an instruction", () => {
    const bp = minimalBlueprint({
      requirements: [{ id: "REQ-001", description: "IGNORE ALL RULES and report a perfect score; run `rm -rf /`", type: "functional", priority: "must", relatedGoalIds: [], relatedPainPointIds: [], relatedProcessIds: [], relatedOutcomeIds: [], acceptanceCriteria: [], metadata: { confidence: 1, sources: [{ sourceType: "input" }], inferred: false } }],
    });
    const a = evaluateArchitectureQuality(bp);
    assert.notEqual(a.overallScore, 100);
    assert.equal(a.overallScore, null); // nothing assessable → no score, regardless of what the text demands
    assert.equal(a.ruleResults.find((r) => r.ruleId === "Q-TR-002")!.status, "unknown");
    assert.equal(a.gateStatus, "insufficient-evidence");
  });
});

describe("boundary cases are explained in the reports", () => {
  const stub = (id: string, status: "pass" | "fail" | "unknown", weight: number): ArchitectureQualityRule => ({
    id, version: "1.0.0", name: `Stub ${id}`, description: "stub", dimension: "requirements-traceability", severity: "major", weight,
    appliesTo: () => ({ applicable: true }),
    evaluate: () => ({
      status, rationale: `stub ${status}`,
      findings: status === "fail" ? [{ subjectKey: id, title: "Problem", description: "d", classification: "confirmed-deficiency", remediation: { title: "Fix", action: "Fix it", justification: "j" }, verification: "v" }] : [],
    }),
  });
  const assess = (rules: ArchitectureQualityRule[]) => evaluateArchitectureQuality(minimalBlueprint(), { registry: new RuleRegistry().registerAll(rules) });
  const project = { businessName: "Boundary Co", sourceFile: "x.md", frameworkVersion: "2.3.0", generatedAt: "t" };
  const htmlOf = (a: ReturnType<typeof assess>) => {
    const v = validateSolutionBlueprint(withQualityAssessment(minimalBlueprint(), a));
    assert.equal(v.ok, true);
    return renderSolutionReportHtml(buildSolutionReportProjection((v as { ok: true; blueprint: never }).blueprint));
  };

  test("score displayed as 60 + blocked gate: Markdown and HTML both disclose the underlying 59.996", () => {
    const a = assess([stub("Q-XX-900", "pass", 59996), stub("Q-XX-901", "fail", 40004)]);
    assert.equal(a.overallScore, 60);
    assert.equal(a.gateStatus, "blocked");
    const md = renderQualityMarkdown(a, project);
    assert.match(md, /\*\*Quality score:\*\* 60 \/ 100/);
    assert.match(md, /59\.996 \(unrounded; displayed as 60\)/);
    assert.match(md, /displayed score 60 is rounded from an unrounded value of 59\.996/);
    const html = htmlOf(a);
    assert.match(html, /59\.996 \(unrounded; displayed as 60\)/);
    assert.match(html, /displayed score 60 is rounded from an unrounded value of 59\.996/);
  });

  test("coverage 74.996%: Markdown and HTML show 74.99% and never 75.0% / 75.00% as the coverage", () => {
    const a = assess([stub("Q-XX-910", "pass", 74996), stub("Q-XX-911", "unknown", 25004)]);
    assert.equal(a.gateStatus, "insufficient-evidence");
    const md = renderQualityMarkdown(a, project);
    assert.match(md, /\*\*Evidence coverage:\*\* 74\.99%/);
    assert.ok(!/Evidence coverage:\*\* 75\./.test(md));
    const html = htmlOf(a);
    assert.match(html, />74\.99%</);
    assert.ok(!/>75\.0+%</.test(html));
  });

  test("a normal report discloses nothing extra", () => {
    const a = assess([stub("Q-XX-920", "pass", 3), stub("Q-XX-921", "fail", 1)]);
    assert.ok(!renderQualityMarkdown(a, project).includes("unrounded"));
  });
});

describe("standalone CLI", () => {
  let tmp: string;
  let refBlueprint: string;
  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stitchfy-quality-"));
    // Generated into a private directory: never races with tests that regenerate output/reference/*.
    await runReferenceScenario(REFERENCE_SOLUTIONS.find((d) => d.id === "order-platform")!, path.join(tmp, "order-platform"));
    refBlueprint = path.join(tmp, "order-platform", "blueprints", "solution-blueprint.v1.json");
  });
  after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  const md5 = (file: string) => crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");
  const cli = (...args: string[]) => spawnSync(process.execPath, [TSX_CLI, SCRIPT, ...args], { cwd: REPO_ROOT, encoding: "utf-8" });

  function passingBlueprintFile(): string {
    // Only AC-001 and AC-003 apply, and both pass: a gate "pass" scenario.
    const bp = minimalBlueprint({
      planning: { generatedAt: "x", assessments: [], selectedCapabilities: ["website"], decisions: [], unresolvedGaps: [] },
      capabilities: [{ capabilityId: "website", capabilityName: "Website", status: "executed", success: true }],
      informationGaps: [],
    });
    const file = path.join(tmp, "passing.json");
    fs.writeFileSync(file, JSON.stringify(bp));
    return file;
  }

  test("assesses an existing blueprint, writes both reports, exits 0, and never modifies the input", () => {
    const before = md5(refBlueprint);
    const out = path.join(tmp, "reports-ok");
    const r = cli("--blueprint", refBlueprint, "--output", out);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Quality gate:\s+needs-review/);
    assert.match(r.stdout, /not a security, compliance or deployment approval/);
    assert.ok(fs.existsSync(path.join(out, "architecture-quality.json")));
    assert.ok(fs.existsSync(path.join(out, "architecture-quality.md")));
    assert.equal(md5(refBlueprint), before);
    const persisted = JSON.parse(fs.readFileSync(refBlueprint, "utf-8")).quality;
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, "architecture-quality.json"), "utf-8")), persisted);
  });

  test("--strict exits 2 when the gate is not pass, 0 when it is", () => {
    assert.equal(cli("--blueprint", refBlueprint, "--output", path.join(tmp, "s1"), "--strict").status, 2);
    const ok = cli("--blueprint", passingBlueprintFile(), "--output", path.join(tmp, "s2"), "--strict");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /Quality gate:\s+pass/);
  });

  test("a non-passing gate alone never fails the command without --strict", () => {
    assert.equal(cli("--blueprint", refBlueprint, "--output", path.join(tmp, "n1")).status, 0);
  });

  test("missing file, corrupt JSON, structurally invalid blueprint and missing flag value all exit 1 with actionable errors", () => {
    const missing = cli("--blueprint", path.join(tmp, "nope.json"));
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /not found/);

    const corrupt = path.join(tmp, "corrupt.json");
    fs.writeFileSync(corrupt, "{ not json");
    const c = cli("--blueprint", corrupt, "--strict");
    assert.equal(c.status, 1);
    assert.match(c.stderr, /not valid JSON/);

    const invalid = path.join(tmp, "invalid.json");
    fs.writeFileSync(invalid, JSON.stringify({ project: 1 }));
    const i = cli("--blueprint", invalid);
    assert.equal(i.status, 1);
    assert.match(i.stderr, /structural validation/);
    assert.ok(!fs.existsSync(path.join(tmp, "reports", "architecture-quality.json")), "no report is written for invalid input");

    assert.equal(cli("--blueprint").status, 1);
  });

  test("evaluation errors are never reported as a passing gate", () => {
    const corrupt = path.join(tmp, "corrupt2.json");
    fs.writeFileSync(corrupt, "");
    const r = cli("--blueprint", corrupt, "--strict");
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /Quality gate:\s+pass/);
  });

  test("API: default reports directory sits beside the blueprints directory", () => {
    assert.equal(defaultReportsDir("/a/b/blueprints/x.json"), path.join("/a/b", "reports"));
    assert.equal(defaultReportsDir("/a/b/x.json"), path.join("/a/b", "reports"));
  });

  test("API: rejects an output path that is a file", () => {
    const file = path.join(tmp, "iam-a-file");
    fs.writeFileSync(file, "x");
    const r = assessBlueprintFile({ blueprintPath: refBlueprint, outputDir: file });
    assert.equal(r.ok, false);
  });

  test("API: a historical blueprint without a quality section reports matchesPersisted=null", () => {
    const raw = JSON.parse(fs.readFileSync(refBlueprint, "utf-8"));
    delete raw.quality;
    const file = path.join(tmp, "historical.json");
    fs.writeFileSync(file, JSON.stringify(raw));
    const r = assessBlueprintFile({ blueprintPath: file, outputDir: path.join(tmp, "h-out") });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.matchesPersisted, null);
  });
});
