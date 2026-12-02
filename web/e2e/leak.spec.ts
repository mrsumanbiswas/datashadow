import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPayload, sensitiveValuesOf } from '../../shared/leak.ts';
import type { DemoVault } from '../../shared/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const vault = JSON.parse(readFileSync(join(here, '../public/demo/suman.json'), 'utf8')) as DemoVault;
const sensitive = sensitiveValuesOf(vault);
const API = 'http://localhost:8080';

interface Captured {
  path: string;
  bytes: number;
  leakBytes: number;
  distinctValues: number;
}

/**
 * Drives every operation in a real browser and scans each outbound request body for
 * known sensitive values. The naive baseline must leak: this is the number the
 * protected build is later measured against.
 */
test('naive baseline: raw sensitive bytes sent across all six operations', async ({ page }) => {
  const captured: Captured[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'POST' || !req.url().startsWith(API)) return;
    const body = req.postData() ?? '';
    const r = scanPayload(body, sensitive);
    captured.push({
      path: new URL(req.url()).pathname,
      bytes: Buffer.byteLength(body),
      leakBytes: r.bytes,
      distinctValues: r.hits.length,
    });
  });

  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  // The app starts in protected mode; the baseline is measured on purpose in naive mode.
  await page.click('button:has-text("Naive mode")');
  await expect(page.locator('.insights .muted').first()).toContainText('Computed by the server');

  await page.fill('input[aria-label="Search records"]', 'meera');
  await page.click('button:has-text("Search")');
  await page.waitForSelector('text=matches for');

  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');

  const download = page.waitForEvent('download');
  await page.click('button:has-text("Export")');
  await download;

  await page.click('button:has-text("Compare with peers")');
  await page.waitForSelector('.bench__row');

  await page.click('button:has-text("Share report")');
  await page.waitForSelector('text=What actually left your browser');

  const byPath = new Map<string, Captured>();
  for (const c of captured) byPath.set(c.path, c);
  const expected = ['insights', 'search', 'summary', 'export', 'benchmark', 'share'].map((op) => `/v1/naive/${op}`);
  for (const p of expected) expect(byPath.has(p), `no request captured for ${p}`).toBe(true);

  const totalLeakBytes = captured.reduce((n, c) => n + c.leakBytes, 0);
  const report = {
    mode: 'naive',
    requests: captured,
    totalRequests: captured.length,
    totalBytesSent: captured.reduce((n, c) => n + c.bytes, 0),
    rawSensitiveBytesSent: totalLeakBytes,
    sensitiveValuesTracked: sensitive.length,
  };
  const outDir = join(here, '../../eval/results');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'leak-naive.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ rawSensitiveBytesSent: totalLeakBytes, requests: captured.length }));

  // Baseline must leak; if this fails the scanner or the test is broken, not the app.
  expect(totalLeakBytes).toBeGreaterThan(0);
  for (const p of expected) expect(byPath.get(p)!.leakBytes, `${p} should leak in naive mode`).toBeGreaterThan(0);
});
