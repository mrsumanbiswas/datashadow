import { CsvStream } from './csvstream.ts';
import { StatementClassifier, type Classification } from './sensitivity.ts';
import { findHeader, rowToImported, type Header, type ImportedRow } from './statement.ts';
import type { Tagger } from './tagger.ts';
import type { Span, Txn } from './types.ts';

/**
 * Reads a bank statement as text arrives, in pieces of any size, and builds the transactions
 * with their sensitive spans labelled in one pass. Nothing about the file as a whole is kept
 * except the transactions themselves, a few rows for the preview, and some counts, so a file
 * of a million rows can be read in a browser without ever existing in memory as text.
 *
 *   const r = new StatementStream({ tagger });
 *   for await (const piece of pieces) r.push(piece);
 *   const out = r.finish();
 */
export interface StreamOptions {
  /** The on-device model, used on every row. Leave it out for a large file and run it afterwards on the rows that matter. */
  tagger?: Tagger | null;
  previewRows?: number;
  findingRows?: number;
  /** Stop with a clear message beyond this many transactions, which is more than a browser can hold. */
  maxRows?: number;
  /** Called for every transaction row as it is read, with the labels it was given. Nothing is kept. */
  inspect?: (row: ImportedRow, spans: Span[]) => void;
}

export interface SkippedRow { row: number; reason: string }

export interface StreamOutput {
  header: Header;
  classifier: StatementClassifier;
  classification: Classification;
  /** The first rows as they were in the file, for showing a preview. */
  preview: ImportedRow[];
  /** One transaction per readable row. Ids are left empty; saving gives them. */
  transactions: Txn[];
  /** The first few skipped rows, and how many there were in all. */
  skipped: SkippedRow[];
  skippedCount: number;
}

export type StreamEnd = StreamOutput | { error: string };

const SAMPLE_ROWS = 50;
const HEADER_SEARCH_ROWS = 40;
const MAX_SKIPPED_KEPT = 200;

export class StatementStream {
  private csv: CsvStream;
  private opts: Required<Pick<StreamOptions, 'previewRows' | 'findingRows'>> & { tagger: Tagger | undefined };
  private inspect: StreamOptions['inspect'];
  private maxRows: number;
  private rowNo = 0;
  private head: string[][] = [];
  private header: Header | null = null;
  private pending: { row: string[]; no: number }[] = [];
  private classifier: StatementClassifier | null = null;
  private dates = new Map<string, string>();     // a date is written once, not once per row
  private transactions: Txn[] = [];
  private preview: ImportedRow[] = [];
  private skipped: SkippedRow[] = [];
  private skippedCount = 0;
  private failed: string | null = null;

  constructor(options: StreamOptions = {}) {
    this.opts = { tagger: options.tagger ?? undefined, previewRows: options.previewRows ?? 8, findingRows: options.findingRows ?? 300 };
    this.inspect = options.inspect;
    this.maxRows = options.maxRows ?? Infinity;
    this.csv = new CsvStream((row) => this.onRow(row));
  }

  /** Rows read so far, for a progress display. */
  get rows(): number { return this.transactions.length; }

  push(text: string): void {
    if (this.failed) return;
    this.csv.push(text);
  }

  private onRow(row: string[]): void {
    if (this.failed) return;
    this.rowNo++;
    if (!this.header) {
      this.head.push(row);
      const h = findHeader(this.head);
      if (h) {
        this.header = h;
        const after = this.head.slice(h.index + 1);
        this.head = [this.head[h.index]!];       // kept: the classifier profiles the columns from it
        after.forEach((r, k) => this.afterHeader(r, h.index + 2 + k));
      } else if (this.head.length >= HEADER_SEARCH_ROWS) {
        this.failed = "We couldn't find the Date, Narration and amount columns in this file. Is it a bank statement exported as CSV?";
      }
      return;
    }
    this.afterHeader(row, this.rowNo);
  }

  private afterHeader(row: string[], no: number): void {
    if (this.classifier) { this.read(row, no); return; }
    this.pending.push({ row, no });
    if (this.pending.length >= SAMPLE_ROWS) this.startClassifier();
  }

  private startClassifier(): void {
    const sample = [this.head[0]!, ...this.pending.map((p) => p.row)];
    this.classifier = new StatementClassifier(this.header!, sample, this.opts.tagger, this.opts.findingRows);
    const waiting = this.pending;
    this.pending = [];
    for (const p of waiting) this.read(p.row, p.no);
  }

  private read(row: string[], no: number): void {
    const r = rowToImported(row, no, this.header!);
    if (!r) return;
    if ('skip' in r) {
      this.skippedCount++;
      if (this.skipped.length < MAX_SKIPPED_KEPT) this.skipped.push({ row: no, reason: r.skip });
      return;
    }
    const x = r.ok;
    if (this.transactions.length >= this.maxRows) {
      this.failed = `This file has more than ${this.maxRows.toLocaleString('en-IN')} transactions, which is more than a browser can hold. Split it by year and import the parts together.`;
      return;
    }
    const spans: Span[] = this.classifier!.classifyRow(x);
    this.inspect?.(x, spans);
    let date = this.dates.get(x.date);
    if (date === undefined) { date = x.date; this.dates.set(date, date); }
    this.transactions.push({
      id: '', person_id: 'me', date, amount: x.amount, category: x.category, channel: x.channel, narration: x.narration, spans,
    });
    if (this.preview.length < this.opts.previewRows) this.preview.push(x);
  }

  finish(): StreamEnd {
    this.csv.end();
    if (this.failed) return { error: this.failed };
    if (!this.header) return { error: "We couldn't find the Date, Narration and amount columns in this file. Is it a bank statement exported as CSV?" };
    if (!this.classifier) this.startClassifier();     // a short file: fewer rows than the sample
    if (this.transactions.length === 0) return { error: 'The columns were found, but no transaction rows could be read.' };
    return {
      header: this.header, classifier: this.classifier!, classification: this.classifier!.result(),
      preview: this.preview, transactions: this.transactions, skipped: this.skipped, skippedCount: this.skippedCount,
    };
  }
}
