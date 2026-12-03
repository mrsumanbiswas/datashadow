import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Resilience: which operations still work when the connection is slow or gone, for the protected
 * build and for the naive baseline. Each run starts a fresh browser with the sample data, applies
 * the condition, then tries all six operations one after another.
 *
 *   done             worked while the condition applied (milliseconds are measured)
 *   after-reconnect  waited, then finished by itself once the connection came back
 *   failed           never finished
 *
 * Writes eval/results/resilience.json, which the Evaluation page reads.
 */
const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '../../eval/results/resilience.json');
const API = 'http://localhost:8080';

type Mode = 'protected' | 'naive';
type Condition = 'online' | 'throttled' | 'offline';
type Outcome = 'done' | 'after-reconnect' | 'failed';
const OPS = ['insights', 'search', 'export', 'summary', 'benchmark', 'share'] as const;
type Op = (typeof OPS)[number];

interface Result { outcome: Outcome; ms: number | null }

const THROTTLE = { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 };

/** How long to wait for an operation to show its result while the condition applies. */
const patience: Record<Condition, number> = { online: 10_000, throttled: 30_000, offline: 4_000 };

let memory: { beforeMB: number; afterMB: number; note: string } | null = null;

async function heapMB(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('Performance.enable');
  const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] };
  return Math.round((metrics.find((m) => m.name === 'JSHeapUsedSize')!.value / 1048576) * 10) / 10;
}

async function run(browser: Browser, mode: Mode, condition: Condition): Promise<Record<Op, Result>> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  // The public sample used for the share check is downloaded the first time the Share screen opens.
  if (mode === 'protected') {
    await page.click('.side__item:has-text("Share")');
    await page.waitForSelector('.strip--ok');
    await page.click('.side__item:has-text("Vault")');
    await page.waitForSelector('.bars__bar');
  }

  // Insights is measured at the moment of switching into the mode under test, so the other mode comes first.
  if (mode === 'protected') {
    await page.click('button:has-text("Naive mode")');
    await page.waitForSelector('.bars__bar');
  }

  // A control that is not there, or not usable, counts as the operation not working.
  page.setDefaultTimeout(2_000);
  const heapBefore = mode === 'protected' && condition === 'online' ? await heapMB(page) : null;
  const cdp = await context.newCDPSession(page);
  if (condition === 'throttled') await cdp.send('Network.emulateNetworkConditions', THROTTLE);
  if (condition === 'offline') await context.setOffline(true);

  const wait = patience[condition];
  const results = {} as Record<Op, Result>;
  const pending: Op[] = [];
  const clock = (t0: number) => Math.round(performance.now() - t0);
  const attempt = async (op: Op, trigger: () => Promise<unknown>, signal: () => Promise<unknown>) => {
    const t0 = performance.now();
    const signalled = signal().then(() => true, () => false);
    await trigger().catch(() => undefined);
    const ok = await Promise.race([signalled, new Promise<boolean>((r) => setTimeout(() => r(false), wait))]);
    if (ok) results[op] = { outcome: 'done', ms: clock(t0) };
    else pending.push(op);
    if (process.env.RES_LOG) console.log(`  ${mode}/${condition} ${op}: ${ok ? 'done ' + clock(t0) + 'ms' : 'pending'}`);
  };
  const naiveReply = (op: string) => page.waitForResponse((r) => r.url().startsWith(`${API}/v1/naive/${op}`) && r.ok(), { timeout: wait + 20_000 });

  // insights
  await attempt('insights',
    () => page.click(`button:has-text("${mode === 'protected' ? 'Protected' : 'Naive mode'}")`),
    mode === 'protected' ? () => page.locator('.bars__bar').first().waitFor({ timeout: wait + 20_000 }) : () => naiveReply('insights'));

  // search
  await attempt('search',
    async () => { await page.fill('input[aria-label="Search records"]', 'zomato'); await page.click('button:has-text("Search")'); },
    mode === 'protected' ? () => page.waitForSelector('text=matches for', { timeout: wait + 20_000 }) : () => naiveReply('search'));

  // export
  await attempt('export',
    () => page.click('button:has-text("Export")'),
    () => page.waitForEvent('download', { timeout: wait + 20_000 }));

  // summary
  await attempt('summary',
    () => page.click('button:has-text("Write monthly summary")'),
    mode === 'protected' ? () => page.waitForSelector('.summary__text', { timeout: wait + 20_000 }) : () => naiveReply('summary'));

  // benchmark
  await attempt('benchmark',
    () => page.click('button:has-text("Compare with peers")'),
    mode === 'protected' ? () => page.waitForSelector('.bench__row', { timeout: wait + 20_000 }) : () => naiveReply('benchmark'));

  // share
  if (mode === 'protected') {
    await page.click('.side__item:has-text("Share")');
    await attempt('share',
      () => page.click('button:has-text("Share report")', { timeout: 1500 }),
      () => page.waitForSelector('.shared', { timeout: wait + 20_000 }));
  } else {
    await attempt('share', () => page.click('button:has-text("Share report")'), () => naiveReply('share'));
  }

  // Whatever is still waiting gets a chance once the connection is back.
  if (pending.length > 0 && condition === 'offline') {
    await context.setOffline(false);
    await expect(page.locator('.side__status')).toContainText('Online', { timeout: 10_000 }).catch(() => undefined);
    const budget = mode === 'protected' ? 15_000 : 4_000;
    if (pending.includes('share')) {
      const ok = await page.waitForSelector('.shared', { timeout: budget }).then(() => true, () => false);
      if (ok) results.share = { outcome: 'after-reconnect', ms: null };
    }
    if (pending.includes('benchmark')) {
      await page.click('.side__item:has-text("Vault")');
      const ok = await page.waitForSelector('.bench__row', { timeout: budget }).then(() => true, () => false);
      if (ok) results.benchmark = { outcome: 'after-reconnect', ms: null };
    }
  }
  for (const op of OPS) results[op] ??= { outcome: 'failed', ms: null };
  if (heapBefore !== null) {
    memory = { beforeMB: heapBefore, afterMB: await heapMB(page), note: 'JavaScript heap in use after a garbage collection, in Chromium: with the sample data loaded, then after all six operations with the on-device model loaded.' };
  }
  await context.close();
  return results;
}

test('which operations still work when the connection is slow or gone', async ({ browser }) => {
  test.setTimeout(420_000);
  const runs: Record<string, Record<Op, Result>> = {};
  for (const mode of ['protected', 'naive'] as Mode[]) {
    for (const condition of ['online', 'throttled', 'offline'] as Condition[]) {
      if (process.env.RES_ONLY && process.env.RES_ONLY !== `${mode}/${condition}`) continue;
      if (process.env.RES_LOG) console.log(`run ${mode}/${condition}`);
      runs[`${mode}/${condition}`] = await run(browser, mode, condition);
    }
  }

  const summary: Record<string, { worked: number; of: number; waitedThenWorked: number; failed: number }> = {};
  for (const [key, r] of Object.entries(runs)) {
    const v = Object.values(r);
    summary[key] = {
      worked: v.filter((x) => x.outcome === 'done').length,
      waitedThenWorked: v.filter((x) => x.outcome === 'after-reconnect').length,
      failed: v.filter((x) => x.outcome === 'failed').length,
      of: v.length,
    };
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({
    method: 'A fresh browser per run with the sample data. Throttled is 400 kbps each way with 400 ms latency. Offline switches the network off, tries every operation, then reconnects and waits for anything that queued. For the protected run the public reference sample was already downloaded, as it is after one visit to Share.',
    notes: ['The first protected summary also downloads the 154 KB on-device model, once. At 400 kbps that is about 3 seconds of the throttled summary time.'],
    operations: OPS, throttle: { kbps: 400, latencyMs: 400 }, memory, runs, summary,
  }, null, 1) + '\n');

  // The claims the project makes about itself.
  for (const c of ['online', 'throttled', 'offline'] as Condition[]) {
    expect(summary[`protected/${c}`]!.failed, `protected ${c}`).toBe(0);
  }
  expect(summary['naive/offline']!.worked).toBe(0);
  expect(summary['protected/offline']!.worked).toBeGreaterThanOrEqual(4);
});
