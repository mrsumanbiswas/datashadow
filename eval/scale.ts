/**
 * A very large statement through the real import pipeline, scored against its ground truth.
 *
 *   python3 -m gen.big --rows 1000000 --out out/big/big_1m.csv --labels out/big/big_1m.labels.jsonl   (in data/)
 *   node --expose-gc eval/scale.ts [statement.csv] [labels.jsonl]
 *
 * It reads the file in 64 KB pieces exactly as the browser does, builds every transaction with
 * its sensitive spans labelled by the rules and the names list, and then checks those labels
 * against the generator's own. The on-device model is scored on a sample of rows, because it is
 * the slow part, and its speed is measured on the latest rows, which is where the app runs it.
 *
 * The data is synthetic and its formats are the ones the generator writes, so these numbers say
 * how the pipeline behaves at scale, not how it would score on a stranger's real statement.
 * The people and employers in it are ones the model never trained on.
 * Writes eval/results/scale.json.
 */
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { StatementStream } from '../shared/importstream.ts';
import { spansIn } from '../shared/sensitivity.ts';
import { Tagger, type TaggerFile } from '../shared/tagger.ts';

const csvPath = process.argv[2] ?? new URL('../data/out/big/big_1m.csv', import.meta.url).pathname;
const labelPath = process.argv[3] ?? csvPath.replace(/\.csv$/, '.labels.jsonl');
const tagger = new Tagger(JSON.parse(readFileSync(new URL('../web/public/model/tagger.json', import.meta.url), 'utf8')) as TaggerFile);

type Gold = [string, number, number][];
const gold = new Map<number, Gold>();
for (const line of readFileSync(labelPath, 'utf8').split('\n')) {
  if (!line) continue;
  const d = JSON.parse(line) as { id: number; spans: Gold };
  gold.set(d.id, d.spans);
}

const KINDS = ['PERSON', 'ORG', 'UPI_ID', 'PHONE', 'PAN', 'AADHAAR', 'CARD', 'EMAIL', 'ACCOUNT'];
interface Tally { tp: number; fp: number; fn: number; masked: number }
const newTally = (): Record<string, Tally> => Object.fromEntries(KINDS.map((k) => [k, { tp: 0, fp: 0, fn: 0, masked: 0 }]));
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** A prediction is right if it is the same kind and covers at least half of a labelled span, and half of itself is inside it. */
function score(tally: Record<string, Tally>, truth: Gold, got: { kind: string; start: number; end: number }[]) {
  const used = new Set<number>();
  for (const g of truth) {
    const hit = got.findIndex((p, i) => !used.has(i) && p.kind === g[0] && overlap(p.start, p.end, g[1], g[2]) >= 0.5 * (g[2] - g[1]) && overlap(p.start, p.end, g[1], g[2]) >= 0.5 * (p.end - p.start));
    if (hit >= 0) { used.add(hit); tally[g[0]]!.tp++; } else tally[g[0]]!.fn++;
    // Masked is what protection depends on: some detection covers it, whatever it was called.
    if (got.some((p) => overlap(p.start, p.end, g[1], g[2]) >= 0.5 * (g[2] - g[1]))) tally[g[0]]!.masked++;
  }
  got.forEach((p, i) => { if (!used.has(i) && tally[p.kind]) tally[p.kind]!.fp++; });
}

const rules = newTally();
const sample: { narration: string; truth: Gold }[] = [];
let rows = 0, unlabelled = 0, flaggedUnlabelled = 0;

const bytes = statSync(csvPath).size;
const stream = new StatementStream({
  inspect: (r, spans) => {
    rows++;
    if (!/^\d{16}$/.test(r.ref)) return;
    const id = Number(r.ref.slice(0, 7));
    const truth = gold.get(id) ?? [];
    score(rules, truth, spans.map((s) => ({ kind: s.label, start: s.start, end: s.end })));
    if (truth.length === 0) { unlabelled++; if (spans.length > 0) flaggedUnlabelled++; }
    if (id % 200 === 0) sample.push({ narration: r.narration, truth });
  },
});

(globalThis as { gc?: () => void }).gc?.();
const t0 = performance.now();
const decoder = new StringDecoder('utf8');
let peakRss = 0;
await new Promise<void>((resolve, reject) => {
  const input = createReadStream(csvPath, { highWaterMark: 1 << 16 });
  input.on('data', (b) => { stream.push(decoder.write(b as Buffer)); if (rows % 50_000 < 100) peakRss = Math.max(peakRss, process.memoryUsage().rss); });
  input.on('end', () => resolve());
  input.on('error', reject);
});
stream.push(decoder.end());
const out = stream.finish();
if ('error' in out) throw new Error(out.error);
const readMs = performance.now() - t0;
(globalThis as { gc?: () => void }).gc?.();
const mem = process.memoryUsage();

// The model on a sample: rules alone against rules plus the model, on the same rows.
const rulesOnly = newTally();
const withModel = newTally();
const mt0 = performance.now();
for (const s of sample) {
  const toGot = (arr: ReturnType<typeof spansIn>) => arr.filter((x) => x.cls === 'direct_identifier').map((x) => ({ kind: x.kind, start: x.start, end: x.end }));
  score(rulesOnly, s.truth, toGot(spansIn(s.narration, false)));
  score(withModel, s.truth, toGot(spansIn(s.narration, false, tagger)));
}
const sampleMs = performance.now() - mt0;

// How long the model takes on the rows the app runs it on: the latest ones that could hold a name.
const mt1 = performance.now();
const ran = await out.classifier.addModel(out.transactions, tagger, 1000);   // the same budget the app uses on a large file
const latestMs = performance.now() - mt1;

const prf = (t: Tally) => {
  const p = t.tp + t.fp ? t.tp / (t.tp + t.fp) : 1, r = t.tp + t.fn ? t.tp / (t.tp + t.fn) : 1;
  const sensitive = t.tp + t.fn;
  return { ...t, precision: +p.toFixed(4), recall: +r.toFixed(4), f1: +(p + r ? (2 * p * r) / (p + r) : 0).toFixed(4), maskedShare: +(sensitive ? t.masked / sensitive : 1).toFixed(4) };
};
const table = (t: Record<string, Tally>) => Object.fromEntries(KINDS.map((k) => [k, prf(t[k]!)]));

const result = {
  note: 'Synthetic statement from gen/big.py, read through the real single-pass import in 64 KB pieces. People and employers are ones the on-device model never trained on. Formats are the ones the generator writes, so this shows behaviour at scale, not accuracy on a stranger\'s real statement.',
  file: { megabytes: +(bytes / 1048576).toFixed(1), rows, transactions: out.transactions.length, skipped: out.skippedCount },
  speed: { readMs: Math.round(readMs), rowsPerSecond: Math.round(rows / (readMs / 1000)), megabytesPerSecond: +(bytes / 1048576 / (readMs / 1000)).toFixed(1) },
  memory: { heapUsedMB: Math.round(mem.heapUsed / 1048576), peakRssMB: Math.round(Math.max(peakRss, mem.rss) / 1048576) },
  rulesAndNamesList: { scoredAgainstGroundTruth: rows, perKind: table(rules), unlabelledRows: unlabelled, unlabelledRowsFlagged: flaggedUnlabelled },
  modelSample: { rows: sample.length, rulesAndList: table(rulesOnly), rulesListAndModel: table(withModel), msPerRowWithModel: +(sampleMs / sample.length / 2).toFixed(2) },
  modelOnLatest: { rowsChecked: ran.looked, rowsThatCouldHoldAName: ran.candidates, ms: Math.round(latestMs), msPerRow: +(latestMs / Math.max(1, ran.looked)).toFixed(2) },
};
writeFileSync(new URL('./results/scale.json', import.meta.url), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify({ file: result.file, speed: result.speed, memory: result.memory, modelOnLatest: result.modelOnLatest }, null, 1));
for (const k of KINDS) { const r = result.rulesAndNamesList.perKind[k]!; console.log(k.padEnd(8), 'P', String(r.precision).padEnd(7), 'R', String(r.recall).padEnd(7), 'masked', String(r.maskedShare).padEnd(7), `tp ${r.tp} fp ${r.fp} fn ${r.fn}`); }
console.log('unlabelled rows flagged:', flaggedUnlabelled, 'of', unlabelled);
console.log('model sample, people  rules+list:', JSON.stringify({ p: result.modelSample.rulesAndList.PERSON!.precision, r: result.modelSample.rulesAndList.PERSON!.recall }), ' +model:', JSON.stringify({ p: result.modelSample.rulesListAndModel.PERSON!.precision, r: result.modelSample.rulesListAndModel.PERSON!.recall }));
