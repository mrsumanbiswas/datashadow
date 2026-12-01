import { describe, expect, it } from 'vitest';
import { detect } from '@shared/detect.ts';
import { scanPayload, sensitiveValuesOf } from '@shared/leak.ts';
import { CATEGORIES, seededRng } from '@shared/transform.ts';
import type { DemoVault } from '@shared/types.ts';
import demo from '../../public/demo/suman.json';
import { summaryLocal } from '../ops/local.ts';
import { buildBenchmark, buildSummary, finishSummary, latestMonthOf } from '../ops/protected.ts';

const vault = demo as DemoVault;
const txns = vault.transactions;
const sensitive = sensitiveValuesOf(vault);

describe('what the protected benchmark sends', () => {
  const month = latestMonthOf(txns);
  const req = buildBenchmark(txns, month, 5, seededRng(1));
  const body = JSON.stringify(req);

  it('is a fixed vector of every category plus the month and epsilon', () => {
    expect(month).toBe('2026-11');
    expect(Object.keys(req.categories).sort()).toEqual([...CATEGORIES].sort());
    expect(req.epsilon).toBe(5);
    expect(Object.keys(req).sort()).toEqual(['categories', 'epsilon', 'month']);
  });
  it('contains none of the known sensitive values', () => {
    expect(scanPayload(body, sensitive)).toEqual({ hits: [], bytes: 0 });
  });
  it('would pass the identifier firewall', () => {
    expect(detect(body)).toEqual([]);
  });
  it('differs from the true totals, because noise was added', () => {
    const noiseless = JSON.stringify(buildBenchmark(txns, month, 1e9, seededRng(1)).categories);
    expect(JSON.stringify(req.categories)).not.toBe(noiseless);
  });
});

describe('what the protected summary sends', () => {
  const plan = buildSummary(txns);
  const body = JSON.stringify(plan.request);

  it('carries only masked text, category order and bands', () => {
    expect(Object.keys(plan.request).sort()).toEqual(['category_rank', 'lines', 'month']);
    expect(plan.request.lines.length).toBeGreaterThan(0);
    for (const l of plan.request.lines) {
      expect(Object.keys(l).sort()).toEqual(['band_index', 'ref', 'text']);
      expect(l.ref).toMatch(/^T\d$/);
    }
  });
  it('contains none of the known sensitive values, including contacts\' names', () => {
    expect(scanPayload(body, sensitive)).toEqual({ hits: [], bytes: 0 });
  });
  it('would pass the identifier firewall', () => {
    expect(detect(body)).toEqual([]);
  });
  it('has the names replaced by placeholders', () => {
    expect(body).toMatch(/\[PERSON_\d+\]/);
  });
  it('holds exact amounts only on the device', () => {
    expect(plan.locals.total).toBeGreaterThan(0);
    expect(body).not.toContain(String(Math.round(plan.locals.total)));
  });
});

describe('rehydrating the server\'s answer', () => {
  it('rebuilds exactly the sentence the device would have written itself', () => {
    const plan = buildSummary(txns);
    // What the Go server writes from the request: placeholders for every number.
    const largest = plan.request.lines.reduce((b, l) => (l.band_index > b.band_index ? l : b));
    const month = 'November 2026';
    const server = `In ${month} you spent {{TOTAL}} across {{COUNT}} payments. Biggest category: ${plan.request.category_rank[0]} ({{TOP_CATEGORY_AMOUNT}}). Largest single payment: ${largest.text} ({{LARGEST_AMOUNT}}).`;
    const finished = finishSummary(plan, server, largest.ref);
    expect(finished).toBe(summaryLocal(txns));
    expect(finished).not.toMatch(/\[[A-Z_]+_\d+\]|\{\{/);
  });
});
