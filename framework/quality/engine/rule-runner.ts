/**
 * Executes rules against a QualityContext and turns their drafts into
 * persisted-shape results, findings and recommendations. Contains no scoring
 * (see scoring.ts) and no business rules (see ../rules/).
 *
 * Error policy: a rule that throws, or returns an output that violates the
 * rule contract, aborts the whole assessment with a QualityEngineError that
 * names the rule. It is never swallowed into a `pass`.
 */

import type { EvidenceReference } from "../../core/contracts/evidence.js";
import type { ArchitectureReference } from "../../core/contracts/architecture-reference.js";
import type {
  ArchitectureQualityFinding,
  ArchitectureQualityRecommendation,
  ArchitectureQualityRuleResult,
  QualityEntityReference,
  QualitySeverity,
} from "../schemas/architecture-quality.types.js";
import { QUALITY_RULE_STATUSES, QUALITY_SEVERITIES } from "../schemas/architecture-quality.types.js";
import type { ArchitectureQualityRule, FindingDraft, QualityContext } from "./rule.types.js";
import { QualityEngineError } from "./quality-errors.js";

export interface RuleRunOutput {
  ruleResults: ArchitectureQualityRuleResult[];
  findings: ArchitectureQualityFinding[];
  recommendations: ArchitectureQualityRecommendation[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function severityRank(severity: QualitySeverity): number {
  return QUALITY_SEVERITIES.indexOf(severity);
}

/** Highest severity first, then rule id, then finding id. */
export function compareBySeverityThenId(a: { severity: QualitySeverity; ruleId: string; id: string }, b: { severity: QualitySeverity; ruleId: string; id: string }): number {
  return severityRank(b.severity) - severityRank(a.severity) || cmp(a.ruleId, b.ruleId) || cmp(a.id, b.id);
}

function dedupeSorted<T extends object>(items: readonly T[], keyOf: (t: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) if (!byKey.has(keyOf(item))) byKey.set(keyOf(item), item);
  return [...byKey.entries()].sort(([a], [b]) => cmp(a, b)).map(([, v]) => v);
}

export const normalizeEvidenceRefs = (refs: readonly EvidenceReference[] = []) =>
  dedupeSorted(refs.map((r) => ({ ...r })), (r) => `${r.entityType}\u0000${r.entityId}`);
export const normalizeArchitectureRefs = (refs: readonly ArchitectureReference[] = []) =>
  dedupeSorted(refs.map((r) => ({ ...r })), (r) => `${r.entityType}\u0000${r.entityId}`);
export const normalizeQualityRefs = (refs: readonly QualityEntityReference[] = []) =>
  dedupeSorted(refs.map((r) => ({ ...r })), (r) => `${r.kind}\u0000${r.id}`);

/**
 * Injective, case-preserving id fragment for a subject key: letters, digits and `-` pass through; every other
 * character becomes `_<HEX>_` (so `_` itself is `_5F_`). Two distinct subject keys therefore can never map to
 * the same finding id, and an escape can never be confused with literal text. An empty key becomes `_EMPTY_`.
 */
export function subjectSlug(subjectKey: string): string {
  if (subjectKey.length === 0) return "_EMPTY_";
  let out = "";
  for (const ch of subjectKey) out += /[A-Za-z0-9-]/.test(ch) ? ch : `_${ch.codePointAt(0)!.toString(16).toUpperCase()}_`;
  return out;
}

function assertFinite(ruleId: string, label: string, value: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new QualityEngineError("invalid-rule-output", `Rule ${ruleId}: ${label} must be a finite number.`);
}

export function runRules(rules: readonly ArchitectureQualityRule[], context: QualityContext): RuleRunOutput {
  const ruleResults: ArchitectureQualityRuleResult[] = [];
  const findingsById = new Map<string, ArchitectureQualityFinding>();
  const draftsById = new Map<string, string>();
  const recommendationsById = new Map<string, ArchitectureQualityRecommendation>();

  for (const rule of rules) {
    assertFinite(rule.id, "weight", rule.weight);
    const base = { ruleId: rule.id, ruleVersion: rule.version, ruleName: rule.name, dimension: rule.dimension, severity: rule.severity, weight: rule.weight };

    let applicability;
    try {
      applicability = rule.appliesTo(context);
    } catch (e) {
      throw new QualityEngineError("rule-failed", `Rule ${rule.id} threw in appliesTo(): ${e instanceof Error ? e.message : String(e)}`);
    }

    if (!applicability.applicable) {
      ruleResults.push({ ...base, status: "not-applicable", rationale: applicability.reason, evidenceRefs: [], architectureRefs: [], qualityRefs: [], findingIds: [] });
      continue;
    }

    let evaluation;
    try {
      evaluation = rule.evaluate(context);
    } catch (e) {
      throw new QualityEngineError("rule-failed", `Rule ${rule.id} threw in evaluate(): ${e instanceof Error ? e.message : String(e)}`);
    }

    if (!QUALITY_RULE_STATUSES.includes(evaluation.status) || (evaluation.status as string) === "not-applicable") {
      throw new QualityEngineError("invalid-rule-output", `Rule ${rule.id} returned unsupported status "${String(evaluation.status)}" from evaluate().`);
    }
    if ((evaluation.status === "fail" || evaluation.status === "warning") && evaluation.findings.length === 0) {
      throw new QualityEngineError("invalid-rule-output", `Rule ${rule.id} returned "${evaluation.status}" without any finding; every warning/fail must be explainable by a finding.`);
    }
    if (evaluation.status === "pass" && evaluation.findings.length > 0) {
      throw new QualityEngineError("invalid-rule-output", `Rule ${rule.id} returned "pass" together with ${evaluation.findings.length} finding(s); a passing rule must not report problems.`);
    }
    if (evaluation.status === "fail" && !evaluation.findings.some((f) => f.classification === "confirmed-deficiency")) {
      throw new QualityEngineError("invalid-rule-output", `Rule ${rule.id} returned "fail" without a confirmed-deficiency finding; unconfirmed potential issues may only produce "warning".`);
    }
    if (!evaluation.rationale) throw new QualityEngineError("invalid-rule-output", `Rule ${rule.id} returned an empty rationale.`);

    const ruleFindingIds: string[] = [];
    const ruleEvidence: EvidenceReference[] = [...(evaluation.evidenceRefs ?? [])];
    const ruleArchitecture: ArchitectureReference[] = [...(evaluation.architectureRefs ?? [])];
    const ruleQuality: QualityEntityReference[] = [...(evaluation.qualityRefs ?? [])];

    for (const draft of evaluation.findings as FindingDraft[]) {
      const slug = subjectSlug(draft.subjectKey);
      const id = `QF-${rule.id}-${slug}`;
      // The same rule + identical subject + identical content is an idempotent repeat (never double-counted).
      // The same subject with DIFFERENT content is a rule bug: failing loudly beats silently discarding a finding.
      const fingerprint = JSON.stringify(draft);
      const seen = draftsById.get(id);
      if (seen !== undefined) {
        if (seen !== fingerprint) {
          throw new QualityEngineError("invalid-rule-output", `Rule ${rule.id} produced two different findings for subject "${draft.subjectKey}"; each subject may have only one finding.`);
        }
        continue;
      }
      draftsById.set(id, fingerprint);

      const severity = draft.severity ?? rule.severity;
      if (!QUALITY_SEVERITIES.includes(severity)) throw new QualityEngineError("invalid-rule-output", `Rule ${rule.id}: unknown finding severity "${String(severity)}".`);

      const evidenceRefs = normalizeEvidenceRefs(draft.evidenceRefs);
      const architectureRefs = normalizeArchitectureRefs(draft.architectureRefs);
      const qualityRefs = normalizeQualityRefs(draft.qualityRefs);
      const requiresHumanReview = draft.requiresHumanReview ?? draft.classification === "needs-human-review";

      findingsById.set(id, {
        id,
        ruleId: rule.id,
        title: draft.title,
        description: draft.description,
        severity,
        classification: draft.classification,
        evidenceRefs,
        architectureRefs,
        qualityRefs,
        recommendation: draft.remediation.action,
        verification: draft.verification,
        requiresHumanReview,
      });
      recommendationsById.set(id, {
        id: `QR-${rule.id}-${slug}`,
        findingId: id,
        ruleId: rule.id,
        title: draft.remediation.title,
        issue: draft.title,
        action: draft.remediation.action,
        justification: draft.remediation.justification,
        severity,
        evidenceRefs,
        architectureRefs,
        qualityRefs,
        verification: draft.verification,
        requiresHumanReview,
      });
      ruleFindingIds.push(id);
      ruleEvidence.push(...evidenceRefs);
      ruleArchitecture.push(...architectureRefs);
      ruleQuality.push(...qualityRefs);
    }

    ruleResults.push({
      ...base,
      status: evaluation.status,
      rationale: evaluation.rationale,
      evidenceRefs: normalizeEvidenceRefs(ruleEvidence),
      architectureRefs: normalizeArchitectureRefs(ruleArchitecture),
      qualityRefs: normalizeQualityRefs(ruleQuality),
      findingIds: ruleFindingIds.sort(cmp),
    });
  }

  const findings = [...findingsById.values()].sort(compareBySeverityThenId);
  const order = new Map(findings.map((f, i) => [f.id, i]));
  const recommendations = [...recommendationsById.entries()].sort(([a], [b]) => order.get(a)! - order.get(b)!).map(([, r]) => r);

  return { ruleResults, findings, recommendations };
}
