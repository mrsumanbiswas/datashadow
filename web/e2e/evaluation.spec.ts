import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => JSON.parse(readFileSync(join(here, '../../eval/results', f), 'utf8'));
const API = 'http://localhost:8080';

test('the Evaluation page shows exactly what the result files say, and loads nothing from the server', async ({ page }) => {
  const naive = read('leak-naive.json');
  const protectedRun = read('leak-protected.json');
  const ladder = read('ladder.json');
  const curve = read('curve.json');

  await page.goto('/');
  await page.waitForSelector('.bars__bar');
  const calls: string[] = [];
  page.on('request', (r) => { if (r.url().startsWith(API) && !new URL(r.url()).pathname.startsWith('/v1/debug/')) calls.push(r.url()); });
  await page.click('.side__item:has-text("Evaluation")');
  await expect(page.locator('h1')).toContainText('Measured, not claimed');

  const results = page.locator('.results');
  await expect(results).toContainText(naive.rawSensitiveBytesSent.toLocaleString('en-IN'));
  await expect(results).toContainText(naive.totalBytesSent.toLocaleString('en-IN'));
  await expect(results).toContainText(protectedRun.totalBytesSent.toLocaleString('en-IN'));
  expect(protectedRun.rawSensitiveBytesSent).toBe(0);

  // Every rung of the ladder is listed with the attacker's measured success.
  for (const r of ladder.rungs) {
    await expect(page.locator('.data').first()).toContainText(r.id);
    await expect(page.locator('.data').first()).toContainText(`${(r.all.top1 * 100).toFixed(2)}%`);
  }

  // The curve is drawn with one point per epsilon.
  expect(await page.locator('.chart__dot--leak').count()).toBe(curve.rows.length);

  // Detection numbers are computed live from the shared cases.
  await expect(page.locator('.detect')).toContainText('18 of 18');
  await expect(page.locator('.detect')).toContainText('9 of 9');
  await expect(page.locator('.detect')).toContainText('5 of 5');

  // The offline column comes from the policy engine.
  await expect(page.locator('.data').last()).toContainText('waits, then sends');
  await expect(page.locator('.data').last()).toContainText('works offline');

  expect(calls).toEqual([]);
});
