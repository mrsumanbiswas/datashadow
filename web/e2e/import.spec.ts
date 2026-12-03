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
  await expect(page.locator('h1')).toContainText('Bring your own statements');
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
  await expect(page.locator('h1')).toContainText('Spending');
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
  await expect(page.locator('h1')).toContainText('Bring your own statements');
  await page.click('.side__item:has-text("Vault")');
  await page.waitForSelector('.bars__bar');
  expect(await page.locator('.bars__bar').count()).toBe(12); // still the demo vault
});

test('several statements are read together, overlaps count once, and more can be added later', async ({ page }) => {
  const calls = watch(page);
  const dir = mkdtempSync(join(tmpdir(), 'multi-'));
  const write = (name: string, text: string) => { const f = join(dir, name); writeFileSync(f, text); return f; };

  // October and the first half of November, in the HDFC layout.
  const a = write('hdfc_oct.csv', [
    'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
    '01/10/26,ZOMATO ORDER 1111,0000000000000001,01/10/26,500.00,,99500.00',
    '05/10/26,NEFT KESTREL LABS PVT LTD SALARY,0000000000000002,05/10/26,,80000.00,179500.00',
    '10/11/26,SWIGGY ORDER 2222,0000000000000003,10/11/26,300.00,,179200.00',
    '12/11/26,UPI/CR/430112345690/VANDANA MENON/vandana@okaxis/Gift,0000000000000004,12/11/26,,1500.00,180700.00',
  ].join('\n'));
  // The second half of November, in the SBI layout, repeating two of the same days.
  const b = write('sbi_nov.csv', [
    'Txn Date,Value Date,Description,Ref No./Cheque No.,Debit,Credit,Balance',
    '10 Nov 2026,10 Nov 2026,SWIGGY ORDER 2222,400000000001,300.00,,179200.00',
    '12 Nov 2026,12 Nov 2026,UPI/CR/430112345690/VANDANA MENON/vandana@okaxis/Gift,400000000002,,1500.00,180700.00',
    '20 Nov 2026,20 Nov 2026,AIRTEL BILL 7311,400000000003,799.00,,179901.00',
    '25 Nov 2026,25 Nov 2026,BIGBASKET ORDER 4412,400000000004,1250.00,,178651.00',
  ].join('\n'));
  const notes = write('notes.csv', 'name,city\nA,Kochi\nB,Pune\n');

  await toImport(page);
  await page.setInputFiles('input[aria-label="Statement file"]', [a, b, notes]);
  await expect(page.locator('.chips')).toBeVisible();

  // Two statements are chosen; the one that is not a statement is named, not silently dropped.
  await expect(page.locator('.filetab')).toHaveCount(2);
  await expect(page.locator('[role="alert"]')).toContainText('notes.csv was not imported');
  await expect(page.locator('.stmt-card')).toContainText('of 4 transactions');
  await page.click('.filetab__name:has-text("sbi_nov.csv")');
  await expect(page.locator('.stmt-card')).toContainText('Preview of sbi_nov.csv');

  // Before saving it says what will happen: 8 rows in all, 2 of them in both files.
  await expect(page.locator('.savenote')).toContainText('6 transactions in all');
  await expect(page.locator('.savenote')).toContainText('2 repeated rows are counted once');
  await page.click('button:has-text("Save to vault")');
  await expect(page.locator('.banner--own')).toContainText('2 statements');
  await expect(page.locator('.banner--own')).toContainText('6 transactions');

  // The export holds each transaction once.
  const download = page.waitForEvent('download');
  await page.click('button:has-text("Export")');
  const csv = readFileSync(await (await download).path()!, 'utf8').trim().split('\n');
  expect(csv).toHaveLength(7);
  expect(csv.filter((l) => l.includes('SWIGGY ORDER 2222'))).toHaveLength(1);

  // A later statement is added to what is there; one transaction in it is already present.
  const c = write('hdfc_dec.csv', [
    'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
    '25/11/26,BIGBASKET ORDER 4412,0000000000000010,25/11/26,1250.00,,178651.00',
    '02/12/26,NETFLIX 5521,0000000000000011,02/12/26,649.00,,178002.00',
  ].join('\n'));
  await page.click('.side__item:has-text("Import")');
  await page.setInputFiles('input[aria-label="Statement file"]', c);
  await expect(page.locator('.savenote')).toContainText('Adding gives 7 transactions: 1 new, 1 already in your data and not added twice');
  await page.click('button:has-text("Add to my existing data")');
  await expect(page.locator('.banner--own')).toContainText('3 statements');
  await expect(page.locator('.banner--own')).toContainText('7 transactions');

  // Nothing was uploaded at any point.
  expect(calls.filter((x) => x.startsWith('POST'))).toEqual([]);
});

test('a statement that spans years shows the latest year of bars, and says there is more', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'long-'));
  const file = join(dir, 'three_years.csv');
  const lines = ['Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance'];
  for (let y = 2024; y <= 2026; y++) for (let m = 1; m <= 12; m++) {
    const d = `15/${String(m).padStart(2, '0')}/${String(y).slice(2)}`;
    lines.push(`${d},ZOMATO ORDER ${y}${m},0000000000000001,${d},${100 * m}.00,,50000.00`);
  }
  writeFileSync(file, lines.join('\n'));
  await toImport(page);
  await page.setInputFiles('input[aria-label="Statement file"]', file);
  await page.click('button:has-text("Save to vault")');
  await page.waitForSelector('.bars__bar');
  expect(await page.locator('.bars__bar').count()).toBe(12);
  await expect(page.locator('.insights')).toContainText('The latest 12 of 36 months');
  // The bars stay inside their card.
  const box = await page.locator('.bars').boundingBox();
  const card = await page.locator('.insights').boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(card!.x + card!.width + 1);
});
