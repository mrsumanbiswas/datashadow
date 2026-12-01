import { describe, expect, it } from 'vitest';
import { compareLocally, percentileOf, tableMatchesClient, type CohortTable } from '@shared/cohort.ts';
import { CATEGORIES } from '@shared/transform.ts';
import type { DemoVault } from '@shared/types.ts';
import cohortJson from '../../../server/cohort.json';
import demo from '../../public/demo/suman.json';

const table = cohortJson as CohortTable;
const vault = demo as DemoVault;

describe('percentile rank against the cohort', () => {
  it('is monotone and bounded for every category', () => {
    for (const c of CATEGORIES) {
      let prev = -1;
      for (const v of [0, 1, 100, 1000, 5000, 20000, 100000, 1e7]) {
        const p = percentileOf(table, c, v);
        expect(p).toBeGreaterThanOrEqual(prev);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(100);
        prev = p;
      }
    }
  });
  it('puts the cohort median near the 50th percentile', () => {
    for (const c of ['Groceries', 'Food delivery', 'Shopping']) {
      const median = table.percentiles[c]![50]!;
      expect(Math.abs(percentileOf(table, c, median) - 50)).toBeLessThanOrEqual(2);
    }
  });
  it('treats an unknown category as the bottom', () => {
    expect(percentileOf(table, 'Crypto', 5000)).toBe(0);
  });
});

describe('comparing locally', () => {
  it('covers every category for the demo vault, with values in range', () => {
    const r = compareLocally(table, vault.transactions, '2026-11');
    expect(Object.keys(r).sort()).toEqual([...CATEGORIES].sort());
    for (const v of Object.values(r)) expect(v).toBeGreaterThanOrEqual(0);
    for (const v of Object.values(r)) expect(v).toBeLessThanOrEqual(100);
  });
  it('recognises a table that matches this client, and rejects one that does not', () => {
    expect(tableMatchesClient(table)).toBe(true);
    expect(tableMatchesClient({ ...table, clips: { ...table.clips, Rent: 1 } })).toBe(false);
    expect(tableMatchesClient({ ...table, percentiles: { ...table.percentiles, Rent: [1, 2] } })).toBe(false);
  });
});
