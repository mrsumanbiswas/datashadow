import { describe, expect, it } from 'vitest';
import { tagNames } from '@shared/gazetteer.ts';
import { evaluateNames, type NameCase } from '@shared/names-eval.ts';
import { Tagger, type TaggerFile } from '@shared/tagger.ts';
import casesJson from '../../../shared/names-eval-cases.json';
import metrics from '../../../eval/results/tagger.json';
import modelJson from '../../public/model/tagger.json';

const file = modelJson as unknown as TaggerFile;
const tagger = new Tagger(file);
const cases = (casesJson as unknown as { cases: NameCase[] }).cases;

describe('the shipped model file', () => {
  it('is tiny', () => {
    expect(JSON.stringify(modelJson).length).toBeLessThan(200_000);
    expect(file.hidden).toBe(64);
    expect(file.layers).toBe(2);
  });
  it('agrees with the Python reference on every exported vector', () => {
    expect(file.vectors!.length).toBeGreaterThanOrEqual(8);
    for (const v of file.vectors!) {
      expect(tagger.tag(v.text), v.text).toBe(v.tags);
      const logits = tagger.logits(v.text);
      v.logits_first.forEach((row, i) => row.forEach((x, k) => expect(Math.abs(logits[i]![k]! - x)).toBeLessThan(2e-3)));
    }
  });
  it('is deterministic and handles empty input', () => {
    expect(tagger.tag('UPI/PRIYA/p@ybl/1')).toBe(tagger.tag('UPI/PRIYA/p@ybl/1'));
    expect(tagger.logits('')).toEqual([]);
    expect(tagger.spans('')).toEqual([]);
    expect(tagger.tag('é😀')).toHaveLength(3); // unknown characters do not break it
  });
  it('gives one tag per character', () => {
    for (const t of ['NEFT/LANDLORD NEHA/RENT NOV', 'x', '   ']) expect(tagger.tag(t)).toHaveLength(t.length);
  });
});

describe('what it finds, spans trimmed of punctuation', () => {
  it('finds a name and an employer where the layout is familiar', () => {
    const s = 'UPI/KAVISH/kavish@okaxis/123456789';
    expect(tagger.spans(s).map((x) => [s.slice(x.start, x.end), x.kind])).toContainEqual(['KAVISH', 'PERSON']);
    const e = 'NEFT HAZELNUT ANALYTICS PVT LTD SALARY';
    expect(tagger.spans(e).some((x) => x.kind === 'ORG' && e.slice(x.start, x.end).includes('HAZELNUT'))).toBe(true);
  });
  it('leaves an ordinary merchant line alone', () => {
    expect(tagger.spans('ZOMATO ORDER 9981')).toEqual([]);
    expect(tagger.spans('ATM WDL KOCHI 4821')).toEqual([]);
  });
});

describe('measured against hand-written narrations it was not built around', () => {
  const model = evaluateNames(cases, (t) => tagger.spans(t));
  const list = evaluateNames(cases, tagNames);

  it('finds most people, including names no list knows', () => {
    expect(model.PERSON.recall).toBeGreaterThanOrEqual(0.75);
    expect(model.PERSON.precision).toBeGreaterThanOrEqual(0.85);
  });
  it('beats the names list by a wide margin on people', () => {
    expect(model.PERSON.recall).toBeGreaterThan(list.PERSON.recall + 0.4);
  });
  it('finds employers, which the list cannot', () => {
    expect(list.ORG.recall).toBe(0);
    expect(model.ORG.recall).toBeGreaterThanOrEqual(0.7);
  });
  it('keeps false alarms on ordinary lines rare', () => {
    expect(model.cleanQuiet).toBeGreaterThanOrEqual(model.cleanTotal - 1);
  });
  it('states its own limit: names unlike its training are missed', () => {
    const s = 'UPI/ZYGMUNT/zyg@paytm/2';
    expect(tagger.spans(s).some((x) => s.slice(x.start, x.end) === 'ZYGMUNT')).toBe(false);
  });
});

describe('the recorded training evaluation', () => {
  it('was run after int8 quantisation, on names and layouts it never trained on', () => {
    const sets = (metrics as unknown as { sets: Record<string, { model_int8: { P: { recall: number }; G: { recall: number } }; model_coverage: { char_recall: number; overreach: number } }> }).sets;
    expect(sets.val!.model_int8.P.recall).toBeGreaterThan(0.95);
    expect(sets.test_formats!.model_int8.P.recall).toBeGreaterThan(0.9);
    expect(sets.test_formats!.model_coverage.char_recall).toBeGreaterThan(0.99);
    expect(sets.val!.model_coverage.overreach).toBeLessThan(0.02);
  });
});
