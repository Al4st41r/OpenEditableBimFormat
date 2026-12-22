/**
 * Spaces (#302) in the model editor: the Space tool places a seed on the active storey, the outline and areas are
 * derived from the walls and shown in the panel, the fields write back, undo and redo cover the file and model.json,
 * Delete removes the space, and the quantities panel has a room schedule.
 */
import { test, expect } from '@playwright/test';
import { autoAnswerDialogs } from './dialogAnswers.js';

test.describe.configure({ timeout: 150_000 });

const index = (page) => page.evaluate(async () => {
  const m = await window.__editor.adapter().readJson('model.json');
  return m.spaces ?? [];
});
const undo = async (page) => { await page.locator('#undo-btn').click(); await page.waitForFunction(() => /^Undone/.test(window.__editor.status())); };
const redo = async (page) => { await page.locator('#redo-btn').click(); await page.waitForFunction(() => /^Redone/.test(window.__editor.status())); };

test('Space tool: place, derive, edit, undo, redo, remove; room schedule (#302)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await autoAnswerDialogs(page);
  await page.goto('editor.html?demo=terraced-house');
  await page.waitForFunction(() => window.__editor?.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });
  const before = await index(page);

  // place a seed in the living room (the house is 5.4 m by 8.5 m on its wall paths)
  await page.locator('#view-plan').click();
  await page.locator('#tool-space').click();
  await expect(page.locator('#tool-space')).toHaveClass(/active/);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const E = window.__editor, c = document.querySelector('canvas');
    const p = E.worldToScreen(2.3, 3.9, 0);
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));   // the gesture that starts the undo step (not on the canvas: the orbit controls would capture a pointer that is not there)
    c.dispatchEvent(new MouseEvent('mousemove', { ...p, bubbles: true }));
    c.dispatchEvent(new MouseEvent('click', { ...p, bubbles: true, button: 0, detail: 1 }));
  });
  await expect.poll(async () => (await index(page)).length).toBe(before.length + 1);
  const id = (await index(page)).find((s) => !before.includes(s));
  const placed = await page.evaluate((sid) => window.__editor.spaces().find((s) => s.id === sid), id);
  expect(placed).toMatchObject({ type: 'Space', storey_id: 'storey-gf', status: 'ok', shown: true });
  expect(placed.net_area_m2).toBeCloseTo(41.9531, 3);
  expect(placed.gross_area_m2).toBeCloseTo(45.9, 3);
  const file = await page.evaluate((sid) => window.__editor.adapter().readJson(`spaces/${sid}.json`), id);
  expect(Object.keys(file).sort()).toEqual(['$schema', 'id', 'name', 'seed', 'storey_id', 'type']);   // nothing derived is stored
  expect(file.$schema).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/space.schema.json');
  expect(await page.evaluate(() => window.__editor.selectedSpaceId())).toBe(id);
  await expect(page.locator('#prop-space-net-area')).toHaveValue('41.95');
  await expect(page.locator('#prop-space-status')).toHaveValue('enclosed');
  await expect(page.locator(`#spaces-list .tree-item[data-space-id="${id}"]`)).toHaveClass(/active/);

  // Esc leaves the tool; name and number written back, the label follows
  await page.keyboard.press('Escape');
  await expect(page.locator('#tool-select')).toHaveClass(/active/);
  await page.locator('#field-space-name').fill('Lounge');
  await page.locator('#field-space-name').press('Enter');
  await page.locator('#field-space-number').fill('G09');
  await page.locator('#field-space-number').press('Enter');
  await expect.poll(() => page.evaluate((sid) => window.__editor.adapter().readJson(`spaces/${sid}.json`), id))
    .toMatchObject({ name: 'Lounge', properties: { number: 'G09' } });
  await expect(page.locator(`#spaces-list .tree-item[data-space-id="${id}"]`)).toHaveText('G09 Lounge');

  // a seed moved into a wall: re-derived live, and the panel says so
  await page.locator('#field-space-seed_y').fill('0');
  await page.locator('#field-space-seed_y').press('Enter');
  await expect(page.locator('#prop-space-status')).toHaveValue('seed in wall');
  await expect(page.locator('#prop-space-net-area')).toHaveValue('–');
  await page.locator('#field-space-seed_y').fill('3900');
  await page.locator('#field-space-seed_y').press('Enter');
  await expect(page.locator('#prop-space-status')).toHaveValue('enclosed');

  // a hidden storey hides its spaces
  await page.locator('#storeys-list .tree-item').first().locator('.tree-item-eye').click();
  expect(await page.evaluate((sid) => window.__editor.spaces().find((s) => s.id === sid).shown, id)).toBe(false);
  await page.locator('#storeys-list .tree-item').first().locator('.tree-item-eye').click();
  expect(await page.evaluate((sid) => window.__editor.spaces().find((s) => s.id === sid).shown, id)).toBe(true);

  // the room schedule
  await page.locator('#tool-quantities').click();
  const panel = page.locator('.qty-panel');
  await expect(panel.locator('.qp-rooms')).toContainText('Lounge');
  await expect(panel.locator('.qp-rooms tfoot')).toContainText('Total net area');
  await page.locator('#tool-quantities').click();

  // Delete removes the selected space (the confirm is accepted); undo puts back the file and the model.json entry
  await page.locator(`#spaces-list .tree-item[data-space-id="${id}"]`).click();
  await page.locator('#canvas').focus().catch(() => {});
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await index(page)).includes(id)).toBe(false);
  expect(await page.evaluate((sid) => window.__editor.spaces().some((s) => s.id === sid), id)).toBe(false);
  await undo(page);
  expect(await index(page)).toContain(id);
  await expect.poll(() => page.evaluate((sid) => window.__editor.spaces().find((s) => s.id === sid)?.name, id)).toBe('Lounge');
  await redo(page);
  expect(await index(page)).not.toContain(id);
  await expect(page.locator(`#spaces-list .tree-item[data-space-id="${id}"]`)).toHaveCount(0);
  expect(errors).toEqual([]);
});
