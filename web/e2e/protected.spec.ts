import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPayload, sensitiveValuesOf } from '../../shared/leak.ts';
import type { DemoVault } from '../../shared/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const vault = JSON.parse(readFileSync(join(here, '../public/demo/suman.json'), 'utf8')) as DemoVault;
const sensitive = sensitiveValuesOf(vault);
const API = 'http://localhost:8080';

interface Traffic {
  /** Requests that carry a body: what the server could learn from. */
  posts: { path: string; body: string }[];
  /** Plain GETs of public data, which carry nothing about the user. */
  downloads: string[];
}

function capture(page: Page): Traffic {
  const t: Traffic = { posts: [], downloads: [] };
  page.on('request', (req) => {
    if (!req.url().startsWith(API)) return;
    const path = new URL(req.url()).pathname;
    if (req.method() === 'POST') t.posts.push({ path, body: req.postData() ?? '' });
    else if (path.startsWith('/v1/public/')) t.downloads.push(path);
  });
  return t;
}

async function displayedPercentiles(page: Page): Promise<Record<string, number>> {
  const rows = await page.locator('.bench__row').all();
  const out: Record<string, number> = {};
  for (const r of rows) out[(await r.locator('.bench__name').innerText()).trim()] = parseInt(await r.locator('.bench__pct').innerText(), 10);
  return out;
}

test('protected mode: no sensitive value leaves, and the only upload is the masked summary', async ({ page }) => {
  const traffic = capture(page);
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await expect(page.locator('.insights .muted').first()).toContainText('Computed on this device');

  // Local operations send nothing at all.
  await page.fill('input[aria-label="Search records"]', 'meera');
  await page.click('button:has-text("Search")');
  await page.waitForSelector('text=matches for');
  const download = page.waitForEvent('download');
  await page.click('button:has-text("Export")');
  const file = await download;
  expect(readFileSync(await file.path()!, 'utf8')).toContain('DR MEERA CLINIC');
  expect(traffic.posts).toEqual([]);

  // The summary goes out masked and comes back with the exact values restored.
  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');
  const summary = await page.locator('.summary__text').innerText();
  expect(summary).toMatch(/November 2026/);
  expect(summary).toContain('LANDLORD');
  expect(summary).not.toMatch(/\[[A-Z_]+_\d+\]|\{\{/);

  // The benchmark downloads public statistics and compares on the device: no upload.
  await page.click('button:has-text("Compare with peers")');
  await page.waitForSelector('.bench__row');
  await expect(page.locator('.strip')).toContainText('compared them on this device');
  expect(traffic.downloads).toEqual(['/v1/public/cohort']);

  expect(traffic.posts.map((s) => s.path)).toEqual(['/v1/derived/summary']);
  for (const s of traffic.posts) {
    const r = scanPayload(s.body, sensitive);
    expect(r.bytes, `${s.path} leaked ${JSON.stringify(r.hits.map((h) => h.fieldId))}`).toBe(0);
  }
  const summaryBody = traffic.posts[0]!.body;
  expect(summaryBody).toMatch(/\[PERSON_\d+\]/);
  expect(summaryBody).not.toContain('NEHA');

  const outDir = join(here, '../../eval/results');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'leak-protected.json'), JSON.stringify({
    mode: 'protected',
    requests: traffic.posts.map((s) => ({ path: s.path, bytes: Buffer.byteLength(s.body), leakBytes: scanPayload(s.body, sensitive).bytes })),
    publicDownloads: traffic.downloads,
    totalRequests: traffic.posts.length,
    totalBytesSent: traffic.posts.reduce((n, s) => n + Buffer.byteLength(s.body), 0),
    rawSensitiveBytesSent: traffic.posts.reduce((n, s) => n + scanPayload(s.body, sensitive).bytes, 0),
    sensitiveValuesTracked: sensitive.length,
  }, null, 2));

  // The Inspector shows the server's own view and the firewall verdict for the summary.
  await page.click('.side__item:has-text("Inspector")');
  await expect(page.locator('.stat').first()).toContainText('0');
});

test('the browser computes the same percentiles as the server does from the same data', async ({ page, request }) => {
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await page.click('button:has-text("Compare with peers")');
  await page.waitForSelector('.bench__row');
  const local = await displayedPercentiles(page);

  const txns = vault.transactions.map((t) => ({ id: t.id, date: t.date, amount: t.amount, category: t.category, narration: t.narration }));
  const res = await request.post(`${API}/v1/naive/benchmark`, { data: { transactions: txns } });
  expect(res.status()).toBe(200);
  const server = (await res.json()) as { percentiles: Record<string, number> };

  expect(Object.keys(local).length).toBe(10);
  expect(local).toEqual(server.percentiles);
});

test('protected mode: the public statistics are downloaded once and reused', async ({ page }) => {
  const traffic = capture(page);
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await page.click('button:has-text("Compare with peers")');
  await page.waitForSelector('.bench__row');
  const first = await displayedPercentiles(page);
  await page.click('button:has-text("Compare with peers")');
  await expect(page.locator('.strip')).toContainText('ran on this device');
  expect(await displayedPercentiles(page)).toEqual(first);
  expect(traffic.downloads).toEqual(['/v1/public/cohort']);
  expect(traffic.posts).toEqual([]);
});

test('protected mode: server-bound work waits offline and runs when the connection returns', async ({ page, context }) => {
  const traffic = capture(page);
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');

  await context.setOffline(true);
  await expect(page.locator('.side__status')).toContainText('Offline');

  // Local work still works offline.
  await page.fill('input[aria-label="Search records"]', 'zomato');
  await page.click('button:has-text("Search")');
  await page.waitForSelector('text=matches for');

  // The benchmark needs the public statistics, which are not here yet: it waits.
  await page.click('button:has-text("Compare with peers")');
  await expect(page.locator('.bench')).toContainText('You are offline');
  expect(traffic.posts).toEqual([]);
  expect(traffic.downloads).toEqual([]);

  await context.setOffline(false);
  await page.waitForSelector('.bench__row', { timeout: 15000 });
  expect(traffic.downloads).toEqual(['/v1/public/cohort']);
  expect(traffic.posts).toEqual([]);
});

test('the summary waits offline too, then is written on the device', async ({ page, context }) => {
  const traffic = capture(page);
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await context.setOffline(true);
  await expect(page.locator('.side__status')).toContainText('Offline');
  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');
  await expect(page.locator('.strip')).toContainText('written on this device');
  expect(traffic.posts).toEqual([]);
});

test('strict level keeps free text on the device, so the summary sends nothing', async ({ page }) => {
  const traffic = capture(page);
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await page.click('.side__level button:has-text("Strict")');
  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');
  expect(traffic.posts).toEqual([]);
  await expect(page.locator('.strip')).toContainText('summary is written locally');
});
