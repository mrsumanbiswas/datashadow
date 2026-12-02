import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../../shared/csv.ts';
import { scanPayload, type SensitiveValue } from '../../shared/leak.ts';
import { classifyStatement } from '../../shared/sensitivity.ts';
import { findHeader, toTransactions } from '../../shared/statement.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sampleText = readFileSync(join(here, '../public/demo/hdfc_statement_nov.csv'), 'utf8');
const API = 'http://localhost:8080';

/** Every request that could carry or fetch something while a statement is read. */
function watch(page: Page) {
  const calls: string[] = [];
  page.on('request', (req) => {
    if (!req.url().startsWith(API)) return;
    const path = new URL(req.url()).pathname;
    if (path.startsWith('/v1/debug/')) return; // the Inspector's own stream, not part of the import
    calls.push(`${req.method()} ${path}`);
  });
  return calls;
}

async function toImport(page: Page) {
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await page.click('.side__item:has-text("Import")');
  await expect(page.locator('h1')).toContainText('Bring your own statement');
}

test('a statement is read and classified in the browser, with nothing sent anywhere', async ({ page }) => {
  await toImport(page);
  const calls = watch(page);

  const dir = mkdtempSync(join(tmpdir(), 'stmt-'));
  const file = join(dir, 'my_statement.csv');
  writeFileSync(file, sampleText);
  await page.setInputFiles('input[aria-label="Statement file"]', file);

  await expect(page.locator('h1')).toContainText('sensitive items, before anything left this device');
  await expect(page.locator('.chips')).toContainText('direct identifiers');
  await expect(page.locator('.chips')).toContainText('quasi-identifier columns');
  await expect(page.locator('.chips')).toContainText('sensitive columns');
  await expect(page.locator('.stmt-card')).toContainText('of 73 transactions');

  // Flags appear inside the narration, and the layers panel says who found what.
  expect(await page.locator('.stmt .flag').count()).toBeGreaterThan(3);
  await expect(page.locator('.layers')).toContainText('Validators');
  await expect(page.locator('.layers')).toContainText('Most cautious result wins');

  // The 16-digit reference numbers are not flagged as cards.
  const flagged = (await page.locator('.stmt .flag').allInnerTexts()).join(' ');
  expect(flagged).not.toMatch(/\d{16}/);

  expect(calls).toEqual([]);
});

test('saving puts the statement in the vault, and protected actions on it still send no sensitive value', async ({ page }) => {
  await toImport(page);
  await page.click('button:has-text("Use the sample statement")');
  await expect(page.locator('.chips')).toBeVisible();
  const calls = watch(page);
  await page.click('button:has-text("Save to vault")');

  // The vault now shows the imported data (three months, not the twelve of the demo).
  await expect(page.locator('h1')).toContainText('Where your money went');
  await page.waitForSelector('.bars__bar');
  expect(await page.locator('.bars__bar').count()).toBe(3);

  // What the detector found is what the leak check is held to.
  const rows = parseCsv(sampleText);
  const header = findHeader(rows)!;
  const { rows: imported } = toTransactions(rows, header);
  const c = classifyStatement(rows, header, imported);
  const detected: SensitiveValue[] = [...new Set(c.findings.filter((f) => f.cls === 'direct_identifier').map((f) => f.text))]
    .map((value) => ({ fieldId: 'txn.narration', value }));
  expect(detected.length).toBeGreaterThan(5);

  const posts: string[] = [];
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().startsWith(API)) posts.push(req.postData() ?? ''); });
  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');
  await page.click('button:has-text("Compare with peers")');
  await page.waitForSelector('.bench__row');

  expect(posts).toHaveLength(1);
  expect(scanPayload(posts[0]!, detected)).toEqual({ hits: [], bytes: 0 });
  expect(posts[0]).toMatch(/\[PERSON_\d+\]/);
  // Saving itself sent nothing.
  expect(calls.filter((c) => c.startsWith('POST'))).toEqual(['POST /v1/derived/summary']);
});

test('something that is not a bank statement is refused with a clear message', async ({ page }) => {
  await toImport(page);
  const dir = mkdtempSync(join(tmpdir(), 'stmt-'));
  const file = join(dir, 'contacts.csv');
  writeFileSync(file, 'name,city\nA,Kochi\nB,Pune\n');
  await page.setInputFiles('input[aria-label="Statement file"]', file);
  await expect(page.locator('[role="alert"]')).toContainText("couldn't find the Date, Narration and amount columns");
  await expect(page.locator('.chips')).toHaveCount(0);
});

test('choosing another file goes back without saving anything', async ({ page }) => {
  await toImport(page);
  await page.click('button:has-text("Use the sample statement")');
  await page.click('button:has-text("Choose another file")');
  await expect(page.locator('h1')).toContainText('Bring your own statement');
  await page.click('.side__item:has-text("Vault")');
  await page.waitForSelector('.bars__bar');
  expect(await page.locator('.bars__bar').count()).toBe(12); // still the demo vault
});
