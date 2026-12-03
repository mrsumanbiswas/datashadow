import { detect, type Detection, type DetectionKind } from './detect.ts';
import type { LevelParams } from './policy.ts';
import type { Txn } from './types.ts';

/**
 * Transformation layer: the ways a value is changed before it may leave the device.
 * Direct identifiers become placeholders or tokens, quasi-identifiers are generalised,
 * aggregates get calibrated noise, and free text has its sensitive spans replaced.
 * Everything here is pure and runs in the browser, in tests, and in the evaluation.
 */

// ---------------------------------------------------------------- randomness

/** A source of uniform numbers in [0, 1). Tests and the evaluation pass a seeded one. */
export type Rng = () => number;

export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cryptographically strong uniform numbers, for real releases. */
export const cryptoRng: Rng = () => {
  const b = crypto.getRandomValues(new Uint32Array(2));
  // 53 random bits
  return ((b[0]! >>> 5) * 67108864 + (b[1]! >>> 6)) / 9007199254740992;
};

/** One draw from Laplace(0, scale). */
export function laplace(scale: number, rng: Rng): number {
  let u = rng() - 0.5;
  while (u === -0.5) u = rng() - 0.5; // avoid log(0)
  return -scale * Math.sign(u) * Math.log(1 - 2 * Math.abs(u));
}

// ------------------------------------------------------------ generalisation

/** '1998-03-14' -> '1990s' or '1998'. */
export function generaliseDob(iso: string, granularity: LevelParams['dob']): string {
  const year = Number(iso.slice(0, 4));
  return granularity === 'year' ? String(year) : `${Math.floor(year / 10) * 10}s`;
}

/** '682030' -> '682' (keeps the first n digits). */
export function generalisePin(pin: string, digits: LevelParams['pinDigits']): string {
  return pin.slice(0, digits);
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

const BAND_EDGES: Record<LevelParams['amountBand'], number[]> = {
  coarse: [0, 1000, 10000, 100000],
  medium: [0, 250, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000],
  fine: [0, 100, 250, 500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10000, 15000, 20000, 30000, 50000, 75000, 100000],
};

function short(n: number): string {
  if (n >= 10000000 && n % 10000000 === 0) return `${n / 10000000}Cr`;
  if (n >= 100000 && n % 100000 === 0) return `${n / 100000}L`;
  if (n >= 1000 && n % 1000 === 0) return `${n / 1000}k`;
  return String(n);
}

/**
 * Bands for a month's total, which can be anything from a few thousand rupees to hundreds of
 * crores, so they keep widening: roughly doubling at the medium level, ten times at the coarse
 * level. A band for a single payment stops at a lakh; a total there would tell nobody anything.
 */
const K = 1000, L = 100000, CR = 10000000;
const TOTAL_EDGES: Record<LevelParams['amountBand'], number[]> = {
  coarse: [0, 10 * K, L, 10 * L, CR, 10 * CR, 100 * CR],
  medium: [0, 10 * K, 25 * K, 50 * K, L, 2 * L, 5 * L, 10 * L, 25 * L, 50 * L, CR, 2 * CR, 5 * CR, 10 * CR, 25 * CR, 50 * CR, 100 * CR],
  fine: [0, 10 * K, 20 * K, 30 * K, 50 * K, 75 * K, L, 2 * L, 3 * L, 5 * L, 10 * L, 15 * L, 20 * L, 30 * L, 50 * L, 75 * L, CR, 2 * CR, 3 * CR, 5 * CR, 10 * CR, 20 * CR, 50 * CR, 100 * CR],
};

export interface Band {
  /** Position of the band, so order survives generalisation. */
  index: number;
  label: string;
}

/** Puts an amount (rupees, sign ignored) in a band. Labels never contain long digit runs. */
export function amountBand(amount: number, level: LevelParams['amountBand']): Band {
  const v = Math.abs(amount);
  const edges = BAND_EDGES[level];
  let i = edges.length - 1;
  while (i > 0 && v < edges[i]!) i--;
  const lo = edges[i]!;
  const hi = edges[i + 1];
  return { index: i, label: hi === undefined ? `${short(lo)}+` : `${short(lo)}-${short(hi)}` };
}

// ---------------------------------------------------------------- placeholders

/**
 * Placeholders replace sensitive spans in text. A fresh map per request means the server
 * cannot link the same person across requests, and the map never leaves the device.
 * Placeholders carry at most a one- or two-digit counter, so they cannot look like an
 * identifier to the server's firewall.
 */
export class PlaceholderMap {
  private forward = new Map<string, string>();
  private reverse = new Map<string, string>();
  private counters = new Map<string, number>();

  placeholderFor(kind: string, value: string): string {
    const key = `${kind}\u0000${value}`;
    const existing = this.forward.get(key);
    if (existing) return existing;
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    const token = `[${kind}_${n}]`;
    this.forward.set(key, token);
    this.reverse.set(token, value);
    return token;
  }

  /** Puts original values back wherever a placeholder appears. */
  rehydrate(text: string): string {
    return text.replace(/\[[A-Z_]+_\d{1,3}\]/g, (t) => this.reverse.get(t) ?? t);
  }

  get size(): number {
    return this.reverse.size;
  }
}

export interface ExtraSpan {
  start: number;
  end: number;
  kind: string;
}

/**
 * Replaces sensitive spans in a narration with placeholders. Rule-based detections are
 * always applied; `extra` carries spans from a second layer (the on-device model),
 * which is what catches names and organisations.
 */
export function maskText(text: string, map: PlaceholderMap, extra: ExtraSpan[] = []): string {
  const spans: { start: number; end: number; kind: string }[] = [
    ...detect(text).map((d: Detection) => ({ start: d.start, end: d.end, kind: d.kind as DetectionKind | string })),
    ...extra,
  ].sort((a, b) => a.start - b.start || b.end - a.end);

  // Drop overlaps, keeping the earliest and longest.
  const kept: typeof spans = [];
  for (const s of spans) if (!kept.length || s.start >= kept[kept.length - 1]!.end) kept.push(s);

  let out = '';
  let pos = 0;
  for (const s of kept) {
    out += text.slice(pos, s.start) + map.placeholderFor(s.kind, text.slice(s.start, s.end));
    pos = s.end;
  }
  return out + text.slice(pos);
}

// ------------------------------------------------------------- stable tokens

const TOKEN_ALPHABET = 'abcdefghijkmnpqrstuvwxyz'; // no digits, no l or o

/** A secret key that stays on the device. */
export async function generateTokenKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/**
 * A token that is the same for the same value, for the rare case the server must group by
 * value. Letters only, so it can never resemble a phone, card or Aadhaar number.
 */
export async function stableToken(key: CryptoKey, kind: string, value: string): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${kind}:${value}`)));
  let out = '';
  for (let i = 0; i < 10; i++) out += TOKEN_ALPHABET[mac[i]! % TOKEN_ALPHABET.length];
  return `tok_${out}`;
}

// ---------------------------------------------------------- aggregates + noise

/** The fixed category list. Releasing every category, zeros included, hides which exist. */
export const CATEGORIES = [
  'Entertainment', 'Fees', 'Food delivery', 'Groceries', 'Health',
  'Rent', 'Shopping', 'Transfers', 'Travel', 'Utilities',
] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * Per-transaction clip bounds: the 95th percentile of transaction size per category,
 * rounded up, measured on the synthetic population. They are public constants; a single
 * transaction cannot move a category total by more than its bound.
 */
export const CLIPS: Record<Category, number> = {
  Entertainment: 900, Fees: 100, 'Food delivery': 800, Groceries: 2700, Health: 2200,
  Rent: 52000, Shopping: 6200, Transfers: 5000, Travel: 3500, Utilities: 1500,
};

export type CategoryVector = Record<Category, number>;

function zeroVector(): CategoryVector {
  return Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as CategoryVector;
}

/** Spending per category in one month, each transaction clipped to its category bound. */
export function clippedCategoryTotals(txns: Txn[], month: string): CategoryVector {
  const v = zeroVector();
  for (const t of txns) {
    if (t.amount >= 0 || monthOf(t.date) !== month) continue;
    const c = t.category as Category;
    if (!(c in v)) continue;
    v[c] += Math.min(-t.amount, CLIPS[c]);
  }
  return v;
}

/**
 * Adds Laplace noise to every category, with scale = clip / epsilon. Each transaction
 * falls in exactly one cell, so the cells compose in parallel: one month's release costs
 * epsilon in total, not epsilon per category.
 */
export function noiseVector(v: CategoryVector, epsilon: number, rng: Rng): CategoryVector {
  const out = zeroVector();
  for (const c of CATEGORIES) out[c] = Math.max(0, Math.round(v[c] + laplace(CLIPS[c] / epsilon, rng)));
  return out;
}

/** Puts a monthly total (rupees, sign ignored) in a band that scales with its size. */
export function totalBand(amount: number, level: LevelParams['amountBand']): Band {
  const v = Math.abs(amount);
  const edges = TOTAL_EDGES[level];
  let i = edges.length - 1;
  while (i > 0 && v < edges[i]!) i--;
  const lo = edges[i]!;
  const hi = edges[i + 1];
  return { index: i, label: hi === undefined ? `${short(lo)}+` : `${short(lo)}-${short(hi)}` };
}
