import { describe, expect, it } from 'vitest';
import { INCOME_WIDTHS, incomeBandLabel, kOf, widerIncomeWidth, type ReferenceTable } from '@shared/kanon.ts';
import { bytesToLetters, lettersToBytes } from '@shared/letters.ts';
import referenceJson from '../../../server/reference.json';

const table = referenceJson as ReferenceTable;
const who = { dobYear: 1998, pin: '682030', income: 78500 };

describe('letters encoding', () => {
  it('round-trips every byte value', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(lettersToBytes(bytesToLetters(all))).toEqual(all);
  });
  it('never produces a digit, so it cannot look like a number to the firewall', () => {
    const rnd = crypto.getRandomValues(new Uint8Array(4096));
    expect(bytesToLetters(rnd)).toMatch(/^[a-p]+$/);
  });
  it('rejects malformed input', () => {
    expect(() => lettersToBytes('abc')).toThrow();
    expect(() => lettersToBytes('zz')).toThrow();
    expect(() => lettersToBytes('a1')).toThrow();
  });
});

describe('income bands', () => {
  it('labels a band by its edges', () => {
    expect(incomeBandLabel(78500, 5000)).toBe('75k-80k');
    expect(incomeBandLabel(78500, 25000)).toBe('75k-100k');
    expect(incomeBandLabel(1200, 5000)).toBe('0-5k');
  });
  it('widens one step at a time and stops at the widest', () => {
    expect(widerIncomeWidth(5000)).toBe(10000);
    expect(widerIncomeWidth(10000)).toBe(25000);
    expect(widerIncomeWidth(INCOME_WIDTHS[INCOME_WIDTHS.length - 1]!)).toBe(100000);
  });
});

describe('k-anonymity against the reference sample', () => {
  it('has the expected shape and no names or ids', () => {
    expect(table.people).toBe(2000);
    expect(table.tuples).toHaveLength(2000);
    for (const t of table.tuples.slice(0, 50)) {
      expect(t).toHaveLength(3);
      expect(typeof t[0]).toBe('number');
      expect(t[1]).toMatch(/^\d{4}$/);
    }
  });
  it('always counts at least the person themselves', () => {
    expect(kOf(table, who, { dob: 'year', pinDigits: 4, incomeWidth: 5000 })).toBeGreaterThanOrEqual(1);
  });
  it('never decreases as the combination is generalised', () => {
    const fine = kOf(table, who, { dob: 'year', pinDigits: 4, incomeWidth: 5000 });
    const mid = kOf(table, who, { dob: 'decade', pinDigits: 3, incomeWidth: 10000 });
    const coarse = kOf(table, who, { dob: 'decade', pinDigits: 2, incomeWidth: 50000 });
    expect(mid).toBeGreaterThanOrEqual(fine);
    expect(coarse).toBeGreaterThanOrEqual(mid);
  });
  it('rises with each wider income band', () => {
    const ks = INCOME_WIDTHS.map((w) => kOf(table, who, { dob: 'decade', pinDigits: 3, incomeWidth: w }));
    expect([...ks].sort((a, b) => a - b)).toEqual(ks);
  });
  it('counts everyone when nothing is generalised into the combination', () => {
    expect(kOf(table, who, {})).toBe(table.people + 1);
  });
  it('is the known value for the demo person at the balanced setting', () => {
    expect(kOf(table, who, { dob: 'decade', pinDigits: 3, incomeWidth: 10000 })).toBe(5);
  });
});
