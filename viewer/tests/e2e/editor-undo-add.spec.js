/**
 * Undo and redo of an add cover every file it touched, model.json included, and the scene tree follows (#230).
 * Save on a served example writes nothing and says so, as the workspace does (#229).
 */
import { test, expect } from '@playwright/test';
import { autoAnswerDialogs } from './dialogAnswers.js';

const index = (page) => page.evaluate(async () => {
  const m = await window.__editor.adapter().readJson('model.json');
  const has = async (p) => { try { await window.__editor.adapter().readJson(p); return true; } catch { return false; } };
  return {
    elements: m.elements ?? [], paths: m.paths ?? [], grids: m.grids ?? [], storeys: m.storeys ?? [],
    storeyTree: [...document.querySelectorAll('#storeys-list .tree-item-name')].map((e) => e.textContent.trim()),
    has: { storey: await has('groups/storey-review-floor.json') },
  };
});
const undo = async (page) => { await page.locator('#undo-btn').click(); await page.waitForFunction(() => /^Undone/.test(window.__editor.status())); };
const redo = async (page) => { await page.locator('#redo-btn').click(); await page.waitForFunction(() => /^Redone/.test(window.__editor.status())); };

test('undo and redo of an add put back the entity and its model.json entry together (#230)', async ({ page }) => {
  test.setTimeout(120_000);
  const answer = await autoAnswerDialogs(page);
  await page.goto('editor.html?demo=terraced-house');
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });
  const start = await index(page);

  // a wall: its path and element are registered in model.json in the same step, although they are known only once
  // the wall has been swept
  await page.locator('#view-plan').click();
  await page.locator('#tool-wall').click();
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const E = window.__editor, c = document.querySelector('canvas');
    const ev = (t, p, extra = {}) => c.dispatchEvent(new MouseEvent(t, { ...E.worldToScreen(p[0], p[1], 0), bubbles: true, button: 0, ...extra }));
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));   // the gesture that starts the step
    ev('mousemove', [1, 1]); ev('click', [1, 1], { detail: 1 });
    ev('mousemove', [3, 1]); ev('click', [3, 1], { detail: 1 }); ev('dblclick', [3, 1], { detail: 2 });
  });
  await page.waitForFunction((n) => window.__editor.registryPaths().length > n, (await page.evaluate(() => window.__editor.registryPaths().length)) - 1);
  await expect.poll(async () => (await index(page)).elements.length).toBe(start.elements.length + 1);
  const wall = await index(page);
  expect(wall.paths.length).toBe(start.paths.length + 1);
  await page.locator('#tool-select').click();
  await undo(page);
  expect(await index(page)).toMatchObject({ elements: start.elements, paths: start.paths });
  await redo(page);
  expect(await index(page)).toMatchObject({ elements: wall.elements, paths: wall.paths });

  // a storey: the group file, model.json and the storey list
  await answer({ name: 'Review floor', z: '6500' });
  await page.locator('#add-storey-btn').click();
  await expect.poll(async () => (await index(page)).storeys).toContain('storey-review-floor');
  expect((await index(page)).storeyTree.join(' ')).toContain('Review floor');
  await undo(page);
  const undone = await index(page);
  expect(undone.storeys).not.toContain('storey-review-floor');
  expect(undone.has.storey).toBe(false);
  expect(undone.storeyTree.join(' ')).not.toContain('Review floor');
  await redo(page);
  const redone = await index(page);
  expect(redone.storeys).toContain('storey-review-floor');
  expect(redone.has.storey).toBe(true);
  expect(redone.storeyTree.join(' ')).toContain('Review floor');

  // a grid axis on a new grid: the grid file and its model.json entry
  const gridsBefore = (await index(page)).grids;
  await answer('Review grid');
  await page.locator('#add-gridset-btn').click();
  await expect.poll(async () => (await index(page)).grids.length).toBe(gridsBefore.length + 1);
  await undo(page);
  expect((await index(page)).grids).toEqual(gridsBefore);

  // an axis from the toolbar's Grid button: the grid file, as the tree's add button
  const gridFiles = () => page.evaluate(async () => {
    const m = await window.__editor.adapter().readJson('model.json');
    return Promise.all((m.grids ?? []).map((g) => window.__editor.adapter().readJson(`grids/${g}.json`).then((e) => e.axes?.length ?? 0)));
  });
  const axesBefore = await gridFiles();
  await answer({ label: 'Z9', direction: 'y', offset: '4500' });
  await page.locator('#tool-grid').click();
  await expect.poll(gridFiles).not.toEqual(axesBefore);
  await undo(page);
  expect(await gridFiles()).toEqual(axesBefore);

  // a height guide: its path file and its model.json entry
  const pathsBefore = (await index(page)).paths;
  await answer({ name: 'Review level', z: '2400' });
  await page.locator('#add-height-guide-btn').click();
  await expect.poll(async () => (await index(page)).paths.length).toBe(pathsBefore.length + 1);
  const guideId = (await index(page)).paths.find((id) => !pathsBefore.includes(id));
  await undo(page);
  expect((await index(page)).paths).toEqual(pathsBefore);
  const guideFile = (id) => page.evaluate(async (i) => {
    try { await window.__editor.adapter().readJson(`paths/${i}.json`); return true; } catch { return false; }
  }, id);
  expect(await guideFile(guideId)).toBe(false);
  await redo(page);
  expect((await index(page)).paths).toContain(guideId);
  await expect.poll(() => guideFile(guideId)).toBe(true);   // the path file can land after model.json under load
});

test('Save in the model editor on a served example writes nothing and says so (#229)', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('workspace.html?bundle=terraced-house.oebf');
  await page.waitForFunction(() => window.__detailEditor?.session(), null, { timeout: 60_000 });
  const [model] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate(() => window.open(window.__detailEditor.session().url('editor.html', {}))),
  ]);
  await model.waitForFunction(() => window.__editor?.session() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });
  expect(await model.evaluate(() => window.__editor.adapter().type)).toBe('http');
  const mode = () => model.locator('#status-mode').textContent();
  expect(await mode()).not.toMatch(/Folder open/);
  expect(await mode()).toMatch(/Served example/);

  await model.locator('#add-storey-btn').click();
  await model.locator('dialog [name=name]').fill('Served floor');
  await model.locator('dialog [name=z]').fill('9000');
  await model.locator('dialog button[type=submit]').click();
  await model.waitForFunction(() => document.getElementById('save-btn').classList.contains('unsaved'));
  await model.locator('#save-btn').click();
  await model.waitForFunction(() => /open windows only/.test(window.__editor.status()));
  expect(await model.evaluate(() => window.__editor.status())).not.toMatch(/^Saved \d/);
  expect(await mode()).not.toMatch(/Folder open/);
  // nothing was kept, so the bundle is still unsaved in both windows
  expect(await model.locator('#save-btn').getAttribute('class')).toContain('unsaved');
  expect(await page.evaluate(() => window.__detailEditor.session().store.isDirty())).toBe(true);
});
