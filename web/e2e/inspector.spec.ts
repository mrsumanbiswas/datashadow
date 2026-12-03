import { expect, test } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STATEMENT = `Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
01/11/26,UPI/DR/430112345678/FLIPKART INTERNET/flipkart@axisb/Order,430112345678,01/11/26,2499.00,,120000.00
05/11/26,UPI/CR/430112345690/VANDANA MENON/vandana@okaxis/Gift,430112345690,05/11/26,,1500.00,121500.00
06/11/26,IMPS-P2A-430199887766-DEEPAK JOSHI-ICIC-FOOD,430199887766,06/11/26,640.00,,120860.00
08/11/26,SALARY NOV 2026 NEFT CR LUMINARY SOFTWARE PVT LTD,N2611,08/11/26,,85000.00,205860.00
10/11/26,BIL/BPAY/000412/AIRTEL 9876543210,000412,10/11/26,799.00,,205061.00
12/11/26,UPI/DR/430112345699/RAHUL/rahul.k@okicici/Dinner,430112345699,12/11/26,450.00,,204611.00
`;

test('for the user\'s own statement the Inspector shows what is in it, and fills as actions are run', async ({ page }) => {
  const file = join(mkdtempSync(join(tmpdir(), 'insp-')), 'my_bank.csv');
  writeFileSync(file, STATEMENT);
  await page.goto('/');
  await page.click('.side__item:has-text("Import")');
  await page.setInputFiles('input[aria-label="Statement file"]', file);
  await page.click('button:has-text("Save to vault")');
  await page.waitForSelector('.bars__bar');
  await page.click('.side__item:has-text("Inspector")');
  await expect(page.locator('h1')).toContainText('What actually left your browser');

  // Not a column of "not provided": what the statement holds, by kind, with an example of each.
  const device = page.locator('.panel', { hasText: 'On your device' });
  await expect(device).toContainText('sensitive items found in 6 transactions');
  await expect(device).toContainText('UPI IDs');
  await expect(device).toContainText('flipkart@axisb');
  await expect(device).toContainText('Mobile numbers');
  await expect(device).not.toContainText('not provided');

  // Nothing has left yet, and it says why, and what to try.
  await expect(page.locator('.runbar')).toContainText('Try an action');

  // A summary is the one action that sends something, with the names and numbers masked.
  await page.click('.runbar button:has-text("Monthly summary")');
  await expect(page.locator('.panel--dark')).toContainText('/v1/derived/summary', { timeout: 15000 });
  const sent = await page.locator('.panel--dark .code').innerText();
  expect(sent).not.toContain('flipkart@axisb');
  expect(sent).not.toContain('9876543210');

  // Spending insights is worked out here: nothing is sent, and the panel says so.
  await page.click('.runbar button:has-text("Spending insights")');
  await expect(page.locator('.panel--dark')).toContainText('no request was made');

  // Every action is in the log, with what it did.
  const log = page.locator('.log');
  await expect(log).toContainText('This session, action by action');
  await expect(log.locator('tr', { hasText: 'Monthly summary' })).toContainText('HYBRID');
  await expect(log.locator('tr', { hasText: 'Spending insights' }).first()).toContainText('LOCAL');
  await expect(log.locator('tr', { hasText: 'Spending insights' }).first()).toContainText('nothing');
  await expect(log.locator('tr', { hasText: 'Monthly summary' })).toContainText('0');
});

test('a field that was never sensitive is not shown as a leak when it is sent', async ({ page }) => {
  const file = join(mkdtempSync(join(tmpdir(), 'insp2-')), 'my_bank.csv');
  writeFileSync(file, STATEMENT);
  await page.goto('/');
  await page.click('.side__item:has-text("Import")');
  await page.setInputFiles('input[aria-label="Statement file"]', file);
  await page.click('button:has-text("Save to vault")');
  await page.waitForSelector('.bars__bar');
  await page.click('.side__item:has-text("Inspector")');
  await page.click('.runbar button:has-text("Monthly summary")');
  await expect(page.locator('.panel--dark')).toContainText('/v1/derived/summary', { timeout: 15000 });
  const category = page.locator('.panel', { hasText: 'What the policy decided' }).locator('.frow', { hasText: 'Category' });
  await expect(category).toContainText('NOT SENSITIVE');
  await expect(category).not.toContainText('AS-IS');
  // A date and an amount are still generalised, and the narration is still masked.
  const policy = page.locator('.panel', { hasText: 'What the policy decided' });
  await expect(policy.locator('.frow', { hasText: 'Amount' })).toContainText('GENERALISED');
  await expect(policy.locator('.frow', { hasText: 'Narration' })).toContainText('MASKED');
});
