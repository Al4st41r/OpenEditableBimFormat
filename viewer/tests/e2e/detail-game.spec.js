// Detail game (#131): place every part exactly and score 100; place one part 50 mm off and see it named.
import { test, expect } from '@playwright/test';

const URL = 'game.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section&seed=7';

async function open(page) {
  await page.goto(URL);
  await page.waitForFunction(() => window.__game?.parts?.length > 1, null, { timeout: 30000 });
}

test('placing every part exactly scores 100', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const g = window.__game;
    // Sequence order (parts arrive sorted by sequence, nulls last); the anchor is already placed.
    for (const p of g.parts) if (p.id !== g.anchorId) g.place(p.id, 0, 0);
  });
  await page.click('#check-btn');
  await expect(page.locator('#score .total')).toContainText('100');
  expect(await page.evaluate(() => window.__game.score().total)).toBe(100);
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});

test('a part 50 mm off is named in the location section', async ({ page }) => {
  await open(page);
  const label = await page.evaluate(() => {
    const g = window.__game;
    const ids = g.parts.map((p) => p.id).filter((id) => id !== g.anchorId);
    for (const id of ids) g.place(id, 0, 0);
    g.place(ids[0], 0.05, 0);
    return g.parts.find((p) => p.id === ids[0]).label;
  });
  await page.click('#check-btn');
  const loc = page.locator('#score .cat').first();
  await expect(loc).toContainText('Out of place');
  await expect(loc).toContainText(label);
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});
