/**
 * How well the on-device name and employer model finds names, scored the same way for the
 * raw network, the network plus the word-level rules (what the app uses), and the names list.
 *
 *   node eval/names.ts
 *
 * Four sets of hand-written narrations; see each file's note. Sets 1 and 2 were looked at while
 * the rules were built, so only set 3 and (partly) set 2 are held-out. Writes eval/results/names.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { tagNames } from '../shared/gazetteer.ts';
import { evaluateNames, type NameCase } from '../shared/names-eval.ts';
import { Tagger, type TaggerFile } from '../shared/tagger.ts';

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const tagger = new Tagger(read('../web/public/model/tagger.json') as TaggerFile);

const SETS = [
  { id: 'original', file: '../shared/names-eval-cases.json', seen: 'used while building the model and rules' },
  { id: 'realistic-1', file: '../shared/names-eval-realistic.json', seen: 'looked at while tuning the rules' },
  { id: 'realistic-2', file: '../shared/names-eval-realistic-2.json', seen: 'written before the rules; shares some brand names with the vocabulary list' },
  { id: 'realistic-3', file: '../shared/names-eval-realistic-3.json', seen: 'written last, scored once, never tuned against' },
] as const;

const out: Record<string, unknown> = {};
for (const s of SETS) {
  const cases = (read(s.file) as { cases: NameCase[] }).cases;
  out[s.id] = {
    note: s.seen,
    cases: cases.length,
    people: cases.reduce((n, c) => n + c.spans.filter((x) => x[2] === 'PERSON').length, 0),
    employers: cases.reduce((n, c) => n + c.spans.filter((x) => x[2] === 'ORG').length, 0),
    raw_network: evaluateNames(cases, (t) => tagger.rawSpans(t)),
    model: evaluateNames(cases, (t) => tagger.spans(t)),
    names_list: evaluateNames(cases, tagNames),
  };
}
writeFileSync(new URL('./results/names.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
const f = (r: ReturnType<typeof evaluateNames>) =>
  `people P ${r.PERSON.precision.toFixed(2)} R ${r.PERSON.recall.toFixed(2)} | employers P ${r.ORG.precision.toFixed(2)} R ${r.ORG.recall.toFixed(2)} | quiet ${r.cleanQuiet}/${r.cleanTotal}`;
for (const s of SETS) {
  const r = out[s.id] as { raw_network: ReturnType<typeof evaluateNames>; model: ReturnType<typeof evaluateNames>; names_list: ReturnType<typeof evaluateNames> };
  console.log(`${s.id}\n  raw network ${f(r.raw_network)}\n  model       ${f(r.model)}\n  names list  ${f(r.names_list)}`);
}
console.log('wrote eval/results/names.json');
