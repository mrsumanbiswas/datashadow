import { generaliseDob, generalisePin, monthOf, totalBand } from '@shared/transform.ts';
import { bytesToLetters, lettersToBytes } from '@shared/letters.ts';
import { INCOME_WIDTHS, incomeBandLabel, kOf, type Generalisation, type ReferenceTable } from '@shared/kanon.ts';
import { decide, LEVELS, type Disclosure, type LevelParams, type PolicyOutcome } from '@shared/policy.ts';
import type { DemoVault, Person, PrivacyLevel, Txn } from '@shared/types.ts';

/**
 * Building a share. Fields the user shares exactly are encrypted in the browser for the
 * recipient; fields shared generalised go in the clear, but only as bands; everything
 * else is left out. The server relays the result and can read none of the exact values.
 */

export interface ShareRow {
  id: string;
  label: string;
  /** Which choices make sense for this field. */
  choices: Disclosure[];
  /** Registry fields this row controls. */
  fields: string[];
}

export const SHARE_ROWS: ShareRow[] = [
  { id: 'name', label: 'Full name', choices: ['exact', 'withheld'], fields: ['profile.full_name'] },
  { id: 'pan', label: 'PAN', choices: ['exact', 'withheld'], fields: ['profile.pan'] },
  { id: 'aadhaar', label: 'Aadhaar', choices: ['exact', 'withheld'], fields: ['profile.aadhaar'] },
  { id: 'phone', label: 'Mobile number', choices: ['exact', 'withheld'], fields: ['profile.phone'] },
  { id: 'dob', label: 'Date of birth', choices: ['exact', 'generalised', 'withheld'], fields: ['profile.dob'] },
  { id: 'pin', label: 'PIN code', choices: ['exact', 'generalised', 'withheld'], fields: ['profile.pin'] },
  { id: 'income', label: 'Monthly income', choices: ['exact', 'generalised', 'withheld'], fields: ['profile.monthly_income'] },
  { id: 'txns', label: 'Transactions', choices: ['exact', 'generalised', 'withheld'], fields: ['txn.date', 'txn.amount', 'txn.category'] },
];

export type Choices = Record<string, Disclosure>;

/** The user's choices with every detail they have not provided counted as withheld. */
export function effectiveChoices(person: Person, choices: Choices): Choices {
  const out: Choices = { ...choices };
  for (const row of SHARE_ROWS) if (profileValue(person, row.id) === '') out[row.id] = 'withheld';
  return out;
}

/** What the user starts with: identifiers needed for filing exact, the rest generalised. */
export const DEFAULT_CHOICES: Choices = {
  name: 'exact', pan: 'exact', aadhaar: 'withheld', phone: 'withheld',
  dob: 'generalised', pin: 'generalised', income: 'generalised', txns: 'generalised',
};

/** The policy engine's view of the user's choices, keyed by registry field. */
export function consentFor(choices: Choices): Record<string, Disclosure> {
  const out: Record<string, Disclosure> = {};
  for (const row of SHARE_ROWS) for (const f of row.fields) out[f] = choices[row.id] ?? 'withheld';
  return out;
}

export interface ShareSettings {
  choices: Choices;
  incomeWidth: number;
  level: LevelParams;
  /** How many of the latest months to share; 0 for all of them. Three if left out. */
  months?: number;
}

export interface ShareDraft {
  /** Goes in the clear, as bands only. */
  generalised: {
    dob_band?: string;
    pin_prefix?: string;
    income_band?: string;
    totals?: { m: string; spent: string; received: string }[];
  };
  /** Goes encrypted to the recipient. Label to exact value. */
  exact: Record<string, string>;
  /** What the server will be able to read, for the k-anonymity count. */
  combo: Generalisation;
  withheld: string[];
}

/** How many of the latest months a share carries when nothing says otherwise. 0 means every month there is. */
const DEFAULT_MONTHS = 3;

/** The choices offered for how many months to share. */
export const MONTH_CHOICES = [
  { months: 3, label: '3' },
  { months: 6, label: '6' },
  { months: 12, label: '12' },
  { months: 36, label: '36' },
  { months: 0, label: 'All' },
] as const;
export const DEFAULT_SHARED_MONTHS = 12;

function monthlyTotals(txns: Txn[], level: LevelParams['amountBand'], months: number): { m: string; spent: string; received: string }[] {
  const spent = new Map<string, number>();
  const received = new Map<string, number>();
  for (const t of txns) {
    const m = monthOf(t.date);
    if (t.amount < 0) spent.set(m, (spent.get(m) ?? 0) + -t.amount);
    else received.set(m, (received.get(m) ?? 0) + t.amount);
  }
  const all = [...new Set([...spent.keys(), ...received.keys()])].sort();
  return (months > 0 ? all.slice(-months) : all)
    .map((m) => ({ m, spent: totalBand(spent.get(m) ?? 0, level).label, received: totalBand(received.get(m) ?? 0, level).label }));
}

/** The profile value behind a share row, or '' when the user has not provided it. */
export function profileValue(p: Person, id: string): string {
  switch (id) {
    case 'name': return p.full_name;
    case 'pan': return p.pan;
    case 'aadhaar': return p.aadhaar;
    case 'phone': return p.phone;
    case 'dob': return p.dob;
    case 'pin': return p.pin;
    case 'income': return p.monthly_income > 0 ? String(p.monthly_income) : '';
    default: return 'n/a';
  }
}

const rupeesExact = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Each month's real figures, as text for the encrypted part of a share. */
function exactMonthly(txns: Txn[], months: number): string {
  const by = new Map<string, { spent: number; received: number; n: number }>();
  for (const t of txns) {
    const m = monthOf(t.date);
    const e = by.get(m) ?? { spent: 0, received: 0, n: 0 };
    if (t.amount < 0) e.spent += -t.amount; else e.received += t.amount;
    e.n++;
    by.set(m, e);
  }
  const all = [...by.keys()].sort();
  return (months > 0 ? all.slice(-months) : all)
    .map((m) => { const e = by.get(m)!; return `${m}: spent ${rupeesExact(e.spent)}, received ${rupeesExact(e.received)}, ${e.n.toLocaleString('en-IN')} payments`; })
    .join('\n');
}

export function draftShare(vault: DemoVault, s: ShareSettings): ShareDraft {
  const p = vault.person;
  const draft: ShareDraft = { generalised: {}, exact: {}, combo: {}, withheld: [] };
  const exactValue: Record<string, string> = {
    name: p.full_name, pan: p.pan, aadhaar: p.aadhaar, phone: p.phone, dob: p.dob, pin: p.pin, income: String(p.monthly_income),
  };
  for (const row of SHARE_ROWS) {
    // A detail the user has not provided cannot be shared, whatever was chosen.
    const choice = profileValue(p, row.id) === '' ? 'withheld' : (s.choices[row.id] ?? 'withheld');
    if (choice === 'withheld') {
      draft.withheld.push(row.label);
    } else if (choice === 'exact' && row.id !== 'txns') {
      draft.exact[row.label] = exactValue[row.id]!;
    } else if (row.id === 'dob') {
      draft.generalised.dob_band = generaliseDob(p.dob, s.level.dob);
      draft.combo.dob = s.level.dob;
    } else if (row.id === 'pin') {
      draft.generalised.pin_prefix = generalisePin(p.pin, s.level.pinDigits);
      draft.combo.pinDigits = s.level.pinDigits;
    } else if (row.id === 'income') {
      draft.generalised.income_band = incomeBandLabel(p.monthly_income, s.incomeWidth);
      draft.combo.incomeWidth = s.incomeWidth;
    } else if (row.id === 'txns' && choice === 'exact') {
      draft.exact[row.label] = exactMonthly(vault.transactions, s.months ?? DEFAULT_MONTHS);
    } else if (row.id === 'txns') {
      draft.generalised.totals = monthlyTotals(vault.transactions, s.level.amountBand, s.months ?? DEFAULT_MONTHS);
    }
  }
  return draft;
}

/** How many people match what the server will be able to read. */
export function kForDraft(vault: DemoVault, draft: ShareDraft, table: ReferenceTable): number {
  const p = vault.person;
  return kOf(table, { dobYear: Number(p.dob.slice(0, 4)), pin: p.pin, income: p.monthly_income }, draft.combo);
}

// ----------------------------------------------------------------- encryption

export interface SealedShare {
  request: { generalised: ShareDraft['generalised']; ciphertext?: string; iv?: string };
  /** The decryption key as letters. It goes in the link's fragment and nowhere else. */
  keyLetters?: string;
}

export async function sealShare(draft: ShareDraft): Promise<SealedShare> {
  if (Object.keys(draft.exact).length === 0) return { request: { generalised: draft.generalised } };
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(draft.exact));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  return {
    request: { generalised: draft.generalised, ciphertext: bytesToLetters(ct), iv: bytesToLetters(iv) },
    keyLetters: bytesToLetters(raw),
  };
}

/** Decrypts the exact fields on the recipient's device. Throws if the key is wrong. */
export async function openShare(payload: { ciphertext?: string; iv?: string }, keyLetters: string): Promise<Record<string, string>> {
  if (!payload.ciphertext || !payload.iv) return {};
  const key = await crypto.subtle.importKey('raw', lettersToBytes(keyLetters) as BufferSource, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: lettersToBytes(payload.iv) as BufferSource }, key, lettersToBytes(payload.ciphertext) as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(plain)) as Record<string, string>;
}

// ------------------------------------------------------------------ evaluation

const DEFAULT_WIDTH: Record<PrivacyLevel, number> = { strict: 25000, balanced: 10000, open: 5000 };

export type Widening = 'income' | 'pin' | 'dob';

/**
 * The ways the user can make the shared details vaguer, in the order they are offered:
 * a wider income band first, then a shorter PIN prefix, then a birth decade. Only
 * attributes that are currently shared generalised take part.
 */
export function wideningPlan(level: PrivacyLevel, choices: Choices): Widening[] {
  const plan: Widening[] = [];
  const start = INCOME_WIDTHS.indexOf(DEFAULT_WIDTH[level] as (typeof INCOME_WIDTHS)[number]);
  if (choices.income === 'generalised') for (let i = start; i < INCOME_WIDTHS.length - 1; i++) plan.push('income');
  if (choices.pin === 'generalised') for (let d = LEVELS[level].pinDigits; d > 2; d--) plan.push('pin');
  if (choices.dob === 'generalised' && LEVELS[level].dob === 'year') plan.push('dob');
  return plan;
}

export const WIDENING_LABEL: Record<Widening, string> = {
  income: 'Widen income band',
  pin: 'Shorten PIN prefix',
  dob: 'Use birth decade',
};

/** The generalisation after the first `steps` widenings. */
export function applyWidening(level: PrivacyLevel, choices: Choices, steps: number): { incomeWidth: number; level: LevelParams } {
  const plan = wideningPlan(level, choices).slice(0, steps);
  const count = (w: Widening) => plan.filter((x) => x === w).length;
  const start = INCOME_WIDTHS.indexOf(DEFAULT_WIDTH[level] as (typeof INCOME_WIDTHS)[number]);
  const base = LEVELS[level];
  return {
    incomeWidth: INCOME_WIDTHS[Math.min(INCOME_WIDTHS.length - 1, start + count('income'))]!,
    level: {
      ...base,
      pinDigits: (base.pinDigits - count('pin')) as LevelParams['pinDigits'],
      dob: count('dob') > 0 ? 'decade' : base.dob,
    },
  };
}

/** How long a shared link works. The server deletes the encrypted copy when it ends. */
export const LIFETIMES = [
  { seconds: 3600, label: '1 hour' },
  { seconds: 86400, label: '24 hours' },
  { seconds: 604800, label: '7 days' },
] as const;
export const DEFAULT_LIFETIME = 86400;

export interface ShareState {
  choices: Choices;
  widenSteps: number;
  acceptRisk: boolean;
  /** Seconds the link should work for. */
  lifetime: number;
  /** How many of the latest months the share carries; 0 for all. */
  months: number;
}

export function freshShare(): ShareState {
  return { choices: { ...DEFAULT_CHOICES }, widenSteps: 0, acceptRisk: false, lifetime: DEFAULT_LIFETIME, months: DEFAULT_SHARED_MONTHS };
}

export interface ShareEvaluation {
  settings: ShareSettings;
  draft: ShareDraft;
  /** How many people match what the server can read, or null until the reference is loaded. */
  k: number | null;
  outcome: PolicyOutcome;
  /** What the next widening would do, or null when there is nothing left to widen. */
  nextWidening: Widening | null;
}

/** Everything the policy needs to decide about a share, used by the screen and by the send. */
export function evaluateShare(
  vault: DemoVault,
  o: { share: ShareState; level: PrivacyLevel; online: boolean; budget: { spent: number; limit: number }; reference: ReferenceTable | null },
): ShareEvaluation {
  const choices = effectiveChoices(vault.person, o.share.choices);
  const widened = applyWidening(o.level, choices, o.share.widenSteps);
  const settings: ShareSettings = { choices, incomeWidth: widened.incomeWidth, level: widened.level, months: o.share.months };
  const draft = draftShare(vault, settings);
  const k = o.reference ? kForDraft(vault, draft, o.reference) : null;
  const outcome = decide({
    op: 'share', online: o.online, level: o.level, budget: o.budget,
    consent: consentFor(choices), acceptRisk: o.share.acceptRisk,
    ...(k !== null ? { k: { value: k, required: LEVELS[o.level].k } } : {}),
  });
  const plan = wideningPlan(o.level, choices);
  return { settings, draft, k, outcome, nextWidening: plan[o.share.widenSteps] ?? null };
}

export function reportLink(id: string, keyLetters: string | undefined): string {
  return `${location.origin}${location.pathname}#/report/${id}/${keyLetters ?? '-'}`;
}

export const REPORT_HASH = /^#\/report\/([a-p]{32})\/([a-p]{64}|-)$/;
