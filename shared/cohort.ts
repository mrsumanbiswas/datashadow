import { CATEGORIES, CLIPS, clippedCategoryTotals } from './transform.ts';
import type { Txn } from './types.ts';

/**
 * Cohort statistics: for each category, the distribution of monthly spending across a
 * cohort, as 101 percentile values. The server publishes them; they describe the
 * cohort, never an individual. Because they are small and public, a browser can download
 * them and work out where it stands without sending anything about the user.
 */
export interface CohortTable {
  categories: string[];
  clips: Record<string, number>;
  cohort_size: number;
  percentiles: Record<string, number[]>;
}

/** Where a value sits in the category's distribution, 0 to 100. Same rule as the server. */
export function percentileOf(table: CohortTable, category: string, value: number): number {
  const p = table.percentiles[category];
  if (!p || p.length === 0) return 0;
  let lo = 0;
  let hi = p.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (p[mid]! > value) hi = mid;
    else lo = mid + 1;
  }
  return Math.max(0, Math.min(100, lo - 1));
}

/** Compares a month's spending with the cohort entirely on the device. */
export function compareLocally(table: CohortTable, txns: Txn[], month: string): Record<string, number> {
  const totals = clippedCategoryTotals(txns, month);
  return Object.fromEntries(CATEGORIES.map((c) => [c, percentileOf(table, c, totals[c])]));
}

/** True when the table matches the constants this client was built with. */
export function tableMatchesClient(table: CohortTable): boolean {
  return CATEGORIES.every((c) => table.clips[c] === CLIPS[c] && table.percentiles[c]?.length === 101);
}
