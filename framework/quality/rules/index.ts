/**
 * The built-in rule catalog (static registry — no dynamic loading in v2.3.0).
 * To add a rule: implement ArchitectureQualityRule in the matching
 * rules/*.rules.ts file, add its weight to the policy (or give it its own),
 * export it from that file's array, and document it in
 * docs/reference/QUALITY_RULES.md.
 */

import type { ArchitectureQualityRule } from "../engine/rule.types.js";
import { RuleRegistry } from "../engine/rule-registry.js";
import { TRACEABILITY_RULES } from "./traceability.rules.js";
import { COMPLETENESS_RULES } from "./completeness.rules.js";
import { SECURITY_GOVERNANCE_RULES } from "./security-governance.rules.js";
import { OPERATIONS_RULES } from "./operations.rules.js";
import { IMPLEMENTATION_RULES } from "./implementation.rules.js";

export const BUILT_IN_RULES: readonly ArchitectureQualityRule[] = [
  ...TRACEABILITY_RULES,
  ...COMPLETENESS_RULES,
  ...SECURITY_GOVERNANCE_RULES,
  ...OPERATIONS_RULES,
  ...IMPLEMENTATION_RULES,
];

export function createDefaultRuleRegistry(): RuleRegistry {
  return new RuleRegistry().registerAll(BUILT_IN_RULES);
}
