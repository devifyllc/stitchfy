# ADR-005 — Architecture Quality Engine (v2.3.0)

- **Status:** Accepted for the `development` branch (v2.3.0). Not merged to `main`, not released.
- **Context date:** 2026-11

## Baseline verified before implementation

- Starting commit: `5db401b` on `development` (`package.json` 2.2.1). `development` equals `origin/development`.
- The `v2.2.1` tag points at `7cac38b`, a merge commit on `main`; `5db401b` is its ancestor and the two trees are identical (`git diff 5db401b v2.2.1` is empty), so v2.2.1 content is the correct baseline. The tag-vs-branch topology difference is a consequence of the repository's `development → stage → main` merge flow, not a content discrepancy.
- Baseline tests: `npm run typecheck` clean; `npm test` 381/382 — one **pre-existing** failure, `README framework positioning › README no longer scopes the whole framework to static websites only` (the README never contained the literal phrase "solution-engineering framework"). It is unrelated to this work and was resolved by the README rewrite in this release.

## Repository assessment

**Reusable (not rebuilt):** `SolutionBlueprint` + `validateSolutionBlueprint` (Zod); `EvidenceReference` / `ArchitectureReference` and their schemas; `CapabilityExecutionResult`, `SolutionPlan.selectedCapabilities/unresolvedGaps`; `InformationGap.blocking`; `RiskAssessment` (referenced, never overwritten); exporter `*Readiness` models; `STITCHFY_VERSION`; the report stack (`entity-index`, `projection`, `render`, `html-escape`); deterministic id generators (`makeIdGenerator`); the `tests/reference/` runner and normalization approach.

**Missing (added):** a place to evaluate architecture *quality* (as opposed to structure); a reference inventory/resolver across sections; a rule contract and registry; a scoring/coverage/gate policy; the `quality` blueprint section; Markdown/JSON quality reports and the HTML tab; a standalone assessment CLI.

**Stable-contract constraints honoured:** `SolutionBlueprint` v1 shape (additive optional field only), `EvidenceReference` / `ArchitectureReference` unions (not extended), CLI flags of `stitchfy` / `solution` / `analyze:codebase`, capability selection and execution, modernization-export opt-in, `solution` success criterion.

**Key technical risks and their handling:**

| Risk | Handling |
|---|---|
| `RequirementItem.type` is keyword-classified; `acceptanceCriteria` is never populated | Type-dependent rules emit `needs-human-review` and at most `warning`; Q-TR-002 documents the extractor limitation. |
| The blueprint does not serialize goals/outcomes/data entities/needs | Such references are `unverifiable`, never `dangling`; documented limitation. |
| Concurrent test files regenerate `output/reference/*` | New tests run scenarios into private temp directories (additive optional parameter on `runReferenceScenario`). |
| A quality bug breaking the stable `solution` command | Failure to compute or validate the section is a warning; the blueprint is persisted *without* a quality section — never with an invented pass. |
| Score gaming / false assurance | Nullable score, 75% coverage floor, unknown ≠ not-applicable, fixed limitation text, `pass` ≠ approval. |

## Decisions

1. **Cross-cutting stage, not a capability.** `framework/quality/` consumes the finished, validated blueprint; it is not registered in `CapabilityRegistry`.
2. **Additive optional `quality` field; no schema bump.** Permitted without a bump by `COMPATIBILITY.md`; `schemaVersion` stays `"1.0"`; framework version and schema versions remain independent.
3. **Pure, deterministic, timestamp-free assessment**, self-validated against its Zod schema before it is emitted; reports are projections of the *persisted* blueprint.
4. **Static rule registry**, no plugin loading; weights live in a versioned, immutable policy.
5. **Quality findings never change `solution` exit semantics.** Gate enforcement is explicit: `npm run quality:assess -- --strict` (exit 2 when the gate is not `pass`).
6. **New `QualityEntityReference`** for entities outside the frozen reference unions instead of widening them.
7. **Shared capability→section map** extracted to `framework/core/registry/capability-sections.ts` and used by both the orchestrator and Q-AC-002 (previously a private constant), avoiding a second copy.

## Consequences

- Every freshly generated blueprint gains a `quality` section and two report files; consumers that ignore unknown optional fields are unaffected.
- Reference outputs under `output/reference/` change (they now include the section) and must be regenerated deliberately.
- Rule outcomes on the canonical examples are snapshot-tested; changing a rule, weight or generator output requires a conscious snapshot update (and, for scoring semantics, a new policy version).

## Amendments (post-review, still v2.3.0 on `development`)

A repository inspection of commit `6d9c06b` produced five findings, all fixed before any release:

1. **Traceability endpoints escaped Q-TR-003.** Endpoints missing from the blueprint were always `unverifiable`. A missing endpoint is now `dangling` when its id prefix names a carried discovery type, `unverifiable` otherwise.
2. **Risk records counted as architecture coverage.** The reference walk fed `risks` into the requirement links used by Q-TR-001. Risk records are now integrity-checked but excluded from coverage.
3. **Finding ids could collide.** Normalizing subject keys let `REQ-1` and `REQ 1` share an id, and the later finding was silently dropped. The id fragment is now injective and case-preserving, and different findings for one subject abort the assessment.
4. **Coverage was rounded before the 75 % gate check.** Threshold decisions now use unrounded values (the same defect existed for the 60 / 85 score thresholds and is fixed too); stored coverage is truncated so it cannot overstate.
5. **Quality references were not validated.** The pipeline test assertion `capIds.has(r.id) || r.id.length > 0` could never fail. The index now resolves `QualityEntityReference`s and the test asserts every evidence, architecture and quality reference of every canonical finding resolves.

Versioning decision: the policy, rule set and finding-id format were still unpublished, so the amendments were **finalized under `quality-policy.v1` / assessment version `1.0`** rather than minting a new policy version. Results from the first 2.3.0 review build (61.67 / 71.46 / 86.81) are **provisional and superseded**. To keep comparisons honest, the rules whose behaviour changed after that build carry new rule versions (Q-TR-001, Q-TR-002, Q-TR-003, Q-SG-001 → `1.0.1`), the version table is locked by a contract test, and the assessment's `limitations` state that comparability requires matching policy version, rule versions and applicable rules. From the first published release on, any change to weights, thresholds or status values requires `quality-policy.v2`.

Display safety: a displayed score or coverage must never contradict the gate. Boundary cases disclose the unrounded value in `gateReasons` and `summary.statements`, and coverage is shown with two decimals via one shared formatter (the earlier `toFixed(1)` would have printed a stored 0.7499 as "75.0%").

Penalty safety: scoring depends only on each rule's single status. Repeated references to one missing target never multiply a penalty; findings stay per channel+target for fixability.

Decided on review: **Q-TR-002** returns `unknown` when no requirement in the blueprint carries acceptance criteria (rule version 1.0.1; policy version unchanged). This lowers evidence coverage and changes two canonical scores (see `docs/releases/2.3.0.md`).
