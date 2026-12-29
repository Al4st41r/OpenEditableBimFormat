// #352: a second bundle shown beside the first, lined up by their georeference. The pair is the buildingSMART building
// and electrical models of one site, imported with the viewer's own importer and opened as archives.
import { test, expect } from '@playwright/test';
import { alignment } from '../../src/geo/georeference.js';
import { importBundle, zipBundle, BUILDING_IFC, ELECTRICAL_IFC } from './ifcBundle.js';

let building, electrical;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  building = await importBundle(BUILDING_IFC, 'Building');
  electrical = await importBundle(ELECTRICAL_IFC, 'Electrical');
});

const archive = (name, files) => ({ name: `${name}.zip`, mimeType: 'application/zip', buffer: zipBundle(files) });
const georefOf = (files) => JSON.parse(files.get('model.json')).georeference;

async function choose(page, button, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(button)]);
  await chooser.setFiles(file);
}
async function addSecond(page, file) {
  await page.click('#add-bundle-btn');
  await choose(page, '#add-archive-btn', file);
}
const second = (page) => page.evaluate(() => window.__viewer.second()?.matrix.elements ?? null);
const status = (page) => page.locator('#status');

test('a second bundle is lined up with the first, survives a redraw, and can be removed', async ({ page }) => {
  test.setTimeout(150_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('viewer.html');
  const add = page.locator('#add-bundle-btn');
  await expect(add).toBeDisabled();
  await choose(page, '#open-file-btn', archive('building', building));
  await expect(status(page)).toContainText('mesh(es) loaded', { timeout: 60_000 });

  // the panel: keyboard, Escape, and no "Remove" before there is a second
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(add).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#add-folder-btn')).toBeFocused();
  await expect(page.locator('#remove-second-btn')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(add).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#add-bundle-panel')).toBeHidden();
  await expect(add).toBeFocused();

  await addSecond(page, archive('electrical', electrical));
  const together = 'Building + Electrical — lined up by georeference: origins 32.1 m apart, turned 60.0°';
  await expect(status(page)).toHaveText(together, { timeout: 60_000 });
  const expected = alignment(georefOf(building), georefOf(electrical)).matrix;
  (await second(page)).forEach((v, i) => expect(v).toBeCloseTo(expected[i], 9));
  // the first is where it was
  expect(await page.evaluate(() => window.__viewer.scene().matrix.elements)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: '/tmp/oebf-second-bundle.png' });

  // "Show coursing" draws both again
  const uuid = () => page.evaluate(() => window.__viewer.second()?.uuid);
  const before = await uuid();
  await page.click('#courses-btn');
  await expect.poll(uuid, { timeout: 60_000 }).not.toBe(before);
  await expect(status(page)).toHaveText(together);
  (await second(page)).forEach((v, i) => expect(v).toBeCloseTo(expected[i], 9));
  await page.click('#courses-btn');

  await add.click();
  await page.click('#remove-second-btn');
  await expect(status(page)).toHaveText('Building — second bundle removed');
  expect(await second(page)).toBeNull();

  // another first bundle takes the second with it
  await addSecond(page, archive('electrical', electrical));
  await expect(status(page)).toHaveText(together, { timeout: 60_000 });
  await page.click('#load-demo-btn');
  await expect(status(page)).toContainText('mesh(es) loaded', { timeout: 60_000 });
  expect(await second(page)).toBeNull();
  expect(errors).toEqual([]);
});

test('a second bundle that cannot be lined up is not drawn, and the status says why', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('viewer.html');
  await choose(page, '#open-file-btn', archive('building', building));
  await expect(status(page)).toContainText('mesh(es) loaded', { timeout: 60_000 });

  // the plain demo has no georeference
  const demo = await (await page.request.get('terraced-house.oebfz')).body();
  await addSecond(page, { name: 'terraced-house.oebfz', mimeType: 'application/zstd', buffer: demo });
  await expect(status(page)).toContainText('Cannot show ', { timeout: 60_000 });
  await expect(status(page)).toContainText('with Building: the second bundle has no map conversion in its georeference');
  expect(await second(page)).toBeNull();

  const elsewhere = new Map(electrical);
  const model = JSON.parse(elsewhere.get('model.json'));
  model.georeference.projected_crs.name = 'EPSG:27700';
  elsewhere.set('model.json', JSON.stringify(model));
  await addSecond(page, archive('electrical', elsewhere));
  await expect(status(page)).toHaveText('Cannot show Electrical with Building: their coordinate reference systems differ: EPSG:32760 (first) and EPSG:27700 (second)', { timeout: 60_000 });
  expect(await second(page)).toBeNull();
  expect(await page.evaluate(() => window.__viewer.scene().name)).toBe('Building');
});
