import { describe, expect, it } from 'vitest';
import { parseCsv } from '@shared/csv.ts';
import { StatementStream, type StreamOutput } from '@shared/importstream.ts';
import { classifyStatement, narrationSpans } from '@shared/sensitivity.ts';
import { findHeader, toTransactions } from '@shared/statement.ts';
import { Tagger, type TaggerFile } from '@shared/tagger.ts';
import sample from '../../public/demo/hdfc_statement_nov.csv?raw';
import modelJson from '../../public/model/tagger.json';


const tagger = new Tagger(modelJson as unknown as TaggerFile);

function stream(text: string, size: number, opts: { tagger?: Tagger | null } = {}): StreamOutput {
  const s = new StatementStream(opts);
  for (let i = 0; i < text.length; i += size) s.push(text.slice(i, i + size));
  const out = s.finish();
  if ('error' in out) throw new Error(out.error);
  return out;
}

/** What the whole-file pipeline produced before: the reference the stream must match. */
function wholeFile(text: string, t?: Tagger) {
  const rows = parseCsv(text);
  const header = findHeader(rows)!;
  const { rows: imported, skipped } = toTransactions(rows, header);
  const classification = classifyStatement(rows, header, imported, t);
  const txns = imported.map((r) => ({
    date: r.date, amount: r.amount, category: r.category, channel: r.channel, narration: r.narration,
    spans: narrationSpans(classification, r, header.columns.narration),
  }));
  return { header, imported, skipped, classification, txns };
}

const view = (t: { date: string; amount: number; category: string; channel: string; narration: string; spans: unknown }) =>
  ({ date: t.date, amount: t.amount, category: t.category, channel: t.channel, narration: t.narration, spans: t.spans });

describe('the single-pass reader matches the whole-file pipeline', () => {
  for (const withModel of [false, true]) {
    it(`gives the same transactions, labels and counts (model ${withModel ? 'on every row' : 'off'})`, () => {
      const t = withModel ? tagger : undefined;
      const want = wholeFile(sample, t);
      const got = stream(sample, 4096, { tagger: t });
      expect(got.transactions.map(view)).toEqual(want.txns.map(view));
      expect(got.classification.summary).toEqual(want.classification.summary);
      expect(got.classification.columns).toEqual(want.classification.columns);
      expect(got.skippedCount).toBe(want.skipped.length);
      expect(got.skipped).toEqual(want.skipped);
      expect(got.preview.map((r) => [r.row, r.date, r.narration, r.amount])).toEqual(want.imported.slice(0, 8).map((r) => [r.row, r.date, r.narration, r.amount]));
      expect(got.header.columns).toEqual(want.header.columns);
    }, 60_000);
  }

  it('does not depend on how the text is cut', () => {
    const base = stream(sample, 1 << 20);
    for (const size of [1, 7, 50, 333, 4096]) {
      const got = stream(sample, size);
      expect(got.transactions.map(view), `piece size ${size}`).toEqual(base.transactions.map(view));
      expect(got.classification.summary, `piece size ${size}`).toEqual(base.classification.summary);
    }
  });

  it('can run the model afterwards on the rows that matter and end up in the same place', async () => {
    const all = stream(sample, 4096, { tagger });
    const later = stream(sample, 4096);
    const done = await later.classifier.addModel(later.transactions, tagger, 100_000);
    expect(done.looked).toBeGreaterThan(5);
    expect(later.transactions.map(view)).toEqual(all.transactions.map(view));
    expect(later.classifier.result().summary.byKind).toEqual(all.classification.summary.byKind);
    expect(later.classifier.result().summary.directValues).toBe(all.classification.summary.directValues);
  }, 60_000);

  it('runs the model only on the latest rows when told to, and only where a name could be', async () => {
    const later = stream(sample, 4096);
    const done = await later.classifier.addModel(later.transactions, tagger, 5);
    expect(done.looked).toBe(5);
    expect(done.candidates).toBeGreaterThan(5);
  }, 60_000);

  it('says what is wrong with a file that is not a statement', () => {
    const s = new StatementStream();
    s.push('name,city\nA,Kochi\nB,Pune\n');
    expect(s.finish()).toEqual({ error: expect.stringContaining("couldn't find the Date, Narration and amount columns") });
    const h = new StatementStream();
    h.push('Date,Narration,Debit,Credit\nnot a date,something,,\n');
    expect(h.finish()).toEqual({ error: 'The columns were found, but no transaction rows could be read.' });
  });

  it('reads a short file that has fewer rows than the profiling sample', () => {
    const got = stream('Date,Narration,Debit,Credit\n01/11/26,ZOMATO ORDER 1,100.00,\n02/11/26,SALARY ACME LTD,,5000.00\n', 5);
    expect(got.transactions.map((t) => [t.date, t.amount])).toEqual([['2026-11-01', -100], ['2026-11-02', 5000]]);
  });

  it('shares one date string between rows and one empty list between unlabelled rows', () => {
    const got = stream('Date,Narration,Debit,Credit\n01/11/26,ZOMATO ORDER 1,100.00,\n01/11/26,SWIGGY ORDER 2,50.00,\n', 100);
    expect(got.transactions[0]!.date).toBe(got.transactions[1]!.date);
    expect(got.transactions[0]!.spans).toBe(got.transactions[1]!.spans);
  });
});

describe('limits', () => {
  it('stops with a clear message instead of running a browser out of memory', () => {
    const s = new StatementStream({ maxRows: 50 });
    const lines = ['Date,Narration,Debit,Credit'];
    for (let i = 0; i < 200; i++) lines.push(`01/11/26,ORDER ${i},10.00,`);
    s.push(lines.join('\n'));
    const out = s.finish();
    expect(out).toEqual({ error: expect.stringContaining('more than 50 transactions') });
  });
  it('reports each row it reads to an inspector without keeping them', () => {
    const seen: string[] = [];
    const s = new StatementStream({ inspect: (r) => seen.push(r.narration) });
    s.push('Date,Narration,Debit,Credit\n01/11/26,ZOMATO ORDER 1,100.00,\n02/11/26,SWIGGY ORDER 2,50.00,\n');
    s.finish();
    expect(seen).toEqual(['ZOMATO ORDER 1', 'SWIGGY ORDER 2']);
  });
});
