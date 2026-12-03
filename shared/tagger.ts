import type { ExtraSpan } from './transform.ts';
import { COMMON, COMPANY_SUFFIX, COMPANY_WORDS, isCommon, PERSON_CUES, SALARY_CUES } from './vocab.ts';

/**
 * The on-device name and employer tagger: a character-level bidirectional GRU with int8
 * weights, run in plain TypeScript with no ML runtime. Every character gets one of three
 * tags (nothing sensitive, a person's name, an employer). It is the second detection layer's
 * model; the names list is the fallback when the model is not loaded.
 *
 * The arithmetic is the same as the Python reference in data/ner/train.py, and a test
 * checks the two agree on exported vectors.
 */
export interface TaggerFile {
  version: number;
  tags: string;
  chars: string;
  embedding: number;
  hidden: number;
  layers: number;
  tensors: Record<string, { shape: number[]; scale: number; data: string }>;
  vectors?: { text: string; tags: string; logits_first: number[][] }[];
}

function decode(t: { shape: number[]; scale: number; data: string }): Float32Array {
  const bin = atob(t.data);
  const out = new Float32Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    const b = bin.charCodeAt(i);
    out[i] = (b > 127 ? b - 256 : b) * t.scale;
  }
  return out;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** True when a line could contain a person's name or an employer, going by the words in it. */
export function hasNameCue(text: string): boolean {
  for (const m of text.matchAll(/[A-Za-z]+/g)) {
    const w = m[0].toUpperCase();
    if (PERSON_CUES.has(w) || SALARY_CUES.has(w)) return true;
  }
  return false;
}

export class Tagger {
  readonly hidden: number;
  readonly layers: number;
  private readonly emb: Float32Array;
  private readonly embDim: number;
  private readonly w: Record<string, Float32Array>;
  private readonly index = new Map<string, number>();
  private readonly tags: string;

  constructor(file: TaggerFile) {
    this.hidden = file.hidden;
    this.layers = file.layers;
    this.embDim = file.embedding;
    this.tags = file.tags;
    this.w = Object.fromEntries(Object.entries(file.tensors).map(([k, t]) => [k, decode(t)]));
    this.emb = this.w['emb.weight']!;
    [...file.chars].forEach((c, i) => this.index.set(c, i + 2));
  }

  private direction(x: Float32Array[], reverse: boolean, prefix: string): Float32Array[] {
    const H = this.hidden;
    const wi = this.w[`weight_ih_${prefix}`]!;
    const wh = this.w[`weight_hh_${prefix}`]!;
    const bi = this.w[`bias_ih_${prefix}`]!;
    const bh = this.w[`bias_hh_${prefix}`]!;
    const inDim = x[0]!.length;
    const T = x.length;
    const out: Float32Array[] = new Array(T);
    let h = new Float32Array(H);
    const gi = new Float32Array(3 * H);
    const gh = new Float32Array(3 * H);
    for (let step = 0; step < T; step++) {
      const t = reverse ? T - 1 - step : step;
      const xt = x[t]!;
      for (let r = 0; r < 3 * H; r++) {
        let a = bi[r]!;
        const ro = r * inDim;
        for (let c = 0; c < inDim; c++) a += wi[ro + c]! * xt[c]!;
        gi[r] = a;
        let b = bh[r]!;
        const so = r * H;
        for (let c = 0; c < H; c++) b += wh[so + c]! * h[c]!;
        gh[r] = b;
      }
      const next = new Float32Array(H);
      for (let k = 0; k < H; k++) {
        const r = sigmoid(gi[k]! + gh[k]!);
        const z = sigmoid(gi[H + k]! + gh[H + k]!);
        const n = Math.tanh(gi[2 * H + k]! + r * gh[2 * H + k]!);
        next[k] = (1 - z) * n + z * h[k]!;
      }
      h = next;
      out[t] = h;
    }
    return out;
  }

  /** Per-character logits, one row of three numbers for each character. */
  logits(text: string): number[][] {
    const T = text.length;
    if (T === 0) return [];
    let x: Float32Array[] = [];
    for (let i = 0; i < T; i++) {
      const id = this.index.get(text[i]!) ?? 1;
      x.push(this.emb.subarray(id * this.embDim, (id + 1) * this.embDim));
    }
    for (let l = 0; l < this.layers; l++) {
      const f = this.direction(x, false, `l${l}`);
      const b = this.direction(x, true, `l${l}_reverse`);
      x = f.map((row, t) => {
        const cat = new Float32Array(2 * this.hidden);
        cat.set(row, 0);
        cat.set(b[t]!, this.hidden);
        return cat;
      });
    }
    const ow = this.w['out.weight']!;
    const ob = this.w['out.bias']!;
    const dim = 2 * this.hidden;
    const nTags = this.tags.length;
    return x.map((row) => {
      const out: number[] = [];
      for (let k = 0; k < nTags; k++) {
        let a = ob[k]!;
        for (let c = 0; c < dim; c++) a += ow[k * dim + c]! * row[c]!;
        out.push(a);
      }
      return out;
    });
  }

  /** One tag character per input character. */
  tag(text: string): string {
    return this.logits(text).map((row) => this.tags[row.indexOf(Math.max(...row))]!).join('');
  }

  /** The model's character-level runs, trimmed of edge punctuation. Unfiltered. */
  rawSpans(text: string): ExtraSpan[] {
    const tags = this.tag(text);
    const out: ExtraSpan[] = [];
    let start = -1;
    let cls = 'O';
    const flush = (end: number) => {
      if (start < 0) return;
      let s = start;
      let e = end;
      while (s < e && !/[A-Za-z0-9]/.test(text[s]!)) s++;
      while (e > s && !/[A-Za-z0-9]/.test(text[e - 1]!)) e--;
      if (e - s >= 2) out.push({ start: s, end: e, kind: cls === 'P' ? 'PERSON' : 'ORG' });
      start = -1;
    };
    for (let i = 0; i <= tags.length; i++) {
      const c = i < tags.length ? tags[i]! : 'O';
      if (c !== cls) {
        if (cls !== 'O') flush(i);
        if (c !== 'O') start = i;
        cls = c;
      }
    }
    return out;
  }

  /**
   * Names and employers, decided word by word and then checked against ordinary vocabulary.
   *
   * The network works on characters and is confident about shapes ("a capitalised word after a
   * slash") more than about meaning, so its raw runs split words and flag things like INDIA or
   * CASH. Three rules turn its proposals into answers:
   *  - a word is flagged only if most of its letters were, and then it is flagged whole;
   *  - a person needs a person-to-person cue in the line (UPI, NEFT, TO, MR, ...) and is dropped
   *    when every word in it is ordinary banking, place or brand vocabulary;
   *  - an employer is only reported on a salary line, trimmed of cue words, and needs at least
   *    one word that is not ordinary vocabulary.
   */
  spans(text: string): ExtraSpan[] {
    // Without a person cue or a salary cue the rules below drop everything the network says, so
    // there is no reason to run it. This returns exactly what spansFull would, much faster.
    if (!hasNameCue(text)) return [];
    return this.spansFull(text);
  }

  /** The same answer as spans, always running the network first. Kept so the shortcut can be tested. */
  spansFull(text: string): ExtraSpan[] {
    const tags = this.tag(text);
    const toks = [...text.matchAll(/[A-Za-z]+/g)].map((m) => {
      const start = m.index!;
      const end = start + m[0].length;
      let p = 0;
      let g = 0;
      for (let i = start; i < end; i++) {
        if (tags[i] === 'P') p++;
        else if (tags[i] === 'G') g++;
      }
      const n = end - start;
      return { word: m[0].toUpperCase(), start, end, fp: p / n, fg: g / n, cls: 'O' as 'O' | 'P' | 'G' };
    });
    for (const t of toks) t.cls = t.fp >= 0.5 && t.fp >= t.fg ? 'P' : t.fg >= 0.5 ? 'G' : 'O';
    // A word that is only partly tagged but sits next to a tagged word of the same kind belongs to it.
    for (let pass = 0; pass < 2; pass++) {
      toks.forEach((t, i) => {
        if (t.cls !== 'O') return;
        for (const nb of [toks[i - 1], toks[i + 1]]) {
          if (!nb || nb.cls === 'O') continue;
          const gap = i > 0 && nb === toks[i - 1] ? text.slice(nb.end, t.start) : text.slice(t.end, nb.start);
          if (gap !== ' ') continue;
          if ((nb.cls === 'P' ? t.fp : t.fg) >= 0.3) t.cls = nb.cls;
        }
      });
    }

    const upper = new Set(toks.map((t) => t.word));
    const hasCue = (cues: Set<string>) => [...upper].some((w) => cues.has(w));
    const person = hasCue(PERSON_CUES);
    const salary = hasCue(SALARY_CUES);
    // With no salary cue there is no employer to find, so an "employer" word touching a name is
    // the rest of the name (a surname the model took for a company).
    if (!salary) {
      for (let pass = 0; pass < 3; pass++) {
        toks.forEach((t, i) => {
          if (t.cls !== 'G') return;
          const near = (nb: (typeof toks)[number] | undefined, gap: string) => nb?.cls === 'P' && gap === ' ';
          if (near(toks[i - 1], i > 0 ? text.slice(toks[i - 1]!.end, t.start) : '') || near(toks[i + 1], i + 1 < toks.length ? text.slice(t.end, toks[i + 1]!.start) : '')) t.cls = 'P';
        });
      }
    }

    const out: ExtraSpan[] = [];
    let i = 0;
    while (i < toks.length) {
      const cls = toks[i]!.cls;
      if (cls === 'O') { i++; continue; }
      let j = i;
      while (j + 1 < toks.length && toks[j + 1]!.cls === cls && text.slice(toks[j]!.end, toks[j + 1]!.start) === ' ') j++;
      const run = toks.slice(i, j + 1);
      i = j + 1;

      if (cls === 'P') {
        if (!person) continue;
        // Honorifics and relationship words are not part of the name.
        let a = 0;
        let b = run.length;
        while (a < b && (PERSON_CUES.has(run[a]!.word) || COMMON.has(run[a]!.word))) a++;
        while (b > a && (PERSON_CUES.has(run[b - 1]!.word) || COMMON.has(run[b - 1]!.word))) b--;
        const name = run.slice(a, b);
        if (name.length === 0 || name.every((t) => isCommon(t.word) || t.word.length < 3)) continue;
        out.push({ start: name[0]!.start, end: name[name.length - 1]!.end, kind: 'PERSON' });
      } else {
        if (!salary) continue;
        let a = 0;
        let b = run.length;
        const cue = (w: string) => COMMON.has(w) && !COMPANY_WORDS.has(w) && !COMPANY_SUFFIX.has(w);
        while (a < b && cue(run[a]!.word)) a++;
        while (b > a && cue(run[b - 1]!.word)) b--;
        const org = run.slice(a, b);
        const distinctive = org.some((t) => !isCommon(t.word) && !COMPANY_SUFFIX.has(t.word) && !COMPANY_WORDS.has(t.word));
        if (!distinctive) continue;
        out.push({ start: org[0]!.start, end: org[org.length - 1]!.end, kind: 'ORG' });
      }
    }
    return out;
  }
}
