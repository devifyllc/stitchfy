/**
 * Which SolutionBlueprint section(s) each capability populates. A plain map
 * (not a switch) so adding a capability never means editing orchestration
 * code. Shared by the solution orchestrator (merging outputs) and the
 * Architecture Quality Engine (checking that an executed capability actually
 * produced its section) so the two can never drift apart.
 *
 * `website` is intentionally absent: its WebsiteBlueprint lives in its own
 * output directory, not on SolutionBlueprint.
 */

import type { SolutionBlueprint } from "../../schemas/solution-blueprint/solution-blueprint.types.js";

/** Single-field capability → SolutionBlueprint section. */
export const SINGLE_FIELD_SECTIONS: Readonly<Partial<Record<string, keyof SolutionBlueprint>>> = {
  "workflow-automation": "automation",
  "ai-agents": "ai",
  integrations: "integrations",
  cloud: "architecture",
  observability: "observability",
  modernization: "modernization",
};

/** security-governance populates two sections (plus `risks`). */
export const SECURITY_GOVERNANCE_SECTIONS: readonly (keyof SolutionBlueprint)[] = ["security", "governance"];

/** Every section a capability is expected to populate when it executes successfully; empty = no blueprint section. */
export function expectedSectionsFor(capabilityId: string): (keyof SolutionBlueprint)[] {
  if (capabilityId === "security-governance") return [...SECURITY_GOVERNANCE_SECTIONS];
  const single = SINGLE_FIELD_SECTIONS[capabilityId];
  return single ? [single] : [];
}

/** Reverse lookup: which capability owns a given blueprint section, if any. */
export function capabilityForSection(section: keyof SolutionBlueprint): string | undefined {
  if ((SECURITY_GOVERNANCE_SECTIONS as readonly string[]).includes(section as string)) return "security-governance";
  return Object.entries(SINGLE_FIELD_SECTIONS).find(([, field]) => field === section)?.[0];
}
