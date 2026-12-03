import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DemoVault } from '../../shared/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sample = JSON.parse(readFileSync(join(here, '../public/demo/suman.json'), 'utf8')) as DemoVault;

// A statement that is not the built-in sample: other merchants, other words, other people.
const STATEMENT = `Account Statement,,,,
Date,Narration,Chq/Ref No,Withdrawal Amt.,Deposit Amt.,Closing Balance
01/11/26,UPI/DR/430112345678/FLIPKART INTERNET/flipkart@axisb/Order,430112345678,2499.00,,120000.00
02/11/26,ATM CASH WITHDRAWAL SBI ATM CHENNAI 0098,0098,5000.00,,115000.00
03/11/26,ACH D- TATA CAPITAL FINANCIAL SERVICES-LOAN,7731,8120.00,,106880.00
04/11/26,ANNUAL MAINTENANCE CHARGES DEBIT CARD,0001,590.00,,106290.00
05/11/26,UPI/CR/430112345690/VANDANA MENON/vandana@okaxis/Gift,430112345690,,1500.00,107790.00
06/11/26,IMPS-P2A-430199887766-DEEPAK JOSHI-ICIC-FOOD,430199887766,640.00,,107150.00
07/11/26,POS 5522XXXXXXXX9081 DECATHLON SPORTS PUNE,9081,3200.00,,103950.00
08/11/26,SALARY NOV 2026 NEFT CR LUMINARY SOFTWARE PVT LTD,N2611,,85000.00,188950.00
09/11/26,BIL/BPAY/000412/TATA POWER DELHI DISTRIBUTION,000412,1850.00,,187100.00
10/11/26,SPOTIFY INDIA SUBSCRIPTION,5521,119.00,,186981.00
`;

function statementFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), 'own-')), 'my_bank.csv');
  writeFileSync(file, STATEMENT);
  return file;
}

test('imported data replaces the sample completely, is remembered on the device, and can be removed', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  const posts: string[] = [];
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().startsWith('http://localhost:8080')) posts.push(req.postData() ?? ''); });

  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await expect(page.locator('.banner')).toContainText('Sample data');

  // Reading it: ordinary banking words are not flagged as people or employers.
  await page.click('.side__item:has-text("Import")');
  await page.setInputFiles('input[aria-label="Statement file"]', statementFile());
  await expect(page.locator('.chips')).toBeVisible();
  const flagged = (await page.locator('.stmt .flag').allInnerTexts()).map((t) => t.trim().toUpperCase());
  for (const word of ['INDIA', 'CASH', 'WITHDRAWAL', 'ANNUAL', 'FEE', 'CHENNAI', 'PUNE', 'DELHI', 'SERVICES', 'FINANCIAL', 'SPOTIFY', 'TATA']) {
    expect(flagged, `"${word}" should not be flagged`).not.toContain(word);
  }
  expect(flagged.join(' ')).toContain('VANDANA');

  // Saving: only the user's own data is in the vault.
  await page.click('button:has-text("Save to vault")');
  await expect(page.locator('.banner--own')).toContainText('my_bank.csv');
  await expect(page.locator('.banner--own')).toContainText('10 transactions');
  // Naive mode would upload the real statement to a deliberately leaky endpoint, so it is off for it.
  await expect(page.locator('button:has-text("Naive mode")')).toBeDisabled();
  await page.waitForSelector('.bars__bar');
  await expect(page.locator('body')).not.toContainText('Suman Biswas');
  await expect(page.locator('body')).not.toContainText('MEERA');

  // It is still there after a reload: it lives in this browser, not in the page.
  await page.reload();
  await expect(page.locator('.banner--own')).toContainText('my_bank.csv');

  // Export contains the user's own rows and none of the sample's.
  const download = page.waitForEvent('download');
  await page.click('button:has-text("Export")');
  const file = await download;
  expect(file.suggestedFilename()).toBe('my_bank-export.csv');
  const csv = readFileSync(await file.path()!, 'utf8');
  expect(csv).toContain('VANDANA MENON');
  expect(csv).toContain('LUMINARY SOFTWARE');
  expect(csv.trim().split('\n')).toHaveLength(11); // header + 10 transactions
  expect(csv).not.toContain('DR MEERA CLINIC');

  // The sample person's details are nowhere in what leaves the device.
  await page.click('button:has-text("Write monthly summary")');
  await page.waitForSelector('.summary__text');
  expect(posts.join(' ')).not.toMatch(new RegExp([sample.person.full_name, sample.person.pan, sample.person.aadhaar, sample.person.phone, sample.person.employer].join('|'), 'i'));

  // Sharing: nothing is offered that the user has not provided.
  await page.click('.side__item:has-text("Share")');
  await expect(page.locator('.details')).toContainText('Your details');
  expect(await page.locator('.shrow', { hasText: 'not provided' }).count()).toBe(7);
  await expect(page.locator('.preview')).not.toContainText('ciphertext');
  await page.fill('.details input[placeholder="ABCDE1234F"]', 'ABCDE1234F');
  await page.fill('.details input[placeholder="As on your PAN"]', 'Suman Biswas');
  await page.locator('.details input[placeholder="As on your PAN"]').blur();
  await expect(page.locator('.preview')).toContainText('ciphertext');
  expect(await page.locator('.shrow', { hasText: 'not provided' }).count()).toBe(5);

  // What the user typed is remembered too, and removing the data forgets all of it.
  await page.reload();
  await page.click('.side__item:has-text("Share")');
  await expect(page.locator('.details input[placeholder="ABCDE1234F"]')).toHaveValue('ABCDE1234F');
  await page.click('.side__item:has-text("Vault")');
  await page.click('button:has-text("Remove my data")');
  await expect(page.locator('h1')).toContainText('Start with your own data');
  await page.reload();
  await expect(page.locator('h1')).toContainText('Start with your own data');
});

test('a fresh browser has no data at all, and the sample appears only when asked for', async ({ page }) => {
  const fetched: string[] = [];
  page.on('request', (req) => fetched.push(new URL(req.url()).pathname));

  await page.goto('/');
  await expect(page.locator('h1')).toContainText('Start with your own data');
  await expect(page.locator('.bars__bar')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Suman Biswas');
  await expect(page.locator('body')).not.toContainText('₹');
  for (const view of ['Share', 'Inspector']) {
    await page.click(`.side__item:has-text("${view}")`);
    await expect(page.locator('h1')).toContainText('Start with your own data');
  }
  // Nothing was fetched or sent on the way in.
  expect(fetched.filter((p) => p.startsWith('/demo/') || p.startsWith('/v1/derived/') || p.startsWith('/v1/naive/'))).toEqual([]);

  // Asking for the sample loads it, says what it is, and remembers the choice.
  await page.click('.side__item:has-text("Vault")');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await expect(page.locator('.banner')).toContainText('Sample data');
  await page.reload();
  await expect(page.locator('.banner')).toContainText('Sample data');
  await page.click('button:has-text("Clear sample")');
  await expect(page.locator('h1')).toContainText('Start with your own data');
});
