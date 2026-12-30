/**
 * Dragging a path node in the 3D view (#347): the node moves on the horizontal plane at its own level and keeps its z,
 * rather than being projected onto z = 0. Undo restores the path.
 */
import { test, expect } from '@playwright/test';
import { autoAnswerDialogs } from './dialogAnswers.js';

const readPath = (page) => page.evaluate(() => window.__editor.adapter().readJson('paths/path-wall-clt-3-ff.json'));
const toScreen = (page, p) => page.evaluate(({ x, y, z }) => window.__editor.worldToScreen(x, y, z), p);

test('dragging an upper-storey path node in the 3D view keeps its level (#347)', async ({ page }) => {
  test.setTimeout(120_000);
  await autoAnswerDialogs(page);
  await page.goto('editor.html?demo=nmb-two-storey');
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });

  // The default perspective view: a plan view looks straight down, which would hide a wrong drag plane.
  await page.locator('#elements-list [data-element-id="element-wall-clt-3-ff"]').click();
  await page.locator('#tool-path-edit').click();

  const before = await readPath(page);
  const { start, end } = before.segments[0];
  expect(end.z).toBeGreaterThan(1);
  const target = { x: end.x + 0.5, y: end.y - 0.5, z: end.z };
  const from = await toScreen(page, end);
  const to = await toScreen(page, target);

  // Both ends of the drag are on the canvas, and the node's handle is clear of the other end and the midpoint handle.
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: (start.z + end.z) / 2 };
  for (const other of [await toScreen(page, start), await toScreen(page, mid)]) {
    expect(Math.hypot(other.clientX - from.clientX, other.clientY - from.clientY)).toBeGreaterThan(30);
  }
  expect(await page.evaluate((pts) => pts.every((p) => document.elementFromPoint(p.clientX, p.clientY)?.tagName === 'CANVAS'), [from, to])).toBe(true);

  await page.evaluate(({ from, to }) => {
    const canvas = document.querySelector('canvas');
    const fire = (el, type, p) => el.dispatchEvent(new MouseEvent(type, { ...p, button: 0, altKey: true, bubbles: true }));
    fire(canvas, 'pointerdown', from);
    fire(canvas, 'mousedown', from);
    fire(window, 'mousemove', to);
    fire(window, 'mouseup', to);
  }, { from, to });

  await expect.poll(async () => (await readPath(page)).segments[0].end.x).not.toBe(end.x);
  const moved = (await readPath(page)).segments;
  expect(moved).toHaveLength(1);
  expect(moved[0].end.x).toBeCloseTo(target.x, 1);
  expect(moved[0].end.y).toBeCloseTo(target.y, 1);
  expect(moved[0].end.z).toBe(end.z);
  expect(moved[0].start).toEqual(start);

  await page.locator('#undo-btn').click();
  await page.waitForFunction(() => /^Undone/.test(window.__editor.status()));
  expect((await readPath(page)).segments).toEqual(before.segments);
});
