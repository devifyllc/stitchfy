#!/usr/bin/env tsx
/**
 * quality-assess — standalone Architecture Quality assessment of an existing
 * solution-blueprint.v1.json. Never regenerates the solution and never
 * modifies the input file.
 *
 * Usage:
 *   npm run quality:assess
 *   npm run quality:assess -- --blueprint output/blueprints/solution-blueprint.v1.json
 *   npm run quality:assess -- --blueprint path/to/blueprint.json --output path/to/reports
 *   npm run quality:assess -- --blueprint path/to/blueprint.json --strict
 *
 * Exit codes:
 *   0  assessment completed (and, with --strict, the gate is `pass`)
 *   1  invalid input or execution failure
 *   2  --strict only: the assessment completed but the gate is not `pass`
 */

import path from "path";
import { assessBlueprintFile } from "../framework/quality/assess-blueprint-file.js";
import { formatPercent } from "../framework/quality/engine/format.js";

function display(p: string): string {
  const rel = path.relative(process.cwd(), p);
  return rel.startsWith("..") ? p : rel;
}

function main(): number {
  const args = process.argv.slice(2);
  const valueOf = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i !== -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : undefined;
  };
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: npm run quality:assess -- [--blueprint <file>] [--output <reports-dir>] [--strict]");
    return 0;
  }
  for (const flag of ["--blueprint", "--output"]) {
    if (args.includes(flag) && valueOf(flag) === undefined) {
      console.error(`  ✗  ${flag} requires a value.`);
      return 1;
    }
  }

  const blueprintPath = path.resolve(valueOf("--blueprint") ?? "output/blueprints/solution-blueprint.v1.json");
  const outputDir = valueOf("--output") ? path.resolve(valueOf("--output") as string) : undefined;
  const strict = args.includes("--strict");

  const result = assessBlueprintFile({ blueprintPath, outputDir });
  if (!result.ok) {
    for (const e of result.errors) console.error(`  ✗  ${e}`);
    return 1;
  }

  const a = result.assessment;
  const counts = a.summary.ruleCounts;
  console.log("\nStitchfy — Architecture Quality Assessment");
  console.log("━".repeat(52));
  console.log(`  Project:            ${result.blueprint.business.businessName}`);
  console.log(`  Policy:             ${a.policyVersion}`);
  console.log(`  Score:              ${a.overallScore === null ? "not available (insufficient evidence)" : `${a.overallScore} / 100`}`);
  console.log(`  Evidence coverage:  ${a.evidenceCoverage === null ? "n/a" : formatPercent(a.evidenceCoverage)}`);
  console.log(`  Quality gate:       ${a.gateStatus}`);
  for (const reason of a.gateReasons) console.log(`    · ${reason}`);
  for (const note of a.summary.statements.filter((s) => s.startsWith("The displayed score"))) console.log(`    · ${note}`);
  console.log(`  Rules:              ${counts.pass} pass, ${counts.warning} warning, ${counts.fail} fail, ${counts.unknown} unknown, ${counts.notApplicable} not applicable`);
  const sev = a.summary.findingCountsBySeverity;
  console.log(`  Findings:           ${sev.critical} critical, ${sev.major} major, ${sev.minor} minor, ${sev.informational} informational`);
  if (result.matchesPersisted !== null) console.log(`  Persisted section:  ${result.matchesPersisted ? "identical to the blueprint's quality section" : "DIFFERS from the blueprint's quality section (re-run the solution to refresh it)"}`);
  console.log(`  Reports:            ${display(result.jsonPath)}`);
  console.log(`                      ${display(result.markdownPath)}`);
  console.log("  Note: a specification-quality signal, not a security, compliance or deployment approval.\n");

  if (strict && a.gateStatus !== "pass") {
    console.error(`  ✗  --strict: quality gate is "${a.gateStatus}" (exit code 2).`);
    return 2;
  }
  return 0;
}

process.exit(main());
