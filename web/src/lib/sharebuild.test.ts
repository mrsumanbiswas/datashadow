import { describe, expect, it } from 'vitest';
import { detect } from '@shared/detect.ts';
import { incomeBandLabel, type ReferenceTable } from '@shared/kanon.ts';
import { scanPayload, sensitiveValuesOf } from '@shared/leak.ts';
import { decide, LEVELS } from '@shared/policy.ts';
import type { DemoVault } from '@shared/types.ts';
import referenceJson from '../../../server/reference.json';
import demo from '../../public/demo/suman.json';
import { applyWidening, consentFor, DEFAULT_CHOICES, draftShare, evaluateShare, freshShare, kForDraft, openShare, sealShare, SHARE_ROWS, wideningPlan, type ShareSettings } from '../ops/share.ts';

const vault = demo as DemoVault;
const table = referenceJson as ReferenceTable;
const sensitive = sensitiveValuesOf(vault);
const settings = (over: Partial<ShareSettings> = {}): ShareSettings => ({
  choices: { ...DEFAULT_CHOICES }, incomeWidth: 10000, level: LEVELS.balanced, ...over,
});

describe('what a share contains', () => {
  it('puts only bands in the clear and the exact fields in the encrypted part', () => {
    const d = draftShare(vault, settings());
    expect(d.generalised).toMatchObject({ dob_band: '1990s', pin_prefix: '682', income_band: '70k-80k' });
    expect(d.generalised.totals).toHaveLength(3);
    expect(Object.keys(d.exact).sort()).toEqual(['Full name', 'PAN']);
    expect(d.withheld).toEqual(['Aadhaar', 'Mobile number']);
  });
  it('follows the privacy level for how coarse the bands are', () => {
    expect(draftShare(vault, settings({ level: LEVELS.strict })).generalised).toMatchObject({ dob_band: '1990s', pin_prefix: '68' });
    expect(draftShare(vault, settings({ level: LEVELS.open })).generalised).toMatchObject({ dob_band: '1998', pin_prefix: '6820' });
  });
  it('widens the income band when asked', () => {
    expect(draftShare(vault, settings({ incomeWidth: 50000 })).generalised.income_band).toBe('50k-100k');
  });
  it('leaves out anything withheld, and encrypts anything shared exactly', () => {
    const d = draftShare(vault, settings({ choices: { ...DEFAULT_CHOICES, name: 'withheld', pan: 'withheld', dob: 'exact', txns: 'withheld' } }));
    expect(d.exact).toEqual({ 'Date of birth': '1998-03-14' });
    expect(d.generalised.dob_band).toBeUndefined();
    expect(d.generalised.totals).toBeUndefined();
  });
  it('agrees with the policy engine about what happens to each field', () => {
    const consent = consentFor(DEFAULT_CHOICES);
    const o = decide({ op: 'share', online: true, level: 'balanced', budget: { spent: 0, limit: 20 }, consent });
    expect(o.actions['profile.pan']).toBe('encrypt');
    expect(o.actions['profile.aadhaar']).toBe('drop');
    expect(o.actions['profile.dob']).toBe('generalise');
  });
  it('lets the user pick only sensible choices for each row', () => {
    expect(SHARE_ROWS.find((r) => r.id === 'name')!.choices).not.toContain('generalised');
    // Real amounts may be shared, but only ever encrypted: the policy turns an exact choice into encryption.
    expect(SHARE_ROWS.find((r) => r.id === 'txns')!.choices).toEqual(['exact', 'generalised', 'withheld']);
  });
});

describe('k-anonymity of a draft', () => {
  it('is known for the demo person at the balanced setting', () => {
    expect(kForDraft(vault, draftShare(vault, settings()), table)).toBe(5);
  });
  it('is only about what the server can read, so exact encrypted fields do not count', () => {
    const allExact = draftShare(vault, settings({ choices: { ...DEFAULT_CHOICES, dob: 'exact', pin: 'exact', income: 'exact' } }));
    expect(kForDraft(vault, allExact, table)).toBe(table.people + 1);
  });
  it('drops under the minimum at the open level, which is what the gate is for', () => {
    const k = kForDraft(vault, draftShare(vault, settings({ level: LEVELS.open, incomeWidth: 5000 })), table);
    expect(k).toBeLessThan(LEVELS.open.k);
  });
  it('rises as the income band widens', () => {
    const ks = [5000, 10000, 25000, 50000].map((w) => kForDraft(vault, draftShare(vault, settings({ level: LEVELS.open, incomeWidth: w })), table));
    expect([...ks].sort((a, b) => a - b)).toEqual(ks);
  });
  it('labels bands consistently with the draft', () => {
    expect(draftShare(vault, settings({ incomeWidth: 25000 })).generalised.income_band).toBe(incomeBandLabel(78500, 25000));
  });
});

describe('sealing and opening', () => {
  it('encrypts so the request body holds none of the exact values', async () => {
    const sealed = await sealShare(draftShare(vault, settings()));
    const body = JSON.stringify(sealed.request);
    expect(scanPayload(body, sensitive)).toEqual({ hits: [], bytes: 0 });
    expect(body).not.toContain('Suman');
    expect(body).not.toContain(vault.person.pan);
    expect(detect(body)).toEqual([]);
    expect(sealed.keyLetters).toMatch(/^[a-p]{64}$/);
    expect(sealed.request.ciphertext).toMatch(/^[a-p]+$/);
    expect(sealed.request.iv).toMatch(/^[a-p]{24}$/);
  });
  it('never puts the key in the request', async () => {
    const sealed = await sealShare(draftShare(vault, settings()));
    expect(JSON.stringify(sealed.request)).not.toContain(sealed.keyLetters!);
  });
  it('round-trips on the recipient\'s side', async () => {
    const sealed = await sealShare(draftShare(vault, settings()));
    const opened = await openShare(sealed.request, sealed.keyLetters!);
    expect(opened).toEqual({ 'Full name': 'Suman Biswas', PAN: vault.person.pan });
  });
  it('fails with the wrong key, and with tampered ciphertext', async () => {
    const a = await sealShare(draftShare(vault, settings()));
    const b = await sealShare(draftShare(vault, settings()));
    await expect(openShare(a.request, b.keyLetters!)).rejects.toThrow();
    const tampered = { ...a.request, ciphertext: 'a' + a.request.ciphertext!.slice(1).replace(/^./, 'b') };
    await expect(openShare(tampered, a.keyLetters!)).rejects.toThrow();
  });
  it('uses a fresh key and iv every time', async () => {
    const a = await sealShare(draftShare(vault, settings()));
    const b = await sealShare(draftShare(vault, settings()));
    expect(a.keyLetters).not.toBe(b.keyLetters);
    expect(a.request.iv).not.toBe(b.request.iv);
    expect(a.request.ciphertext).not.toBe(b.request.ciphertext);
  });
  it('sends no ciphertext at all when nothing is shared exactly', async () => {
    const sealed = await sealShare(draftShare(vault, settings({ choices: { ...DEFAULT_CHOICES, name: 'withheld', pan: 'withheld' } })));
    expect(sealed.request.ciphertext).toBeUndefined();
    expect(sealed.keyLetters).toBeUndefined();
  });
});

describe('widening the shared details', () => {
  const ctx = (level: 'strict' | 'balanced' | 'open', steps: number, choices = DEFAULT_CHOICES) =>
    evaluateShare(vault, { share: { ...freshShare(), choices, widenSteps: steps }, level, online: true, budget: { spent: 0, limit: 20 }, reference: table });

  it('offers income first, then a shorter PIN prefix, then a birth decade', () => {
    expect(wideningPlan('open', DEFAULT_CHOICES)).toEqual(['income', 'income', 'income', 'income', 'pin', 'pin', 'dob']);
    expect(wideningPlan('balanced', DEFAULT_CHOICES)).toEqual(['income', 'income', 'income', 'pin']);
    expect(wideningPlan('strict', DEFAULT_CHOICES)).toEqual(['income', 'income']);
  });
  it('only widens attributes that are shared generalised', () => {
    expect(wideningPlan('open', { ...DEFAULT_CHOICES, income: 'exact', pin: 'withheld' })).toEqual(['dob']);
    expect(wideningPlan('open', { ...DEFAULT_CHOICES, income: 'exact', pin: 'exact', dob: 'exact' })).toEqual([]);
  });
  it('applies the steps in order', () => {
    expect(applyWidening('open', DEFAULT_CHOICES, 0)).toMatchObject({ incomeWidth: 5000, level: { pinDigits: 4, dob: 'year' } });
    expect(applyWidening('open', DEFAULT_CHOICES, 4).incomeWidth).toBe(100000);
    expect(applyWidening('open', DEFAULT_CHOICES, 6)).toMatchObject({ incomeWidth: 100000, level: { pinDigits: 2, dob: 'year' } });
    expect(applyWidening('open', DEFAULT_CHOICES, 7)).toMatchObject({ level: { pinDigits: 2, dob: 'decade' } });
    expect(applyWidening('open', DEFAULT_CHOICES, 99).level.dob).toBe('decade');
  });
  it('always reaches a passing count at every level, so the user is never stuck', () => {
    for (const level of ['strict', 'balanced', 'open'] as const) {
      const plan = wideningPlan(level, DEFAULT_CHOICES);
      const e = ctx(level, plan.length);
      expect(e.k, level).toBeGreaterThanOrEqual(LEVELS[level].k);
      expect(e.outcome.decision, level).toBe('REMOTE_DERIVED');
    }
  });
  it('raises the count with every step', () => {
    const ks = Array.from({ length: 8 }, (_, i) => ctx('open', i).k!);
    expect([...ks].sort((a, b) => a - b)).toEqual(ks);
  });
  it('holds the share back at the open level until it is widened', () => {
    expect(ctx('open', 0).outcome).toMatchObject({ decision: 'BLOCK', ruleId: 'k-anonymity' });
    expect(ctx('open', 0).nextWidening).toBe('income');
  });
  it('says there is nothing left to widen at the end of the plan', () => {
    expect(ctx('balanced', 99).nextWidening).toBeNull();
  });
  it('does not widen what is shared exactly', () => {
    const exactAll = { ...DEFAULT_CHOICES, dob: 'exact', pin: 'exact', income: 'exact' } as typeof DEFAULT_CHOICES;
    const e = ctx('open', 0, exactAll);
    expect(e.k).toBe(table.people + 1);
    expect(e.outcome.decision).toBe('REMOTE_DERIVED');
  });
});

describe('an imported vault knows nothing about the person until they say so', () => {
  const blank: DemoVault = {
    source: 'imported',
    person: {
      id: 'me', full_name: '', first_name: '', last_name: '', dob: '', phone: '', email: '', aadhaar: '', pan: '', upi: '', card: '',
      city: '', state: '', pin: '', employer: '', monthly_income: 0, bank: '', ifsc: '', account_number: '',
    },
    transactions: vault.transactions.slice(0, 20),
  };
  const evaluate = (v: DemoVault) =>
    evaluateShare(v, { share: freshShare(), level: 'balanced', online: true, budget: { spent: 0, limit: 20 }, reference: table });

  it('withholds every detail that was not provided, whatever the defaults say', () => {
    const ev = evaluate(blank);
    expect(ev.draft.exact).toEqual({});
    expect(Object.keys(ev.draft.generalised)).toEqual(['totals']);
    expect(ev.draft.withheld).toEqual(['Full name', 'PAN', 'Aadhaar', 'Mobile number', 'Date of birth', 'PIN code', 'Monthly income']);
  });
  it('has nothing to match, so the privacy check does not block', () => {
    const ev = evaluate(blank);
    expect(ev.draft.combo).toEqual({});
    expect(ev.outcome.ruleId).not.toBe('k-anonymity');
  });
  it('shares only what the user then types in', () => {
    const typed: DemoVault = { ...blank, person: { ...blank.person, full_name: 'Suman Biswas', pan: 'ABCDE1234F' } };
    const ev = evaluate(typed);
    expect(Object.keys(ev.draft.exact).sort()).toEqual(['Full name', 'PAN']);
    expect(ev.draft.withheld).not.toContain('PAN');
  });
  it('has no sensitive values of its own for the leak check to look for, only what the narrations hold', () => {
    const fields = sensitiveValuesOf(blank).map((s) => s.fieldId);
    expect(fields.filter((f) => f.startsWith('profile.'))).toEqual([]);
  });
});

describe('the monthly totals in a share', () => {
  const tx = (date: string, amount: number) => ({ id: date + amount, person_id: 'me', date, amount, category: 'Shopping', channel: 'UPI', narration: 'X', spans: [] });
  it('give what was spent and what was received for each month, as bands', () => {
    const v = { ...vault, transactions: [tx('2026-10-05', -40_000), tx('2026-10-06', 90_000), tx('2026-11-05', -2_00_00_000), tx('2026-11-06', 5_00_00_000)] };
    const t = draftShare(v, settings()).generalised.totals!;
    expect(t).toEqual([{ m: '2026-10', spent: '25k-50k', received: '50k-1L' }, { m: '2026-11', spent: '2Cr-5Cr', received: '5Cr-10Cr' }]);
    expect(JSON.stringify(t)).not.toMatch(/\d{5,}/);
  });
  it('follows the privacy level for how coarse the bands are', () => {
    const v = { ...vault, transactions: [tx('2026-11-05', -2_50_00_000)] };
    const label = (level: keyof typeof LEVELS) => draftShare(v, settings({ level: LEVELS[level] })).generalised.totals![0]!.spent;
    expect(label('strict')).toBe('1Cr-10Cr');
    expect(label('balanced')).toBe('2Cr-5Cr');
    expect(label('open')).toBe('2Cr-3Cr');
  });
});

describe('how many months a share carries', () => {
  const tx = (date: string, amount: number) => ({ id: date + amount, person_id: 'me', date, amount, category: 'Shopping', channel: 'UPI', narration: 'X', spans: [] });
  const years = { ...vault, transactions: Array.from({ length: 48 }, (_, i) => tx(`${2023 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-10`, -1000 * (i + 1))) };
  const months = (n?: number) => draftShare(years, settings(n === undefined ? {} : { months: n })).generalised.totals!.map((t) => t.m);

  it('shares the latest three when nothing says otherwise', () => {
    expect(months()).toEqual(['2026-10', '2026-11', '2026-12']);
  });
  it('shares as many of the latest months as asked for', () => {
    expect(months(6)).toHaveLength(6);
    expect(months(12)).toHaveLength(12);
    expect(months(12)[11]).toBe('2026-12');
    expect(months(36)).toHaveLength(36);
  });
  it('shares every month when asked for all, oldest first', () => {
    const all = months(0);
    expect(all).toHaveLength(48);
    expect(all[0]).toBe('2023-01');
    expect([...all].sort()).toEqual(all);
  });
  it('shares fewer than asked for when the vault holds fewer', () => {
    expect(draftShare({ ...vault, transactions: years.transactions.slice(-5) }, settings({ months: 12 })).generalised.totals).toHaveLength(5);
  });
  it('starts the app at a year', () => {
    const ev = evaluateShare(years, { share: freshShare(), level: 'balanced', online: true, budget: { spent: 0, limit: 20 }, reference: table });
    expect(ev.draft.generalised.totals).toHaveLength(12);
  });
});

describe('sharing the transactions exactly', () => {
  const tx = (date: string, amount: number) => ({ id: date + amount, person_id: 'me', date, amount, category: 'Shopping', channel: 'UPI', narration: 'X', spans: [] });
  const v = { ...vault, transactions: [tx('2026-10-05', -12_345.5), tx('2026-10-06', 90_000), tx('2026-11-05', -2_00_00_000.25), tx('2026-11-06', 5_00_00_000)] };
  const exact = settings({ choices: { ...DEFAULT_CHOICES, txns: 'exact' }, months: 12 });

  it('puts the real figures in the encrypted part and none in the clear', () => {
    const d = draftShare(v, exact);
    expect(d.generalised.totals).toBeUndefined();
    expect(d.exact.Transactions).toBe(
      '2026-10: spent ₹12,345.50, received ₹90,000.00, 2 payments\n2026-11: spent ₹2,00,00,000.25, received ₹5,00,00,000.00, 2 payments',
    );
    expect(JSON.stringify(d.generalised)).not.toMatch(/\d{5,}/);
  });
  it('maps to encryption in the policy, so it cannot go any other way', () => {
    const outcome = decide({ op: 'share', online: true, level: 'balanced', budget: { spent: 0, limit: 20 }, consent: consentFor(exact.choices), acceptRisk: true });
    expect(outcome.actions['txn.amount']).toBe('encrypt');
    expect(outcome.actions['txn.category']).toBe('encrypt');
  });
  it('is readable by the recipient with the key, and by nobody else', async () => {
    const d = draftShare(v, exact);
    const sealed = await sealShare(d);
    expect(sealed.request.ciphertext).toMatch(/^[a-p]+$/);
    expect(JSON.stringify(sealed.request)).not.toMatch(/2,00,00,000|12,345|90,000/);
    const back = await openShare(sealed.request, sealed.keyLetters!);
    expect(back.Transactions).toBe(d.exact.Transactions);
    await expect(openShare(sealed.request, 'a'.repeat(64))).rejects.toThrow();
  });
  it('follows how many months were asked for', () => {
    const one = draftShare(v, settings({ choices: { ...DEFAULT_CHOICES, txns: 'exact' }, months: 1 }));
    expect(one.exact.Transactions!.split('\n')).toHaveLength(1);
    expect(one.exact.Transactions).toContain('2026-11');
  });
  it('stays banded when the choice is generalised', () => {
    const d = draftShare(v, settings({ months: 12 }));
    expect(d.exact.Transactions).toBeUndefined();
    expect(d.generalised.totals).toHaveLength(2);
  });
});
