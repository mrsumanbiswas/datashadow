import { tagNames } from '@shared/gazetteer.ts';
import type { Tagger } from '@shared/tagger.ts';
import {
  amountBand, CATEGORIES, clippedCategoryTotals, maskText, noiseVector, PlaceholderMap, type CategoryVector, type Rng,
} from '@shared/transform.ts';
import type { Txn } from '@shared/types.ts';
import { rupees } from '../lib/format.ts';

/**
 * Protected operations: build what leaves the device, and put exact values back when the
 * server's answer arrives. Nothing here touches the network.
 */

export function latestMonthOf(txns: Txn[]): string {
  let m = '';
  for (const t of txns) if (t.date.slice(0, 7) > m) m = t.date.slice(0, 7);
  return m;
}

// ----------------------------------------------------------------- benchmark

export interface BenchmarkRequest {
  month: string;
  epsilon: number;
  categories: CategoryVector;
}

/** Clip each transaction, total per category, add noise. Only this vector leaves. */
export function buildBenchmark(txns: Txn[], month: string, epsilon: number, rng: Rng): BenchmarkRequest {
  return { month, epsilon, categories: noiseVector(clippedCategoryTotals(txns, month), epsilon, rng) };
}

// ------------------------------------------------------------------- summary

export interface SummaryRequest {
  month: string;
  category_rank: string[];
  lines: { ref: string; text: string; band_index: number }[];
}

export interface SummaryPlan {
  request: SummaryRequest;
  /** Stays on the device: placeholders to originals, and the exact numbers for the text. */
  map: PlaceholderMap;
  locals: { total: number; count: number; topCategoryAmount: number; lineAmounts: Record<string, number> };
}

const LINES = 5;

/**
 * The server gets masked text for the largest payments, the order of categories, and
 * bands in place of amounts. It writes the sentence around placeholders; exact amounts
 * and original names are filled back in here.
 */
export function buildSummary(txns: Txn[], tagger?: Tagger | null): SummaryPlan {
  const month = latestMonthOf(txns);
  const spend = txns.filter((t) => t.amount < 0 && t.date.startsWith(month));
  const map = new PlaceholderMap();

  const sorted = [...spend].sort((a, b) => a.amount - b.amount); // most negative first
  const lines = sorted.slice(0, LINES).map((t, i) => ({
    ref: `T${i + 1}`,
    text: maskText(t.narration, map, [...tagNames(t.narration), ...(tagger?.spans(t.narration) ?? [])]),
    band_index: amountBand(t.amount, 'medium').index,
  }));
  const lineAmounts = Object.fromEntries(sorted.slice(0, LINES).map((t, i) => [`T${i + 1}`, -t.amount]));

  const byCat = new Map<string, number>();
  for (const t of spend) byCat.set(t.category, (byCat.get(t.category) ?? 0) + -t.amount);
  const ranked = [...byCat].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .filter(([c]) => (CATEGORIES as readonly string[]).includes(c));

  return {
    request: { month, category_rank: ranked.map(([c]) => c), lines },
    map,
    locals: {
      total: spend.reduce((n, t) => n + -t.amount, 0),
      count: spend.length,
      topCategoryAmount: ranked[0]?.[1] ?? 0,
      lineAmounts,
    },
  };
}

/** Fills the server's placeholders with exact local values, then restores masked names. */
export function finishSummary(plan: SummaryPlan, serverText: string, largestRef: string): string {
  const { locals } = plan;
  const filled = serverText
    .replaceAll('{{TOTAL}}', rupees(locals.total))
    .replaceAll('{{COUNT}}', String(locals.count))
    .replaceAll('{{TOP_CATEGORY_AMOUNT}}', rupees(locals.topCategoryAmount))
    .replaceAll('{{LARGEST_AMOUNT}}', rupees(locals.lineAmounts[largestRef] ?? 0));
  return plan.map.rehydrate(filled);
}
