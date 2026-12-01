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

interface Sent {
  path: string;
  body: string;
}

function capture(page: Page): Sent[] {
  const sent: Sent[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().startsWith(API)) sent.push({ path: new URL(req.url()).pathname, body: req.postData() ?? '' });
  });
  return sent;
}

test('protected mode: no sensitive value leaves, and only derived endpoints are used', async ({ page }) => {
  const sent = capture(page);
  await page.goto('/');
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
  expect(sent).toEqual([]);

  // The summary goes out masked and comes back with the exact values restored.
  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');
  const summary = await page.locator('.summary__text').innerText();
  expect(summary).toMatch(/November 2026/);
  expect(summary).toContain('LANDLORD');
  expect(summary).not.toMatch(/\[[A-Z_]+_\d+\]|\{\{/);

  // The benchmark sends only noised category totals.
  await page.click('button:has-text("Compare with peers")');
  await page.waitForSelector('.bench__row');

  expect(sent.map((s) => s.path).sort()).toEqual(['/v1/derived/benchmark', '/v1/derived/summary']);
  for (const s of sent) {
    const r = scanPayload(s.body, sensitive);
    expect(r.bytes, `${s.path} leaked ${JSON.stringify(r.hits.map((h) => h.fieldId))}`).toBe(0);
  }
  const outDir = join(here, '../../eval/out');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'leak-protected.json'), JSON.stringify({
    mode: 'protected',
    requests: sent.map((s) => ({ path: s.path, bytes: Buffer.byteLength(s.body), leakBytes: scanPayload(s.body, sensitive).bytes })),
    totalRequests: sent.length,
    totalBytesSent: sent.reduce((n, s) => n + Buffer.byteLength(s.body), 0),
    rawSensitiveBytesSent: sent.reduce((n, s) => n + scanPayload(s.body, sensitive).bytes, 0),
    sensitiveValuesTracked: sensitive.length,
  }, null, 2));

  const summaryBody = sent.find((s) => s.path === '/v1/derived/summary')!.body;
  expect(summaryBody).toMatch(/\[PERSON_\d+\]/);
  expect(summaryBody).not.toContain('NEHA');

  // The Inspector shows the server's own view and the firewall verdict.
  await page.click('.side__item:has-text("Inspector")');
  await expect(page.locator('.panel--dark')).toContainText('/v1/derived/benchmark');
  await expect(page.locator('.panel--dark')).toContainText('0 identifier matches');
  await expect(page.locator('.stat').first()).toContainText('0');
});

test('protected mode: asking again reuses the release and spends no more budget', async ({ page }) => {
  const sent = capture(page);
  await page.goto('/');
  await page.waitForSelector('.bars__bar');
  await page.click('button:has-text("Compare with peers")');
  await page.waitForSelector('.bench__row');
  const first = await page.locator('.bench__pct').allInnerTexts();
  await page.click('button:has-text("Compare with peers")');
  await page.waitForTimeout(300);
  expect(await page.locator('.bench__pct').allInnerTexts()).toEqual(first);
  expect(sent.filter((s) => s.path === '/v1/derived/benchmark')).toHaveLength(1);
  await expect(page.locator('.strip')).toContainText('earlier release');
});

test('protected mode: server-bound work waits offline and sends when the connection returns', async ({ page, context }) => {
  const sent = capture(page);
  await page.goto('/');
  await page.waitForSelector('.bars__bar');

  await context.setOffline(true);
  await expect(page.locator('.side__status')).toContainText('Offline');

  // Local work still works offline.
  await page.fill('input[aria-label="Search records"]', 'zomato');
  await page.click('button:has-text("Search")');
  await page.waitForSelector('text=matches for');

  // Server-bound work is queued and nothing is sent.
  await page.click('button:has-text("Compare with peers")');
  await expect(page.locator('.bench')).toContainText('You are offline');
  expect(sent).toEqual([]);

  await context.setOffline(false);
  await page.waitForSelector('.bench__row', { timeout: 15000 });
  expect(sent.map((s) => s.path)).toEqual(['/v1/derived/benchmark']);
  expect(scanPayload(sent[0]!.body, sensitive).bytes).toBe(0);
});

test('strict level keeps free text on the device, so the summary sends nothing', async ({ page }) => {
  const sent = capture(page);
  await page.goto('/');
  await page.waitForSelector('.bars__bar');
  await page.click('.side__level button:has-text("Strict")');
  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');
  expect(sent).toEqual([]);
  await expect(page.locator('.strip')).toContainText('summary is written locally');
});
