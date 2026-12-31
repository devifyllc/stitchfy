# Changelog

All notable changes to Stitchfy are documented here. See `docs/releases/` for full, user-facing release notes and `docs/architecture/ROADMAP.md` for the detailed development history.

## 2.3.0

### Added

- **Architecture Quality Engine** (`framework/quality/`): a deterministic, explainable evaluation of the completed Solution Blueprint — 17 rules across five dimensions (Requirements & Traceability, Architecture Completeness, Security & Governance, Operational Readiness, Implementation Readiness), a versioned scoring policy (`quality-policy.v1`), evidence coverage, a nullable 0–100 score, a four-state quality gate, findings and deterministic recommendations. No LLM and no API key.
- Optional `quality` section on `SolutionBlueprint` (additive; blueprint schema version stays `1.0`).
- Runs automatically at the end of `npm run solution`; a non-passing gate never changes that command's exit code.
- `npm run quality:assess` — standalone, read-only assessment of an existing blueprint (`--blueprint`, `--output`, `--strict`; exit `0` / `1` / `2`).
- `reports/architecture-quality.json`, `reports/architecture-quality.md`, and an **Architecture Quality** tab in `solution-report.html`.
- Docs: `docs/architecture/ARCHITECTURE_QUALITY.md`, `docs/reference/QUALITY_RULES.md`, `docs/reference/QUALITY_SCORING.md`, `docs/architecture/decisions/ADR-005-architecture-quality-engine.md`, `docs/releases/2.3.0.md`.

### Fixed (during 2.3.0 development)

- Quality engine: traceability-link endpoints of a carried discovery type are now reported as dangling when missing; risk records no longer count as architecture coverage; finding ids can no longer collide; the 75 % coverage minimum and the 60 / 85 score thresholds are evaluated on unrounded values (stored coverage is truncated); every quality reference is validated against real entities in tests.
- Reports disclose boundary cases: a displayed score of 60 with a `blocked` gate states the unrounded 59.996, and coverage is shown with two decimals (a stored 74.99 % is no longer printed as "75.0%"). Repeated references to one missing target cost a single rule failure.
- Rules whose behaviour changed during development carry new rule versions (Q-TR-001, Q-TR-002, Q-TR-003, Q-SG-001 → 1.0.1); assessments are comparable only when policy version, all rule versions and applicable rules match. `quality-policy.v1` is finalized (it was unpublished); earlier review-build results are provisional.
- Q-TR-002 (rule 1.0.1) reports `unknown` instead of warning when no requirement in the blueprint carries acceptance criteria.

### Changed

- The capability→blueprint-section map moved from a private constant in the solution orchestrator to `framework/core/registry/capability-sections.ts` (shared with the quality engine; behaviour unchanged).
- README now describes Stitchfy as a "solution-engineering framework", fixing a baseline test that asserted this wording.
- `runReferenceScenario()` (test support) accepts an optional output directory.

## 2.2.1

### Fixed

- `build:site:stitch` (Google Stitch MCP pipeline) failed on every page: Google renamed the `generate_screen_from_text` `modelId` enum (`GEMINI_3_1_PRO`/`GEMINI_3_FLASH` → `GEMINI_3_8_FLASH`/`GEMINI_3_5_FLASH_LITE`) and changed `get_screen`'s accepted arguments to `name` only. `StitchClient` now validates the configured model against the live `tools/list` schema at startup and falls back through a known-good order instead of failing every page on a stale `STITCH_MODEL`.
- `StitchClient` silently treated Stitch's application-level tool errors (`result.isError: true`) as successful content, surfacing as a confusing downstream parse failure instead of a clear error.
- `generateScreen()` discarded the exported HTML when Stitch returned it inline in the `generate_screen_from_text` response itself, forcing a redundant `get_screen` poll that could stall indefinitely for a subset of screens even though the page had already generated successfully. Inline HTML is now used directly when present; a stalled `get_screen` poll now retries generation (up to 3 attempts, with backoff) before the page is reported as failed.
- UX Agent: industry detection didn't match common phrasings like "Primary Care / Family Medicine", and page templates for ids without an exact template key (e.g. `our-providers`, `contact-location`) silently collapsed to duplicate homepage content instead of a relevant template.

## 2.2.0

### Added

- Solution Architecture pipeline (`npm run solution`): Business Discovery, Solution Planning, and seven new architecture-generation capabilities (Workflow Automation, Integrations, AI Agents, Security & Governance, Observability, Cloud/Deployment, Legacy Modernization).
- Two deterministic, offline export adapters: `generic-rest-typescript` and `generic-java-replatform`.
- Local, read-only codebase analysis (`npm run analyze:codebase`), optionally integrated with Legacy Modernization.
- Three canonical, end-to-end reference solutions (`examples/reference/`) and `npm run reference:validate`.
- Release/contract tooling: `npm run rc:validate`, `npm run release:validate`, `npm run test`, `npm run test:contracts`.
- First formal set of STABLE contracts: `WebsiteBlueprint` v1, `SolutionBlueprint` v1, `npm run stitchfy`, `npm run solution`, `npm run analyze:codebase` — see `docs/architecture/PUBLIC_CONTRACTS.md`.
- Solution Report (`output/.../reports/solution-report.html`): a self-contained, interactive HTML projection of `solution-blueprint.v1.json`, generated automatically at the end of every `npm run solution` run — Capabilities and Implementation Backlog views, full evidence/traceability drill-down, no separate source of truth. See `docs/architecture/ARCHITECTURE.md` ("Solution Report").

### Changed

- README repositioned from "static website generator" to "solution-engineering framework"; website generation preserved as one capability among eight, with its own Quick Start unchanged.
- `package.json` description updated to reflect the broader framework scope.

### Fixed

- Generated `project.frameworkVersion` no longer disagrees with `package.json`'s version (previously hardcoded independently in the website and solution pipelines) — centralized in `framework/core/version.ts`.
- `framework/schemas/blueprint.schema.ts` updated from Zod v3-era single-argument `z.record()`/`errorMap` syntax to the Zod v4 syntax the project's own declared dependency version requires — validation behavior is unchanged.
- Fatal CLI errors no longer print a raw stack trace as the primary output for expected error conditions (e.g. a missing repository path).

### Deprecated

- `SolutionBlueprint.deployment` — never populated by any generator; use `SolutionBlueprint.architecture` instead. Still accepted by validation.
