/** Raised for programmer/configuration errors in the quality engine (never for "the architecture is poor"). A thrown error must never be reported as a passing gate. */
export class QualityEngineError extends Error {
  constructor(
    public readonly code: "invalid-rule" | "duplicate-rule" | "invalid-policy" | "rule-failed" | "invalid-rule-output" | "invalid-input",
    message: string
  ) {
    super(message);
    this.name = "QualityEngineError";
  }
}
