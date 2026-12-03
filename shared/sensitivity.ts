import { detect, KIND_CLASS, type DetectionKind } from './detect.ts';
import { tagNames } from './gazetteer.ts';
import { hasNameCue, type Tagger } from './tagger.ts';
import type { Header, ImportedRow } from './statement.ts';
import type { SensitivityClass, Span, SpanLabel } from './types.ts';

/**
 * The sensitivity engine for an imported statement. Three layers look at it and the most
 * cautious answer for each piece wins:
 *
 *   validators  checksum- and pattern-based detectors for Aadhaar, PAN, phone, UPI, card...
 *   names       a list of common first names
 *   model       the on-device tagger, which also catches names the list does not know and employers
 *   columns     what a column is, from its heading and the shape of its values
 *
 * It is tuned for recall: when unsure it flags.
 */
export type Layer = 'validators' | 'names' | 'model' | 'columns';

export interface CellFinding {
  /** Index into the parsed rows. */
  row: number;
  col: number;
  start: number;
  end: number;
  text: string;
  kind: string;
  cls: SensitivityClass;
  layer: Layer;
  confidence: number;
  reason: string;
}

export interface ColumnProfile {
  col: number;
  label: string;
  cls: SensitivityClass;
  layer: Layer;
  reason: string;
}

export interface Classification {
  columns: ColumnProfile[];
  findings: CellFinding[];
  summary: {
    /** Distinct identifier values found in text (a repeated phone counts once). */
    directValues: number;
    quasiColumns: number;
    sensitiveColumns: number;
    byLayer: Record<Layer, number>;
    byKind: Record<string, number>;
  };
}

const RANK: Record<SensitivityClass, number> = { direct_identifier: 3, sensitive_attribute: 2, quasi_identifier: 1, non_sensitive: 0 };

export function profileColumns(rows: string[][], header: Header): ColumnProfile[] {
  const c = header.columns;
  const named = new Map<number, [SensitivityClass, string]>();
  named.set(c.date, ['quasi_identifier', 'A date narrows down who and when']);
  named.set(c.narration, ['direct_identifier', 'Free text often hides names, numbers and IDs, so it is treated as direct']);
  if (c.ref !== undefined) named.set(c.ref, ['quasi_identifier', 'Reference numbers can link a record to its source']);
  for (const [i, why] of [[c.debit, 'An amount is a sensitive attribute'], [c.credit, 'An amount is a sensitive attribute'], [c.amount, 'An amount is a sensitive attribute'], [c.balance, 'A balance is a sensitive attribute']] as const) {
    if (i !== undefined) named.set(i, ['sensitive_attribute', why]);
  }
  return header.labels.map((label, col): ColumnProfile => {
    const known = named.get(col);
    if (known) return { col, label, cls: known[0], layer: 'columns', reason: known[1] };
    if (/(value|val)\s*(date|dt)/i.test(label)) return { col, label, cls: 'quasi_identifier', layer: 'columns', reason: 'A date narrows down who and when' };
    // Unnamed column: judge by what is in it.
    const sample = rows.slice(header.index + 1, header.index + 51).map((r) => r[col] ?? '').filter(Boolean);
    const hits = sample.filter((v) => detect(v).some((d) => KIND_CLASS[d.kind] === 'direct_identifier')).length;
    if (sample.length > 0 && hits / sample.length >= 0.3) {
      return { col, label, cls: 'direct_identifier', layer: 'validators', reason: `${hits} of ${sample.length} values look like identifiers` };
    }
    return { col, label, cls: 'non_sensitive', layer: 'columns', reason: 'Nothing sensitive found' };
  });
}

export interface Span2 { start: number; end: number; kind: string; layer: Layer; confidence: number; reason: string; cls: SensitivityClass }

export function spansIn(text: string, asReference: boolean, tagger?: Tagger): Span2[] {
  const prefix = asReference ? 'REF ' : '';
  const out: Span2[] = detect(prefix + text).map((d) => ({
    start: d.start - prefix.length, end: d.end - prefix.length, kind: d.kind, layer: 'validators' as const,
    confidence: d.confidence, reason: d.reason, cls: KIND_CLASS[d.kind as DetectionKind],
  })).filter((s) => s.start >= 0 && !(asReference && s.kind === 'CARD'));
  // In a reference column a 16-digit number that happens to pass the card checksum is far
  // more likely a reference than a card (about one in ten random ones does), so it is not flagged.
  for (const n of tagNames(text)) {
    out.push({ start: n.start, end: n.end, kind: n.kind, layer: 'names', confidence: 0.8, reason: 'A common first name', cls: 'direct_identifier' });
  }
  if (tagger && !asReference) {
    for (const m of tagger.spans(text)) {
      out.push({
        start: m.start, end: m.end, kind: m.kind, layer: 'model', confidence: 0.9, cls: 'direct_identifier',
        reason: m.kind === 'ORG' ? 'An employer name, found by the on-device model' : 'A name, found by the on-device model',
      });
    }
  }
  // Where two spans overlap, the more cautious class wins, then the more confident.
  out.sort((a, b) => RANK[b.cls] - RANK[a.cls] || b.confidence - a.confidence || a.start - b.start);
  const kept: Span2[] = [];
  for (const s of out) if (!kept.some((k) => s.start < k.end && k.start < s.end)) kept.push(s);
  return kept.sort((a, b) => a.start - b.start);
}

export function classifyStatement(rows: string[][], header: Header, imported: ImportedRow[], tagger?: Tagger): Classification {
  const columns = profileColumns(rows, header);
  const findings: CellFinding[] = [];
  const textColumns = columns.filter((p) => p.cls === 'direct_identifier' || p.col === header.columns.ref);

  for (const r of imported) {
    const rowIndex = r.row - 1;
    for (const p of textColumns) {
      const text = r.raw[p.col] ?? '';
      if (!text) continue;
      for (const s of spansIn(text, p.col === header.columns.ref, tagger)) {
        findings.push({
          row: rowIndex, col: p.col, start: s.start, end: s.end, text: text.slice(s.start, s.end), kind: s.kind,
          cls: s.cls, layer: s.layer, confidence: s.confidence, reason: s.reason,
        });
      }
    }
  }

  const direct = new Set(findings.filter((f) => f.cls === 'direct_identifier').map((f) => `${f.kind}\u0000${f.text}`));
  const byLayer: Record<Layer, number> = { validators: 0, names: 0, model: 0, columns: 0 };
  for (const f of findings) byLayer[f.layer]++;
  byLayer.columns = columns.filter((p) => p.cls !== 'non_sensitive' && p.layer === 'columns').length;
  const byKind: Record<string, number> = {};
  for (const k of direct) {
    const kind = k.split('\u0000')[0]!;
    byKind[kind] = (byKind[kind] ?? 0) + 1;
  }
  return {
    columns, findings,
    summary: {
      directValues: direct.size,
      quasiColumns: columns.filter((p) => p.cls === 'quasi_identifier').length,
      sensitiveColumns: columns.filter((p) => p.cls === 'sensitive_attribute').length,
      byLayer, byKind,
    },
  };
}

const LABELS = new Set(['PERSON', 'ORG', 'PHONE', 'PAN', 'UPI_ID', 'EMAIL', 'AADHAAR', 'CARD']);
const labelOf = (kind: string): SpanLabel => (LABELS.has(kind) ? kind : 'ACCOUNT') as SpanLabel;

/** The labelled spans of one imported row's narration, for the vault's records. */
export function narrationSpans(c: Classification, row: ImportedRow, narrationCol: number): Span[] {
  return c.findings
    .filter((f) => f.row === row.row - 1 && f.col === narrationCol && f.cls === 'direct_identifier')
    .map((f) => ({ start: f.start, end: f.end, label: labelOf(f.kind) }));
}

const NO_SPANS: Span[] = Object.freeze([]) as unknown as Span[];

/**
 * Classifies a statement one row at a time, so a very large file never has to be held in memory.
 * It gives the same answers as classifyStatement (a test checks that), except that:
 *  - spans are found in the narration as it is stored (spaces tidied), not in the raw cell;
 *  - only the first `findingRows` rows keep their findings, which is all a preview needs;
 *  - the on-device model can be held back and run afterwards on the rows that matter most.
 */
export class StatementClassifier {
  readonly columns: ColumnProfile[];
  readonly findings: CellFinding[] = [];
  private textColumns: ColumnProfile[];
  private byLayer: Record<Layer, number> = { validators: 0, names: 0, model: 0, columns: 0 };
  private direct = new Set<string>();
  private distinctCapped = false;
  modelRows = 0;

  private header: Header;
  private tagger: Tagger | undefined;
  private findingRows: number;
  private maxDistinct: number;

  /** `sample` is the header row followed by the first rows of data, which is what profiles the columns. */
  constructor(header: Header, sample: string[][], tagger?: Tagger, findingRows = 300, maxDistinct = 500_000) {
    this.header = header;
    this.tagger = tagger;
    this.findingRows = findingRows;
    this.maxDistinct = maxDistinct;
    this.columns = profileColumns(sample, { ...header, index: 0 });
    this.textColumns = this.columns.filter((p) => p.cls === 'direct_identifier' || p.col === header.columns.ref);
  }

  private count(kind: string, text: string, cls: SensitivityClass, layer: Layer): void {
    this.byLayer[layer]++;
    if (cls !== 'direct_identifier') return;
    if (this.direct.size >= this.maxDistinct) { this.distinctCapped = true; return; }
    this.direct.add(`${kind}\u0000${text}`);
  }

  /** The labels for this row's narration. The row's findings are kept only while it is near the top. */
  classifyRow(r: ImportedRow): Span[] {
    let labels: Span[] | null = null;
    const keep = r.row <= this.findingRows;
    for (const p of this.textColumns) {
      const isNarration = p.col === this.header.columns.narration;
      const text = isNarration ? r.narration : (r.raw[p.col] ?? '');
      if (!text) continue;
      for (const s of spansIn(text, p.col === this.header.columns.ref, this.tagger)) {
        const word = text.slice(s.start, s.end);
        this.count(s.kind, word, s.cls, s.layer);
        if (s.layer === 'model') this.modelRows++;
        if (keep) {
          this.findings.push({ row: r.row - 1, col: p.col, start: s.start, end: s.end, text: word, kind: s.kind, cls: s.cls, layer: s.layer, confidence: s.confidence, reason: s.reason });
        }
        if (isNarration && s.cls === 'direct_identifier') (labels ??= []).push({ start: s.start, end: s.end, label: labelOf(s.kind) });
      }
    }
    return labels ?? NO_SPANS;
  }

  /**
   * Runs the on-device model over the most recent rows, which are the ones a summary could send,
   * and adds what it finds to their labels. Rows with no person or salary cue are skipped, since
   * the model cannot report anything there. `step` is called between batches so a page can stay
   * responsive. Returns how many rows the model looked at.
   */
  async addModel(
    txns: { date: string; narration: string; spans: Span[] }[], tagger: Tagger, maxRows: number,
    step: (done: number, of: number) => Promise<void | 'stop'> = async () => {},
  ): Promise<{ looked: number; candidates: number }> {
    // Finding the rows that could hold a name means looking at every row, so it is done in short
    // stretches with a turn given back in between, and without sorting a million rows when they
    // are already in date order, which a statement nearly always is.
    const candidates: number[] = [];
    let ascending = true;
    let prev = '';
    let t0 = performance.now();
    for (let i = 0; i < txns.length; i++) {
      const t = txns[i]!;
      if (hasNameCue(t.narration)) {
        candidates.push(i);
        if (t.date < prev) ascending = false;
        prev = t.date;
      }
      if ((i & 0x1fff) === 0 && performance.now() - t0 > 10) {
        if ((await step(0, 1)) === 'stop') return { looked: 0, candidates: candidates.length };
        t0 = performance.now();
      }
    }
    const chosen = ascending
      ? candidates.slice(-maxRows).reverse()
      : candidates.sort((a, b) => (txns[a]!.date < txns[b]!.date ? 1 : txns[a]!.date > txns[b]!.date ? -1 : b - a)).slice(0, maxRows);
    t0 = performance.now();
    let n = 0;
    for (const i of chosen) {
      n++;
      const t = txns[i]!;
      const found = spansIn(t.narration, false, tagger);
      const model = found.filter((s) => s.layer === 'model');
      if (model.length > 0) {
        t.spans = found.filter((s) => s.cls === 'direct_identifier').map((s) => ({ start: s.start, end: s.end, label: labelOf(s.kind) }));
        for (const s of model) this.count(s.kind, t.narration.slice(s.start, s.end), s.cls, 'model');
        this.modelRows += model.length;
      }
      if (performance.now() - t0 > 12) {
        if ((await step(n, chosen.length)) === 'stop') break;
        t0 = performance.now();
      }
    }
    return { looked: chosen.length, candidates: candidates.length };
  }

  result(): Classification {
    const byKind: Record<string, number> = {};
    for (const k of this.direct) {
      const kind = k.split('\u0000')[0]!;
      byKind[kind] = (byKind[kind] ?? 0) + 1;
    }
    const byLayer = { ...this.byLayer };
    byLayer.columns = this.columns.filter((p) => p.cls !== 'non_sensitive' && p.layer === 'columns').length;
    return {
      columns: this.columns, findings: this.findings,
      summary: {
        directValues: this.direct.size,
        quasiColumns: this.columns.filter((p) => p.cls === 'quasi_identifier').length,
        sensitiveColumns: this.columns.filter((p) => p.cls === 'sensitive_attribute').length,
        byLayer, byKind,
      },
    };
  }

  get distinctLimitReached(): boolean { return this.distinctCapped; }

  /** The distinct identifiers found, so several statements can be counted together. */
  get directKeys(): ReadonlySet<string> { return this.direct; }
}
