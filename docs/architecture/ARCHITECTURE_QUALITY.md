# Architecture Quality Engine

*Introduced in framework v2.3.0. Deterministic, local, vendor-neutral: no LLM, no network, no API key.*

## Purpose and boundaries

The Solution Pipeline generates a **Solution Blueprint** and structurally validates it with Zod. A blueprint can be structurally valid and still describe an architecture that is incomplete, inconsistent, or only partly traceable to its requirements. The Architecture Quality Engine evaluates that second question.

It answers: *how complete, consistent and traceable is this **proposed architecture specification**, given what the blueprint's own structured data can demonstrate?*

It does **not**:

- measure an implemented or deployed system;
- establish that a solution is secure, compliant with any regulation, or production-ready;
- generate, modify or "fix" requirements or architecture;
- call an LLM, a network service or any credential-bearing API;
- read anything except the blueprint object it is handed.

A `pass` gate is **not** an approval to deploy. A high score is **not** evidence of security or compliance. A lack of findings does **not** prove quality — rules only evaluate what the structured data can show.

## Where it sits

```
Markdown → Discovery → Planning → Capability selection → Capability execution
        → Optional exporters → Structural blueprint validation
        → ▶ Architecture Quality Engine ◀ → attach `quality` → re-validate → persist
        → reports (architecture-quality.json / .md, solution-report.html)
```

The engine is a **cross-cutting stage**, not a `StitchfyCapability`: it is never selected by business requirements, it never re-executes capabilities and it never regenerates architecture. `CapabilityRegistry` and capability selection are untouched.

```
framework/quality/
  schemas/architecture-quality.types.ts   persisted contract (intended stable)
  schemas/architecture-quality.schema.ts  Zod mirror + cross-object invariants
  policies/quality-policy.v1.ts           weights, thresholds, limitations (versioned, immutable)
  engine/evidence-index.ts                one-pass index of entities + references
  engine/rule.types.ts                    ArchitectureQualityRule (experimental TS API)
  engine/rule-registry.ts                 static registry, duplicate rejection
  engine/rule-runner.ts                   runs rules → results, findings, recommendations
  engine/scoring.ts                       dimension / overall / coverage / gate arithmetic
  engine/evaluate-architecture.ts         the single entry point (pure)
  rules/*.rules.ts                        the catalog, one file per area
  reporting/                              Markdown renderer + report writer (no evaluation)
  assess-blueprint-file.ts                file-level API behind `npm run quality:assess`
```

Integration points in existing code (all additive):

| File | Change |
|---|---|
| `framework/schemas/solution-blueprint/solution-blueprint.types.ts` / `.schema.ts` | optional `quality?: ArchitectureQualityAssessment` |
| `framework/orchestrator/solution-orchestrator.ts` | evaluate after structural validation, attach, persist, write reports from the **persisted** blueprint |
| `framework/core/registry/capability-sections.ts` | the capability→section map, extracted so the orchestrator and Q-AC-002 share one definition |
| `framework/reports/solution-report/` | `quality-view.ts` projection + an "Architecture Quality" tab |
| `scripts/quality-assess.ts`, `package.json` | `npm run quality:assess` |

## Evaluation lifecycle

1. The pipeline structurally validates the completed blueprint (existing behaviour).
2. `evaluateArchitectureQuality(blueprint)` builds an **EvidenceIndex** once, then runs every registered rule against it.
3. Each rule returns `not-applicable` (decided by `appliesTo`) or one of `pass | warning | fail | unknown` with a rationale, references and finding drafts.
4. The runner assigns deterministic ids (`QF-<ruleId>-<subject>`, `QR-<ruleId>-<subject>`) using an **injective, case-preserving** subject fragment (every character other than letters, digits and `-` is escaped as `_<HEX>_`), so distinct subjects can never collide. An identical repeated finding is collapsed; two *different* findings for one subject abort the assessment. Findings/recommendations are sorted critical → major → minor → informational, then rule id, then finding id.
5. `scoring.ts` computes dimension scores, evidence coverage, the overall score and the gate (see [QUALITY_SCORING.md](../reference/QUALITY_SCORING.md)). Threshold decisions use the **unrounded** values; the stored score is rounded and the stored coverage truncated, so a displayed number can never claim a threshold the exact value misses.
6. The assembled assessment is **parsed through its own Zod schema** before it is returned; an assessment that violates its contract throws instead of being emitted.
7. The orchestrator attaches the result as `blueprint.quality`, re-validates, persists, then **re-reads the persisted blueprint** to produce `architecture-quality.json`, `architecture-quality.md` and the HTML tab. Reports never evaluate rules or recompute numbers.

The function is pure and synchronous: no I/O, clock, randomness or mutation of its input, and it never reads an existing `blueprint.quality` — so re-evaluation cannot recurse or append duplicate findings. The semantic assessment contains **no timestamps or random ids**; the only time shown in reports is the blueprint's existing `project.generatedAt`.

## Evidence resolution

`EvidenceIndex` (`engine/evidence-index.ts`) is built in one O(N + E) pass and answers O(1) lookups:

- **Entity table** — requirements, processes, systems, actors, constraints, business rules, information gaps, workflows, steps, approvals, integrations, data contracts, AI agents/tools, deployment units.
- **Reference inventory** — every `EvidenceReference`, `ArchitectureReference` and `relatedRequirementIds`/`requirementIds` array found in the generated sections (`automation, ai, integrations, architecture, security, governance, observability, modernization, risks`), with the JSON path where it was found. `planning`, `capabilities[].output` and `artifacts` are deliberately not walked.
- **Resolution** — each reference is `resolved`, `dangling` (its kind is carried by the blueprint but the id is absent) or `unverifiable` (its kind is not serialized — goals, pain points, outcomes, data entities, AI-agent / deployment / modernization needs, and an `EvidenceReference` of type `integration`, which names a discovery *IntegrationNeed*). A dangling reference is recorded and never counts as support; an unverifiable one is never reported as an error.
- **Traceability endpoints** — `traceability[]` endpoints resolve against the carried collections; a missing endpoint is `dangling` when its id prefix names a carried discovery type (`REQ-`, `PROC-`, `ACTOR-`, `SYS-`, `CONSTR-`, `BR-`, `GAP-`) and `unverifiable` otherwise.
- **Requirement links** — a requirement is *traced* when a generated architecture entity references it; a reference found only inside a capability `plan` is a weaker, separate `plan` level. References inside **risk records** (`risks`, `security.risks`, `modernization.architecture.risks`) are integrity-checked but never count as coverage: a risk says a requirement matters, not that the architecture addresses it.
- **Quality references** — `resolveQualityRef(kind, id)` resolves a `QualityEntityReference` against the entities the blueprint carries (capabilities, security / telemetry / resilience requirements, data protection, governance controls, workflow approvals, exporter bundles, modernization candidates, risks, gaps); kinds that carry no ids (`traceability-link`) are `unverifiable`. Tests assert every reference in every canonical finding resolves.

Traceability is **never** inferred by comparing words in a requirement with words in the architecture.

### Limits of the model the engine inherits

Two facts about the v2.2 discovery model shape what rules can honestly claim; they are surfaced, not hidden:

- `RequirementItem.type` is assigned by **keyword classification** of the description. Rules that depend on it (Q-AC-004, Q-SG-001) can therefore only raise `needs-human-review` findings and at most a `warning` — never a confirmed `fail`.
- `RequirementItem.acceptanceCriteria` is **never populated** by the v2.2 extractor. Q-TR-002 therefore reports `unknown` (not a warning) when *no* requirement in the blueprint carries criteria, because an all-empty field cannot distinguish an author's omission from a pipeline limitation; it warns only once some requirement proves criteria can be captured.

## Rule interface (experimental TypeScript API)

```ts
interface ArchitectureQualityRule {
  id: string;            // stable, e.g. "Q-TR-001"; duplicates are rejected
  version: string;       // semver of the rule's logic
  name: string;
  description: string;
  dimension: QualityDimensionId;
  severity: "informational" | "minor" | "major" | "critical";
  weight: number;        // positive, finite
  appliesTo(ctx): { applicable: true } | { applicable: false; reason: string };
  evaluate(ctx): { status: "pass" | "warning" | "fail" | "unknown"; rationale; evidenceRefs?; architectureRefs?; qualityRefs?; findings: FindingDraft[] };
}
```

Contract enforced by the runner (a violating rule aborts the assessment with an error naming the rule):

- `pass` must not carry findings; `warning`/`fail` must carry at least one; `fail` requires at least one `confirmed-deficiency` finding (unconfirmed potential issues can only warn).
- A rule must not perform I/O, call the network, read the clock or mutate the blueprint.
- A throwing rule is an assessment error — it is **never** converted into a pass.

`not-applicable` ("this condition is irrelevant to the solution") and `unknown` ("applicable, but the blueprint lacks trustworthy evidence") are deliberately different: the first is excluded from scoring and coverage, the second lowers evidence coverage. A missing capability never fails a rule unless a requirement justifies that capability.

Each finding carries `classification`: `confirmed-deficiency` (the structured data demonstrates the problem) or `needs-human-review` (a potential issue the data alone cannot confirm). References use the existing `EvidenceReference` / `ArchitectureReference` shapes; entities those frozen unions cannot express (capabilities, security requirements, workflow approvals, resilience requirements, exporter bundles, ...) use the separate `QualityEntityReference` (`qualityRefs`).

### Adding a rule

1. Implement `ArchitectureQualityRule` in the matching `framework/quality/rules/*.rules.ts` (or a new file).
2. Add its weight to `ruleWeights` in the policy, **or** — for a rule outside the built-in catalog — give it its own `weight`. A change to an *existing* rule's weight or semantics requires a **new policy version**, never an edit to `quality-policy.v1.ts`.
3. Export it from the file's array and, for the built-in catalog, make sure `rules/index.ts` includes it.
4. Test it: a positive (`pass`), a negative (`warning`/`fail`) and an ambiguous (`unknown`/`not-applicable`) case in `tests/quality/quality-rules.test.ts`.
5. Document it in [QUALITY_RULES.md](../reference/QUALITY_RULES.md).

There is intentionally **no dynamic loading or third-party plugin execution** in v2.3.0; the registry is static.

## Stability

| Surface | Status |
|---|---|
| Serialized `blueprint.quality` shape (`ArchitectureQualityAssessment` and its Zod schema), `architecture-quality.json` | Intended to stay compatible within assessment version `1.0`; additive evolution only. **CANDIDATE** in `PUBLIC_CONTRACTS.md` (not promoted to STABLE yet). |
| `npm run quality:assess` flags and exit codes | CANDIDATE |
| TypeScript API (`ArchitectureQualityRule`, `RuleRegistry`, `EvidenceIndex`, `evaluateArchitectureQuality`, ...) | **EXPERIMENTAL** — may change between minor releases |
| `architecture-quality.md`, the HTML tab | Non-stable presentation |
| Individual rule *outcomes* | Defined by the rule version + policy version; a change in semantics is a new rule version and, if it alters scores, a new policy version |

Comparing two assessments is only meaningful when the `policyVersion`, **every rule's `ruleVersion`** and the set of applicable rules all match. Rule versions and `not-applicable` results are persisted for exactly this reason, and the assessment's `limitations` state it. All quality contracts (the `quality` section, `architecture-quality.json`, `quality:assess`) remain **CANDIDATE**; promotion to STABLE needs release experience and is not part of v2.3.0.

## Security and trust

The evaluator treats all blueprint text as untrusted data. Requirement text is never interpreted as an instruction. Markdown output neutralizes HTML, links, images and table characters (`md()`); the HTML tab goes through the report's existing `escHtml`. No remote scripts, fonts or assets are loaded, so the report works offline. Findings reference entity ids, not file paths, and no absolute filesystem path is written into any quality artifact. Nothing is transmitted anywhere.

## Performance

Everything runs in memory over the already-loaded blueprint. On the three canonical scenarios an assessment takes **≈0.1–0.4 ms** (average of 20 runs on a developer laptop; measured by `tests/quality/quality-pipeline.test.ts`, which asserts a generous 250 ms ceiling). Complexity is O(N + E + R) as designed: one index pass, then bounded per-rule lookups; no rule rescans the whole document.

## Decisions requiring review

- The `quality` section is **optional** and additive; no schema-version bump (see `COMPATIBILITY.md`, "Allowed without a schema-version bump"). See ADR-005.
- Rule results store `findingIds`, not embedded finding copies; the full finding list lives once at the top level.
- The assessment adds `gateReasons` and per-dimension `status`/`explanation` beyond the minimum contract so the gate and score are explainable from the persisted data alone.
