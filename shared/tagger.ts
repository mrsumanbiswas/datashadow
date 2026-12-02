import type { ExtraSpan } from './transform.ts';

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

  /** Names and employers as spans, trimmed of edge punctuation. */
  spans(text: string): ExtraSpan[] {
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
}
