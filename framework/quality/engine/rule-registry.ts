/**
 * Static rule registry. Registration validates each rule and rejects
 * duplicate identifiers; iteration order is deterministic (dimension order,
 * then rule id) regardless of registration order.
 *
 * There is intentionally no dynamic loading or plugin discovery in v2.3.0:
 * contributors add a rule by exporting it from a rules/*.rules.ts file and
 * listing it in rules/index.ts (docs/architecture/ARCHITECTURE_QUALITY.md
 * "Adding a rule").
 */

import type { ArchitectureQualityRule } from "./rule.types.js";
import { QualityEngineError } from "./quality-errors.js";
import { QUALITY_DIMENSION_IDS, QUALITY_SEVERITIES } from "../schemas/architecture-quality.types.js";

const RULE_ID_PATTERN = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$/;

export function validateRuleDefinition(rule: ArchitectureQualityRule): string[] {
  const errors: string[] = [];
  if (typeof rule.id !== "string" || !RULE_ID_PATTERN.test(rule.id)) errors.push(`rule id "${String(rule.id)}" must match ${RULE_ID_PATTERN}`);
  if (!rule.version) errors.push("rule.version is required");
  if (!rule.name) errors.push("rule.name is required");
  if (!rule.description) errors.push("rule.description is required");
  if (!QUALITY_DIMENSION_IDS.includes(rule.dimension)) errors.push(`rule.dimension "${String(rule.dimension)}" is not a known dimension`);
  if (!QUALITY_SEVERITIES.includes(rule.severity)) errors.push(`rule.severity "${String(rule.severity)}" is not a known severity`);
  if (typeof rule.weight !== "number" || !Number.isFinite(rule.weight) || rule.weight <= 0) errors.push("rule.weight must be a positive finite number");
  if (typeof rule.appliesTo !== "function") errors.push("rule.appliesTo must be a function");
  if (typeof rule.evaluate !== "function") errors.push("rule.evaluate must be a function");
  return errors;
}

export class RuleRegistry {
  private readonly rules = new Map<string, ArchitectureQualityRule>();

  register(rule: ArchitectureQualityRule): this {
    const errors = validateRuleDefinition(rule);
    if (errors.length > 0) throw new QualityEngineError("invalid-rule", `Invalid quality rule "${String((rule as { id?: unknown }).id)}": ${errors.join("; ")}`);
    if (this.rules.has(rule.id)) throw new QualityEngineError("duplicate-rule", `Duplicate quality rule id "${rule.id}": rule ids must be unique.`);
    this.rules.set(rule.id, rule);
    return this;
  }

  registerAll(rules: readonly ArchitectureQualityRule[]): this {
    for (const rule of rules) this.register(rule);
    return this;
  }

  has(id: string): boolean {
    return this.rules.has(id);
  }

  get(id: string): ArchitectureQualityRule | undefined {
    return this.rules.get(id);
  }

  /** Deterministic order: dimension order, then rule id. */
  getAll(): ArchitectureQualityRule[] {
    return [...this.rules.values()].sort((a, b) => {
      const d = QUALITY_DIMENSION_IDS.indexOf(a.dimension) - QUALITY_DIMENSION_IDS.indexOf(b.dimension);
      return d !== 0 ? d : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  get size(): number {
    return this.rules.size;
  }
}
