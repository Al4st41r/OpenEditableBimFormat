// The Properties tab lists an imported entity's properties (#356, #323): read-only, in folds headed "IFC attributes",
// one per property set, then "Other".
import { test, expect } from '@playwright/test';

/** Every property fold in the panel, in page order, each heading with its own rows as [label, value]. */
const groups = (folds) => folds.evaluateAll((all) => all.map((fold) => ({
  heading: fold.querySelector('summary').textContent,
  rows: [...fold.querySelectorAll('.prop-row')].map((row) => [row.querySelector('label').textContent, row.querySelector('input').value]),
})));

test('IFC wall properties are listed read-only under their headings (#356)', async ({ page }) => {
  test.setTimeout(120_000);   // slow under load on the Pi
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // a new project has no ifc/mapping.json of its own, so the import's property keys are not renamed to a bundle's (#353)
  await page.goto('editor.html');
  await page.locator('#welcome-new').click();
  await page.getByRole('button', { name: 'Create' }).click();
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });

  const ifc = new URL('../../../fixtures/ifc/attributes-ifc4.ifc', import.meta.url).pathname;
  await page.locator('input[type="file"][accept=".ifc"]').setInputFiles(ifc);
  const report = page.locator('dialog.import-report-dialog');
  await expect(report).toBeVisible({ timeout: 90_000 });
  await report.getByRole('button', { name: 'Close' }).click();
  await expect(report).toHaveCount(0);
  // the import has a wall, so the junction survey opens after the report
  await expect(page.locator('#junction-survey')).toBeVisible({ timeout: 90_000 });
  await page.locator('#js-close').click();
  await expect(page.locator('#junction-survey')).toHaveCount(0);

  const wall = page.locator('#elements-list .tree-item').filter({ hasText: 'Box wall' });
  await expect(wall).toHaveCount(1);
  await wall.click();

  const folds = page.locator('#props-content [data-tab="properties"] details.prop-group');
  // FireRating is the wall's own REI90, not its type's REI60; AcousticRating and Width come from the type
  await expect.poll(() => groups(folds)).toEqual([
    { heading: 'IFC attributes', rows: [
      ['ifc_description', 'A solid outer wall, forming the right front side of the house.'],
      ['ifc_object_type', 'solidwall'],
      ['ifc_tag', 'W-01'],
      ['ifc_type_name', 'Cavity wall type'],
    ] },
    { heading: 'Pset_WallCommon', rows: [['fire_rating', 'REI90'], ['acoustic_rating', 'Rw 45'], ['is_external', 'true']] },
    { heading: 'Acme_Sizes', rows: [['width', '0.3']] },
    { heading: 'Other', rows: [['imported_from_ifc', 'true']] },
  ]);

  const inputs = folds.locator('.prop-row input');
  await expect(inputs).toHaveCount(9);
  for (const input of await inputs.all()) await expect(input).not.toBeEditable();
  for (const fold of await folds.all()) await expect(fold).toHaveJSProperty('open', true);

  const pset = folds.filter({ has: page.locator('summary', { hasText: 'Pset_WallCommon' }) });
  await pset.locator('summary').click();
  await expect(pset).toHaveJSProperty('open', false);
  await expect(pset.locator('.prop-row').first()).toBeHidden();
  await pset.locator('summary').click();
  await expect(pset).toHaveJSProperty('open', true);
  await expect(pset.locator('.prop-row').first()).toBeVisible();

  expect(errors).toEqual([]);
});
