import type { Txn } from '@shared/types.ts';
import { monthLong, rupees } from '../lib/format.ts';
import type { InsightsResult, SearchResult } from './results.ts';

/** Operations computed entirely on the device. Same result shapes as the server's. */

const round2 = (v: number) => Math.round(v * 100) / 100;

export function computeInsightsLocal(txns: Txn[]): InsightsResult {
  const byMonth = new Map<string, { month: string; spent: number; income: number }>();
  for (const t of txns) {
    if (t.date.length < 7) continue;
    const m = t.date.slice(0, 7);
    const row = byMonth.get(m) ?? { month: m, spent: 0, income: 0 };
    if (t.amount < 0) row.spent += -t.amount;
    else row.income += t.amount;
    byMonth.set(m, row);
  }
  const months = [...byMonth.values()]
    .map((r) => ({ ...r, spent: round2(r.spent), income: round2(r.income) }))
    .sort((a, b) => (a.month < b.month ? -1 : 1));
  if (months.length === 0) return { months: [], latest_month: '', categories: [] };
  const latest = months[months.length - 1]!.month;
  const cats = new Map<string, number>();
  for (const t of txns) {
    if (t.amount < 0 && t.date.startsWith(latest)) cats.set(t.category, (cats.get(t.category) ?? 0) + -t.amount);
  }
  const categories = [...cats].map(([name, spent]) => ({ name, spent: round2(spent) }))
    .sort((a, b) => b.spent - a.spent || (a.name < b.name ? -1 : 1));
  return { months, latest_month: latest, categories };
}

export function searchLocal(txns: Txn[], query: string, limit = 50): SearchResult {
  const q = query.trim().toLowerCase();
  const matches: Txn[] = [];
  let total = 0;
  for (const t of txns) {
    if (q === '' || t.narration.toLowerCase().includes(q) || t.category.toLowerCase().includes(q)) {
      total++;
      if (matches.length < limit) matches.push(t);
    }
  }
  return { matches, total };
}

function csvCell(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function exportCsvLocal(txns: Txn[]): string {
  const rows = txns.map((t) => [t.date, t.amount.toFixed(2), t.category, t.channel, t.narration].map(csvCell).join(','));
  return ['date,amount,category,channel,narration', ...rows].join('\n') + '\n';
}

/** A summary written on the device, used when the policy keeps free text local. */
export function summaryLocal(txns: Txn[]): string {
  const ins = computeInsightsLocal(txns);
  if (!ins.latest_month) return 'No transactions to summarise.';
  const inMonth = txns.filter((t) => t.amount < 0 && t.date.startsWith(ins.latest_month));
  const biggest = inMonth.reduce<Txn | null>((b, t) => (b === null || t.amount < b.amount ? t : b), null);
  const last = ins.months[ins.months.length - 1]!;
  let text = `In ${monthLong(ins.latest_month)} you spent ${rupees(last.spent)} across ${inMonth.length} payments.`;
  if (ins.categories[0]) text += ` Biggest category: ${ins.categories[0].name} (${rupees(ins.categories[0].spent)}).`;
  if (biggest) text += ` Largest single payment: ${biggest.narration} (${rupees(-biggest.amount)}).`;
  return text;
}
