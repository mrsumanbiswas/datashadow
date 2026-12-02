import type { ExtraSpan } from './transform.ts';

export interface NameCase {
  text: string;
  spans: [number, number, 'PERSON' | 'ORG'][];
}

export interface NameScore {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
}

export interface NamesResult {
  PERSON: NameScore;
  ORG: NameScore;
  /** Lines with nothing sensitive that were left alone, out of all such lines. */
  cleanQuiet: number;
  cleanTotal: number;
}

const score = (tp: number, fp: number, fn: number): NameScore => ({
  tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1,
});

/** Exact-match span scores for any tagger, so the model and the names list are held to the same cases. */
export function evaluateNames(cases: NameCase[], tagFn: (text: string) => ExtraSpan[]): NamesResult {
  const counts = { PERSON: [0, 0, 0], ORG: [0, 0, 0] } as Record<'PERSON' | 'ORG', [number, number, number]>;
  let cleanQuiet = 0;
  let cleanTotal = 0;
  for (const c of cases) {
    const got = tagFn(c.text).filter((s) => s.kind === 'PERSON' || s.kind === 'ORG');
    for (const kind of ['PERSON', 'ORG'] as const) {
      const want = new Set(c.spans.filter((s) => s[2] === kind).map((s) => `${s[0]}:${s[1]}`));
      const have = new Set(got.filter((s) => s.kind === kind).map((s) => `${s.start}:${s.end}`));
      for (const w of want) if (have.has(w)) counts[kind][0]++; else counts[kind][2]++;
      for (const h of have) if (!want.has(h)) counts[kind][1]++;
    }
    if (c.spans.length === 0) {
      cleanTotal++;
      if (got.length === 0) cleanQuiet++;
    }
  }
  return { PERSON: score(...counts.PERSON), ORG: score(...counts.ORG), cleanQuiet, cleanTotal };
}
