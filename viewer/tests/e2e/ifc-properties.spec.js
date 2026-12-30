// The Properties tab lists an imported entity's properties (#356, #323): read-only, in folds headed "IFC attributes",
// one per property set, then "Other". An opening's are listed under it on the Element tab (#383).
import { test, expect } from '@playwright/test';

/** Every property fold in the panel, in page order, each heading with its own rows as [label, value]. */
const groups = (folds) => folds.evaluateAll((all) => all.map((fold) => ({
  heading: fold.querySelector('summary').textContent,
  rows: [...fold.querySelectorAll('.prop-row')].map((row) => [row.querySelector('label').textContent, row.querySelector('input').value]),
})));

/** Start a new project, import fixtures/ifc/<name> and close the import report and the junction survey. */
async function importIntoNewProject(page, name) {
  // a new project has no ifc/mapping.json of its own, so the import's property keys are not renamed to a bundle's (#353)
  await page.goto('editor.html');
  await page.locator('#welcome-new').click();
  await page.getByRole('button', { name: 'Create' }).click();
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });

  const ifc = new URL(`../../../fixtures/ifc/${name}`, import.meta.url).pathname;
  await page.locator('input[type="file"][accept=".ifc"]').setInputFiles(ifc);
  const report = page.locator('dialog.import-report-dialog');
  await expect(report).toBeVisible({ timeout: 90_000 });
  await report.getByRole('button', { name: 'Close' }).click();
  await expect(report).toHaveCount(0);
  // the import has a wall, so the junction survey opens after the report
  await expect(page.locator('#junction-survey')).toBeVisible({ timeout: 90_000 });
  await page.locator('#js-close').click();
  await expect(page.locator('#junction-survey')).toHaveCount(0);
}

test('IFC wall properties are listed read-only under their headings (#356)', async ({ page }) => {
  test.setTimeout(120_000);   // slow under load on the Pi
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await importIntoNewProject(page, 'attributes-ifc4.ifc');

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

test('IFC opening properties are listed read-only under each opening (#383)', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await importIntoNewProject(page, 'opening-properties-ifc4.ifc');

  const ids = await page.evaluate(() => Object.fromEntries(window.__editor.openings().map((o) => [o.description, o.id])));
  const wallOpening = ids['Window opening'];
  const slabOpening = ids.Riser;
  expect(wallOpening).toBeTruthy();
  expect(slabOpening).toBeTruthy();

  const wall = page.locator('#elements-list .tree-item').filter({ hasText: 'Box wall' });
  const slab = page.locator('#elements-list .tree-item').filter({ hasText: 'Ground floor slab' });
  await expect(wall).toHaveCount(1);
  await expect(slab).toHaveCount(1);

  const openings = page.locator('#props-content [data-tab="element"] details[data-fold="element.openings"]');
  const foldsOf = (id) => openings.locator(`details.prop-group[data-opening-props="${id}"]`);
  const expectReadOnlyAndClosed = async (folds, rowCount) => {
    const inputs = folds.locator('.prop-row input');
    await expect(inputs).toHaveCount(rowCount);
    for (const input of await inputs.all()) await expect(input).not.toBeEditable();
    for (const fold of await folds.all()) {
      await expect(fold).toHaveJSProperty('open', false);
      await expect(fold.locator('.prop-row').first()).toBeHidden();
    }
  };

  // the slab first, before any fold has been opened: the two openings share fold keys
  await slab.click();
  await page.locator('#props-tabs [data-tab="element"]').click();
  const slabFolds = foldsOf(slabOpening);
  await expect.poll(() => groups(slabFolds)).toEqual([
    { heading: 'IFC attributes', rows: [['ifc_object_type', 'service riser']] },
    { heading: 'Pset_OpeningElementCommon', rows: [['purpose', 'Services']] },
  ]);
  await expectReadOnlyAndClosed(slabFolds, 2);

  await wall.click();
  const wallFolds = foldsOf(wallOpening);
  await expect.poll(() => groups(wallFolds)).toEqual([
    { heading: 'IFC attributes', rows: [
      ['ifc_description', 'Structural opening for W1'],
      ['ifc_object_type', 'structural opening'],
      ['ifc_tag', 'O-01'],
    ] },
    { heading: 'Pset_OpeningElementCommon', rows: [['purpose', 'Window'], ['fire_exit', 'false']] },
    { heading: 'Acme_Opening', rows: [['lintel_mark', 'L-07']] },
    { heading: 'Acme_OpeningQuantities', rows: [['acme_opening_quantities_reveal_area_m2', '1.32']] },
  ]);
  await expectReadOnlyAndClosed(wallFolds, 7);

  const pset = wallFolds.filter({ has: page.locator('summary', { hasText: 'Pset_OpeningElementCommon' }) });
  await expect(pset).toHaveAttribute('data-fold', 'opening.props.Pset_OpeningElementCommon');
  await pset.locator('summary').click();
  await expect(pset).toHaveJSProperty('open', true);
  await expect(pset.locator('.prop-row')).toHaveCount(2);
  for (const row of await pset.locator('.prop-row').all()) await expect(row).toBeVisible();

  // the fold's state is kept by its key when the panel is rebuilt
  await slab.click();
  await expect(slabFolds).toHaveCount(2);
  await wall.click();
  await expect(pset).toHaveJSProperty('open', true);
  await expect(pset.locator('.prop-row').first()).toBeVisible();

  // editing a field of the opening leaves its imported properties as they are
  const saved = () => page.evaluate((id) => window.__editor.adapter().readJson(`openings/${id}.json`), wallOpening);
  const before = (await saved()).properties;
  expect(before).toMatchObject({ purpose: 'Window', lintel_mark: 'L-07', ifc_tag: 'O-01' });
  const description = page.locator(`#field-${wallOpening}-description`);
  await description.fill('Kitchen window');
  await description.press('Tab');
  await expect.poll(async () => (await saved()).description).toBe('Kitchen window');
  expect((await saved()).properties).toEqual(before);

  expect(errors).toEqual([]);
});
