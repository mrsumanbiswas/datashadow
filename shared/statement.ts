import { CATEGORIES } from './transform.ts';
import type { Txn } from './types.ts';

/**
 * Turning a parsed bank statement into transactions. Banks differ in column names, in
 * whether debits and credits are separate columns, and in how dates and amounts are
 * written, so this finds the header row and maps what it can, and reports what it skipped.
 */
export interface StatementColumns {
  date: number;
  narration: number;
  ref?: number;
  debit?: number;
  credit?: number;
  amount?: number;
  drcr?: number;
  balance?: number;
}

export interface Header {
  index: number;
  columns: StatementColumns;
  labels: string[];
}

const find = (cells: string[], re: RegExp, not?: RegExp): number => cells.findIndex((c) => re.test(c) && !(not && not.test(c)));

/** A column that says whether each amount is a debit or a credit, not an amount itself. */
const KIND_COLUMN = /dr\s*\/\s*cr|cr\s*\/\s*dr|^type$/;

export function findHeader(rows: string[][]): Header | null {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const cells = rows[i]!.map((c) => c.toLowerCase().trim());
    const date = find(cells, /\bdate\b|\bdt\b/, /value|valu/);
    const narration = find(cells, /narration|description|particulars|details|remarks/);
    const debit = find(cells, /withdraw|debit|paid out|\bdr\b/, KIND_COLUMN);
    const credit = find(cells, /deposit|credit|paid in|\bcr\b/, KIND_COLUMN);
    const amount = find(cells, /^amount|transaction amount/, KIND_COLUMN);
    if (date < 0 || narration < 0 || (debit < 0 && credit < 0 && amount < 0)) continue;
    const opt = (n: number) => (n >= 0 ? n : undefined);
    return {
      index: i,
      labels: rows[i]!,
      columns: {
        date, narration,
        ref: opt(find(cells, /ref|chq|cheque|utr/)),
        debit: opt(debit), credit: opt(credit), amount: opt(amount),
        drcr: opt(find(cells, /^(dr\s*\/\s*cr|type|cr\s*\/\s*dr)$/)),
        balance: opt(find(cells, /balance/)),
      },
    };
  }
  return null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const iso = (y: number, m: number, d: number): string | null => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/** Indian day-first dates, ISO dates, and '02 Nov 2026'. Returns YYYY-MM-DD or null. */
export function parseDate(s: string): string | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);
  if (m) return iso(m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!, +m[2]!, +m[1]!);
  m = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ ,-]+(\d{2}|\d{4})$/.exec(t);
  if (m) {
    const mi = MONTHS.indexOf(m[2]!.toLowerCase());
    return mi < 0 ? null : iso(m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!, mi + 1, +m[1]!);
  }
  return null;
}

/** '1,23,456.50', '(1,200.00)', '₹ 500 Dr', '-300'. Returns a signed number or null. */
export function parseAmount(s: string): number | null {
  let t = s.trim();
  if (t === '' || t === '-') return null;
  let sign = 1;
  if (/^\(.*\)$/.test(t)) { sign = -1; t = t.slice(1, -1); }
  const suffix = /\b(dr|cr)\.?$/i.exec(t);
  if (suffix) { if (suffix[1]!.toLowerCase() === 'dr') sign = -sign; t = t.slice(0, suffix.index); }
  t = t.replace(/[₹,\s]|rs\.?|inr/gi, '');
  if (t.startsWith('-')) { sign = -sign; t = t.slice(1); }
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? sign * v : null;
}

const CATEGORY_RULES: [RegExp, string][] = [
  [/salary|payroll|stipend/i, 'Income'],
  [/zomato|swiggy|dominos|restaurant|cafe|food/i, 'Food delivery'],
  [/bigbasket|blinkit|zepto|dmart|grocery|supermarket|reliance fresh/i, 'Groceries'],
  [/irctc|uber|ola\b|redbus|indigo|airline|metro|fuel|petrol/i, 'Travel'],
  [/airtel|jio|\bvi\b|electricity|bescom|kseb|broadband|bill|recharge|water/i, 'Utilities'],
  [/pharmacy|medplus|apollo|clinic|hospital|doctor|\bdr\b/i, 'Health'],
  [/amazon|flipkart|myntra|ajio|shopping/i, 'Shopping'],
  [/netflix|spotify|bookmyshow|hotstar|prime video/i, 'Entertainment'],
  [/rent|landlord/i, 'Rent'],
  [/kyc|charges|fee|gst|penalty/i, 'Fees'],
  [/upi\/|imps|neft|rtgs|transfer|trf/i, 'Transfers'],
];

export function categorise(narration: string, amount: number): string {
  for (const [re, c] of CATEGORY_RULES) {
    if (re.test(narration)) {
      if (c === 'Income' && amount < 0) continue;
      return c;
    }
  }
  return amount > 0 ? 'Income' : 'Shopping';
}

export function channelOf(narration: string): string {
  const m = /^(upi|neft|imps|rtgs|atm|pos|ach|nach|bil|cash|chq)\b/i.exec(narration.trim());
  return m ? m[1]!.toUpperCase() : 'BANK';
}

export interface ImportedRow {
  /** 1-based position among the file's non-empty rows. */
  row: number;
  date: string;
  narration: string;
  ref: string;
  amount: number;
  category: string;
  channel: string;
  /** The original cells, for showing the preview. */
  raw: string[];
}

export interface ImportResult {
  rows: ImportedRow[];
  skipped: { row: number; reason: string }[];
}

/** What one row of the file turned out to be: a transaction, something to skip, or nothing at all. */
export type RowRead = { ok: ImportedRow } | { skip: string } | null;

/** Reads one row against the header. `row` is its 1-based position among the file's non-empty rows. */
export function rowToImported(r: string[], row: number, header: Header): RowRead {
  const c = header.columns;
  const date = parseDate(r[c.date] ?? '');
  if (!date) return r.some((x) => x !== '') ? { skip: 'no readable date' } : null;
  let amount: number | null = null;
  if (c.debit !== undefined || c.credit !== undefined) {
    const dr = c.debit !== undefined ? parseAmount(r[c.debit] ?? '') : null;
    const cr = c.credit !== undefined ? parseAmount(r[c.credit] ?? '') : null;
    if (dr !== null && dr !== 0) amount = -Math.abs(dr);
    else if (cr !== null && cr !== 0) amount = Math.abs(cr);
  } else if (c.amount !== undefined) {
    amount = parseAmount(r[c.amount] ?? '');
    const t = c.drcr !== undefined ? (r[c.drcr] ?? '').toLowerCase() : '';
    if (amount !== null && /^d/.test(t)) amount = -Math.abs(amount);
    else if (amount !== null && /^c/.test(t)) amount = Math.abs(amount);
  }
  if (amount === null) return { skip: 'no readable amount' };
  const narration = (r[c.narration] ?? '').replace(/\s+/g, ' ').trim();
  return {
    ok: {
      row, date, narration, ref: c.ref !== undefined ? (r[c.ref] ?? '') : '', amount,
      category: categorise(narration, amount), channel: channelOf(narration), raw: r,
    },
  };
}

export function toTransactions(rows: string[][], header: Header): ImportResult {
  const out: ImportedRow[] = [];
  const skipped: ImportResult['skipped'] = [];
  for (let i = header.index + 1; i < rows.length; i++) {
    const read = rowToImported(rows[i]!, i + 1, header);
    if (!read) continue;
    if ('skip' in read) skipped.push({ row: i + 1, reason: read.skip });
    else out.push(read.ok);
  }
  return { rows: out, skipped };
}

export const KNOWN_CATEGORIES: readonly string[] = [...CATEGORIES, 'Income'];

/**
 * Puts the transactions of several statements into one list, oldest first. Statements often
 * overlap (a month in two exports, the same account twice), so a transaction that appears in
 * more than one list is counted once: for each date, amount and narration the most any single
 * list has is kept. Two identical payments inside one statement are both kept, because that
 * is two payments.
 */
export function mergeTransactions(lists: Txn[][]): { merged: Txn[]; duplicates: number } {
  const byDate = (a: Txn, b: Txn) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  if (lists.length === 1) {
    // One statement: nothing to compare, every row stays. The objects were just made by the
    // importer, so they are given their ids in place instead of being copied.
    const only = lists[0]!;
    let sorted = true;
    for (let i = 1; i < only.length; i++) if (only[i - 1]!.date > only[i]!.date) { sorted = false; break; }
    const merged = sorted ? only : [...only].sort(byDate);
    for (let i = 0; i < merged.length; i++) merged[i]!.id = `imp-${i}`;
    return { merged, duplicates: 0 };
  }
  const key = (t: Txn) => `${t.date}|${t.amount.toFixed(2)}|${t.narration}`;
  const kept = new Map<string, Txn[]>();
  let total = 0;
  for (const list of lists) {
    total += list.length;
    const group = new Map<string, Txn[]>();
    for (const t of list) {
      const k = key(t);
      const g = group.get(k);
      if (g) g.push(t); else group.set(k, [t]);
    }
    for (const [k, g] of group) {
      const have = kept.get(k);
      if (!have) kept.set(k, g);
      else if (g.length > have.length) kept.set(k, [...have, ...g.slice(have.length)]);
    }
  }
  const merged = [...kept.values()].flat().sort(byDate);
  return { merged: merged.map((t, i) => ({ ...t, id: `imp-${i}` })), duplicates: total - merged.length };
}
