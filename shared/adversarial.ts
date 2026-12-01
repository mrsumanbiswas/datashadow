import { detect } from './detect.ts';

export interface AdversarialCases {
  found: { name: string; text: string; expect: [string, string][] }[];
  clean: { name: string; text: string }[];
  gaps: { name: string; text: string; why: string }[];
}

export interface AdversarialResult {
  /** Identifiers that were expected and found exactly, out of those expected. */
  foundExpected: number;
  expectedTotal: number;
  /** Detections the rules made that were not expected (false alarms). */
  unexpected: number;
  /** Lines with no identifier that stayed quiet, out of all such lines. */
  cleanQuiet: number;
  cleanTotal: number;
  /** Known gaps still not caught: the rule layer's honest limits. */
  gapsStillMissed: number;
  gapsTotal: number;
  missed: string[];
}

/** Runs the rule detector on the hand-written cases. Deterministic. */
export function evaluateAdversarial(cases: AdversarialCases): AdversarialResult {
  let foundExpected = 0;
  let expectedTotal = 0;
  let unexpected = 0;
  const missed: string[] = [];
  for (const c of cases.found) {
    const got = detect(c.text).map((d) => `${d.kind}|${d.text}`);
    const want = c.expect.map(([k, t]) => `${k}|${t}`);
    expectedTotal += want.length;
    for (const w of want) {
      if (got.includes(w)) foundExpected++;
      else missed.push(`${c.name}: ${w}`);
    }
    unexpected += got.filter((g) => !want.includes(g)).length;
  }
  let cleanQuiet = 0;
  for (const c of cases.clean) if (detect(c.text).length === 0) cleanQuiet++;
  const gapsStillMissed = cases.gaps.filter((g) => detect(g.text).length === 0).length;
  return {
    foundExpected, expectedTotal, unexpected, cleanQuiet, cleanTotal: cases.clean.length,
    gapsStillMissed, gapsTotal: cases.gaps.length, missed,
  };
}
