/**
 * File-level entry point behind `npm run quality:assess`. Reads a persisted
 * SolutionBlueprint, validates it structurally, evaluates it WITHOUT
 * regenerating anything, and writes the quality reports. The input file is
 * opened read-only and never modified. All failures are returned as
 * actionable errors — an evaluation error is never reported as a passing
 * gate.
 */

import * as fs from "fs";
import * as path from "path";
import { validateSolutionBlueprint } from "../schemas/solution-blueprint/solution-blueprint.schema.js";
import type { SolutionBlueprint } from "../schemas/solution-blueprint/solution-blueprint.types.js";
import type { ArchitectureQualityAssessment } from "./schemas/architecture-quality.types.js";
import { evaluateArchitectureQuality } from "./engine/evaluate-architecture.js";
import { QualityEngineError } from "./engine/quality-errors.js";
import { writeQualityReports } from "./reporting/write-quality-reports.js";

export interface AssessFileOptions {
  blueprintPath: string;
  /** Directory that receives architecture-quality.json/.md. Defaults to the `reports` sibling of the blueprint's directory. */
  outputDir?: string;
}

export type AssessFileResult =
  | {
      ok: true;
      assessment: ArchitectureQualityAssessment;
      blueprint: SolutionBlueprint;
      jsonPath: string;
      markdownPath: string;
      /** true/false when the blueprint already carried a quality section; null when it did not. */
      matchesPersisted: boolean | null;
    }
  | { ok: false; errors: string[] };

/** `<dir>/blueprints/x.json` → `<dir>/reports`; anything else → `<blueprintDir>/reports`. */
export function defaultReportsDir(blueprintPath: string): string {
  const dir = path.dirname(path.resolve(blueprintPath));
  return path.basename(dir) === "blueprints" ? path.join(path.dirname(dir), "reports") : path.join(dir, "reports");
}

export function assessBlueprintFile(options: AssessFileOptions): AssessFileResult {
  const blueprintPath = path.resolve(options.blueprintPath);

  if (!fs.existsSync(blueprintPath)) {
    return { ok: false, errors: [`Blueprint file not found: ${options.blueprintPath}. Generate one first with "npm run solution", or pass --blueprint <path>.`] };
  }
  if (!fs.statSync(blueprintPath).isFile()) return { ok: false, errors: [`Blueprint path is not a file: ${options.blueprintPath}`] };

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(blueprintPath, "utf-8"));
  } catch (e) {
    return { ok: false, errors: [`Blueprint is not valid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }

  const validation = validateSolutionBlueprint(raw);
  if (!validation.ok) {
    return { ok: false, errors: ["Blueprint failed structural validation; refusing to assess an invalid architecture:", ...validation.errors.map((e) => `  ${e}`)] };
  }

  let assessment: ArchitectureQualityAssessment;
  try {
    assessment = evaluateArchitectureQuality(validation.blueprint);
  } catch (e) {
    const message = e instanceof QualityEngineError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
    return { ok: false, errors: [`Quality assessment failed: ${message}`] };
  }

  const persisted = validation.blueprint.quality;
  const matchesPersisted = persisted ? JSON.stringify(persisted) === JSON.stringify(assessment) : null;

  const outputDir = path.resolve(options.outputDir ?? defaultReportsDir(blueprintPath));
  const written = writeQualityReports(
    assessment,
    {
      businessName: validation.blueprint.business.businessName,
      sourceFile: validation.blueprint.project.sourceFile,
      frameworkVersion: validation.blueprint.project.frameworkVersion,
      generatedAt: validation.blueprint.project.generatedAt,
    },
    outputDir
  );
  if (!written.ok) return { ok: false, errors: [`Could not write quality reports: ${written.error}`] };

  return { ok: true, assessment, blueprint: validation.blueprint, jsonPath: written.jsonPath, markdownPath: written.markdownPath, matchesPersisted };
}
