import { describe, expect, it } from 'vitest';
import { parseCsv } from '@shared/csv.ts';
import { classifyStatement, narrationSpans } from '@shared/sensitivity.ts';
import { findHeader, toTransactions } from '@shared/statement.ts';

const HDFC = [
  'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
  '02/11/26,NEFT KESTREL LABS PVT LTD SALARY,N123456789,02/11/26,,"78,500.00","1,78,500.00"',
  '03/11/26,UPI/ARJUN/arjun@okaxis/408812391,0000408812391234,03/11/26,"2,400.00",,"1,76,100.00"',
  '05/11/26,AIRTEL 9876543210 BILL PAN ABCPD1234E,0000555512345678,05/11/26,799.00,,"1,75,301.00"',
  '09/11/26,UPI/ARJUN/arjun@okaxis/408812777,0000408812777777,09/11/26,500.00,,"1,74,801.00"',
  '10/11/26,ZOMATO ORDER 9981,0000408813020001,10/11/26,486.00,,"1,74,315.00"',
].join('\n');

function run(csv: string) {
  const rows = parseCsv(csv);
  const header = findHeader(rows)!;
  const { rows: imported } = toTransactions(rows, header);
  return { rows, header, imported, c: classifyStatement(rows, header, imported) };
}

describe('classifying an imported statement', () => {
  const { c, header, imported } = run(HDFC);

  it('profiles each column from its heading', () => {
    const cls = Object.fromEntries(c.columns.map((p) => [p.label, p.cls]));
    expect(cls).toEqual({
      Date: 'quasi_identifier', Narration: 'direct_identifier', 'Chq./Ref.No.': 'quasi_identifier', 'Value Dt': 'quasi_identifier',
      'Withdrawal Amt.': 'sensitive_attribute', 'Deposit Amt.': 'sensitive_attribute', 'Closing Balance': 'sensitive_attribute',
    });
  });
  it('finds identifiers and names inside the narration, by layer', () => {
    const found = c.findings.map((f) => `${f.kind}:${f.text}:${f.layer}`);
    expect(found).toContain('PHONE:9876543210:validators');
    expect(found).toContain('PAN:ABCPD1234E:validators');
    expect(found).toContain('UPI_ID:arjun@okaxis:validators');
    expect(found).toContain('PERSON:ARJUN:names');
  });
  it('counts a repeated value once', () => {
    // ARJUN and arjun@okaxis appear twice each, plus one phone and one PAN
    expect(c.summary.directValues).toBe(4);
    expect(c.summary.byKind).toEqual({ PERSON: 1, UPI_ID: 1, PHONE: 1, PAN: 1 });
  });
  it('counts quasi-identifier and sensitive columns', () => {
    expect(c.summary.quasiColumns).toBe(3);
    expect(c.summary.sensitiveColumns).toBe(3);
  });
  it('does not mistake a 16-digit reference number for a card', () => {
    expect(c.findings.some((f) => f.col === header.columns.ref && f.kind === 'CARD')).toBe(false);
  });
  it('flags nothing in an ordinary merchant line', () => {
    const zomato = imported.find((r) => r.narration.startsWith('ZOMATO'))!;
    expect(c.findings.filter((f) => f.row === zomato.row - 1)).toEqual([]);
  });
  it('keeps the more cautious class where layers overlap', () => {
    for (const f of c.findings) expect(f.cls).toBe('direct_identifier');
  });
  it('turns findings into labelled spans for the vault', () => {
    const row = imported.find((r) => r.narration.includes('AIRTEL'))!;
    const spans = narrationSpans(c, row, header.columns.narration);
    expect(spans.map((s) => [row.narration.slice(s.start, s.end), s.label])).toEqual([['9876543210', 'PHONE'], ['ABCPD1234E', 'PAN']]);
  });
});

describe('an unnamed column is judged by what is in it', () => {
  const csv = [
    'Date,Narration,Mobile,Debit,Credit,Notes',
    '02/11/26,HELLO,9876543210,100,,paid',
    '03/11/26,HELLO,9123456789,100,,paid',
    '04/11/26,HELLO,+91 98765 43211,100,,paid',
  ].join('\n');
  const { c } = run(csv);
  it('treats a column full of phone numbers as direct identifiers', () => {
    expect(c.columns.find((p) => p.label === 'Mobile')).toMatchObject({ cls: 'direct_identifier', layer: 'validators' });
  });
  it('leaves an ordinary column alone', () => {
    expect(c.columns.find((p) => p.label === 'Notes')!.cls).toBe('non_sensitive');
  });
});

describe('recall over precision', () => {
  it('flags a lowercase PAN in the narration', () => {
    const { c } = run('Date,Narration,Debit,Credit\n02/11/26,KYC pan abcpd1234e,1,');
    expect(c.findings.map((f) => f.kind)).toContain('PAN');
  });
  it('flags a name the rules cannot know only if the list has it, and says so by being silent otherwise', () => {
    const known = run('Date,Narration,Debit,Credit\n02/11/26,UPI/PRIYA/x@ybl/1,1,').c;
    const unknown = run('Date,Narration,Debit,Credit\n02/11/26,UPI/ZYGMUNT/x@ybl/1,1,').c;
    expect(known.findings.map((f) => f.kind)).toContain('PERSON');
    expect(unknown.findings.map((f) => f.kind)).not.toContain('PERSON');
  });
});

import sample from '../../public/demo/hdfc_statement_nov.csv?raw';

describe('the sample statement', () => {
  const { rows, header, imported, c } = run(sample);

  it('is read in full: every transaction, none skipped silently', () => {
    expect(header.index).toBe(3); // after the three-line preamble (the blank line is dropped by the reader)
    expect(imported.length).toBeGreaterThan(60);
    const skipped = toTransactions(rows, header).skipped;
    expect(skipped.map((s) => s.reason)).toEqual(['no readable date', 'no readable date']); // opening and closing balance
  });
  it('never mistakes a reference number for a card or an Aadhaar', () => {
    const inRef = c.findings.filter((f) => f.col === header.columns.ref);
    expect(inRef).toEqual([]);
  });
  it('finds the contacts and their UPI IDs, and nothing in merchant lines', () => {
    expect(c.summary.byKind.UPI_ID).toBeGreaterThanOrEqual(4);
    expect(c.summary.byKind.PERSON).toBeGreaterThanOrEqual(4);
    for (const r of imported.filter((x) => /ORDER|SPOTIFY|NETFLIX/.test(x.narration))) {
      expect(c.findings.filter((f) => f.row === r.row - 1), r.narration).toEqual([]);
    }
  });
  it('finds the phone number in the bill payment', () => {
    expect(c.findings.some((f) => f.kind === 'PHONE')).toBe(true);
  });
  it('reads salary as income and spending as negative', () => {
    expect(imported.filter((r) => r.category === 'Income').every((r) => r.amount > 0)).toBe(true);
    expect(imported.filter((r) => r.amount < 0).length).toBeGreaterThan(30);
  });
});
