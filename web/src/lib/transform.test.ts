import { describe, expect, it } from 'vitest';
import { BudgetExceeded, BudgetTracker } from '@shared/budget.ts';
import { detect } from '@shared/detect.ts';
import {
  amountBand, CATEGORIES, CLIPS, clippedCategoryTotals, generaliseDob, generalisePin, generateTokenKey,
  laplace, maskText, monthOf, noiseVector, PlaceholderMap, seededRng, stableToken, totalBand } from '@shared/transform.ts';
import type { DemoVault, Txn } from '@shared/types.ts';
import demo from '../../public/demo/suman.json';

const vault = demo as DemoVault;

describe('laplace noise', () => {
  it('has mean about 0 and mean absolute value about the scale', () => {
    const rng = seededRng(7);
    const n = 200_000;
    let sum = 0;
    let abs = 0;
    for (let i = 0; i < n; i++) {
      const x = laplace(100, rng);
      sum += x;
      abs += Math.abs(x);
    }
    expect(Math.abs(sum / n)).toBeLessThan(2);
    expect(abs / n).toBeGreaterThan(98);
    expect(abs / n).toBeLessThan(102);
  });
  it('is reproducible for a seed', () => {
    expect(laplace(10, seededRng(3))).toBe(laplace(10, seededRng(3)));
  });
});

describe('generalisation', () => {
  it('coarsens date of birth', () => {
    expect(generaliseDob('1998-03-14', 'decade')).toBe('1990s');
    expect(generaliseDob('1998-03-14', 'year')).toBe('1998');
  });
  it('keeps the first digits of a PIN code', () => {
    expect(generalisePin('682030', 3)).toBe('682');
    expect(generalisePin('682030', 2)).toBe('68');
  });
  it('reduces a date to its month', () => {
    expect(monthOf('2026-11-02')).toBe('2026-11');
  });
  it('bands amounts in order, ignoring sign', () => {
    expect(amountBand(-2400, 'medium')).toEqual({ index: 4, label: '2k-5k' });
    expect(amountBand(300, 'medium').label).toBe('250-500');
    expect(amountBand(250000, 'medium').label).toBe('1L+');
    const values = [10, 300, 900, 1500, 4000, 9000, 15000, 40000, 90000];
    const idx = values.map((v) => amountBand(v, 'fine').index);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
  });
  it('gives coarser bands at the strict setting', () => {
    const coarse = new Set([100, 600, 1500, 4000, 9000].map((v) => amountBand(v, 'coarse').label));
    const fine = new Set([100, 600, 1500, 4000, 9000].map((v) => amountBand(v, 'fine').label));
    expect(coarse.size).toBeLessThan(fine.size);
  });
  it('never makes a label with a long digit run', () => {
    for (const level of ['coarse', 'medium', 'fine'] as const) {
      for (const v of [0, 99, 1000, 5500, 99999, 100000, 7_654_321]) {
        expect(amountBand(v, level).label).not.toMatch(/\d{5,}/);
      }
    }
  });
});

describe('placeholders and masking', () => {
  it('replaces identifiers and restores them exactly', () => {
    const map = new PlaceholderMap();
    const text = 'AIRTEL 9876543210 BILL PAN ABCPD1234E';
    const masked = maskText(text, map);
    expect(masked).toBe('AIRTEL [PHONE_1] BILL PAN [PAN_1]');
    expect(map.rehydrate(masked)).toBe(text);
  });
  it('reuses one placeholder when the identical value repeats', () => {
    const map = new PlaceholderMap();
    const masked = maskText('call 9876543210 or 9876543210', map);
    expect(masked.match(/\[PHONE_\d+\]/g)).toEqual(['[PHONE_1]', '[PHONE_1]']);
  });
  it('keeps rehydration exact when one number is written two ways', () => {
    const map = new PlaceholderMap();
    const text = 'call 9876543210 or 98765 43210';
    const masked = maskText(text, map);
    // Distinct spellings get distinct placeholders, so each is restored as it was written.
    expect(masked.match(/\[PHONE_\d+\]/g)).toEqual(['[PHONE_1]', '[PHONE_2]']);
    expect(map.rehydrate(masked)).toBe(text);
  });
  it('starts numbering afresh for every request', () => {
    const a = maskText('9876543210', new PlaceholderMap());
    const b = maskText('8123456789', new PlaceholderMap());
    expect(a).toBe(b);
  });
  it('applies spans from a second layer, such as the model, for names', () => {
    const map = new PlaceholderMap();
    const text = 'UPI/ARJUN/arjun@okaxis/123456789';
    const masked = maskText(text, map, [{ start: 4, end: 9, kind: 'PERSON' }]);
    expect(masked).toBe('UPI/[PERSON_1]/[UPI_ID_1]/123456789');
    expect(map.rehydrate(masked)).toBe(text);
  });
  it('leaves names alone when only the rule layer runs', () => {
    expect(maskText('UPI/ARJUN/arjun@okaxis/1', new PlaceholderMap())).toContain('ARJUN');
  });
  it('round-trips every narration in the demo vault', () => {
    for (const t of vault.transactions) {
      const map = new PlaceholderMap();
      expect(map.rehydrate(maskText(t.narration, map))).toBe(t.narration);
    }
  });
  it('leaves nothing for the rule detector to find in masked text', () => {
    for (const t of vault.transactions) {
      expect(detect(maskText(t.narration, new PlaceholderMap())), t.narration).toEqual([]);
    }
  });
  it('produces placeholders with no long digit runs, so a firewall cannot mistake them for IDs', () => {
    const all = vault.transactions.map((t) => maskText(t.narration, new PlaceholderMap()).replace(/\d{9,}/g, ''));
    for (const m of all) expect(m).not.toMatch(/\[[A-Z_]+_\d{3,}\]/);
  });
});

describe('stable tokens', () => {
  it('are deterministic per key and value, and differ across keys and values', async () => {
    const k1 = await generateTokenKey();
    const k2 = await generateTokenKey();
    const a = await stableToken(k1, 'PERSON', 'ARJUN');
    expect(await stableToken(k1, 'PERSON', 'ARJUN')).toBe(a);
    expect(await stableToken(k1, 'PERSON', 'PRIYA')).not.toBe(a);
    expect(await stableToken(k2, 'PERSON', 'ARJUN')).not.toBe(a);
  });
  it('are letters only, so they cannot resemble a number', async () => {
    const k = await generateTokenKey();
    for (const v of ['ARJUN', '9876543210', 'ABCPD1234E']) expect(await stableToken(k, 'X', v)).toMatch(/^tok_[a-z]{10}$/);
  });
});

describe('aggregates and noise', () => {
  const mk = (amount: number, category: string, date = '2026-11-02'): Txn => ({
    id: `${amount}${category}${date}`, person_id: 'p', date, amount, category, channel: 'UPI', narration: '', spans: [],
  });

  it('clips each transaction to its category bound', () => {
    const v = clippedCategoryTotals([mk(-900000, 'Food delivery'), mk(-500, 'Food delivery')], '2026-11');
    expect(v['Food delivery']).toBe(CLIPS['Food delivery'] + 500);
  });
  it('ignores income, other months and unknown categories', () => {
    const v = clippedCategoryTotals([mk(78500, 'Income'), mk(-100, 'Travel', '2026-10-30'), mk(-100, 'Mystery')], '2026-11');
    expect(Object.values(v).every((x) => x === 0)).toBe(true);
  });
  it('always releases every category, zeros included', () => {
    const noised = noiseVector(clippedCategoryTotals([], '2026-11'), 5, seededRng(1));
    expect(Object.keys(noised).sort()).toEqual([...CATEGORIES].sort());
  });
  it('never goes negative', () => {
    const noised = noiseVector(clippedCategoryTotals([], '2026-11'), 0.5, seededRng(2));
    expect(Object.values(noised).every((x) => x >= 0)).toBe(true);
  });
  it('is more accurate as epsilon grows', () => {
    const truth = clippedCategoryTotals(
      [mk(-2000, 'Groceries'), mk(-700, 'Food delivery'), mk(-30000, 'Rent'), mk(-3000, 'Travel')], '2026-11');
    const err = (eps: number) => {
      const rng = seededRng(11);
      let sum = 0;
      for (let i = 0; i < 400; i++) {
        const n = noiseVector(truth, eps, rng);
        for (const c of CATEGORIES) sum += Math.abs(n[c] - truth[c]);
      }
      return sum;
    };
    expect(err(1)).toBeGreaterThan(err(2));
    expect(err(2)).toBeGreaterThan(err(5));
    expect(err(5)).toBeGreaterThan(err(10));
  });
});

describe('privacy budget tracker', () => {
  it('charges once and serves repeats from cache, so noise cannot be averaged away', () => {
    const b = new BudgetTracker<number>(20);
    let draws = 0;
    const draw = () => ++draws;
    expect(b.release('benchmark:2026-11', 5, draw)).toBe(1);
    expect(b.release('benchmark:2026-11', 5, draw)).toBe(1);
    expect(draws).toBe(1);
    expect(b.spent).toBe(5);
  });
  it('refuses a release that would exceed the limit, and charges nothing for it', () => {
    const b = new BudgetTracker<string>(10);
    b.release('a', 5, () => 'x');
    b.release('b', 5, () => 'y');
    expect(() => b.release('c', 5, () => 'z')).toThrow(BudgetExceeded);
    expect(b.spent).toBe(10);
    expect(b.has('c')).toBe(false);
  });
  it('still serves an already released value once the budget is spent', () => {
    const b = new BudgetTracker<string>(5);
    b.release('a', 5, () => 'x');
    expect(b.release('a', 5, () => 'other')).toBe('x');
  });
});

describe('client and server agree on the public constants', () => {
  it('uses the same categories and clip bounds as the server cohort file', async () => {
    const cohort = (await import('../../../server/cohort.json')).default as {
      categories: string[]; clips: Record<string, number>; percentiles: Record<string, number[]>;
    };
    expect([...CATEGORIES]).toEqual(cohort.categories);
    expect(CLIPS).toEqual(cohort.clips);
    for (const c of CATEGORIES) expect(cohort.percentiles[c]).toHaveLength(101);
  });
});

describe('bands for a month\'s total', () => {
  const LEVELS = ['coarse', 'medium', 'fine'] as const;

  it('keeps widening, so a crore-a-month account is not lost in a top band of a lakh', () => {
    expect(totalBand(65_179, 'medium').label).toBe('50k-1L');
    expect(totalBand(1_506_34_145, 'medium').label).toBe('10Cr-25Cr');     // 15 crore
    expect(totalBand(1_506_34_145, 'coarse').label).toBe('10Cr-100Cr');
    expect(totalBand(1_506_34_145, 'fine').label).toBe('10Cr-20Cr');
    expect(totalBand(3_000, 'medium').label).toBe('0-10k');
    expect(totalBand(5_000_000_000, 'medium').label).toBe('100Cr+');
  });
  it('tells a lakh month from a crore month, which a single top band could not', () => {
    for (const level of LEVELS) {
      expect(totalBand(2_00_000, level).label).not.toBe(totalBand(2_00_00_000, level).label);
      expect(totalBand(2_00_00_000, level).index).toBeGreaterThan(totalBand(2_00_000, level).index);
    }
  });
  it('never decreases as the amount grows, and signs are ignored', () => {
    for (const level of LEVELS) {
      let last = -1;
      for (let v = 0; v < 2e10; v = v === 0 ? 1 : Math.ceil(v * 1.37)) {
        const i = totalBand(v, level).index;
        expect(i).toBeGreaterThanOrEqual(last);
        last = i;
      }
      expect(totalBand(-123_456, level)).toEqual(totalBand(123_456, level));
    }
  });
  it('writes labels the server accepts and that carry no long run of digits', () => {
    const accepted = /^(?:0|\d{1,4}(?:k|L|Cr))(?:-\d{1,4}(?:k|L|Cr)|\+)$/;   // the grammar the server enforces
    for (const level of LEVELS) for (let v = 0; v < 2e10; v = v === 0 ? 1 : Math.ceil(v * 1.19)) {
      const label = totalBand(v, level).label;
      expect(label, `${level} ${v}`).toMatch(accepted);
      expect(label).not.toMatch(/\d{5,}/);
    }
  });
  it('is coarser at a stricter level', () => {
    const count = (level: (typeof LEVELS)[number]) => new Set(Array.from({ length: 400 }, (_, i) => totalBand(10 ** (3 + (i / 400) * 7), level).label)).size;
    expect(count('coarse')).toBeLessThan(count('medium'));
    expect(count('medium')).toBeLessThan(count('fine'));
  });
});
