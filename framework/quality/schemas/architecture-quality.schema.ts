/**
 * Zod mirror of architecture-quality.types.ts (TypeScript/Zod parity is a
 * release gate — tests/quality/quality-schema.test.ts). Besides shape, it
 * enforces the cross-object invariants that make a persisted assessment
 * trustworthy: known enums, finite in-range numbers, unique ids, and that
 * every finding / rule result / recommendation reference points at an
 * object that exists in the same assessment.
 */

import { z } from "zod";
import { EvidenceReferenceSchema, ArchitectureReferenceSchema } from "../../schemas/planning/planning.schema.js";
import {
  QUALITY_DIMENSION_IDS,
  QUALITY_ENTITY_KINDS,
  QUALITY_GATE_STATUSES,
  QUALITY_RULE_STATUSES,
  QUALITY_SEVERITIES,
} from "./architecture-quality.types.js";

const finite = z.number().refine((n) => Number.isFinite(n), "must be a finite number");
const nonEmpty = z.string().min(1);

const DimensionIdSchema = z.enum(QUALITY_DIMENSION_IDS as [string, ...string[]]);
const SeveritySchema = z.enum(QUALITY_SEVERITIES as [string, ...string[]]);
const RuleStatusSchema = z.enum(QUALITY_RULE_STATUSES as [string, ...string[]]);
const GateStatusSchema = z.enum(QUALITY_GATE_STATUSES as [string, ...string[]]);

const QualityEntityReferenceSchema = z.object({
  kind: z.enum(QUALITY_ENTITY_KINDS as [string, ...string[]]),
  id: nonEmpty,
});

const refs = {
  evidenceRefs: z.array(EvidenceReferenceSchema),
  architectureRefs: z.array(ArchitectureReferenceSchema),
  qualityRefs: z.array(QualityEntityReferenceSchema),
};

const FindingSchema = z.object({
  id: nonEmpty,
  ruleId: nonEmpty,
  title: nonEmpty,
  description: nonEmpty,
  severity: SeveritySchema,
  classification: z.enum(["confirmed-deficiency", "needs-human-review"]),
  ...refs,
  recommendation: nonEmpty,
  verification: nonEmpty,
  requiresHumanReview: z.boolean(),
});

const RuleResultSchema = z.object({
  ruleId: nonEmpty,
  ruleVersion: nonEmpty,
  ruleName: nonEmpty,
  status: RuleStatusSchema,
  dimension: DimensionIdSchema,
  severity: SeveritySchema,
  weight: finite.refine((n) => n > 0, "weight must be positive"),
  rationale: nonEmpty,
  ...refs,
  findingIds: z.array(nonEmpty),
});

const RecommendationSchema = z.object({
  id: nonEmpty,
  findingId: nonEmpty,
  ruleId: nonEmpty,
  title: nonEmpty,
  issue: nonEmpty,
  action: nonEmpty,
  justification: nonEmpty,
  severity: SeveritySchema,
  ...refs,
  verification: nonEmpty,
  requiresHumanReview: z.boolean(),
});

const RuleCountsSchema = z.object({
  pass: z.number().int().min(0),
  warning: z.number().int().min(0),
  fail: z.number().int().min(0),
  unknown: z.number().int().min(0),
  notApplicable: z.number().int().min(0),
});

const DimensionResultSchema = z.object({
  dimension: DimensionIdSchema,
  name: nonEmpty,
  policyWeight: finite.refine((n) => n > 0 && n <= 1, "policyWeight must be in (0,1]"),
  status: z.enum(["scored", "partially-evaluated", "insufficiently-evaluated", "not-applicable"]),
  score: finite.min(0).max(100).nullable(),
  evidenceCoverage: finite.min(0).max(1).nullable(),
  ruleCounts: RuleCountsSchema,
  ruleIds: z.array(nonEmpty),
  explanation: nonEmpty,
});

const SummarySchema = z.object({
  totalRules: z.number().int().min(0),
  ruleCounts: RuleCountsSchema,
  findingCountsBySeverity: z.object({
    informational: z.number().int().min(0),
    minor: z.number().int().min(0),
    major: z.number().int().min(0),
    critical: z.number().int().min(0),
  }),
  topPriorityRecommendationIds: z.array(nonEmpty),
  statements: z.array(nonEmpty),
});

export const ArchitectureQualityAssessmentSchema = z
  .object({
    assessmentVersion: nonEmpty,
    policyVersion: nonEmpty,
    overallScore: finite.min(0).max(100).nullable(),
    evidenceCoverage: finite.min(0).max(1).nullable(),
    gateStatus: GateStatusSchema,
    gateReasons: z.array(nonEmpty),
    dimensions: z.array(DimensionResultSchema),
    ruleResults: z.array(RuleResultSchema),
    findings: z.array(FindingSchema),
    recommendations: z.array(RecommendationSchema),
    summary: SummarySchema,
    limitations: z.array(nonEmpty),
  })
  .superRefine((a, ctx) => {
    const issue = (message: string, path: (string | number)[] = []) => ctx.addIssue({ code: "custom", message, path });

    const unique = (label: string, ids: string[], path: string) => {
      const seen = new Set<string>();
      ids.forEach((id, i) => {
        if (seen.has(id)) issue(`duplicate ${label} id "${id}"`, [path, i]);
        seen.add(id);
      });
    };
    unique("rule", a.ruleResults.map((r) => r.ruleId), "ruleResults");
    unique("finding", a.findings.map((f) => f.id), "findings");
    unique("recommendation", a.recommendations.map((r) => r.id), "recommendations");
    unique("dimension", a.dimensions.map((d) => d.dimension), "dimensions");

    const ruleIds = new Set(a.ruleResults.map((r) => r.ruleId));
    const findingIds = new Set(a.findings.map((f) => f.id));

    a.findings.forEach((f, i) => {
      if (!ruleIds.has(f.ruleId)) issue(`finding "${f.id}" references unknown rule "${f.ruleId}"`, ["findings", i, "ruleId"]);
    });
    a.ruleResults.forEach((r, i) => {
      r.findingIds.forEach((id, j) => {
        if (!findingIds.has(id)) issue(`rule "${r.ruleId}" references unknown finding "${id}"`, ["ruleResults", i, "findingIds", j]);
      });
      if (r.status === "not-applicable" && r.findingIds.length > 0) issue(`not-applicable rule "${r.ruleId}" must not have findings`, ["ruleResults", i, "findingIds"]);
    });
    a.recommendations.forEach((r, i) => {
      if (!findingIds.has(r.findingId)) issue(`recommendation "${r.id}" references unknown finding "${r.findingId}"`, ["recommendations", i, "findingId"]);
    });
    a.summary.topPriorityRecommendationIds.forEach((id, i) => {
      if (!a.recommendations.some((r) => r.id === id)) issue(`summary references unknown recommendation "${id}"`, ["summary", "topPriorityRecommendationIds", i]);
    });
    a.dimensions.forEach((d, i) => {
      d.ruleIds.forEach((id) => {
        if (!ruleIds.has(id)) issue(`dimension "${d.dimension}" references unknown rule "${id}"`, ["dimensions", i, "ruleIds"]);
      });
      if (d.score !== null && d.evidenceCoverage === null) issue(`dimension "${d.dimension}" has a score without evidence coverage`, ["dimensions", i, "score"]);
    });
    if (a.overallScore !== null && a.evidenceCoverage === null) issue("overallScore must be null when evidenceCoverage is null", ["overallScore"]);
    if (a.gateStatus === "pass" && a.overallScore === null) issue('gateStatus "pass" requires a numeric overallScore', ["gateStatus"]);
  });

export type ArchitectureQualityAssessmentInput = z.input<typeof ArchitectureQualityAssessmentSchema>;
