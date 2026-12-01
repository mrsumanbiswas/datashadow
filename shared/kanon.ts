import type { LevelParams } from './policy.ts';

/**
 * k-anonymity check: how many people share a person's generalised combination. A
 * combination matched by only a few people can single someone out even with no name or
 * id in it, so a share is held back until enough people look the same.
 */
export interface ReferenceTable {
  people: number;
  /** [birth year, first four PIN digits, monthly income] per person. No names or ids. */
  tuples: [number, string, number][];
}

/** Widths of an income band, narrowest to widest. Widening lets more people match. */
export const INCOME_WIDTHS = [5000, 10000, 25000, 50000, 100000] as const;

export interface Generalisation {
  dob?: LevelParams['dob'];
  pinDigits?: number;
  incomeWidth?: number;
}

export function incomeBandLabel(income: number, width: number): string {
  const lo = Math.floor(income / width) * width;
  const k = (n: number) => (n >= 1000 ? `${n / 1000}k` : String(n));
  return `${k(lo)}-${k(lo + width)}`;
}

export interface Subject {
  dobYear: number;
  pin: string;
  income: number;
}

/** Everyone in the reference table with the same generalised combination, plus the person. */
export function kOf(table: ReferenceTable, who: Subject, g: Generalisation): number {
  const decade = (y: number) => Math.floor(y / 10);
  let matches = 0;
  for (const [year, pin4, income] of table.tuples) {
    if (g.dob === 'year' && year !== who.dobYear) continue;
    if (g.dob === 'decade' && decade(year) !== decade(who.dobYear)) continue;
    if (g.pinDigits !== undefined && pin4.slice(0, g.pinDigits) !== who.pin.slice(0, g.pinDigits)) continue;
    if (g.incomeWidth !== undefined && Math.floor(income / g.incomeWidth) !== Math.floor(who.income / g.incomeWidth)) continue;
    matches++;
  }
  return matches + 1;
}

/** The next wider income band, or the same one if it is already the widest. */
export function widerIncomeWidth(width: number): number {
  const i = INCOME_WIDTHS.findIndex((w) => w >= width);
  return INCOME_WIDTHS[Math.min(INCOME_WIDTHS.length - 1, i < 0 ? 0 : i + 1)]!;
}
