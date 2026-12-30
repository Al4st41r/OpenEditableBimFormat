/**
 * The quantities and embodied carbon panel (#117) on the demo bundle: the Quantities button opens a read-only table
 * with a row per material and a totals row, Refresh recomputes, and the button (or the close cross) closes it.
 */
import { test, expect } from '@playwright/test';

test.describe.configure({ timeout: 120_000 });

test('Quantities: opens a table by material with totals, refreshes and closes (#117)', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('editor.html?demo=1');
  await page.waitForFunction(() => window.__editor?.junctions().length > 0, null, { timeout: 60_000 });
  const btn = page.locator('#tool-quantities');
  await expect(btn).toBeEnabled();

  await btn.click();
  const panel = page.locator('.qty-panel');
  await expect(panel).toBeVisible();
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  const materials = panel.locator('table.qp-table:not(.qp-rooms)');   // the room schedule (#302) is a second table
  await expect(materials.locator('tbody tr')).not.toHaveCount(0);
  await expect(materials.locator('tbody')).toContainText('Common Brick');
  await expect(materials.locator('thead')).toContainText('Whole units');   // the brick leaves are coursed (#367)
  await expect(materials.locator('tfoot')).toContainText('Total');
  await expect(panel.locator('.qp-note:not(.qp-part-note)')).toHaveText(/^A1-A3 \(cradle to gate\)\. Measured on the 3D model: openings/);

  await panel.getByRole('button', { name: 'Refresh' }).click();
  await page.waitForFunction(() => window.__editor.status() === 'Quantities recomputed', null, { timeout: 30_000 });
  await expect(panel).toBeVisible();

  await btn.click();
  await expect(panel).toHaveCount(0);
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await btn.click();
  await panel.getByRole('button', { name: 'Close quantities' }).click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});
