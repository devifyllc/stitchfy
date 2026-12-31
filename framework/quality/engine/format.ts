/**
 * Display formatting for stored quality numbers. Stored coverage ratios are
 * truncated to 4 decimals (see scoring.ts), so they are shown as a percentage
 * with exactly 2 decimals — an exact, lossless rendering. Never use
 * `toFixed(1)` on a coverage ratio: 0.7499 would print as "75.0%" next to an
 * insufficient-evidence gate.
 */

/** 0.7499 → "74.99%", 1 → "100.00%". Truncates, never rounds up. */
export function formatPercent(ratio: number): string {
  const hundredths = Math.floor(ratio * 10000 + 1e-9) / 100;
  return `${hundredths.toFixed(2)}%`;
}
