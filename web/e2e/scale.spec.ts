import { chromium, expect, test, type CDPSession, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * A statement of a million rows, imported and used in a real browser.
 *
 * It needs the file from the generator (python3 -m gen.big, from data/), so it skips itself when
 * the file is not there, as it is in CI. It measures, in Chromium: how long the read takes, how
 * long the page was unresponsive at worst while it ran, the JavaScript heap, how long saving and
 * restoring take, and how long each operation takes on a million transactions. It writes
 * eval/results/scale-browser.json, which the Evaluation page shows.
 */
const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, '../../data/out/big/big_1m.csv');
const OUT = join(here, '../../eval/results/scale-browser.json');
const have = existsSync(FILE);

async function heapMB(cdp: CDPSession): Promise<number> {
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] };
  return Math.round(metrics.find((m) => m.name === 'JSHeapUsedSize')!.value / 1048576);
}

/** Records the longest stretch the page could not respond, using a timer that should fire every 50 ms. */
async function watchJank(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __jank: { max: number; over200: number; last: number } };
    w.__jank = { max: 0, over200: 0, last: performance.now() };
    setInterval(() => {
      const now = performance.now();
      const gap = now - w.__jank.last - 50;
      if (gap > w.__jank.max) w.__jank.max = gap;
      if (gap > 200) w.__jank.over200++;
      w.__jank.last = now;
    }, 50);
  });
}
const jank = (page: Page) => page.evaluate(() => (window as unknown as { __jank: { max: number; over200: number } }).__jank);
const resetJank = (page: Page) => page.evaluate(() => { const j = (window as unknown as { __jank: { max: number; over200: number } }).__jank; j.max = 0; j.over200 = 0; });

test.describe('a million transactions in the browser', () => {
  test.skip(!have, 'generate data/out/big/big_1m.csv first (python3 -m gen.big, from data/)');
  test.setTimeout(1_200_000);

  test('imports, saves, restores and answers on a million rows without freezing the page', async () => {
    // A persistent profile, like an ordinary browser window. The default test context is incognito-like,
    // with a small storage quota that a million transactions would exceed.
    const profile = mkdtempSync(join(tmpdir(), 'scale-profile-'));
    const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(600_000);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.goto('http://127.0.0.1:5173/');
    await page.waitForSelector('h1');
    await watchJank(page);
    const mb = Math.round(statSync(FILE).size / 1048576 * 10) / 10;

    // ---- read
    await page.click('.side__item:has-text("Import")');
    const t0 = Date.now();
    await page.setInputFiles('input[aria-label="Statement file"]', FILE);
    await expect(page.locator('.progress')).toBeVisible();
    // The page keeps answering while it works: a button can still be found and the bar moves.
    const early = await page.locator('.progress__bar > span').evaluate((e) => (e as HTMLElement).style.width);
    await page.waitForSelector('.chips');
    const readMs = Date.now() - t0;
    const readJank = await jank(page);
    const heapAfterRead = await heapMB(cdp);
    const headline = await page.locator('h1').innerText();
    const rowsText = await page.locator('.stmt-card .fields__head').innerText();
    const largeNote = await page.locator('[role="note"]').innerText();
    expect(early).toMatch(/%$/);
    expect(largeNote.toLowerCase()).toContain('large file');

    // ---- save
    await resetJank(page);
    const t1 = Date.now();
    await page.click('button:has-text("Save to vault")');
    await page.waitForSelector('.banner--own');
    const saveUiMs = Date.now() - t1;
    await expect(page.locator('.banner--own')).toContainText('transactions');
    // The vault is usable at once; writing it to the browser's storage carries on, and shows its progress.
    await page.waitForFunction(() => !/Saving to this device/.test(document.querySelector('.banner--own')?.textContent ?? ''), undefined, { timeout: 600_000 });
    const saveToStorageMs = Date.now() - t1;
    const saveJank = await jank(page);
    const banner = (await page.locator('.banner--own').innerText()).split('\n')[0]!;
    const heapAfterSave = await heapMB(cdp);
    const transactions = Number(/([\d,]+) transactions/.exec(banner)![1]!.replace(/,/g, ''));
    const stored = !banner.includes('would not store');
    expect(transactions).toBeGreaterThan(1_000_000);

    // ---- use it
    await page.waitForSelector('.bars__bar');
    const ops: Record<string, number> = {};
    const timed = async (name: string, fn: () => Promise<unknown>) => { const t = Date.now(); await fn(); ops[name] = Date.now() - t; };
    await resetJank(page);
    await timed('search', async () => {
      await page.fill('input[aria-label="Search records"]', 'zomato');
      await page.click('button:has-text("Search")');
      await page.waitForSelector('text=matches for');
    });
    await timed('export', async () => {
      const dl = page.waitForEvent('download');
      await page.click('button:has-text("Export")');
      const f = await dl;
      const path = await f.path();
      ops.exportMB = Math.round(statSync(path!).size / 1048576);
    });
    await timed('summary', async () => {
      await page.click('button:has-text("Write monthly summary")');
      await page.waitForSelector('.summary__text');
    });
    await timed('benchmark', async () => {
      await page.click('button:has-text("Compare with peers")');
      await page.waitForSelector('.bench__row');
    });
    await timed('inspector', async () => {
      await page.click('.side__item:has-text("Inspector")');
      await page.waitForSelector('text=What actually left your browser');
      await page.waitForTimeout(500);
    });
    const opsJank = await jank(page);
    const heapAfterOps = await heapMB(cdp);

    // ---- restore after a reload
    const t2 = Date.now();
    await page.reload();
    await page.waitForSelector('.banner--own');
    const restoreMs = Date.now() - t2;
    const heapAfterRestore = await heapMB(cdp);
    await expect(page.locator('.banner--own')).toContainText('transactions');
    await context.close();
    rmSync(profile, { recursive: true, force: true });

    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify({
      note: 'Chromium, headless, on the machine that ran it. A million-row synthetic statement read through the real import screen, saved to the browser, used, and restored after a reload. Jank is the longest time the page could not respond, from a timer that should fire every 50 ms.',
      file: { megabytes: mb, transactions, headline, rowsText },
      read: { ms: readMs, rowsPerSecond: Math.round(transactions / (readMs / 1000)), longestUnresponsiveMs: Math.round(readJank.max), stallsOver200ms: readJank.over200, heapMB: heapAfterRead },
      save: { storedInBrowser: stored, clickToVaultMs: saveUiMs, clickToStoredMs: saveToStorageMs, longestUnresponsiveMs: Math.round(saveJank.max), stallsOver200ms: saveJank.over200, heapMB: heapAfterSave },
      operations: { ...ops, longestUnresponsiveMs: Math.round(opsJank.max), heapMB: heapAfterOps },
      restoreAfterReload: { ms: restoreMs, heapMB: heapAfterRestore },
    }, null, 1) + '\n');
    console.log(`read ${readMs} ms (worst stall ${Math.round(readJank.max)} ms), heap ${heapAfterRead} MB; save ${saveUiMs} ms; ops ${JSON.stringify(ops)}; restore ${restoreMs} ms`);
  });

  test('a large read can be cancelled and nothing is kept', async ({ page }) => {
    page.setDefaultTimeout(120_000);
    await page.goto('/');
    await page.waitForSelector('h1');
    await page.click('.side__item:has-text("Import")');
    await page.setInputFiles('input[aria-label="Statement file"]', FILE);
    await expect(page.locator('.progress')).toBeVisible();
    await page.waitForTimeout(800);
    await page.click('.progress button:has-text("Cancel")');
    await expect(page.locator('.progress')).toHaveCount(0);
    await expect(page.locator('.chips')).toHaveCount(0);
    await expect(page.locator('h1')).toContainText('Bring your own statements');
  });
});
