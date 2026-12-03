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
  await page.click('button:has-text("Use sample data")');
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
  await expect(page.locator('.detect')).toContainText('21 of 21');
  await expect(page.locator('.detect')).toContainText('15 of 15');
  await expect(page.locator('.detect')).toContainText('5 of 5');

  // The offline column comes from the policy engine.
  await expect(page.locator('.data').last()).toContainText('waits, then sends');
  await expect(page.locator('.data').last()).toContainText('works offline');

  expect(calls).toEqual([]);
});

test('the model runs live in the browser and beats the names list on names it has not seen', async ({ page }) => {
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  const modelRequests: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/model/')) modelRequests.push(new URL(r.url()).pathname); });
  await page.click('.side__item:has-text("Evaluation")');
  await expect(page.locator('.live-names')).toContainText('On-device model');

  const rows = await page.locator('.live-names tbody tr').allInnerTexts();
  const list = rows.find((r) => r.startsWith('Names list'))!;
  const model = rows.find((r) => r.startsWith('On-device model'))!;
  const found = (row: string) => Number(/(\d+) of 31/.exec(row)![1]);
  expect(found(list)).toBeLessThan(10);
  expect(found(model)).toBeGreaterThan(21);
  // It is one small static file from this app's own origin, fetched once.
  expect(modelRequests).toEqual(['/model/tagger.json']);
  await expect(page.locator('.names-card')).toContainText('Zygmunt');
});

test('importing a statement uses the model, and catches a name and an employer the list does not know', async ({ page }) => {
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await page.click('.side__item:has-text("Import")');
  const calls: string[] = [];
  page.on('request', (r) => { if (r.url().startsWith(API) && !new URL(r.url()).pathname.startsWith('/v1/debug/')) calls.push(r.method() + ' ' + new URL(r.url()).pathname); });

  const csv = ['Date,Narration,Withdrawal Amt.,Deposit Amt.',
    '02/11/26,UPI/KAVISH/kavish@okaxis/123456789,500.00,',
    '03/11/26,NEFT HAZELNUT ANALYTICS PVT LTD SALARY,,78500.00',
    '04/11/26,ZOMATO ORDER 9981,486.00,'].join('\n');
  await page.setInputFiles('input[aria-label="Statement file"]', { name: 's.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.locator('.layers')).toContainText('On-device model');
  const flagged = (await page.locator('.stmt .flag').allInnerTexts()).join(' | ');
  expect(flagged).toContain('KAVISH');
  expect(flagged).toContain('HAZELNUT');
  expect(flagged).not.toContain('ZOMATO');
  expect(calls).toEqual([]);
});

test('resilience, detection quality and utility are shown exactly as the result files say', async ({ page }) => {
  const read = (f: string) => JSON.parse(readFileSync(join(here, '../../eval/results', f), 'utf8'));
  const res = read('resilience.json');
  const names = read('names.json')['realistic-3'];
  const curve = read('curve.json');

  await page.goto('/');
  await page.click('.side__item:has-text("Evaluation")');
  await expect(page.locator('h1')).toContainText('Measured, not claimed');
  const text = await page.locator('.main').innerText();

  // Resilience: the sentence, the memory line and the table agree with the file.
  const off = res.summary['protected/offline'];
  expect(text).toContain(`Protected finished ${off.worked} of 6 offline straight away and ${off.waitedThenWorked} more on reconnect; naive finished ${res.summary['naive/offline'].worked} of 6.`);
  expect(text).toContain(`${res.memory.beforeMB} MB to ${res.memory.afterMB} MB`);
  const row = page.locator('tr', { hasText: 'Share with accountant' }).first();
  await expect(row).toContainText('waits, then runs');
  await expect(row).toContainText('fails');

  // Detection: the model row carries the F1 worked out from the same file.
  const p = names.model.PERSON;
  const f1 = (2 * p.precision * p.recall) / (p.precision + p.recall);
  await expect(page.locator('tr', { hasText: 'Network plus word rules' })).toContainText(`${p.precision.toFixed(2)} / ${p.recall.toFixed(2)} / ${f1.toFixed(2)}`);
  await expect(page.locator('tr', { hasText: 'Network alone' })).toContainText(`${names.raw_network.cleanQuiet} of ${names.raw_network.cleanTotal}`);

  // Utility: one row per epsilon in the curve.
  for (const r of curve.rows) await expect(page.locator('tr', { hasText: `${(r.attackerTop1 * 100).toFixed(1)}%` }).first()).toBeVisible();
});

test('the million-transaction section shows exactly what the result files say', async ({ page }) => {
  const b = read('scale-browser.json');
  const s = read('scale.json');
  await page.goto('/');
  await page.click('.side__item:has-text("Evaluation")');
  await expect(page.locator('h1')).toContainText('Measured, not claimed');
  const text = await page.locator('.scale').innerText();

  expect(text).toContain(`${b.file.transactions.toLocaleString('en-IN')} transactions`);
  expect(text).toContain(`worst moment the page did not respond: ${b.read.longestUnresponsiveMs} ms`);
  expect(text).toContain(`stalls over 200 ms: ${b.read.stallsOver200ms}`);
  expect(text).toContain(`${b.read.heapMB} MB`);
  for (const [kind, label] of [['UPI_ID', 'UPI IDs'], ['PHONE', 'Mobile numbers'], ['AADHAAR', 'Aadhaar'], ['CARD', 'Cards']] as const) {
    const k = s.rulesAndNamesList.perKind[kind];
    await expect(page.locator('.scale tr', { hasText: label })).toContainText(`${k.precision.toFixed(3)}`);
    await expect(page.locator('.scale tr', { hasText: label })).toContainText(`${k.recall.toFixed(3)}`);
  }
  const people = s.modelSample.rulesListAndModel.PERSON;
  await expect(page.locator('.scale tr', { hasText: 'with the on-device model' })).toContainText(`${people.recall.toFixed(3)}`);
});
