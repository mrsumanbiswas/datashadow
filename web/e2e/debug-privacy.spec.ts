import { expect, test } from '@playwright/test';

const API = 'http://localhost:8080';

/**
 * The server keeps each request body for the Inspector. That view must belong to
 * the session that made the request and to nobody else.
 */
test('the debug view is private to the session that made the request', async ({ page, request }) => {
  await page.goto('/');
  await page.click('button:has-text("Use sample data")');
  await page.waitForSelector('.bars__bar');
  await page.click('button:has-text("Naive mode")'); // the naive share sends the profile, so there is something to protect
  await page.waitForSelector('.insights');
  await page.click('button:has-text("Share report")');
  await page.waitForSelector('.leak-mark');

  // This tab sees its own request in the "Server received" panel.
  await expect(page.locator('.panel--dark')).toContainText('/v1/naive/share');

  // Anyone without a session id is refused.
  const none = await request.get(`${API}/v1/debug/entries`);
  expect(none.status()).toBe(400);

  // A different, valid session id gets an empty list, not this tab's data.
  const other = await request.get(`${API}/v1/debug/entries?session=${'0'.repeat(32)}`);
  expect(other.status()).toBe(200);
  expect(await other.json()).toEqual([]);

  // A second browser tab starts with no server-received entries.
  const page2 = await page.context().newPage();
  await page2.goto('/');
  await page2.waitForSelector('.bars__bar');
  await page2.click('.side__item:has-text("Inspector")');
  await expect(page2.locator('.panel--dark')).not.toContainText('/v1/naive/share');
});
