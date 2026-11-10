/**
 * Rule-side contracts for the Architecture Quality Engine.
 *
 * A rule is a PURE, deterministic function pair (`appliesTo`, `evaluate`) over
 * an already-built EvidenceIndex. It must not perform file I/O, make network
 * calls, read the clock/randomness, or mutate the blueprint or index.
 *
 * Status: EXPERIMENTAL TypeScript API (see docs/architecture/ARCHITECTURE_QUALITY.md
 * "Stability"). The serialized assessment contract in
 * ../schemas/architecture-quality.types.ts is the intended-stable surface.
 */

import type { EvidenceReference } from "../../core/contracts/evidence.js";
import type { ArchitectureReference } from "../../core/contracts/architecture-reference.js";
import type { SolutionBlueprint } from "../../schemas/solution-blueprint/solution-blueprint.types.js";
import type {
  QualityDimensionId,
  QualityEntityReference,
  QualityFindingClassification,
  QualityRuleStatus,
  QualitySeverity,
} from "../schemas/architecture-quality.types.js";
import type { EvidenceIndex } from "./evidence-index.js";

export interface QualityContext {
  /** Read-only view of the blueprint being assessed (any previous `quality` section is never consulted). */
  readonly blueprint: Readonly<SolutionBlueprint>;
  readonly index: EvidenceIndex;
}

export type Applicability = { applicable: true } | { applicable: false; reason: string };

/** What a rule hands back for one finding; the runner assigns the deterministic ids. */
export interface FindingDraft {
  /** Stable identifier of the thing the finding is about (e.g. `REQ-003`). Combined with the rule id into the finding id. */
  subjectKey: string;
  title: string;
  description: string;
  /** Defaults to the rule's severity. */
  severity?: QualitySeverity;
  classification: QualityFindingClassification;
  evidenceRefs?: EvidenceReference[];
  architectureRefs?: ArchitectureReference[];
  qualityRefs?: QualityEntityReference[];
  /** Remediation template, instantiated for this subject. */
  remediation: { title: string; action: string; justification: string };
  verification: string;
  /** Defaults to true for `needs-human-review` findings and false otherwise. */
  requiresHumanReview?: boolean;
}

export interface RuleEvaluation {
  /** `not-applicable` is decided by `appliesTo`, never returned from `evaluate`. */
  status: Exclude<QualityRuleStatus, "not-applicable">;
  rationale: string;
  evidenceRefs?: EvidenceReference[];
  architectureRefs?: ArchitectureReference[];
  qualityRefs?: QualityEntityReference[];
  findings: FindingDraft[];
}

export interface ArchitectureQualityRule {
  /** Stable, documented identifier (e.g. `Q-TR-001`). Registration rejects duplicates. */
  id: string;
  version: string;
  name: string;
  description: string;
  dimension: QualityDimensionId;
  severity: QualitySeverity;
  /** Positive, finite scoring weight. */
  weight: number;
  appliesTo(context: QualityContext): Applicability;
  evaluate(context: QualityContext): RuleEvaluation;
}
