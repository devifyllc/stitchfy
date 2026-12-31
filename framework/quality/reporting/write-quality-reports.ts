/**
 * Writes the two standalone quality reports. Both are pure serializations of
 * an assessment that already exists (inside the persisted blueprint); this
 * module never evaluates a rule or recomputes a score.
 *
 *   <reportsDir>/architecture-quality.json  — exact serialization of the assessment
 *   <reportsDir>/architecture-quality.md    — human-readable report
 */

import * as fs from "fs";
import * as path from "path";
import type { ArchitectureQualityAssessment } from "../schemas/architecture-quality.types.js";
import { renderQualityMarkdown, type QualityReportProject } from "./quality-markdown.js";

export const QUALITY_JSON_FILENAME = "architecture-quality.json";
export const QUALITY_MARKDOWN_FILENAME = "architecture-quality.md";

export type QualityReportWriteResult =
  | { ok: true; jsonPath: string; markdownPath: string }
  | { ok: false; error: string };

export function serializeAssessment(assessment: ArchitectureQualityAssessment): string {
  return JSON.stringify(assessment, null, 2) + "\n";
}

export function writeQualityReports(assessment: ArchitectureQualityAssessment, project: QualityReportProject, reportsDir: string): QualityReportWriteResult {
  try {
    if (fs.existsSync(reportsDir) && !fs.statSync(reportsDir).isDirectory()) {
      return { ok: false, error: `Output path exists and is not a directory: ${path.basename(reportsDir)}` };
    }
    fs.mkdirSync(reportsDir, { recursive: true });
    const jsonPath = path.join(reportsDir, QUALITY_JSON_FILENAME);
    const markdownPath = path.join(reportsDir, QUALITY_MARKDOWN_FILENAME);
    fs.writeFileSync(jsonPath, serializeAssessment(assessment));
    fs.writeFileSync(markdownPath, renderQualityMarkdown(assessment, project));
    return { ok: true, jsonPath, markdownPath };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
