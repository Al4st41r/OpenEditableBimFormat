/**
 * Free-standing objects (#316, #350) in the model editor: placed from the scene tree's section, picked in the 3D view,
 * dragged to move and turned by the handle, put on another storey in the panel, undone and removed.
 */
import { test, expect } from '@playwright/test';
import { autoAnswerDialogs } from './dialogAnswers.js';
import { withoutPickers } from './savedArchive.js';

test.describe.configure({ timeout: 150_000 });

const undo = async (page) => { await page.locator('#undo-btn').click(); await page.waitForFunction(() => /^Undone/.test(window.__editor.status())); };
const redo = async (page) => { await page.locator('#redo-btn').click(); await page.waitForFunction(() => /^Redone/.test(window.__editor.status())); };
const readJson = (page, path) => page.evaluate((p) => window.__editor.adapter().readJson(p), path);
const selected = (page) => page.evaluate(() => window.__editor.selectedFreeObjectId());
const screenAt = (page, { x, y, z }) => page.evaluate((p) => window.__editor.worldToScreen(...p), [x, y, z]);
const handle = (page) => page.evaluate(() => window.__editor.objectHandle());
/** The ids of the storeys whose children list the object. */
const storeysOf = async (page, id) => {
  const model = await readJson(page, 'model.json');
  const out = [];
  const walk = (n) => { if (typeof n !== 'object') return; if ((n.children ?? []).includes(id)) out.push(n.id); (n.children ?? []).forEach(walk); };
  walk(model.hierarchy);
  return out;
};

async function drag(page, from, to, { modifier, cancel } = {}) {
  await page.mouse.move(from.clientX, from.clientY);
  await page.mouse.down();
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.move((from.clientX + to.clientX) / 2, (from.clientY + to.clientY) / 2, { steps: 3 });
  await page.mouse.move(to.clientX, to.clientY, { steps: 3 });
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}

/** Open the terraced house in plan and place a door leaf in the middle of the room, from the tree's + button. */
async function placeDoor(page) {
  await autoAnswerDialogs(page);
  await page.goto('editor.html?demo=terraced-house');
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });
  await page.locator('#view-plan').click();
  await page.locator('#add-free-object-btn').click();
  const dlg = page.locator('#object-dialog');
  await dlg.locator('select').selectOption('symbol-door-single');
  const field = (label) => dlg.locator('.row', { hasText: label }).locator('input');
  await field(/^X \(/).fill('2000');
  await field(/^Y \(/).fill('3000');
  await dlg.locator('button.primary').click();
  await expect(dlg).toBeHidden();
  await expect.poll(() => selected(page)).toBe('object-door-single');
  return 'object-door-single';
}

test('place, pick in the view, drag to move and turn, undo, redo, remove (#350)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const id = await placeDoor(page);
  const file = `objects/${id}.json`;
  const row = page.locator(`#free-objects-list .tree-item[data-object-id="${id}"]`);
  await expect(row).toHaveClass(/active/);
  expect(await readJson(page, file)).toMatchObject({ position: { x: 2, y: 3, z: 0 }, parent_group_id: 'storey-gf' });
  expect(await storeysOf(page, id)).toEqual(['storey-gf']);

  // a click elsewhere selects something else and takes the handle away; a click on the object picks it again
  const wall = await screenAt(page, { x: 1.2, y: 0, z: 2.4 });
  await page.mouse.click(wall.clientX, wall.clientY);
  await expect.poll(() => selected(page)).toBe(null);
  expect(await handle(page)).toBe(null);
  await expect(row).not.toHaveClass(/active/);
  const at = await screenAt(page, { x: 2, y: 3, z: 2.1 });
  await page.mouse.click(at.clientX, at.clientY);
  await expect.poll(() => selected(page)).toBe(id);
  await expect(row).toHaveClass(/active/);
  await expect(page.locator('#field-object-position_x')).toHaveValue('2000');
  expect(await readJson(page, file)).toMatchObject({ position: { x: 2, y: 3, z: 0 } });   // a click moves nothing

  // drag the body: Alt leaves the snap out (clear of the room's label, which takes a press on it)
  const to = await screenAt(page, { x: 3.8, y: 6.5, z: 2.1 });
  await drag(page, at, to, { modifier: 'Alt' });
  await expect.poll(async () => (await readJson(page, file)).position.x).toBeCloseTo(3.8, 1);
  let entity = await readJson(page, file);
  expect(entity.position.y).toBeCloseTo(6.5, 1);
  expect(entity.position.z).toBe(0);
  expect(entity.rotation_deg).toBeUndefined();
  expect(await selected(page)).toBe(id);   // the click that ends the drag picks nothing else
  await expect.poll(async () => Number(await page.locator('#field-object-position_x').inputValue())).toBeCloseTo(entity.position.x * 1000, 0);

  // turn it a quarter by the handle, in steps of 15 degrees
  const moved = entity.position;
  const grip = await handle(page);
  expect(grip.y).toBeCloseTo(moved.y, 3);
  const r = grip.x - moved.x;
  await drag(page, await screenAt(page, grip), await screenAt(page, { x: moved.x + 0.03, y: moved.y + r, z: grip.z }), { modifier: 'Shift' });
  await expect.poll(async () => (await readJson(page, file)).rotation_deg).toBe(90);
  expect((await readJson(page, file)).position).toEqual(moved);
  await expect(page.locator('#field-object-rotation_deg')).toHaveValue('90');
  expect((await handle(page)).y).toBeGreaterThan(moved.y + 0.5);

  // Escape during a drag puts it back
  const now = await screenAt(page, { ...moved, z: 2.1 });
  await drag(page, now, at, { cancel: true });
  expect(await page.evaluate(() => window.__editor.status())).toBe('Move cancelled');
  await page.waitForTimeout(300);
  expect((await readJson(page, file)).position).toEqual(moved);
  expect(await selected(page)).toBe(id);

  // each drag is one undo step, and the object stays selected
  await undo(page);
  expect((await readJson(page, file)).rotation_deg).toBeUndefined();
  expect(await selected(page)).toBe(id);
  await undo(page);
  expect((await readJson(page, file)).position).toEqual({ x: 2, y: 3, z: 0 });
  await expect(page.locator('#field-object-position_x')).toHaveValue('2000');
  await redo(page);
  expect((await readJson(page, file)).position).toEqual(moved);

  // remove from the panel
  await page.locator('#remove-object-btn').click();
  await expect(row).toHaveCount(0);
  expect(await selected(page)).toBe(null);
  expect(await handle(page)).toBe(null);
  expect((await readJson(page, 'model.json')).objects).not.toContain(id);
  expect(errors).toEqual([]);
});

test('the storey is changed in the panel, in one undo step (#350)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const id = await placeDoor(page);
  await page.evaluate(() => { window.__dialogAnswers.push({ name: 'First floor', z: '2700' }); });
  await page.locator('#add-storey-btn').click();
  const storey = page.locator('#field-object-parent_group_id');
  await page.locator(`#free-objects-list .tree-item[data-object-id="${id}"]`).click();
  await expect(storey).toHaveValue('storey-gf');
  await expect(storey.locator('option')).toHaveCount(2);
  await storey.selectOption({ label: 'First floor' });
  const upper = await storey.inputValue();
  await expect.poll(() => storeysOf(page, id)).toEqual([upper]);
  expect(await readJson(page, `objects/${id}.json`)).toMatchObject({ parent_group_id: upper, position: { x: 2, y: 3, z: 0 } });
  await undo(page);
  expect(await storeysOf(page, id)).toEqual(['storey-gf']);
  expect((await readJson(page, `objects/${id}.json`)).parent_group_id).toBe('storey-gf');
  await expect(storey).toHaveValue('storey-gf');
  expect(errors).toEqual([]);
});

test('a storey kept only as a group file lists the object through rename, level change and remove (#380)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const answer = await autoAnswerDialogs(page);
  await withoutPickers(page);
  await page.goto('editor.html');
  await page.waitForFunction(() => window.__editor);
  await answer('Group file storey');
  await page.locator('#welcome-new').click();
  await page.waitForFunction(() => window.__editor.adapter() && !document.getElementById('add-storey-btn').disabled);
  expect((await readJson(page, 'model.json')).hierarchy).toBeUndefined();
  await page.evaluate(() => window.__editor.adapter().writeJson('symbols/symbol-box.json', {
    id: 'symbol-box', type: 'Symbol', description: 'Box', ifc_type: 'IfcBuildingElementProxy',
    parameters: { width_m: 0.5, depth_m: 0.5, height_m: 0.5 }, geometry_definition: 'box',
  }));

  await page.locator('#add-free-object-btn').click();
  const dlg = page.locator('#object-dialog');
  await dlg.locator('button.primary').click();
  await expect(dlg).toBeHidden();
  await expect.poll(() => selected(page)).toBe('object-box');
  const storey = () => readJson(page, 'groups/storey-ground.json');
  await expect.poll(async () => (await storey()).children).toEqual(['object-box']);

  await page.locator('#storeys-list .tree-item-name').click();
  await page.locator('#field-name').fill('Entrance');
  await page.locator('#field-name').press('Tab');
  await expect.poll(async () => (await storey()).name).toBe('Entrance');
  await page.locator('#field-z_m').fill('150');
  await page.locator('#field-z_m').press('Tab');
  await expect.poll(async () => (await storey()).z_m).toBeCloseTo(0.15);
  expect(await storey()).toMatchObject({ name: 'Entrance', children: ['object-box'] });

  await undo(page);
  expect(await storey()).toMatchObject({ name: 'Entrance', z_m: 0, children: ['object-box'] });
  await undo(page);
  expect(await storey()).toMatchObject({ name: 'Ground', z_m: 0, children: ['object-box'] });

  await page.locator('#free-objects-list .tree-item[data-object-id="object-box"]').click();
  await page.locator('#remove-object-btn').click();
  await expect(page.locator('#free-objects-list .tree-item[data-object-id="object-box"]')).toHaveCount(0);
  await expect.poll(async () => (await storey()).children).toEqual([]);
  expect(errors).toEqual([]);
});
