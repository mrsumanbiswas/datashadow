import { describe, expect, it } from 'vitest';
import { evaluateAdversarial, type AdversarialCases } from '@shared/adversarial.ts';
import { detect } from '@shared/detect.ts';
import casesJson from '../../../shared/adversarial-cases.json';

/**
 * Hand-written cases modelled on real bank statement narrations (not produced by our
 * generator), so the detector is checked on inputs it was not built around. The same file
 * feeds the Evaluation page. `gaps` lists what the rule layer is known NOT to catch; the
 * test fails if one starts being caught so the list stays honest.
 */
const cases = casesJson as unknown as AdversarialCases;

describe('adversarial narrations', () => {
  it.each(cases.found)('finds identifiers in: $name', ({ text, expect: want }) => {
    expect(detect(text).map((d) => [d.kind, d.text])).toEqual(want);
  });

  it.each(cases.clean)('stays quiet on: $name', ({ text }) => {
    expect(detect(text).map((d) => [d.kind, d.text])).toEqual([]);
  });

  it.each(cases.gaps)('known gap (not caught): $name', ({ text }) => {
    expect(detect(text)).toEqual([]);
  });

  it('prefers recall: a bare transaction number shaped like a mobile is still flagged', () => {
    // Accepted trade-off. A 10-digit number starting 6-9 is far more often a phone than a reference.
    expect(detect('TXN 9123456789').map((d) => d.kind)).toEqual(['PHONE']);
  });

  it('summarises to the numbers shown on the Evaluation page', () => {
    expect(evaluateAdversarial(cases)).toEqual({
      foundExpected: 21, expectedTotal: 21, unexpected: 0, cleanQuiet: 15, cleanTotal: 15, gapsStillMissed: 5, gapsTotal: 5, missed: [],
    });
  });
});
