import { describe, expect, it } from 'vitest';
import { detectDelimiter, parseCsv } from '@shared/csv.ts';
import { categorise, channelOf, findHeader, mergeTransactions, parseAmount, parseDate, toTransactions } from '@shared/statement.ts';
import type { Txn } from '@shared/types.ts';

describe('csv reader', () => {
  it('handles quotes, embedded commas and quotes, and line breaks inside a cell', () => {
    expect(parseCsv('a,b,c\n1,"x, y",3\n"he said ""hi""","line\nbreak",z\n')).toEqual([
      ['a', 'b', 'c'], ['1', 'x, y', '3'], ['he said "hi"', 'line\nbreak', 'z'],
    ]);
  });
  it('copes with a byte-order mark, CRLF, and blank lines', () => {
    expect(parseCsv('﻿a,b\r\n\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('detects semicolon, tab and pipe delimiters', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a\tb\tc\n1\t2\t3')).toBe('\t');
    expect(detectDelimiter('a|b|c\n1|2|3')).toBe('|');
    expect(parseCsv('a;b\n1;"2;3"')).toEqual([['a', 'b'], ['1', '2;3']]);
  });
  it('does not treat commas inside quoted cells as delimiters when picking one', () => {
    expect(detectDelimiter('Narration;Amt\n"UPI/A,B,C";1\n"x, y, z";2')).toBe(';');
  });
  it('keeps a final line with no trailing newline', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('returns nothing for empty input', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('\n\n')).toEqual([]);
  });
});

describe('dates', () => {
  it.each([
    ['02/11/26', '2026-11-02'], ['02/11/2026', '2026-11-02'], ['2-11-2026', '2026-11-02'], ['02.11.26', '2026-11-02'],
    ['2026-11-02', '2026-11-02'], ['2026-11-02 10:30:00', '2026-11-02'], ['02 Nov 2026', '2026-11-02'], ['02-Nov-26', '2026-11-02'],
    ['2 November, 2026', '2026-11-02'],
  ])('reads %s', (input, want) => expect(parseDate(input)).toBe(want));
  it.each(['', 'Opening Balance', '32/01/2026', '12/13/2026', 'Nov 2026'])('rejects %s', (input) => expect(parseDate(input)).toBeNull());
  it('reads day first, as Indian banks write it', () => {
    expect(parseDate('03/04/2026')).toBe('2026-04-03');
  });
});

describe('amounts', () => {
  it.each([
    ['1,23,456.50', 123456.5], ['78500.00', 78500], ['₹ 2,400', 2400], ['Rs. 500', 500], ['(1,200.00)', -1200],
    ['500 Dr', -500], ['500.00 CR', 500], ['-300', -300], ['INR 1,000', 1000],
  ])('reads %s', (input, want) => expect(parseAmount(input)).toBe(want));
  it.each(['', '-', 'abc', '12abc', '1.2.3'])('rejects %s', (input) => expect(parseAmount(input)).toBeNull());
});

const HDFC = [
  'Account Branch : KOCHI MAIN', 'Statement of account for 01/11/2026 to 30/11/2026', '',
  'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
  '02/11/26,NEFT KESTREL LABS PVT LTD SALARY,N123456789,02/11/26,,"78,500.00","1,78,500.00"',
  '03/11/26,"UPI/ARJUN/arjun@okaxis/408812391, thanks",0000408812391234,03/11/26,"2,400.00",,"1,76,100.00"',
  '05/11/26,AIRTEL 9876543210 BILL,0000555512345678,05/11/26,799.00,,"1,75,301.00"',
  '',
  'Opening balance,,,,,,1,00,000.00',
  'Closing balance as on 30/11/2026,,,,,,"1,75,301.00"',
].join('\r\n');

const SBI = [
  'Txn Date;Value Date;Description;Ref No./Cheque No.;Debit;Credit;Balance',
  '2 Nov 2026;2 Nov 2026;"TRANSFER FROM 4897691162094 NEHA";TRANSFER;;5,000.00;15,000.00',
  '3 Nov 2026;3 Nov 2026;ATM WDL KOCHI;;2,000.00;;13,000.00',
].join('\n');

const GENERIC = [
  'Date,Description,Amount,Dr/Cr',
  '2026-11-01,SALARY CREDIT,"78,500.00",Cr',
  '2026-11-02,ZOMATO ORDER 9981,486.00,Dr',
].join('\n');

describe('finding the header and mapping rows', () => {
  it('skips a preamble and reads an HDFC-style statement', () => {
    const rows = parseCsv(HDFC);
    const h = findHeader(rows)!;
    expect(h.index).toBe(2); // the blank line is dropped by the reader
    expect(h.columns).toMatchObject({ date: 0, narration: 1, ref: 2, debit: 4, credit: 5, balance: 6 });
    const { rows: tx, skipped } = toTransactions(rows, h);
    expect(tx.map((t) => [t.date, t.amount])).toEqual([['2026-11-02', 78500], ['2026-11-03', -2400], ['2026-11-05', -799]]);
    expect(tx[1]!.narration).toBe('UPI/ARJUN/arjun@okaxis/408812391, thanks');
    expect(tx[1]!.ref).toBe('0000408812391234');
    // the opening and closing balance lines have no readable date, so they are reported, not imported
    expect(skipped.map((s) => s.reason)).toEqual(['no readable date', 'no readable date']);
    expect(tx.every((t) => t.row > h.index + 1)).toBe(true);
  });
  it('reads an SBI-style export with semicolons and month names', () => {
    const rows = parseCsv(SBI);
    const h = findHeader(rows)!;
    expect(h.columns).toMatchObject({ date: 0, narration: 2, debit: 4, credit: 5 });
    const { rows: tx } = toTransactions(rows, h);
    expect(tx.map((t) => [t.date, t.amount])).toEqual([['2026-11-02', 5000], ['2026-11-03', -2000]]);
  });
  it('reads a single amount column with a Dr/Cr column', () => {
    const rows = parseCsv(GENERIC);
    const h = findHeader(rows)!;
    expect(h.columns).toMatchObject({ amount: 2, drcr: 3 });
    expect(toTransactions(rows, h).rows.map((t) => t.amount)).toEqual([78500, -486]);
  });
  it('gives up cleanly on something that is not a statement', () => {
    expect(findHeader(parseCsv('name,city\nA,B'))).toBeNull();
    expect(findHeader([])).toBeNull();
  });
  it('reports what it could not read instead of dropping it silently', () => {
    const rows = parseCsv('Date,Narration,Debit,Credit\n02/11/26,OK,100,\nnot a date,Weird,5,\n03/11/26,No amount,,');
    const { rows: tx, skipped } = toTransactions(rows, findHeader(rows)!);
    expect(tx).toHaveLength(1);
    expect(skipped).toEqual([{ row: 3, reason: 'no readable date' }, { row: 4, reason: 'no readable amount' }]);
  });
});

describe('categories and channels', () => {
  it.each([
    ['NEFT KESTREL LABS PVT LTD SALARY', 78500, 'Income'], ['ZOMATO ORDER 9981', -486, 'Food delivery'],
    ['AIRTEL 9876543210 BILL', -799, 'Utilities'], ['DR MEERA CLINIC', -1200, 'Health'], ['NEFT/LANDLORD NEHA/RENT NOV', -38000, 'Rent'],
    ['UPI/ARJUN/arjun@okaxis/1', -500, 'Transfers'], ['SOMETHING ELSE', -50, 'Shopping'], ['SOMETHING ELSE', 50, 'Income'],
  ])('%s -> %s', (n, a, want) => expect(categorise(n, a as number)).toBe(want));
  it('does not call a debit "salary" income', () => {
    expect(categorise('SALARY ADVANCE REFUND', -100)).not.toBe('Income');
  });
  it('reads the channel from the narration', () => {
    expect(channelOf('UPI/A/b@ybl/1')).toBe('UPI');
    expect(channelOf('NEFT KESTREL')).toBe('NEFT');
    expect(channelOf('ZOMATO ORDER')).toBe('BANK');
  });
});

describe('merging several statements', () => {
  const t = (date: string, amount: number, narration: string): Txn => ({ id: 'x', person_id: 'me', date, amount, category: 'Shopping', channel: 'UPI', narration, spans: [] });
  const a = [t('2026-10-30', -100, 'ZOMATO'), t('2026-11-02', -250, 'SWIGGY'), t('2026-11-05', 5000, 'SALARY')];
  const b = [t('2026-11-02', -250, 'SWIGGY'), t('2026-11-05', 5000, 'SALARY'), t('2026-11-20', -40, 'AIRTEL')];

  it('puts everything in date order with fresh ids', () => {
    const { merged } = mergeTransactions([b, a]);
    expect(merged.map((x) => x.date)).toEqual(['2026-10-30', '2026-11-02', '2026-11-05', '2026-11-20']);
    expect(new Set(merged.map((x) => x.id)).size).toBe(merged.length);
  });
  it('counts a transaction that is in two statements once, and says how many repeated', () => {
    const { merged, duplicates } = mergeTransactions([a, b]);
    expect(merged).toHaveLength(4);
    expect(duplicates).toBe(2);
  });
  it('keeps two identical payments inside one statement, because they are two payments', () => {
    const twice = [t('2026-11-01', -99, 'NETFLIX'), t('2026-11-01', -99, 'NETFLIX')];
    expect(mergeTransactions([twice]).merged).toHaveLength(2);
    // Overlapping with a statement that has both: still two, not four.
    expect(mergeTransactions([twice, twice]).merged).toHaveLength(2);
    // A second statement that shows only one of them adds nothing.
    expect(mergeTransactions([twice, [twice[0]!]]).merged).toHaveLength(2);
    // One statement that shows three means there was a third.
    expect(mergeTransactions([twice, [...twice, twice[0]!]]).merged).toHaveLength(3);
  });
  it('is the same whichever file comes first', () => {
    const one = mergeTransactions([a, b]).merged.map((x) => `${x.date}${x.narration}`);
    const two = mergeTransactions([b, a]).merged.map((x) => `${x.date}${x.narration}`);
    expect(one).toEqual(two);
  });
  it('keeps amounts that differ by a paisa apart', () => {
    expect(mergeTransactions([[t('2026-11-01', -99.0, 'X')], [t('2026-11-01', -99.01, 'X')]]).merged).toHaveLength(2);
  });
  it('handles no statements', () => {
    expect(mergeTransactions([])).toEqual({ merged: [], duplicates: 0 });
  });
});
