# Architecture Quality Rules — catalog v1 (`quality-policy.v1`)

17 rules in 5 dimensions. Each rule is a pure function of the blueprint (see [ARCHITECTURE_QUALITY.md](../architecture/ARCHITECTURE_QUALITY.md)). **Weights** come from the policy ([QUALITY_SCORING.md](QUALITY_SCORING.md)); **severity** is the rule's declared severity (a finding may use a different one, noted below).

Conventions used below:

- *Traced* = referenced by a generated architecture entity via an `EvidenceReference` or `related…RequirementIds` (a mention only inside a capability `plan` is *plan-only*). Words are never matched.
- *Must-have requirement* = `priority: "must"` with `metadata.inferred = false`.
- **N/A** = `not-applicable`; **unknown** = applicable but not evaluable from the blueprint.
- Statuses for multi-subject rules: no failing subject → `pass`; every subject failing → `fail`; otherwise `warning`.
- Finding ids are `QF-<ruleId>-<subject>` (recommendations `QR-…`). The subject fragment is case-preserving and **injective**: letters, digits and `-` pass through and every other character is escaped as `_<HEX>_`, so two different subjects can never share an id. A rule that emits two *different* findings for the same subject aborts the assessment instead of silently losing one; an identical repeat is collapsed.
- Every rule: `pass` carries no findings; `fail` needs ≥ 1 *confirmed-deficiency* finding; `needs-human-review` findings can only produce `warning`.

All findings carry: title, description, severity, classification, evidence / architecture / quality references, recommended action, verification criterion and a `requiresHumanReview` flag (default `true` for `needs-human-review`).

## Requirements & Traceability (25%)

### Q-TR-001 — Required requirement traceability · major · weight 3 · rule version 1.0.1
- **Applies when:** ≥ 1 must-have requirement exists.
- **Input:** `requirements[]`, indexed references in the generated sections.
- **pass:** every must-have requirement is traced. **fail:** none has any link (not even plan-only). **warning:** otherwise. **unknown:** must-have requirements exist but the blueprint has no generated architecture section.
- **Findings:** one per requirement — *unlinked* (major, confirmed) or *plan-only* (minor, confirmed). Evidence: the requirement.
- **Remediation:** link the requirement to the workflow / integration / control / telemetry specification that realizes it, or add the missing specification. **Verify:** a generated entity references it.
- **Not coverage:** a requirement cited only by a **risk record** (top-level `risks`, `security.risks`, `modernization.architecture.risks`) is *not* traced — a risk says the requirement matters, not that the architecture addresses it. Such references are still integrity-checked by Q-TR-003.
- **Limitation:** a reference proves the requirement shaped an entity, not that the entity is adequate.

### Q-TR-002 — Acceptance criteria coverage · minor · weight 1 · rule version 1.0.1
- **Applies when:** ≥ 1 must-have requirement. **Input:** `requirements[].acceptanceCriteria` of *every* requirement.
- **unknown:** **no requirement in the blueprint carries any criteria.** The v2.2 extractor never populates `acceptanceCriteria`, so an all-empty field cannot distinguish "the author omitted criteria" from "this pipeline cannot capture them". The rule reports insufficient evidence — no finding, no score penalty, lower evidence coverage — rather than a finding nobody can act on.
- **pass:** all must-have requirements have ≥ 1 criterion. **warning:** at least one requirement in the blueprint shows criteria *can* be captured, yet a must-have requirement lacks them (one finding per requirement, confirmed). Never `fail` (non-critical deficiency).
- **Why this decision:** v1.0.0 warned for every must-have requirement of every generated blueprint, penalizing the score for a producer limitation. The change alters scores and evidence coverage on the canonical scenarios (see QUALITY_SCORING.md), which is why the rule version was bumped; the policy version is unchanged because no weight, threshold or status value changed.

### Q-TR-003 — Reference integrity · major · weight 2 · rule version 1.0.1
- **Applies when:** the blueprint contains ≥ 1 structured reference.
- **Input:** the reference inventory of the EvidenceIndex (`EvidenceReference`, `ArchitectureReference`, `relatedRequirementIds`/`requirementIds`).
- **pass:** ≥ 1 reference resolved, none dangling. **fail:** any dangling reference (one finding per unresolved target, listing up to 3 locations). **unknown:** references exist but all are unverifiable.
- **Traceability-link endpoints** (`traceability[].fromId/toId`) are checked too. An endpoint found in a carried collection is resolved; one that is missing is **dangling** when its id prefix names a carried discovery type (`REQ-`, `PROC-`, `ACTOR-`, `SYS-`, `CONSTR-`, `BR-`, `GAP-` — the deterministic discovery id prefixes) and **unverifiable** otherwise (`PP-`, `GOAL-`, `OUTCOME-`, `DATA-`, malformed ids, ...). A missing `REQ-404` is therefore reported, never lost.
- **Findings** are keyed by channel + type + id (`evidence-…`, `architecture-…`, `related-requirement-ids-…`, `traceability-…`), so the same missing target reached through two channels yields two findings and each path can be fixed.
- **No duplicate penalty.** The rule produces exactly one status. 1 or 500 references to one missing target, through one channel or four, cost the same single `fail`; score and gate depend only on the rule result, never on the number of findings or occurrences. The rationale reports occurrences and distinct targets separately ("50 dangling occurrence(s) of 1 distinct target(s)").
- **Limitation:** references to goals, outcomes, pain points, data entities, AI-agent / deployment / modernization needs and discovery `integration` needs cannot be checked (the blueprint does not serialize those collections) and are counted as *unverifiable*, not as errors.

## Architecture Completeness (25%)

### Q-AC-001 — Selected capability execution · **critical** · weight 3
- **Applies when:** ≥ 1 capability was selected by `planning.selectedCapabilities` (or, for a blueprint without `planning`, ≥ 1 capability executed).
- **pass:** every selected capability has status `executed` and `success`. **fail:** any selected capability `failed`, `skipped`, success=false, or with no execution result.
- **Gate effect:** a `fail` here **blocks** the gate (precedence 1).
- **Remediation:** inspect the capability result, fix its input/cause and re-run the pipeline.

### Q-AC-002 — Capability output consistency · major · weight 2
- **Applies when:** execution results exist and at least one capability maps to a blueprint section (or an execution record contradicts itself). Mapping: `framework/core/registry/capability-sections.ts`.
- **fail:** an executed capability's section is missing; a section exists although its capability was skipped/failed/has no record; `executed` with success=false or `failed` with success=true. **pass:** all consistent.
- **N/A:** nothing to cross-check (for example only the `website` capability ran).

### Q-AC-003 — Blocking information gaps · major · weight 2
- **Applies when:** `informationGaps` is present or `planning.unresolvedGaps` is non-empty.
- **fail:** any gap with `blocking: true`, or any id in `planning.unresolvedGaps`. **pass:** gaps recorded, none blocking. **unknown:** gaps not serialized and nothing listed by the plan.
- **Limitation:** v1 blueprints have no gap-resolution status, so every blocking gap present is treated as unresolved.

### Q-AC-004 — Explicit requirement coverage · minor · weight 1
- **Applies when:** an explicit (`sourceType: input`, priority ≠ `wont`) requirement is typed `integration`, `automation` or `ai`.
- **pass:** the matching section (`integrations` / `automation` / `ai`) exists. **warning:** missing — `needs-human-review`, because requirement `type` is keyword-classified. Never `fail`.
- Security and operational types are deliberately left to Q-SG-001 and Q-OP-001 to avoid double counting.

## Security & Governance (20%)

*A passing result means the specification documents a control. It never means the control exists, works, or satisfies a regulation or standard.*

### Q-SG-001 — Security requirement coverage · major · weight 2 · rule version 1.0.1
- **Applies when:** an explicit requirement is typed `security`.
- **pass:** each is referenced by an entity in `security` or `governance` (a risk record inside `security.risks` does not count). **warning:** otherwise (`needs-human-review`, keyword-typed). Never `fail`.

### Q-SG-002 — Sensitive-data protection · major · weight 3
- **Applies when:** the blueprint explicitly marks data as sensitive: an integration data contract with sensitivity `confidential`/`restricted`, an integration with `security.containsSensitiveData = true`, or an AI agent memory with `containsSensitiveData = true`. Data classified `unknown` is **not** treated as sensitive.
- **Coverage tests:** contract → a `security.dataProtection` entry lists the contract id; integration flag → an `integrationSecurity` entry with related security requirements, or a data-protection entry for one of its contracts; AI memory → data-protection entry sharing a data-entity id, or a governance `memory` control for the agent.
- **pass:** all covered with stated controls. **warning:** covered but classification/encryption unknown (`needs-human-review`, minor) or some subjects uncovered. **fail:** every subject uncovered.

### Q-SG-003 — AI tool authorization · major · weight 3
- **Applies when:** ≥ 1 AI agent defines ≥ 1 tool.
- **Boundary =** an agent permission whose `appliesTo` references the tool (or its integration / workflow), a guardrail with the tool in `appliesToToolIds`, or a human-oversight entry for the tool.
- **fail:** a tool with side effect `write`/`notify` has no boundary (major). **warning:** read-only/none tools without a boundary (minor); unclassified (`unknown`) side effect → `needs-human-review`.

### Q-SG-004 — Human approval coverage · major · weight 2
- **Applies when:** `automation.plan.humanTouchpoints[].approval.approvalRequired = true`, an AI tool with `approvalRequired = true`, or an AI human-oversight entry requiring approval.
- **Checks:** touchpoint ↔ workflow approval (matched on the approval identity; findings use the stable touchpoint id, never the volatile approval id) ↔ governance `humanOversight` control; tool ↔ agent human-oversight entry; agent oversight ↔ governance `human-approval` control.
- **fail:** every required approval unrepresented. **warning:** some unrepresented, or only a governance detail (minor) missing.

## Operational Readiness (15%)

*Rules never invent latency thresholds, SLAs, availability percentages or cloud costs, and never demand numbers the input did not state.*

### Q-OP-001 — Observability coverage · major · weight 2
- **Applies when:** `observability.plan.explicitOperationalRequirementIds` is non-empty — i.e. the observability capability itself classified a requirement as an explicit operational need. (The requirement `type` is *not* used: it is keyword-classified and would mislabel non-monitoring requirements.)
- **pass:** each such requirement is referenced by an entity in the observability section. **fail/warning:** unreferenced, or the plan names a requirement that does not exist.

### Q-OP-002 — Deployment coverage · major · weight 2
- **Applies when:** the `cloud` capability was selected or `architecture` exists.
- **pass:** ≥ 1 deployment unit and status `complete`. **fail:** zero deployment units. **warning:** units defined but status `draft`/`needs-review` (`needs-human-review`; the capability's own status reasons are quoted). **unknown:** selected but no section (the execution problem belongs to Q-AC-001/002).

### Q-OP-003 — Reliability coverage · minor · weight 2
- **Applies when:** an integration declares `retryRequired`/`timeoutRequired`/`idempotencyRequired` = `true` (`"unknown"` is not a declaration), or cloud `resilienceRequirements` exist.
- **Checks:** a declaring integration documents ≥ 1 failure scenario (confirmed); a resilience requirement has `strategy: "explicit"` (an `unspecified` strategy is a `needs-human-review` warning — the capability deliberately did not assume one).

## Implementation Readiness (15%)

*Assesses whether the specification is sufficient to start implementation planning, not whether anything is implemented.*

### Q-IM-001 — Integration contract readiness · major · weight 3
- **Applies when:** ≥ 1 integration.
- **fail:** every integration lacks operations or data contracts (nothing to implement). **warning:** some do, or contracts exist but status is `draft`/`needs-review` (minor, `needs-human-review`, with the open-gap count and status reasons). **pass:** all complete.

### Q-IM-002 — Modernization planning · major · weight 2
- **Applies when:** the `modernization` section exists or the capability was selected.
- **Subjects:** systems with a `candidate` profile or a non-`retain` migration candidate (one subject per system). A system fails when its profile has no migration candidate, the candidate is `blocked`, no strategy option is `explicit`/`candidate`, or it is absent from the roadmap (roadmap omission is minor).
- **warning:** selected but no migration candidate identified (`needs-human-review`). **unknown:** selected but no section.

### Q-IM-003 — Exporter readiness · major · weight 2
- **Applies when:** an exporter bundle exists (`integrations.exports`, `modernization.exports`) — exporters are opt-in, so otherwise **N/A**.
- **fail:** any bundle `blocked`. **warning:** any `needs-review`. **pass:** all `ready`. `unsupported` bundles are not deficiencies; if *all* are unsupported the rule is **unknown**.
- Exporter output is a proposal; `ready` does not mean the generated files were applied, compiled or tested.

---

## Rule versions

`Q-TR-001`, `Q-TR-002`, `Q-TR-003` and `Q-SG-001`: **1.0.1**. All other rules: **1.0.0**. Compare assessments only when policy version, every rule version and the applicable rule set match (see QUALITY_SCORING.md §8).

## Known limitation — Q-SG-002

The "protection exists but states no controls" check (classification and encryption unknown) is applied to data-contract subjects only. Integration `containsSensitiveData` flags and AI-agent memory are checked for the *presence* of a protection specification but not for the completeness of its stated controls. This is deliberate for 2.3.0 and documented rather than approximated.

## Deferred / not implemented

- Rules that would require evidence the model does not carry (requirement ↔ data-entity linkage, goal/outcome coverage, per-requirement NFR targets) are deferred rather than approximated with text matching.
- No rule inspects codebase-analysis evidence; read-only repository facts stay a separate evidence domain.
