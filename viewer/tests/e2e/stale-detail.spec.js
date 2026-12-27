// A detail whose profile has changed (#343): the detail editor says so, "Mark as checked" records the new build-up as an
// edit that Undo takes back, and Save alone keeps the old record.
import { test, expect } from '@playwright/test';

const DETAIL = 'detail-corner-cavity-butt';
const PROFILE = 'profile-cavity-250';

const open = async (page) => {
  await page.goto(`workspace.html?bundle=terraced-house.oebf&detail=${DETAIL}`);
  await page.waitForFunction((id) => window.__detailEditor?.state()?.doc.id === id && window.__workspace?.model(), DETAIL, { timeout: 30_000 });
};
const stored = (page, path) => page.evaluate((path) => window.__detailEditor.session().store.readJson(path), path);
const record = (page) => page.evaluate(() => window.__detailEditor.state().doc.members[0].drawn_for.width_m);

/** Thicken the first layer of the cavity wall by 50 mm in the profile editor, then go back to the detail. */
async function thicken(page) {
  await page.locator('#units-select').selectOption('mm');
  await page.locator('#profile-btn').click();
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.plane)).toBe('sweep');
  await expect(page.locator('#stale-notice')).toBeHidden();   // not over the profile
  const thick = page.locator('#layer-list .layer-thick').first();
  await thick.fill('152');
  await thick.dispatchEvent('input');
  await thick.dispatchEvent('change');
  await expect.poll(async () => (await stored(page, `profiles/${PROFILE}.json`)).assembly[0].thickness).toBeCloseTo(0.152, 6);
  await page.locator(`#library-list .lib-item[data-kind="detail"][data-id="${DETAIL}"]`).click();
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.plane)).toBe('plan');
}

test('a changed profile shows a notice; Mark as checked clears it and Undo brings it back', async ({ page }) => {
  await open(page);
  const bar = page.locator('#stale-notice');
  await expect(bar).toBeHidden();
  await thicken(page);
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('This detail may describe an old build-up');
  await expect(bar).toContainText(`through-wall: ${PROFILE} was 290 mm wide (102, 75, 100, 13); now 340 mm (152, 75, 100, 13)`);
  await expect(bar).toContainText('Saving alone keeps the warning.');

  await page.locator('#stale-check').click();
  await expect(bar).toBeHidden();
  expect(await record(page)).toBe(0.34);
  await expect(page.locator('#dirty')).toBeVisible();

  await page.locator('#undo-btn').click();
  await expect(bar).toBeVisible();
  expect(await record(page)).toBe(0.29);

  await page.locator('#stale-hide').click();
  await expect(bar).toBeHidden();
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});

test('saving without marking keeps the record, and the notice', async ({ page }) => {
  await open(page);
  await thicken(page);
  await page.locator('#save-btn').click();
  await expect(page.locator('#dirty')).toBeHidden();
  await expect(page.locator('#stale-notice')).toBeVisible();
  expect((await stored(page, `details/${DETAIL}.json`)).members[0].drawn_for.width_m).toBe(0.29);
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});

test('at phone width the notice stays inside the drawing', async ({ page }) => {
  await open(page);
  await thicken(page);
  await page.setViewportSize({ width: 390, height: 800 });
  const [bar, wrap] = await Promise.all(['#stale-notice', '#canvas-wrap'].map((s) => page.locator(s).boundingBox()));
  expect(bar.x).toBeGreaterThanOrEqual(wrap.x);
  expect(bar.x + bar.width).toBeLessThanOrEqual(wrap.x + wrap.width);
});
