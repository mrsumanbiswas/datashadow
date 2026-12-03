import { describe, expect, it } from 'vitest';
import { tagNames } from '@shared/gazetteer.ts';
import { evaluateNames, type NameCase } from '@shared/names-eval.ts';
import { hasNameCue, Tagger, type TaggerFile } from '@shared/tagger.ts';
import casesJson from '../../../shared/names-eval-cases.json';
import metrics from '../../../eval/results/tagger.json';
import namesResults from '../../../eval/results/names.json';
import realistic1 from '../../../shared/names-eval-realistic.json';
import realistic2 from '../../../shared/names-eval-realistic-2.json';
import realistic3 from '../../../shared/names-eval-realistic-3.json';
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

describe('the word-level rules around the network', () => {
  it('leaves ordinary banking lines alone, even where the network guesses', () => {
    for (const line of [
      'UPI-AMAZON PAY INDIA-amazonpay@apl-412345678901-Order', 'ATM CASH WITHDRAWAL SBI ATM CHENNAI 0098',
      'ANNUAL MAINTENANCE CHARGES DEBIT CARD', 'ACH D- TATA CAPITAL FINANCIAL SERVICES-LOAN', 'CREDIT CARD BILL PAYMENT ICICI BANK LTD',
      'SELF TRANSFER TO SAVINGS', 'NETFLIX COM MUMBAI IN', 'AIR INDIA EXPRESS TICKET BOOKING', 'GST ON SERVICE CHARGES',
    ]) expect(tagger.spans(line), line).toEqual([]);
  });
  it('reports whole words, never fragments of them', () => {
    for (const line of ['NEFT/SOLOMON/SPLIT 4421', 'UPI/CR/430112345693/GURPREET SINGH/gurpreet@oksbi/Dues', 'NEFT/LANDLORD NEHA/RENT NOV']) {
      for (const s of tagger.spans(line)) {
        expect(line.slice(s.start, s.end), line).toMatch(/^[A-Za-z]+( [A-Za-z]+)*$/);
        expect(line[s.start - 1] ?? ' ', line).not.toMatch(/[A-Za-z]/);
        expect(line[s.end] ?? ' ', line).not.toMatch(/[A-Za-z]/);
      }
    }
  });
  it('reports an employer only on a salary line', () => {
    expect(tagger.spans('ZEPTO MARKETPLACE PVT LTD').some((s) => s.kind === 'ORG')).toBe(false);
    expect(tagger.spans('NEFT ZEPTO MARKETPLACE PVT LTD').some((s) => s.kind === 'ORG')).toBe(false);
    const line = 'SALARY NOV 2026 NEFT CR LUMINARY SOFTWARE PVT LTD';
    expect(tagger.spans(line).map((s) => line.slice(s.start, s.end))).toContain('LUMINARY SOFTWARE PVT LTD');
  });
  it('reports a person only where a payment to or from a person is plausible', () => {
    expect(tagger.spans('RAPIDO BIKE TAXI RIDE')).toEqual([]);
    const line = 'IMPS-P2A-430199887766-DEEPAK JOSHI-ICIC-FOOD';
    for (const s of tagger.spans(line)) expect(s.kind).toBe('PERSON');
  });
  it('does not silence a real person because of a word they share with a brand', () => {
    const line = 'UPI/CR/430112345693/RAJESH KUMAR/rajesh@okhdfcbank/Lunch';
    expect(tagger.spans(line).map((s) => line.slice(s.start, s.end))).toContain('RAJESH KUMAR');
  });
});

describe('on realistic narrations from several banks, scored with the rules in place', () => {
  const sets = namesResults as unknown as Record<string, { model: ReturnType<typeof evaluateNames>; raw_network: ReturnType<typeof evaluateNames>; names_list: ReturnType<typeof evaluateNames> }>;
  const live = (file: unknown) => evaluateNames((file as { cases: NameCase[] }).cases, (t) => tagger.spans(t));

  it('the recorded results match what the code gives now', () => {
    expect(live(realistic1)).toEqual(sets['realistic-1']!.model);
    expect(live(realistic2)).toEqual(sets['realistic-2']!.model);
    expect(live(realistic3)).toEqual(sets['realistic-3']!.model);
  });
  it('finds most people and every employer on the set it was never tuned against', () => {
    const m = sets['realistic-3']!.model;
    expect(m.PERSON.recall).toBeGreaterThanOrEqual(0.7);
    expect(m.PERSON.precision).toBeGreaterThanOrEqual(0.6);
    expect(m.ORG.recall).toBeGreaterThanOrEqual(0.8);
  });
  it('leaves nearly every ordinary line alone', () => {
    for (const id of ['realistic-1', 'realistic-2', 'realistic-3']) {
      const m = sets[id]!.model;
      expect(m.cleanQuiet / m.cleanTotal, id).toBeGreaterThanOrEqual(0.95);
    }
  });
  it('the rules are what make it usable: the raw network alone is not', () => {
    const raw = sets['realistic-3']!.raw_network;
    expect(raw.cleanQuiet / raw.cleanTotal).toBeLessThan(0.5);
    expect(sets['realistic-3']!.model.PERSON.precision).toBeGreaterThan(raw.PERSON.precision + 0.3);
  });
  it('beats the names list on people by a wide margin', () => {
    expect(sets['realistic-3']!.model.PERSON.recall).toBeGreaterThan(sets['realistic-3']!.names_list.PERSON.recall + 0.4);
  });
});

describe('the shortcut for lines with no cue', () => {
  const lines = (() => {
    const out: string[] = [];
    for (const set of [casesJson, realistic1, realistic2, realistic3]) for (const c of (set as unknown as { cases: NameCase[] }).cases) out.push(c.text);
    const words = ['UPI', 'NEFT', 'DR', 'CR', 'SALARY', 'RAJESH', 'KUMAR', 'ZOMATO', 'ORDER', 'BIGBASKET', 'TO', 'FROM', 'RENT', 'MR', 'AMAN', 'PVT', 'LTD', 'ATM', 'POS', 'INDIA', 'BANK', '4412', 'x@ybl'];
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 250; i++) out.push(Array.from({ length: 2 + Math.floor(rnd() * 6) }, () => words[Math.floor(rnd() * words.length)]).join(rnd() < 0.5 ? '/' : ' '));
    return out;
  })();

  it('never changes an answer', () => {
    for (const l of lines) expect(tagger.spans(l), l).toEqual(tagger.spansFull(l));
  }, 120_000);
  it('skips the network for lines that cannot hold a name', () => {
    expect(hasNameCue('ZOMATO ORDER 9981')).toBe(false);
    expect(hasNameCue('ATM WDL KOCHI 4821')).toBe(false);
    expect(hasNameCue('UPI/KAVISH/kavish@okaxis/1')).toBe(true);
    expect(hasNameCue('NEFT SALARY')).toBe(true);
  });
  it('is much faster on ordinary lines', () => {
    const plain = Array.from({ length: 300 }, (_, i) => `ZOMATO ORDER ${i} BIGBASKET DELIVERY`);
    const t0 = performance.now();
    for (const l of plain) tagger.spans(l);
    const fast = performance.now() - t0;
    const t1 = performance.now();
    for (const l of plain.slice(0, 30)) tagger.spansFull(l);
    const full = ((performance.now() - t1) / 30) * 300;
    expect(fast).toBeLessThan(full / 20);
  });
});
