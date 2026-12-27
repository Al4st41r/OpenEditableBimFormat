// Junction survey (#129): review the distinct junctions, apply a detail to a type, and see an element's junctions.
import { test, expect } from '@playwright/test';

async function openDemo(page, demo) {
  await page.goto(`editor.html?demo=${demo}`);
  await page.waitForFunction(() => window.__editor?.junctionMarkers().length > 0, null, { timeout: 90_000 });
}

test('terraced house: survey rows, Apply to all, and the element Junctions fold', async ({ page }) => {
  test.setTimeout(150_000);   // demo load and a reload: slow under load on the Pi
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openDemo(page, '1');

  await page.locator('#survey-junctions-btn').click();
  const survey = page.locator('#junction-survey');
  await expect(survey).toBeVisible();
  await expect(page.locator('#js-summary')).toContainText('5 junctions in the bundle, 4 more found where walls meet');
  await expect(page.locator('#js-add-found')).toHaveText('Add the 4 found junctions');
  const rows = survey.locator('.js-row');
  await expect(rows.first()).toBeVisible();
  // The four walls stand on the ground slab: a section junction type (#310)
  const onSlab = rows.filter({ hasText: 'Wall on slab (section): profile-cavity-250' });
  await expect(onSlab.locator('.js-count')).toHaveText('4 (4 found)');
  const corner = rows.filter({ hasText: 'L corner: profile-cavity-250 and profile-cavity-250, 90°' });
  await expect(corner).toHaveCount(1);
  await expect(corner.locator('.js-count')).toHaveText('5');
  await expect(corner.locator('.js-with-detail')).toHaveText('4 (detail-corner-cavity-butt)');

  // Apply to all, without replacing: only the padstone, which has no detail, is written
  await corner.locator('.js-detail').selectOption('detail-corner-cavity-butt');
  await corner.locator('.js-apply').click();
  await expect(page.locator('#js-summary')).toBeVisible();
  await expect(survey.locator('.js-row').filter({ hasText: 'L corner' }).locator('.js-with-detail')).toHaveText('5 (detail-corner-cavity-butt)', { timeout: 60_000 });
  const padstone = await page.evaluate(() => JSON.parse(window.__editor.adapter()._map.get('junctions/junction-ne-padstone.json')));
  expect(padstone.detail_id).toBe('detail-corner-cavity-butt');
  expect(padstone.rule).toBe('custom');   // the rest of the file is kept

  // Show steps through the group's junctions
  await survey.locator('.js-row').filter({ hasText: 'L corner' }).locator('.js-show').click();
  await expect.poll(() => page.evaluate(() => window.__editor.status())).toMatch(/^Junction junction-.+ \(1 of 5\)/);
  await page.locator('#js-close').click();
  await expect(survey).toHaveCount(0);

  // Click the south wall near the south-west corner: its Junctions fold lists that corner first
  await page.evaluate(() => window.__editor.lookAt([0.8, -12, 1.4], [0.8, 0, 1.2]));
  const at = await page.evaluate(() => window.__editor.worldToScreen(0.6, -0.15, 0.6));
  await page.mouse.click(at.clientX, at.clientY);
  await expect.poll(() => page.evaluate(() => window.__editor.selectedId())).toBe('element-wall-south-gf');
  const fold = page.locator('[data-fold="element.junctions"]');
  await expect(fold).toBeVisible();
  const first = fold.locator('.ej-row').first();
  await expect(first).toHaveAttribute('data-junction-id', 'junction-sw-corner');
  await expect(first.locator('.ej-type')).toHaveText('L corner: profile-cavity-250 and profile-cavity-250, 90°');
  await expect(first.locator('.ej-detail')).toHaveText('detail-corner-cavity-butt');
  await expect(first.locator('.ej-distance')).toContainText('from the click');
  await expect(first.locator('.ej-edit-detail')).toBeVisible();
  await first.locator('.ej-show').click();
  await expect.poll(() => page.evaluate(() => window.__editor.status())).toBe('Junction junction-sw-corner');

  // Picked from the tree: no click point, so no distance
  await page.locator('#elements-list .tree-item[data-element-id="element-wall-south-gf"]').click();
  await expect(page.locator('[data-fold="element.junctions"] .ej-row').first()).toBeVisible();
  await expect(page.locator('[data-fold="element.junctions"] .ej-distance')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('NMB two-storey: the junctions found where walls and slabs meet are added in one step', async ({ page }) => {
  test.setTimeout(180_000);
  await openDemo(page, 'nmb-two-storey');
  const before = await page.evaluate(() => window.__editor.junctions().length);

  await page.evaluate(() => window.__editor.openJunctionSurvey());
  await expect(page.locator('#js-summary')).toContainText(/more found where walls meet/);
  const label = await page.locator('#js-add-found').textContent();
  const found = Number(/Add the (\d+) found/.exec(label)?.[1]);
  expect(found).toBeGreaterThan(0);
  await expect(page.locator('#junction-survey .js-row').first()).toBeVisible();

  await page.locator('#js-add-found').click();
  await expect(page.locator('#js-summary')).toContainText('no more found where walls meet', { timeout: 90_000 });
  expect(await page.evaluate(() => window.__editor.junctions().length)).toBe(before + found);

  // The found junctions have no grid location: section ones are marked on the lower column top and the roof slab top
  const marker = (id) => page.evaluate((j) => window.__editor.junctionMarkers().find((m) => m.id === j), id);
  const stacked = await marker('junction-s-1');
  expect([stacked.x, stacked.y, stacked.z].map((v) => +v.toFixed(3))).toEqual([7.5, 3, 2.777]);
  const parapet = await marker('junction-on-3');
  expect([parapet.x, parapet.y, parapet.z].map((v) => +v.toFixed(3))).toEqual([4.45, 0, 6.252]);

  // Raising the roof build-up moves that marker without a reload; one undo step puts it back
  await page.locator('#js-close').click();
  await page.locator('#elements-list .tree-item[data-element-id="slab-roof-buildup"]').click();
  const elevation = page.locator('#field-elevation_m');
  const raised = String(Number(await elevation.inputValue()) + 100);   // mm
  await elevation.fill(raised);
  await elevation.press('Enter');
  await expect.poll(async () => (await marker('junction-on-3'))?.z.toFixed(3), { timeout: 30_000 }).toBe('6.352');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await marker('junction-on-3'))?.z.toFixed(3), { timeout: 60_000 }).toBe('6.252');
  await page.evaluate(() => window.__editor.openJunctionSurvey());
  const model = await page.evaluate(() => JSON.parse(window.__editor.adapter()._map.get('model.json')));
  expect(model.junctions.filter((id) => /^junction-(l|t|x|i|s|on|under|edge)-\d+$/.test(id))).toHaveLength(found);

  // One undo step takes them all away again
  await page.locator('#js-close').click();
  await page.locator('#viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.__editor.junctions().length), { timeout: 60_000 }).toBe(before);
});

test('IFC import with walls shows the import report, then opens the junction survey', async ({ page }) => {
  test.setTimeout(150_000);
  await openDemo(page, '1');
  const ifc = new URL('../../../fixtures/ifc/wall-box.ifc', import.meta.url).pathname;
  await page.locator('input[type="file"][accept=".ifc"]').setInputFiles(ifc);
  // the import report (#317): a table per IFC class, closed before the survey opens
  const report = page.locator('dialog.import-report-dialog');
  await expect(report).toBeVisible({ timeout: 90_000 });
  await expect(report.locator('.import-report-table')).toContainText('IfcWall');
  await expect(report.locator('.import-report-totals')).toContainText('imported');
  await report.getByRole('button', { name: 'Close' }).click();
  await expect(report).toHaveCount(0);
  await expect(page.locator('#junction-survey')).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('#js-summary')).toContainText('junctions in the bundle');
  await expect.poll(() => page.evaluate(() => window.__editor.status())).toMatch(/^Imported 1 elements.*Junction survey: review where the imported wall meets the others/);
});
