# Quality Scoring — policy `quality-policy.v1`

Source of truth: [`framework/quality/policies/quality-policy.v1.ts`](../../framework/quality/policies/quality-policy.v1.ts). Published policies are immutable — a change to any weight, threshold or status value that alters evaluation semantics ships as a **new policy version**.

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

Rounding: dimension scores to 2 decimals and coverage to 4 decimals *before* they are combined, so the persisted numbers can be re-derived exactly from the persisted rule results and this policy. The 75% test uses the stored (4-decimal) coverage.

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

Order Platform (`examples/reference/order-platform.md`), 17 rules, 12 applicable:

| Dimension | Score | Coverage |
|---|---:|---:|
| Requirements & Traceability | 66.67 | 100% |
| Architecture Completeness | 100 | 100% |
| Security & Governance | — (not applicable) | — |
| Operational Readiness | 33.33 | 100% |
| Implementation Readiness | 70 | 100% |

Overall = (0.25×66.67 + 0.25×100 + 0.15×33.33 + 0.15×70) / (0.25+0.25+0.15+0.15) = **71.46**, coverage 100%. Warnings/failures exist → gate `needs-review`.

## 8. Interpretation and limitations

- Scores are comparable between iterations only when `policyVersion` and the set of applicable rules are comparable.
- Rules only evaluate conditions the blueprint's structured data can demonstrate; keyword-classified fields yield `needs-human-review`, never confirmed deficiencies.
- `unknown` is not a pass: it lowers coverage and keeps the gate at `needs-review` or `insufficient-evidence`.
- The 85/60/75 thresholds are policy choices, not statistical results.
