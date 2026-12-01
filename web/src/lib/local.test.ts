import { describe, expect, it } from 'vitest';
import type { DemoVault, Txn } from '@shared/types.ts';
import demo from '../../public/demo/suman.json';
import { computeInsightsLocal, exportCsvLocal, searchLocal, summaryLocal } from '../ops/local.ts';

const vault = demo as DemoVault;

// The same sample the Go server tests use, so the two implementations are held to one answer.
const sample: Txn[] = [
  { id: 'a', person_id: 'p', date: '2026-10-03', amount: -500, category: 'Groceries', channel: 'UPI', narration: 'BIGBASKET ORDER 1', spans: [] },
  { id: 'b', person_id: 'p', date: '2026-11-01', amount: 78500, category: 'Income', channel: 'NEFT', narration: 'NEFT KESTREL LABS PVT LTD SALARY', spans: [] },
  { id: 'c', person_id: 'p', date: '2026-11-02', amount: -38000, category: 'Rent', channel: 'NEFT', narration: 'NEFT/LANDLORD ARJUN/RENT NOV', spans: [] },
  { id: 'd', person_id: 'p', date: '2026-11-05', amount: -1200.5, category: 'Health', channel: 'UPI', narration: 'DR MEERA CLINIC', spans: [] },
];

describe('insights computed on the device', () => {
  it('matches the server for the shared sample', () => {
    const r = computeInsightsLocal(sample);
    expect(r.latest_month).toBe('2026-11');
    expect(r.months).toEqual([
      { month: '2026-10', spent: 500, income: 0 },
      { month: '2026-11', spent: 39200.5, income: 78500 },
    ]);
    expect(r.categories).toEqual([{ name: 'Rent', spent: 38000 }, { name: 'Health', spent: 1200.5 }]);
  });
  it('handles no data', () => {
    expect(computeInsightsLocal([])).toEqual({ months: [], latest_month: '', categories: [] });
  });
  it('covers the whole demo vault', () => {
    const r = computeInsightsLocal(vault.transactions);
    expect(r.months).toHaveLength(12);
    expect(r.latest_month).toBe('2026-11');
  });
});

describe('search and export on the device', () => {
  it('finds by narration or category, case-insensitively, and counts all matches', () => {
    const r = searchLocal(sample, 'meera', 10);
    expect(r.total).toBe(1);
    expect(r.matches[0]!.id).toBe('d');
    expect(searchLocal(sample, 'RENT', 1)).toMatchObject({ total: 1 });
    expect(searchLocal(sample, '', 2).total).toBe(sample.length);
    expect(searchLocal(sample, '', 2).matches).toHaveLength(2);
  });
  it('writes CSV and quotes awkward cells', () => {
    const csv = exportCsvLocal([{ ...sample[0]!, narration: 'A, "B"' }]);
    expect(csv.split('\n')[0]).toBe('date,amount,category,channel,narration');
    expect(csv).toContain('"A, ""B"""');
  });
});

describe('local summary', () => {
  it('mentions the month, the top category and the largest payment', () => {
    const s = summaryLocal(sample);
    expect(s).toContain('November 2026');
    expect(s).toContain('Rent');
    expect(s).toContain('NEFT/LANDLORD ARJUN/RENT NOV');
  });
});
