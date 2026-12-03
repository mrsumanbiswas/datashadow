import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPayload, sensitiveValuesOf } from '../../shared/leak.ts';
import type { DemoVault } from '../../shared/types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const vault = JSON.parse(readFileSync(join(here, '../public/demo/suman.json'), 'utf8')) as DemoVault;
const sensitive = sensitiveValuesOf(vault);
const API = 'http://localhost:8080';

function traffic(page: Page) {
  const posts: { path: string; body: string }[] = [];
  const urls: string[] = [];
  page.on('request', (req) => {
    if (!req.url().startsWith(API)) return;
    urls.push(req.url());
    if (req.method() === 'POST') posts.push({ path: new URL(req.url()).pathname, body: req.postData() ?? '' });
  });
  return { posts, urls };
}

async function openShare(page: Page) {
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await page.click('.side__item:has-text("Share")');
  await expect(page.locator('h1')).toContainText('Choose what your accountant sees');
}

test('the privacy gate holds a share back, widening lets it through, and the server never sees exact values', async ({ page, browser }) => {
  const t = traffic(page);
  await openShare(page);

  // At the balanced level the demo person's details match enough people.
  await expect(page.locator('.strip--ok')).toContainText('5 people match');

  // The open level is finer, so far fewer people match and the share is held back.
  await page.click('.side__level button:has-text("Open")');
  await expect(page.locator('.strip--derived')).toContainText('Only 1 person matches');
  await expect(page.locator('button:has-text("Share report")')).toBeDisabled();

  // Making the details vaguer (income band, then PIN prefix, then birth decade) raises the count.
  await expect(page.locator('[data-widen]')).toContainText('Widen income band');
  for (let i = 0; i < 8 && (await page.locator('.strip--derived').count()) > 0; i++) {
    await page.click('[data-widen]');
  }
  await expect(page.locator('.strip--ok')).toBeVisible();
  await expect(page.locator('button:has-text("Share report")')).toBeEnabled();

  // The preview shows exactly what the server can read: bands and ciphertext, no names.
  const preview = await page.locator('.preview .code').innerText();
  expect(preview).toContain('dob_band');
  expect(preview).toContain('"received"');   // each month shows what came in as well as what went out, as bands
  expect(preview).toContain('ciphertext');
  expect(preview).not.toContain('Suman');
  expect(preview).not.toContain(vault.person.pan);

  await page.click('button:has-text("Share report")');
  await expect(page.locator('.shared')).toContainText('Report shared');

  // Only one request carried data, and it held none of the sensitive values.
  expect(t.posts.map((p) => p.path)).toEqual(['/v1/derived/share']);
  const body = t.posts[0]!.body;
  expect(scanPayload(body, sensitive)).toEqual({ hits: [], bytes: 0 });
  expect(body).not.toContain('Suman');
  expect(body).not.toContain(vault.person.pan);

  // The key lives only in the link's fragment: no request to the server contains it.
  const link = await page.locator('input[aria-label="Report link"]').inputValue();
  const match = /#\/report\/([a-p]{32})\/([a-p]{64})$/.exec(link);
  expect(match, link).not.toBeNull();
  const [, id, key] = match!;
  for (const u of t.urls) expect(u).not.toContain(key!);
  expect(body).not.toContain(key!);

  // What the server stored holds no exact value either.
  const stored = await page.request.get(`${API}/v1/public/share/${id}`);
  expect(stored.status()).toBe(200);
  const storedText = await stored.text();
  expect(storedText).not.toContain('Suman');
  expect(storedText).not.toContain(vault.person.pan);
  expect(storedText).not.toContain(key!);

  // The accountant opens the link and the exact details are decrypted on their device.
  const accountant = await (await browser.newContext()).newPage();
  const acct = traffic(accountant);
  await accountant.goto(link);
  await expect(accountant.locator('h1')).toContainText('Report shared with you');
  await expect(accountant.locator('.report')).toContainText('Suman Biswas');
  await expect(accountant.locator('.report')).toContainText(vault.person.pan);
  expect(acct.urls.every((u) => !u.includes(key!))).toBe(true);
  expect(acct.posts).toEqual([]);

  // Aadhaar and mobile were withheld, so they appear nowhere.
  const text = await accountant.locator('.report').innerText();
  expect(text).not.toContain(vault.person.aadhaar);
  expect(text).not.toContain(vault.person.phone);

  // A wrong key, or an unknown id, fails clearly instead of showing anything.
  const wrong = link.replace(/.$/, key!.endsWith('a') ? 'b' : 'a');
  await accountant.goto(wrong);
  await accountant.reload();
  await expect(accountant.locator('[role="alert"]')).toContainText('decryption key does not match');
  await accountant.goto(`/#/report/${'a'.repeat(32)}/${key}`);
  await accountant.reload();
  await expect(accountant.locator('[role="alert"]')).toContainText('not found');
});

test('sharing anyway is possible, and is recorded as the user\'s own choice', async ({ page }) => {
  const t = traffic(page);
  await openShare(page);
  await page.click('.side__level button:has-text("Open")');
  await expect(page.locator('.strip--derived')).toBeVisible();
  await page.click('button:has-text("Share anyway")');
  await expect(page.locator('.strip--ok')).toContainText('You chose to share anyway');
  await page.click('button:has-text("Share report")');
  await expect(page.locator('.shared')).toBeVisible();
  expect(t.posts.map((p) => p.path)).toEqual(['/v1/derived/share']);
  expect(scanPayload(t.posts[0]!.body, sensitive).bytes).toBe(0);
  await page.click('button:has-text("See what was sent")');
  await expect(page.locator('.decision__reason')).toContainText('You chose to share');
  await expect(page.locator('.panel--dark')).toContainText('0 identifier matches');
});

test('withholding everything exactly leaves no ciphertext at all', async ({ page }) => {
  const t = traffic(page);
  await openShare(page);
  await page.click('[aria-label="Full name"] button:has-text("Withhold")');
  await page.click('[aria-label="PAN"] button:has-text("Withhold")');
  await page.click('button:has-text("Share report")');
  await expect(page.locator('.shared')).toBeVisible();
  const body = JSON.parse(t.posts[0]!.body) as Record<string, unknown>;
  expect(body.ciphertext).toBeUndefined();
  const link = await page.locator('input[aria-label="Report link"]').inputValue();
  expect(link).toMatch(/#\/report\/[a-p]{32}\/-$/);
});

test('a link lasts as long as chosen, says when it ends, and only its owner can stop it', async ({ page, browser }) => {
  const t = traffic(page);
  await openShare(page);
  await expect(page.locator('.strip--ok')).toContainText('people match');

  // The default is a day; the user picks an hour.
  await expect(page.locator('[aria-label="Link lifetime"] .is-on')).toHaveText('24 hours');
  await page.click('[aria-label="Link lifetime"] button:has-text("1 hour")');
  await page.click('button:has-text("Share report")');
  await expect(page.locator('.shared')).toContainText('Report shared');
  expect(JSON.parse(t.posts[0]!.body).ttl_seconds).toBe(3600);

  // It says when it ends, and the time is about an hour away.
  await expect(page.locator('.shared')).toContainText('Works until');
  const link = await page.locator('input[aria-label="Report link"]').inputValue();
  const id = /#\/report\/([a-p]{32})\//.exec(link)![1]!;
  const stored = (await (await page.request.get(`${API}/v1/public/share/${id}`)).json()) as { expires_at: string };
  const ms = new Date(stored.expires_at).getTime() - Date.now();
  expect(ms).toBeGreaterThan(55 * 60_000);
  expect(ms).toBeLessThanOrEqual(60 * 60_000 + 5_000);

  // The recipient sees the end time too.
  const accountant = await (await browser.newContext()).newPage();
  await accountant.goto(link);
  await expect(accountant.locator('.report')).toContainText('Available until');

  // Nobody else can delete it: no secret, or a made-up one, does nothing.
  expect((await page.request.delete(`${API}/v1/derived/share/${id}`)).status()).toBe(400);
  expect((await page.request.delete(`${API}/v1/derived/share/${id}`, { headers: { 'X-Delete-Token': 'a'.repeat(64) } })).status()).toBe(404);
  expect((await page.request.get(`${API}/v1/public/share/${id}`)).status()).toBe(200);

  // The owner stops it: the server's copy is gone and the link dies.
  await page.click('button:has-text("Stop sharing now")');
  await expect(page.locator('[role="status"]')).toContainText('Stopped');
  await expect(page.locator('.shared')).toHaveCount(0);
  expect((await page.request.get(`${API}/v1/public/share/${id}`)).status()).toBe(404);
  await accountant.reload();
  await expect(accountant.locator('[role="alert"]')).toContainText('not found');
});

test('a share carries as many months as the sender chooses, and says how many there are', async ({ page }) => {
  const t = traffic(page);
  await openShare(page);
  const months = async () => ((await page.locator('.preview .code').innerText()).match(/"m":/g) ?? []).length;

  // The sample holds a year. A year is what it starts with.
  await expect(page.locator('[aria-label="Months shared"] .is-on')).toHaveText('12');
  await expect(page.locator('.preview')).toContainText('12 of 12 in your vault');
  expect(await months()).toBe(12);
  await page.click('[aria-label="Months shared"] button:has-text("3")');
  expect(await months()).toBe(3);
  await page.click('[aria-label="Months shared"] button:has-text("All")');
  expect(await months()).toBe(12);

  await page.click('[aria-label="Months shared"] button:has-text("6")');
  await page.click('button:has-text("Share report")');
  await expect(page.locator('.shared')).toContainText('Report shared');
  const sent = JSON.parse(t.posts[0]!.body) as { generalised: { totals: unknown[] } };
  expect(sent.generalised.totals).toHaveLength(6);
});

test('amounts can be shared exactly, but only encrypted: the server holds nothing readable and the accountant sees the real figures', async ({ page, browser }) => {
  const t = traffic(page);
  await openShare(page);
  await page.click('.shrow:has-text("Transactions") button:has-text("Exact")');
  await expect(page.locator('[role="note"]')).toContainText('Exact amounts are encrypted');

  // The sender still chooses how many months, for exact figures as for bands.
  await expect(page.locator('[aria-label="Months shared"]')).toBeVisible();
  await page.click('[aria-label="Months shared"] button:has-text("3")');
  await expect(page.locator('.preview')).toContainText('3 of 12 in your vault');
  await page.click('[aria-label="Months shared"] button:has-text("12")');
  await expect(page.locator('.preview')).toContainText('12 of 12 in your vault');

  // What the server will be able to read has no figures, only ciphertext.
  const preview = await page.locator('.preview .code').innerText();
  expect(preview).toContain('ciphertext');
  expect(preview).not.toContain('"totals"');
  expect(preview).toContain('Transactions');

  await page.click('button:has-text("Share report")');
  await expect(page.locator('.shared')).toContainText('Report shared');
  const body = t.posts.find((p) => p.path === '/v1/derived/share')!.body;
  expect(body).not.toMatch(/₹|spent|received|payments/);
  expect(scanPayload(body, sensitive)).toEqual({ hits: [], bytes: 0 });

  const link = await page.locator('input[aria-label="Report link"]').inputValue();
  const id = /#\/report\/([a-p]{32})\//.exec(link)![1]!;
  const stored = await (await page.request.get(`${API}/v1/public/share/${id}`)).text();
  expect(stored).not.toMatch(/₹|spent|received|payments/);

  // With the link, the accountant reads the real amounts, month by month.
  const accountant = await (await browser.newContext()).newPage();
  await accountant.goto(link);
  await expect(accountant.locator('.report')).toContainText('Transactions');
  const text = await accountant.locator('.report').innerText();
  expect(text).toMatch(/2026-11: spent ₹[\d,]+\.\d{2}, received ₹[\d,]+\.\d{2}, \d+ payments/);
  expect(text.match(/\d{4}-\d{2}: spent/g)!.length).toBe(12);
});
