/**
 * X-ray (#172) on the demo bundle: the wall ties inside the cavity wall are hidden by it by default; the X-ray button
 * beside the render modes draws them through the wall, in every mode, and the choice is kept after a reload.
 */
import { test, expect } from '@playwright/test';

test.describe.configure({ timeout: 90_000 });

/** Record what can stop the editor's script: thrown errors, and scripts or files that do not arrive. */
function watchPage(page) {
  const seen = { errors: [], requests: [] };
  page.on('pageerror', (e) => seen.errors.push(e.message));
  page.on('requestfailed', (r) => seen.requests.push(`${r.url()}: ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) seen.requests.push(`${r.url()}: HTTP ${r.status()}`); });
  return seen;
}

/** Open the demo and wait for it. A page left on the start screen (#351) fails with the reason, not only a timeout. */
async function openDemo(page, seen) {
  await page.goto('editor.html?demo=1');
  try {
    await page.waitForFunction(() => window.__editor?.junctions().length > 0 && window.__editor.xray().inWalls > 0, null, { timeout: 60_000 });
  } catch (e) {
    const state = await page.evaluate(() => ({
      url: location.href,
      scriptFinished: document.querySelectorAll('.welcome-starter').length > 0,   // added at the end of editor.js
      status: document.getElementById('status-bar')?.textContent,
    })).catch((err) => `page did not answer: ${err.message}`);
    throw new Error(`The demo did not load: ${JSON.stringify({ state, ...seen }, null, 2)}`, { cause: e });
  }
}

test('X-ray is off by default, shows objects inside walls through them, and is remembered (#172)', async ({ page }) => {
  const seen = watchPage(page);
  await openDemo(page, seen);   // each test has its own browser context, so no X-ray choice is stored yet
  const btn = page.locator('#xray-toggle');
  await expect(btn).toBeVisible();
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.__editor.xray())).toMatchObject({ on: false, throughWalls: 0 });

  await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(btn).toHaveClass(/active/);
  let state = await page.evaluate(() => window.__editor.xray());
  expect(state.throughWalls).toBe(state.inWalls);

  // a render-mode switch keeps it
  for (const id of ['#render-lines', '#render-solid', '#render-solid-edges']) {
    await page.locator(id).click();
    state = await page.evaluate(() => window.__editor.xray());
    expect(state.throughWalls).toBe(state.inWalls);
  }

  await openDemo(page, seen);   // reload: remembered
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  state = await page.evaluate(() => window.__editor.xray());
  expect(state.throughWalls).toBe(state.inWalls);

  await btn.click();
  expect(await page.evaluate(() => window.__editor.xray())).toMatchObject({ on: false, throughWalls: 0 });
  expect(seen.errors).toEqual([]);
});
