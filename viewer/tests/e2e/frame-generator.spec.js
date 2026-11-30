/**
 * The grid frame generator (#104) on the demo bundle: the Frame button opens a panel over the 3D view, the bays
 * slider updates the summary, Apply writes the frame and lists it in model.json, and one undo removes all of it.
 * Esc closes the panel without writing anything.
 */
import { test, expect } from '@playwright/test';

test.describe.configure({ timeout: 120_000 });

async function openDemo(page) {
  await page.goto('editor.html?demo=1');
  await page.waitForFunction(() => window.__editor?.junctions().length > 0, null, { timeout: 60_000 });
  await expect(page.locator('#tool-frame')).toBeEnabled();
}

const model = (page) => page.evaluate(() => window.__editor.adapter().readJson('model.json'));
const fileExists = (page, path) => page.evaluate(async (p) => {
  try { await window.__editor.adapter().readJson(p); return true; } catch { return false; }
}, path);

test('Frame: a slider changes the frame, Apply writes it, one undo removes it (#104)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openDemo(page);

  await page.locator('#tool-frame').click();
  const panel = page.locator('.frame-panel');
  await expect(panel).toBeVisible();
  // opening the panel may add the placeholder material and sync model.json (a step of its own): compare with after
  await page.waitForTimeout(500);
  const before = await model(page);
  await expect(page.locator('#canvas')).toBeVisible();          // the 3D view stays in sight
  await expect(page.locator('#frame-summary')).toHaveText('24 columns, 34 beams, 3 slabs, 24 junctions');

  await page.locator('#frame-bays-x-range').fill('2');
  await expect(page.locator('#frame-bays-x')).toHaveValue('2');
  await expect(page.locator('#frame-summary')).toHaveText('18 columns, 24 beams, 3 slabs, 18 junctions');

  await page.locator('#frame-apply').click();
  await page.waitForFunction(() => window.__editor.status().startsWith('Frame generated'), null, { timeout: 60_000 });
  expect(await page.evaluate(() => window.__editor.status())).toBe('Frame generated: 18 columns, 24 beams, 3 slabs, 18 junctions');
  await expect(panel).toHaveCount(0);

  const after = await model(page);
  const added = after.elements.filter((id) => !before.elements.includes(id));
  expect(added).toHaveLength(42);
  expect(after.slabs.length - (before.slabs ?? []).length).toBe(3);
  expect(after.junctions.length - (before.junctions ?? []).length).toBe(18);
  const newStoreys = after.storeys.filter((id) => !(before.storeys ?? []).includes(id));
  expect(newStoreys.length).toBeGreaterThan(0);
  const storeyZ = await page.evaluate(() => window.__editor.storeys().getAll().map((s) => [s.id, s.z_m]));
  const z = Object.fromEntries(storeyZ);
  expect(storeyZ.map(([id]) => id)).toEqual(expect.arrayContaining(newStoreys));   // the editor shows them after the reload
  const zs = after.storeys.map((id) => z[id]);
  expect(zs).toEqual([...zs].sort((a, b) => a - b));                            // listed in level order
  expect(await fileExists(page, `elements/${added[0]}.json`)).toBe(true);

  await page.locator('#undo-btn').click();
  await page.waitForFunction(() => window.__editor.status().startsWith('Undone'), null, { timeout: 60_000 });
  const undone = await model(page);
  expect(undone.elements).toEqual(before.elements);
  expect(undone.storeys ?? []).toEqual(before.storeys ?? []);
  expect(await fileExists(page, `elements/${added[0]}.json`)).toBe(false);
  expect(errors).toEqual([]);
});

test('Frame: Esc closes the panel and writes nothing (#104)', async ({ page }) => {
  await openDemo(page);
  const before = await model(page);
  await page.locator('#tool-frame').click();
  await expect(page.locator('.frame-panel')).toBeVisible();
  await page.locator('#frame-storeys-range').fill('4');
  await page.keyboard.press('Escape');
  await expect(page.locator('.frame-panel')).toHaveCount(0);
  await expect(page.locator('#tool-select')).toHaveClass(/active/);
  expect((await model(page)).elements).toEqual(before.elements);
});
