/**
 * Assemblies (#357) in the model editor: made from parts picked with Ctrl+click, edited in the panel, nested,
 * dissolved, emptied of a part and given it back, undone and redone; and shown after an IFC import.
 */
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { autoAnswerDialogs } from './dialogAnswers.js';

test.describe.configure({ timeout: 180_000 });

const SOUTH = 'element-wall-south-gf';
const NORTH = 'element-wall-north-gf';
const EAST = 'element-wall-east-gf';
const WALLS = [SOUTH, NORTH, EAST];
const SET = 'group-front-wall-set';

const readJson = (page, path) => page.evaluate((p) => window.__editor.adapter().readJson(p), path);
const exists = (page, path) => readJson(page, path).then(() => true, () => false);
const picked = (page) => page.evaluate(() => window.__editor.pickedIds());
const highlighted = (page) => page.evaluate(() => window.__editor.highlighted());
const assemblyIds = (page) => page.evaluate(() => window.__editor.assemblies().map((a) => a.id));
const selectedAssembly = (page) => page.evaluate(() => window.__editor.selectedAssemblyId());
const childrenOf = async (page, id) => (await readJson(page, `groups/${id}.json`)).children;
const elementRow = (page, id) => page.locator(`#elements-list .tree-item[data-element-id="${id}"]`);
const partRow = (page, id) => page.locator(`#assemblies-list .tree-item[data-part-id="${id}"]`);
const CTRL = { modifiers: ['Control'] };

/** One undo or redo. The status is blanked first: a step of the same name may have left the same text. */
async function step(page, button, done) {
  await page.locator('#status-bar').evaluate((el) => { el.textContent = ''; });
  await page.locator(button).click();
  await page.waitForFunction((d) => window.__editor.status().startsWith(d), done);
}
const undo = (page) => step(page, '#undo-btn', 'Undone');
const redo = (page) => step(page, '#redo-btn', 'Redone');

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

const editorReady = (page) => page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });

async function openHouse(page) {
  const answer = await autoAnswerDialogs(page);
  await page.goto('editor.html?demo=terraced-house');
  await editorReady(page);
  return answer;
}

test('make, edit, undo, nest, dissolve, take out and put back an assembly (#357)', async ({ page }) => {
  const errors = watchErrors(page);
  const answer = await openHouse(page);

  await elementRow(page, SOUTH).click();
  await elementRow(page, NORTH).click(CTRL);
  await elementRow(page, EAST).click(CTRL);
  expect(await picked(page)).toEqual(WALLS);
  expect(await highlighted(page)).toEqual([...WALLS].sort());
  await expect(page.locator('#create-assembly-btn')).toBeVisible();

  await answer({ name: 'Front wall set', ifc_type: 'IfcElementAssembly' });
  await page.locator('#add-assembly-btn').click();
  await expect.poll(() => selectedAssembly(page)).toBe(SET);
  const made = await readJson(page, `groups/${SET}.json`);
  expect(made).toMatchObject({ type: 'Group', name: 'Front wall set', ifc_type: 'IfcElementAssembly', parent_group_id: 'storey-gf' });
  expect(made.children).toEqual(WALLS);
  expect((await readJson(page, 'model.json')).groups).toContain(SET);
  await expect(partRow(page, SET)).toHaveAttribute('aria-expanded', 'true');
  await expect(partRow(page, SET)).toHaveClass(/active/);
  for (const id of WALLS) await expect(partRow(page, id)).toHaveAttribute('aria-level', '2');
  expect(await highlighted(page)).toEqual([...WALLS].sort());

  // predefined type and name, in the panel
  await page.locator('#field-assembly-ifc_predefined_type').selectOption('BRACED_FRAME');
  await expect.poll(async () => (await readJson(page, `groups/${SET}.json`)).ifc_predefined_type).toBe('BRACED_FRAME');
  const name = page.locator('#field-assembly-name');
  await name.fill('South wall set');
  await name.press('Tab');
  await expect.poll(async () => (await readJson(page, `groups/${SET}.json`)).name).toBe('South wall set');
  await expect(partRow(page, SET).locator('.tree-item-name')).toHaveText('South wall set');

  // three steps: rename, predefined type, making
  await undo(page);
  expect((await readJson(page, `groups/${SET}.json`)).name).toBe('Front wall set');
  await undo(page);
  expect((await readJson(page, `groups/${SET}.json`)).ifc_predefined_type).toBeUndefined();
  await undo(page);
  expect(await exists(page, `groups/${SET}.json`)).toBe(false);
  expect((await readJson(page, 'model.json')).groups ?? []).not.toContain(SET);
  await expect(partRow(page, SET)).toHaveCount(0);
  expect(await selectedAssembly(page)).toBe(null);
  expect(await highlighted(page)).toEqual([]);
  for (let i = 0; i < 3; i++) await redo(page);
  expect(await readJson(page, `groups/${SET}.json`)).toMatchObject({ name: 'South wall set', ifc_predefined_type: 'BRACED_FRAME', children: WALLS });
  expect((await readJson(page, 'model.json')).groups).toContain(SET);

  // a nested assembly of two of the parts
  if (await partRow(page, SET).getAttribute('aria-expanded') !== 'true') await partRow(page, SET).locator('.tree-item-twist').click();
  await partRow(page, NORTH).click();
  await partRow(page, EAST).click(CTRL);
  expect(await picked(page)).toEqual([NORTH, EAST]);
  await answer({ name: 'Inner pair' });
  await page.locator('#add-assembly-btn').click();
  const inner = 'group-inner-pair';
  await expect.poll(() => selectedAssembly(page)).toBe(inner);
  expect(await childrenOf(page, inner)).toEqual([NORTH, EAST]);
  expect(await childrenOf(page, SET)).toEqual([SOUTH, inner]);
  const order = (await readJson(page, 'model.json')).groups;
  expect(order.indexOf(inner)).toBeGreaterThan(order.indexOf(SET));
  await expect(partRow(page, inner)).toHaveAttribute('aria-level', '2');
  await expect(partRow(page, inner)).toHaveAttribute('aria-expanded', 'true');
  for (const id of [NORTH, EAST]) await expect(partRow(page, id)).toHaveAttribute('aria-level', '3');
  expect(await highlighted(page)).toEqual([EAST, NORTH]);

  // dissolved: its parts are back where it was
  await page.locator('#dissolve-assembly-btn').click();
  await expect(partRow(page, inner)).toHaveCount(0);
  expect(await exists(page, `groups/${inner}.json`)).toBe(false);
  expect(await childrenOf(page, SET)).toEqual(WALLS);
  expect((await readJson(page, 'model.json')).groups).not.toContain(inner);
  for (const id of WALLS) await expect(partRow(page, id)).toHaveAttribute('aria-level', '2');

  // take one out by its menu
  await partRow(page, NORTH).click({ button: 'right' });
  await page.getByText('Take out of the assembly', { exact: true }).click();
  await expect(partRow(page, NORTH)).toHaveCount(0);
  expect(await childrenOf(page, SET)).toEqual([SOUTH, EAST]);
  await expect(elementRow(page, NORTH)).toHaveCount(1);

  // and put it back: a single selection is the first pick, so pick a second and take that out again
  await elementRow(page, NORTH).click();
  await elementRow(page, SOUTH).click(CTRL);
  await elementRow(page, SOUTH).click(CTRL);
  expect(await picked(page)).toEqual([NORTH]);
  await page.locator('#add-to-assembly').selectOption(SET);
  await expect.poll(() => childrenOf(page, SET)).toEqual([SOUTH, EAST, NORTH]);
  await expect.poll(() => selectedAssembly(page)).toBe(SET);
  await expect(partRow(page, NORTH)).toHaveAttribute('aria-level', '2');
  expect(await highlighted(page)).toEqual([...WALLS].sort());
  expect(errors).toEqual([]);
});

test('walls are picked together on the canvas in plan view (#357)', async ({ page }) => {
  const errors = watchErrors(page);
  await openHouse(page);
  await page.locator('#view-plan').click();
  const at = (x, y) => page.evaluate((p) => window.__editor.worldToScreen(...p), [x, y, 2.4]);
  const north = await at(1.2, 8.5);
  const west = await at(0, 6);
  await page.keyboard.down('Control');
  await page.mouse.click(north.clientX, north.clientY);
  await page.mouse.click(west.clientX, west.clientY);
  await page.keyboard.up('Control');
  const both = [NORTH, 'element-wall-west-gf'];
  await expect.poll(() => picked(page)).toEqual(both);
  expect(await highlighted(page)).toEqual([...both].sort());

  await page.mouse.click(north.clientX, north.clientY);
  await expect.poll(() => picked(page)).toEqual([]);
  // the clicked wall is then selected alone; the other is no longer highlighted
  expect(await page.evaluate(() => window.__editor.selectedId())).toBe(NORTH);
  expect(await highlighted(page)).toEqual([NORTH]);
  expect(errors).toEqual([]);
});

test('IFC assemblies are listed, nested ones too, and highlight their parts (#357)', async ({ page }) => {
  const errors = watchErrors(page);
  const fixtures = new URL('../../../fixtures/ifc/', import.meta.url);
  const expected = JSON.parse(readFileSync(new URL('assemblies.json', fixtures), 'utf8')).cases[0];
  await page.goto('editor.html');
  await page.locator('#welcome-new').click();
  await page.getByRole('button', { name: 'Create' }).click();
  await editorReady(page);
  await page.locator('input[type="file"][accept=".ifc"]').setInputFiles(new URL('assemblies-ifc4.ifc', fixtures).pathname);
  const report = page.locator('dialog.import-report-dialog');
  await expect(report).toBeVisible({ timeout: 90_000 });
  await report.getByRole('button', { name: 'Close' }).click();
  await expect(report).toHaveCount(0);

  await expect.poll(() => assemblyIds(page)).toHaveLength(Object.keys(expected.groups).length);
  const groups = await page.evaluate(() => window.__editor.assemblies());
  const groupOf = (guid) => groups.find((g) => g.provenance?.global_id === guid);
  for (const [guid, want] of Object.entries(expected.groups)) {
    expect(groupOf(guid)).toMatchObject({ name: want.name, ifc_type: want.ifc_type });
    expect(groupOf(guid).children).toHaveLength(want.children.length);
  }
  const roof = groupOf('1aRoof0000000000000000');
  const deck = groupOf('1aDeck0000000000000004');
  const girder = groupOf('1aGirder00000000000006');
  expect(deck.children).toContain(girder.id);

  // the tree: open what is closed, then check the nesting
  for (const id of [roof.id, deck.id, girder.id]) {
    if (await partRow(page, id).getAttribute('aria-expanded') !== 'true') await partRow(page, id).locator('.tree-item-twist').click();
  }
  await expect(partRow(page, roof.id)).toHaveAttribute('aria-level', '1');
  await expect(partRow(page, deck.id)).toHaveAttribute('aria-level', '1');
  await expect(partRow(page, girder.id)).toHaveAttribute('aria-level', '2');
  for (const id of girder.children) await expect(partRow(page, id)).toHaveAttribute('aria-level', '3');
  for (const id of roof.children) await expect(partRow(page, id)).toHaveAttribute('aria-level', '2');

  const leaves = (id) => { const g = groups.find((a) => a.id === id); return g ? g.children.flatMap(leaves) : [id]; };
  for (const whole of [roof, deck]) {
    await partRow(page, whole.id).click();
    await expect.poll(() => selectedAssembly(page)).toBe(whole.id);
    expect(await highlighted(page)).toEqual(leaves(whole.id).sort());
    await expect(page.locator('#field-assembly-name')).toHaveValue(whole.name);
    await expect(page.locator('#field-assembly-ifc_type')).toHaveValue(whole.ifc_type);
  }
  expect(errors).toEqual([]);
});
