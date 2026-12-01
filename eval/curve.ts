/**
 * Privacy against accuracy for the peer benchmark.
 *
 * What leaves the device is a noised vector of per-category monthly totals. Two things
 * are measured as epsilon (the noise parameter) changes:
 *
 *   privacy   An attacker who already knows every person's exact spending pattern for
 *             the month (for example from a leaked statement) tries to match each noised
 *             vector back to the right person by nearest neighbour. Lower is better.
 *   accuracy  How many percentile points the benchmark answer moves because of the
 *             noise, and how far the noised monthly total is from the truth.
 *
 * Run from the repository root:  node eval/curve.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { CATEGORIES, CLIPS, clippedCategoryTotals, noiseVector, seededRng, type Category, type CategoryVector } from '../shared/transform.ts';
import type { Txn } from '../shared/types.ts';

const MONTH = '2026-11';
const cohort = JSON.parse(readFileSync('server/cohort.json', 'utf8')) as { percentiles: Record<string, number[]> };
const all: Txn[] = readFileSync('data/out/transactions.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const byPerson = new Map<string, Txn[]>();
for (const t of all) (byPerson.get(t.person_id) ?? byPerson.set(t.person_id, []).get(t.person_id)!).push(t);
const ids = [...byPerson.keys()];
const N = ids.length;
const truth: CategoryVector[] = ids.map((id) => clippedCategoryTotals(byPerson.get(id)!, MONTH));

// Same rule as the server: how many cohort percentile values are at or below the value.
function percentile(cat: Category, v: number): number {
  const p = cohort.percentiles[cat]!;
  let lo = 0;
  let hi = p.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (p[mid]! > v) hi = mid;
    else lo = mid + 1;
  }
  return Math.max(0, Math.min(100, lo - 1));
}

// Distance in clip units, so a rupee of rent does not outweigh a rupee of entertainment.
function dist(a: CategoryVector, b: CategoryVector): number {
  let d = 0;
  for (const c of CATEGORIES) d += Math.abs(a[c] - b[c]) / CLIPS[c];
  return d;
}

const EPSILONS = [0.5, 1, 2, 5, 10, 20, 50, 1e9];
const rows: Record<string, number | string>[] = [];

console.log(`People: ${N}, month ${MONTH}. Random guess: ${(100 / N).toFixed(3)}%.\n`);
console.log('epsilon   attacker top-1   percentile error (points)   monthly total error');

for (const eps of EPSILONS) {
  const rng = seededRng(1234);
  let success = 0;
  let pctErr = 0;
  let totRel = 0;
  let cells = 0;
  for (let i = 0; i < N; i++) {
    const y = noiseVector(truth[i]!, eps, rng);
    let best = Infinity;
    let tied = 0;
    let trueIsBest = false;
    for (let j = 0; j < N; j++) {
      const d = dist(y, truth[j]!);
      if (d < best - 1e-9) { best = d; tied = 1; trueIsBest = j === i; }
      else if (Math.abs(d - best) <= 1e-9) { tied++; if (j === i) trueIsBest = true; }
    }
    success += trueIsBest ? 1 / tied : 0;
    for (const c of CATEGORIES) {
      pctErr += Math.abs(percentile(c, y[c]) - percentile(c, truth[i]![c]));
      cells++;
    }
    const tTrue = CATEGORIES.reduce((n, c) => n + truth[i]![c], 0);
    const tNoisy = CATEGORIES.reduce((n, c) => n + y[c], 0);
    totRel += tTrue > 0 ? Math.abs(tNoisy - tTrue) / tTrue : 0;
  }
  const row = { epsilon: eps >= 1e9 ? 'none' : eps, attackerTop1: +(success / N).toFixed(4), percentileErrorPoints: +(pctErr / cells).toFixed(2), monthlyTotalRelativeError: +(totRel / N).toFixed(3) };
  rows.push(row);
  console.log(`${String(row.epsilon).padEnd(9)} ${(100 * row.attackerTop1).toFixed(2).padStart(9)}%       ${String(row.percentileErrorPoints).padStart(14)}              ${(100 * row.monthlyTotalRelativeError).toFixed(0).padStart(5)}%`);
}

mkdirSync('eval/results', { recursive: true });
writeFileSync('eval/results/curve.json', JSON.stringify({ people: N, month: MONTH, randomGuess: 1 / N, rows }, null, 2) + '\n');
console.log('\nwrote eval/results/curve.json');
