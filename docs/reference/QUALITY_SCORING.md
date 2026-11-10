# Quality Scoring — policy `quality-policy.v1`

Source of truth: [`framework/quality/policies/quality-policy.v1.ts`](../../framework/quality/policies/quality-policy.v1.ts). Published policies are immutable — a change to any weight, threshold or status value that alters evaluation semantics ships as a **new policy version**.

> **Policy status.** `quality-policy.v1` had not been published when the review amendments in this release were made, so it was finalized under the same version. Results produced by the first 2.3.0 review build (appointment 61.67, order-platform 71.46, with 100 % coverage) are **provisional and superseded**; do not compare them with current results. See §8 for the comparability rule.

> The score describes the completeness and consistency of a **proposed architecture specification**. It does not measure an implemented system. A high score never implies a solution is secure, compliant or production-ready, and a `pass` gate is not an approval to deploy.

## 1. Rule values

| Rule status | Contribution |
|---|---|
| `pass` | 1.0 |
| `warning` | 0.5 |
| `fail` | 0.0 |
| `not-applicable` | excluded from every denominator |
| `unknown` | excluded from the score, **included** in evidence coverage |

Each rule has a positive weight (listed in [QUALITY_RULES.md](QUALITY_RULES.md)). Overlapping properties are split across rules so one problem is not penalized twice (for example Q-AC-004 deliberately excludes security and operational requirement types, which Q-SG-001 and Q-OP-001 own).

## 2. Dimension score

```
dimensionScore = 100 × Σ(ruleWeight × statusValue) / Σ(assessableRuleWeight)
```

*Assessable* = `pass | warning | fail`. A dimension with no assessable rules has `score = null`:

| Dimension status | Meaning |
|---|---|
| `scored` | every applicable rule was assessable |
| `partially-evaluated` | assessable **and** unknown applicable rules |
| `insufficiently-evaluated` | applicable rules exist but none was assessable → `score = null` |
| `not-applicable` | every rule not-applicable → `score = null`, excluded from the overall score |

## 3. Dimension weights

| Dimension | Weight |
|---|---:|
| Requirements & Traceability | 25% |
| Architecture Completeness | 25% |
| Security & Governance | 20% |
| Operational Readiness | 15% |
| Implementation Readiness | 15% |

These are an initial, project-defined policy, not an industry-certified standard. Rationale: traceability and completeness determine whether the specification can be trusted at all; security/governance weighs next because gaps are costly to retrofit; operational and implementation readiness describe how directly a team can proceed. Weights are **normalized over the applicable dimensions**, so a small solution is not penalized for capabilities it does not need.

## 4. Evidence coverage

```
dimensionCoverage = assessableApplicableWeight / totalApplicableWeight        (applicable = assessable + unknown)
overallCoverage   = Σ(policyWeight × dimensionCoverage) / Σ(policyWeight)     over active (applicable) dimensions
```

If no dimension is applicable, coverage is `null`.

## 5. Overall score

```
overallScore = Σ(policyWeight × dimensionScore) / Σ(policyWeight)             over dimensions with a non-null score
```

Reported **only if `overallCoverage ≥ 0.75`** (the minimum evidence coverage). Otherwise `overallScore = null` — a number is never invented. A solution with nothing applicable is never reported as 100/100.

### Exact values decide; stored values are for display

Every threshold decision — the 75 % coverage minimum, the 60 blocking score and the 85 pass score — is made on the **unrounded** numbers, computed from the exact rule weights and exact (unrounded) dimension scores and coverages. Only the stored values are rounded:

| Stored value | Rounding | Why |
|---|---|---|
| dimension / overall score | nearest 2 decimals | display |
| dimension / overall evidence coverage | **truncated** to 4 decimals | a stored coverage can never look like it meets the minimum when the exact value does not (74.996 % is stored as `0.7499`, not `0.75`) |

Consequences, all covered by tests: an exact score of 59.996 is `blocked` although it is stored as `60`; 84.996 is `needs-review` although stored as `85`. When rounding would make the stored score reach a threshold the exact value misses, the unrounded value is **disclosed in two persisted places that every report shows**: `gateReasons` (`Overall score 59.996 (unrounded; displayed as 60) is below the blocking threshold of 60.`) and `summary.statements` (`The displayed score 60 is rounded from an unrounded value of 59.996, which is below the blocking threshold of 60; the quality gate decides on the unrounded value.`). Nothing extra is printed when the displayed score is not misleading (for example exactly 60 or 85).

Coverage ratios are displayed as a percentage with **two decimals** (`0.7499` → `74.99%`, never `75.0%`), because a stored 4-decimal ratio is shown exactly; the same formatter is used in the assessment text, the Markdown report, the HTML tab and the CLI. The only tolerance is 1e-9, which absorbs floating-point representation error and nothing else. Because the overall score is computed from unrounded dimension scores, it can differ by 0.01 from a hand calculation that starts from the stored (rounded) dimension scores.

## 6. Quality gate

Precedence (first match wins):

1. A **selected capability failed**, or a **critical** rule has a confirmed `fail` → `blocked`
2. Evidence coverage `< 75%` (or `null`), or no defensible score → `insufficient-evidence`
3. Score `< 60` → `blocked`
4. Score `< 85`, **or** any applicable rule is `warning`, `fail` or `unknown` → `needs-review`
5. Otherwise → `pass`

`blocked` may coexist with a `null` score. `gateReasons` lists, in plain language, why the gate has its status. The gate describes the *architecture assessment*, not whether the pipeline ran: a `blocked` gate does **not** make `npm run solution` fail.

Only Q-AC-001 (Selected capability execution) is `critical` in policy v1.

## 7. Worked example

Order Platform (`examples/reference/order-platform.md`), 17 rules, 12 applicable (11 assessed, 1 unknown):

| Dimension | Status | Score | Coverage |
|---|---|---:|---:|
| Requirements & Traceability | partially-evaluated | 70 | 83.33% |
| Architecture Completeness | scored | 100 | 100% |
| Security & Governance | not-applicable | — | — |
| Operational Readiness | scored | 33.33 | 100% |
| Implementation Readiness | scored | 70 | 100% |

Requirements & Traceability: Q-TR-001 warning (weight 3 × 0.5), Q-TR-003 pass (2 × 1) over assessable weight 5 → 70; Q-TR-002 (weight 1) is `unknown` because the generated blueprint carries no acceptance criteria at all, so coverage is 5/6.

Overall score = (0.25×70 + 0.25×100 + 0.15×33.33 + 0.15×70) / 0.80 = **72.5**.
Overall coverage = (0.25×0.8333 + 0.25 + 0.15 + 0.15) / 0.80 = 0.9479 (stored truncated). Warnings, a failure and an unknown rule exist → gate `needs-review`.

## 8. Interpretation and limitations

- **Comparability.** Two assessments are comparable only when **all three** match: the `policyVersion`, the `ruleVersion` of every rule (persisted in `ruleResults[].ruleVersion`), and the set of applicable rules (`not-applicable` results are persisted too). A change in any of them can move a score or gate with no change to the architecture. The assessment's own `limitations` say this. Rule versions in policy v1 as shipped: Q-TR-001, Q-TR-002, Q-TR-003 and Q-SG-001 are `1.0.1`; all other rules are `1.0.0` (locked by `tests/contracts/quality.contract.test.ts`). A rule change that alters outcomes bumps the rule version; a change to a weight, threshold or status value requires a new policy version.
- Rules only evaluate conditions the blueprint's structured data can demonstrate; keyword-classified fields yield `needs-human-review`, never confirmed deficiencies.
- `unknown` is not a pass: it lowers coverage and keeps the gate at `needs-review` or `insufficient-evidence`. A rule that is `unknown` because the *producer* cannot capture a field (Q-TR-002 on v2.2-generated blueprints) lowers coverage but does not lower the score.
- The 85/60/75 thresholds are policy choices, not statistical results.
