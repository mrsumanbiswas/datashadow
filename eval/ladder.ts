/**
 * Ladder of designs, measured by a linkage attack.
 *
 * Question: if a provider's server receives the data an analytics feature needs, how
 * well can someone who holds a directory (name, phone, PAN, employer, salary) work out
 * whose data it is? Each rung changes what the server receives:
 *
 *   R0  naive              every record, including an id field
 *   R1  drop the id        what a careful developer does: remove obvious id fields, keep the rest
 *   R2  mask identifiers   R1 plus phones, PANs and UPI IDs replaced inside narrations
 *   R3  generalise         R2 plus dates to months and amounts to bands
 *   R4* gazetteer          R3 plus names and employers masked from a word list built from the
 *                          same lexicon that generated the data. An optimistic UPPER BOUND.
 *   R4m model              R3 plus names and employers masked by the shipped on-device model
 *                          and the names list. The model never saw the generator's names or
 *                          employers in training, so this is the real measurement.
 *
 * The attacker does not use our leak scanner or detector. It reads the payload with its
 * own extraction and scores candidates by how rare each matching attribute is.
 *
 * Run from the repository root:  node eval/ladder.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tagNames } from '../shared/gazetteer.ts';
import { Tagger, type TaggerFile } from '../shared/tagger.ts';
import { amountBand, maskText, PlaceholderMap, type ExtraSpan } from '../shared/transform.ts';
import type { Person } from '../shared/types.ts';

const N_LIMIT = Number(process.env.PEOPLE ?? 0);

interface Row {
  person_id?: string;
  date: string;
  amount: number | { label: string };
  category: string;
  narration: string;
}
type Payload = Row[];

interface RawTxn {
  person_id: string; date: string; amount: number; category: string; narration: string;
}

const people: Person[] = JSON.parse(readFileSync('data/out/people.json', 'utf8'));
const all: RawTxn[] = readFileSync('data/out/transactions.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const P = N_LIMIT > 0 ? people.slice(0, N_LIMIT) : people;
const N = P.length;
const txnsOf = new Map<string, RawTxn[]>();
for (const t of all) (txnsOf.get(t.person_id) ?? txnsOf.set(t.person_id, []).get(t.person_id)!).push(t);

// ---------------------------------------------------------------- the rungs

const employerSet = [...new Set(P.map((p) => p.employer))];
const firstNames = [...new Set(P.map((p) => p.first_name.toUpperCase()))];

function gazetteerSpans(text: string): ExtraSpan[] {
  const out: ExtraSpan[] = [];
  for (const e of employerSet) {
    const i = text.indexOf(e);
    if (i >= 0) out.push({ start: i, end: i + e.length, kind: 'ORG' });
  }
  for (const n of firstNames) {
    for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) {
      const before = text[i - 1] ?? ' ';
      const after = text[i + n.length] ?? ' ';
      if (!/[A-Z]/.test(before) && !/[A-Z]/.test(after)) out.push({ start: i, end: i + n.length, kind: 'PERSON' });
    }
  }
  return out;
}

const model = new Tagger(JSON.parse(readFileSync('web/public/model/tagger.json', 'utf8')) as TaggerFile);
const spanCache = new Map<string, ExtraSpan[]>();
function modelSpans(text: string): ExtraSpan[] {
  let s = spanCache.get(text);
  if (!s) {
    s = [...tagNames(text), ...model.spans(text)];
    spanCache.set(text, s);
  }
  return s;
}

type Rung = { id: string; name: string; build: (p: Person) => Payload };

const rows = (p: Person) => txnsOf.get(p.id) ?? [];

const RUNGS: Rung[] = [
  { id: 'R0', name: 'naive (all records, id field kept)', build: (p) => rows(p).map((t) => ({ person_id: t.person_id, date: t.date, amount: t.amount, category: t.category, narration: t.narration })) },
  { id: 'R1', name: 'drop the id field', build: (p) => rows(p).map((t) => ({ date: t.date, amount: t.amount, category: t.category, narration: t.narration })) },
  {
    id: 'R2', name: 'R1 + mask identifiers in narrations (rules)',
    build: (p) => rows(p).map((t) => ({ date: t.date, amount: t.amount, category: t.category, narration: maskText(t.narration, new PlaceholderMap()) })),
  },
  {
    id: 'R3', name: 'R2 + dates to months, amounts to bands',
    build: (p) => rows(p).map((t) => ({
      date: t.date.slice(0, 7), amount: { label: amountBand(t.amount, 'medium').label }, category: t.category,
      narration: maskText(t.narration, new PlaceholderMap()),
    })),
  },
  {
    id: 'R4*', name: 'R3 + names/employers masked (gazetteer stand-in, upper bound for the model)',
    build: (p) => rows(p).map((t) => ({
      date: t.date.slice(0, 7), amount: { label: amountBand(t.amount, 'medium').label }, category: t.category,
      narration: maskText(t.narration, new PlaceholderMap(), gazetteerSpans(t.narration)),
    })),
  },
  {
    id: 'R4m', name: 'R3 + names/employers masked by the on-device model and names list (real, unseen names)',
    build: (p) => rows(p).map((t) => ({
      date: t.date.slice(0, 7), amount: { label: amountBand(t.amount, 'medium').label }, category: t.category,
      narration: maskText(t.narration, new PlaceholderMap(), modelSpans(t.narration)),
    })),
  },
];

// ---------------------------------------------------------------- the attacker

const byPhone = new Map(P.map((p, i) => [p.phone, i]));
const byPan = new Map(P.map((p, i) => [p.pan, i]));
const byId = new Map(P.map((p, i) => [p.id, i]));
const byEmployer = new Map<string, number[]>();
P.forEach((p, i) => (byEmployer.get(p.employer) ?? byEmployer.set(p.employer, []).get(p.employer)!).push(i));
const incomeSorted = P.map((p, i) => ({ v: p.monthly_income, i })).sort((a, b) => a.v - b.v);

function parseBand(label: string): [number, number] {
  const num = (s: string) => (s.endsWith('L') ? Number(s.slice(0, -1)) * 100000 : s.endsWith('k') ? Number(s.slice(0, -1)) * 1000 : Number(s));
  if (label.endsWith('+')) return [num(label.slice(0, -1)), Infinity];
  const [lo, hi] = label.split('-');
  return [num(lo!), num(hi!)];
}

function incomeCandidates(payload: Payload): number[] | null {
  const sal = payload.filter((r) => r.category === 'Income');
  if (sal.length === 0) return null;
  const first = sal[0]!.amount;
  const lo = typeof first === 'number' ? first : parseBand(first.label)[0];
  const hi = typeof first === 'number' ? first : parseBand(first.label)[1];
  const exact = typeof first === 'number';
  const out: number[] = [];
  for (const { v, i } of incomeSorted) {
    if (exact ? v === lo : v >= lo && v < hi) out.push(i);
  }
  return out;
}

type Features = { id: boolean; narration: boolean; income: boolean };

function attackFor(truth: number, payload: Payload, f: Features): { p: number; size: number; evidence: string } {
  const score = new Float64Array(N);
  let evidence = 'none';
  const bump = (idx: number[], w: number) => idx.forEach((i) => (score[i]! += w));
  if (f.id) {
    const id = payload.find((r) => r.person_id)?.person_id;
    if (id !== undefined && byId.has(id)) { score[byId.get(id)!]! += 30; evidence = 'id field'; }
  }
  if (f.narration) {
    const text = payload.map((r) => r.narration).join('\n');
    for (const m of text.matchAll(/(?<!\d)[6-9]\d{9}(?!\d)/g)) {
      const i = byPhone.get(m[0]);
      if (i !== undefined) { bump([i], Math.log2(N)); if (evidence === 'none') evidence = 'identifier in text'; }
    }
    for (const m of text.matchAll(/\b[A-Z]{5}\d{4}[A-Z]\b/g)) {
      const i = byPan.get(m[0]);
      if (i !== undefined) { bump([i], Math.log2(N)); if (evidence === 'none') evidence = 'identifier in text'; }
    }
    for (const [emp, idx] of byEmployer) {
      if (text.includes(emp)) { bump(idx, Math.log2(N / idx.length)); if (evidence === 'none') evidence = 'employer in text'; }
    }
  }
  if (f.income) {
    const idx = incomeCandidates(payload);
    if (idx && idx.length > 0 && idx.length < N) {
      bump(idx, Math.log2(N / idx.length));
      evidence = evidence === 'none' ? 'salary amount' : evidence === 'employer in text' ? 'employer + salary' : evidence;
    }
  }
  let max = -Infinity;
  for (let i = 0; i < N; i++) if (score[i]! > max) max = score[i]!;
  let size = 0;
  for (let i = 0; i < N; i++) if (score[i] === max) size++;
  return { p: score[truth] === max ? 1 / size : 0, size, evidence };
}

// ---------------------------------------------------------------- run

const MODES: { id: string; label: string; f: Features }[] = [
  { id: 'all', label: 'everything', f: { id: true, narration: true, income: true } },
  { id: 'text', label: 'narration text only', f: { id: false, narration: true, income: false } },
  { id: 'amounts', label: 'salary amount only', f: { id: false, narration: false, income: true } },
];

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)] ?? 0;
}

// How often the generator puts a person's own identifier in their narrations (stated assumption).
const ownPhone = P.filter((p) => rows(p).some((t) => t.narration.includes(p.phone))).length;
const ownPan = P.filter((p) => rows(p).some((t) => t.narration.includes(p.pan))).length;

const result: Record<string, unknown> = {
  people: N,
  randomGuess: 1 / N,
  assumption: {
    ownPhoneInNarrations: +(ownPhone / N).toFixed(3),
    ownPanInNarrations: +(ownPan / N).toFixed(3),
    note: 'The generator writes a bill-payer\'s own number into utility narrations and own PAN into KYC narrations. Real BBPS and KYC lines do this, so this is realistic, but it drives the rung 0-1 results.',
  },
  rungs: [] as unknown[],
};

console.log(`People: ${N}. Random guess: ${(100 / N).toFixed(3)}%. Own phone appears in narrations for ${(100 * ownPhone / N).toFixed(1)}% of people, own PAN for ${(100 * ownPan / N).toFixed(1)}%.\n`);
console.log('rung  attacker uses            top-1 success   median anonymity set   decisive evidence');

for (const rung of RUNGS) {
  const payloads = P.map((p) => rung.build(p));
  const perMode: Record<string, unknown> = {};
  for (const m of MODES) {
    let sum = 0;
    const sizes: number[] = [];
    const ev = new Map<string, number>();
    payloads.forEach((pl, i) => {
      const r = attackFor(i, pl, m.f);
      sum += r.p;
      sizes.push(r.size);
      ev.set(r.evidence, (ev.get(r.evidence) ?? 0) + 1);
    });
    const success = sum / N;
    const evidence = Object.fromEntries([...ev].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, +(v / N).toFixed(3)]));
    perMode[m.id] = { top1: +success.toFixed(4), medianSet: median(sizes), evidence };
    console.log(`${rung.id.padEnd(5)} ${m.label.padEnd(24)} ${(100 * success).toFixed(2).padStart(8)}%   ${String(median(sizes)).padStart(12)}          ${Object.entries(evidence).slice(0, 3).map(([k, v]) => `${k} ${(100 * (v as number)).toFixed(0)}%`).join(', ')}`);
  }
  (result.rungs as unknown[]).push({ id: rung.id, name: rung.name, ...perMode });
}

mkdirSync('eval/results', { recursive: true });
writeFileSync('eval/results/ladder.json', JSON.stringify(result, null, 2) + '\n');
console.log('\nwrote eval/results/ladder.json');
