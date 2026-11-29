import { test, expect } from '@playwright/test';
import { autoAnswerDialogs } from './dialogAnswers.js';

// A detail with no building (#216): the detail editor starts a bundle in memory with the library's profiles, and the
// workspace shows the unsaved detail in its 3D pane.
test('workspace: a detail with no building, shown in 3D from a bundle in memory (#216)', async ({ page, context }) => {
  await autoAnswerDialogs(page);   // the name dialog opens on load and is accepted with its default
  await page.goto('workspace.html?blank');
  const dlg = page.locator('#new-dialog');
  await expect(dlg).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#project-name')).toHaveText('Detail sketch');
  await dlg.locator('input[type=text]').first().fill('Wall to slab');
  const [, , , m2Kind, m2Profile] = await dlg.locator('select').all();
  await m2Kind.selectOption('slab');
  await m2Profile.selectOption('concrete-slab');
  await dlg.getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('#detail-select')).toHaveValue('detail-wall-to-slab');

  // one region, drawn with the Rect tool (a detail with no regions has nothing to cut in 2D)
  await page.click('#tool-rect');
  await page.evaluate(() => {
    const E = window.__detailEditor, svg = document.getElementById('canvas');
    const px = (x, y) => { const v = E.view(), s = E.size(), r = svg.getBoundingClientRect(); return { clientX: r.left + s.width / 2 + (x - v.cx) * v.scale, clientY: r.top + s.height / 2 - (y - v.cy) * v.scale }; };
    const ptr = (type, x, y) => svg.dispatchEvent(new PointerEvent(type, { ...px(x, y), button: 0, pointerId: 1, bubbles: true }));
    ptr('pointerdown', -0.1, -0.1); ptr('pointermove', 0.1, 0.1); ptr('pointerup', 0.1, 0.1);
  });
  await expect.poll(() => page.evaluate(() => window.__detailEditor.state().doc.geometry?.regions?.length ?? 0)).toBe(1);

  // unsaved, then 3D: the workspace's own 3D pane shows the draft, and the library lists it
  await expect(page.locator('#library-list .lib-item.selected')).toHaveAttribute('data-id', 'detail-wall-to-slab');
  await expect(page.locator('#caption')).toContainText(/\d+ solids?/, { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.prisms.length ?? 0)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__errors ?? [])).toEqual([]);
});
