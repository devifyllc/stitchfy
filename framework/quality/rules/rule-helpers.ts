/**
 * Small, pure helpers shared by the rule files. Nothing here encodes a rule.
 */

import type { EvidenceReference } from "../../core/contracts/evidence.js";
import type { ArchitectureReference } from "../../core/contracts/architecture-reference.js";
import type { RequirementItem } from "../../discovery/requirements/requirement.types.js";
import type { QualityEntityReference } from "../schemas/architecture-quality.types.js";
import { QUALITY_POLICY_V1 } from "../policies/quality-policy.v1.js";
import type { Applicability, RuleEvaluation } from "../engine/rule.types.js";

/** The catalog's rule weights live in the policy (single place to audit); a missing entry is a programming error. */
export function policyWeight(ruleId: string): number {
  const w = QUALITY_POLICY_V1.ruleWeights[ruleId];
  if (w === undefined) throw new Error(`No weight defined in ${QUALITY_POLICY_V1.version} for rule ${ruleId}`);
  return w;
}

export const applicable = (): Applicability => ({ applicable: true });
export const notApplicable = (reason: string): Applicability => ({ applicable: false, reason });

export const reqRef = (id: string): EvidenceReference => ({ entityType: "requirement", entityId: id });
export const gapRef = (id: string): EvidenceReference => ({ entityType: "information-gap", entityId: id });
export const capRef = (id: string): QualityEntityReference => ({ kind: "capability", id });
export const archRef = (entityType: ArchitectureReference["entityType"], entityId: string): ArchitectureReference => ({ entityType, entityId });

export const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const sortedStrings = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

/** "A, B, C" for up to `max` ids, then "…and N more". Deterministic. */
export function listIds(ids: readonly string[], max = 6): string {
  const sorted = [...ids].sort();
  if (sorted.length <= max) return sorted.join(", ");
  return `${sorted.slice(0, max).join(", ")} …and ${sorted.length - max} more`;
}

/** Requirements the author explicitly wrote as must-have (`metadata.inferred` false). */
export function mustRequirements(requirements: readonly RequirementItem[] | undefined): RequirementItem[] {
  return (requirements ?? []).filter((r) => r.priority === "must" && !r.metadata.inferred).sort(byId);
}

/** Convenience for rules that conclude without a problem. */
export function passed(rationale: string, extra: Partial<RuleEvaluation> = {}): RuleEvaluation {
  return { status: "pass", rationale, findings: [], ...extra };
}
export function unknownResult(rationale: string, extra: Partial<RuleEvaluation> = {}): RuleEvaluation {
  return { status: "unknown", rationale, findings: [], ...extra };
}

export const hasText = (s: string | undefined | null): s is string => typeof s === "string" && s.trim().length > 0;

/** True for the TypeScript `true | false | "unknown"` tri-state when it is exactly `true`. */
export const isTrue = (v: unknown): boolean => v === true;

/**
 * Status for rules that check a list of subjects: no failing subject → pass,
 * every subject failing → fail, otherwise warning (partially satisfied).
 */
export function aggregateStatus(total: number, failing: number): "pass" | "warning" | "fail" {
  if (failing === 0) return "pass";
  return failing >= total ? "fail" : "warning";
}
