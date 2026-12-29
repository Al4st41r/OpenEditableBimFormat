/**
 * Drawing a slab opening (#313): Draw opening on a selected slab draws a closed outline, writes its Path and Opening,
 * registers the opening in model.json and re-cuts the slab; Edit outline moves a corner; undo and redo cover both.
 */
import { test, expect } from '@playwright/test';
import { autoAnswerDialogs } from './dialogAnswers.js';

const ed = (page, fn, arg) => page.evaluate(fn, arg);
const state = (page) => ed(page, async () => {
  const a = window.__editor.adapter();
  const m = await a.readJson('model.json');
  const read = async (p) => { try { return await a.readJson(p); } catch { return null; } };
  const ids = (m.openings ?? []).filter((id) => id.startsWith('opening-slab-gf') && id !== 'opening-slab-gf-soil-stack');
  const opening = ids[0] ? await read(`openings/${ids[0]}.json`) : null;
  const path = opening ? await read(`paths/${opening.boundary_path_id}.json`) : null;
  return { ids, opening, path, meshes: window.__editor.meshInfo('slab-gf').reduce((n, x) => n + x.vertices, 0) };
});
const undo = async (page) => { await page.locator('#undo-btn').click(); await page.waitForFunction(() => /^Undone/.test(window.__editor.status())); };
const redo = async (page) => { await page.locator('#redo-btn').click(); await page.waitForFunction(() => /^Redone/.test(window.__editor.status())); };

test('draw a slab opening, edit its outline, undo and redo (#313)', async ({ page }) => {
  test.setTimeout(120_000);
  await autoAnswerDialogs(page);
  await page.goto('editor.html?demo=terraced-house');
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });
  await page.locator('#view-plan').click();
  await page.locator('#elements-list [data-element-id="slab-gf"]').click();
  await page.locator('#props-tabs [data-tab="element"]').click();   // openings are on the Element tab (#270)
  await page.locator('[data-draw-slab-opening="slab-gf"]').click();
  const before = await state(page);
  expect(before.ids).toEqual([]);

  // a 1 m square stair well: four corners, then C closes it
  await ed(page, () => {
    const E = window.__editor, c = document.querySelector('canvas');
    const ev = (t, p, extra = {}) => c.dispatchEvent(new MouseEvent(t, { ...E.worldToScreen(p[0], p[1], 0), bubbles: true, button: 0, ...extra }));
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    for (const p of [[1, 1], [2, 1], [2, 2], [1, 2]]) { ev('mousemove', p); ev('click', p, { detail: 1 }); }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
  });
  await expect.poll(async () => (await state(page)).ids.length).toBe(1);
  await page.waitForFunction(() => /^Added opening-slab-gf/.test(window.__editor.status()));
  const drawn = await state(page);
  expect(drawn.opening).toMatchObject({ type: 'Opening', host_element_id: 'slab-gf', ifc_type: 'IfcOpeningElement' });
  expect(drawn.opening.path_id).toBeUndefined();
  expect(drawn.path.closed).toBe(true);
  expect(drawn.path.segments).toHaveLength(4);
  const xs = drawn.path.segments.map((s) => s.start.x), ys = drawn.path.segments.map((s) => s.start.y);
  expect(Math.min(...xs)).toBeCloseTo(1, 1); expect(Math.max(...xs)).toBeCloseTo(2, 1);
  expect(Math.min(...ys)).toBeCloseTo(1, 1); expect(Math.max(...ys)).toBeCloseTo(2, 1);
  expect(drawn.meshes).not.toBe(before.meshes);   // the slab was re-cut
  await expect(page.locator(`[data-edit-slab-opening="${drawn.opening.id}"]`)).toHaveCount(1);

  // Edit outline: drag one corner out by 0.5 m in x and y
  await page.locator('#props-tabs [data-tab="element"]').click();
  await page.locator(`[data-edit-slab-opening="${drawn.opening.id}"]`).click();
  const corner = drawn.path.segments[0].start;
  await ed(page, ({ from, to }) => {
    const E = window.__editor, c = document.querySelector('canvas');
    const at = (p) => E.worldToScreen(p[0], p[1], 0);
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    c.dispatchEvent(new MouseEvent('mousedown', { ...at(from), bubbles: true, button: 0 }));
    window.dispatchEvent(new MouseEvent('mousemove', { ...at(to), bubbles: true, button: 0, altKey: true }));   // Alt: no snapping
    window.dispatchEvent(new MouseEvent('mouseup', { ...at(to), bubbles: true, button: 0 }));
  }, { from: [corner.x, corner.y], to: [corner.x - 0.5, corner.y - 0.5] });
  await page.waitForFunction(() => /^Outline of opening-slab-gf/.test(window.__editor.status()));
  const edited = await state(page);
  const moved = edited.path.segments[0].start;
  expect(moved.x).toBeCloseTo(corner.x - 0.5, 1);
  expect(moved.y).toBeCloseTo(corner.y - 0.5, 1);
  // the ring stays closed: the last edge ends where the first begins
  expect(edited.path.segments.at(-1).end).toMatchObject({ x: moved.x, y: moved.y });
  expect((await ed(page, (id) => window.__editor.openingOutline(id), drawn.opening.id)).segments[0].start.x).toBeCloseTo(moved.x, 6);

  await page.locator('#tool-select').click();
  await undo(page);   // the corner back
  expect((await state(page)).path.segments[0].start.x).toBeCloseTo(corner.x, 6);
  await undo(page);   // the opening, its path and its model.json entry gone together
  const undone = await state(page);
  expect(undone.ids).toEqual([]);
  expect(await ed(page, (p) => window.__editor.adapter().readJson(p).then(() => true, () => false), `paths/${drawn.path.id}.json`)).toBe(false);
  await redo(page);
  const redone = await state(page);
  expect(redone.ids).toEqual(drawn.ids);
  expect(redone.path.segments).toHaveLength(4);
});

test('a node added to a pitched slab boundary takes its edge slope with it, in one undo step (#371)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('editor.html?demo=terraced-house');
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });
  const read = () => ed(page, async () => {
    const a = window.__editor.adapter();
    const slab = await a.readJson('slabs/slab-gf.json');
    return { slopes: slab.edge_slopes_deg, path: await a.readJson(`paths/${slab.boundary_path_id}.json`) };
  });
  // the list is written outside a gesture, so it is part of no undo step of its own
  await ed(page, async () => {
    const a = window.__editor.adapter();
    const slab = await a.readJson('slabs/slab-gf.json');
    const { segments } = await a.readJson(`paths/${slab.boundary_path_id}.json`);
    await a.writeJson('slabs/slab-gf.json', { ...slab, edge_slopes_deg: segments.map((_, i) => (i % 2 ? null : 20 + i)) });
  });
  const before = await read();
  await page.locator('#view-plan').click();
  await page.locator('#elements-list [data-element-id="slab-gf"]').click();
  await page.locator('#tool-path-edit').click();
  const { start, end } = before.path.segments[0];
  await ed(page, ({ at }) => {
    const E = window.__editor, c = document.querySelector('canvas');
    c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    c.dispatchEvent(new MouseEvent('mousedown', { ...E.worldToScreen(at[0], at[1], at[2]), bubbles: true, button: 0 }));
  }, { at: [(start.x + end.x) / 2, (start.y + end.y) / 2, start.z ?? 0] });
  await expect.poll(async () => (await read()).slopes.length).toBe(before.slopes.length + 1);
  const after = await read();
  expect(after.path.segments).toHaveLength(before.path.segments.length + 1);
  expect(after.slopes).toEqual([before.slopes[0], ...before.slopes]);

  await page.locator('#tool-select').click();
  await page.locator('#undo-btn').click();
  await page.waitForFunction(() => /^Undone/.test(window.__editor.status()));
  const undone = await read();
  expect(undone.slopes).toEqual(before.slopes);
  expect(undone.path.segments).toHaveLength(before.path.segments.length);
});
