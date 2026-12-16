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

test('a real drag from the tray onto the board snaps to a vertex and places the part', async ({ page }) => {
  await open(page);
  const id = await page.evaluate(() => window.__game.trayOrder[0]);
  const tile = page.locator(`#tray .tile[data-id="${id}"]`);
  // The part's own vertex position, with the part dropped exactly: a drop within the snap radius of the solution lands on it.
  const target = await page.evaluate((pid) => {
    const g = window.__game, p = g.parts.find((q) => q.id === pid), board = document.getElementById('board');
    const ctm = board.getScreenCTM(), pt = new DOMPoint(p.centroid.x, -p.centroid.y).matrixTransform(ctm);
    const r = board.getBoundingClientRect();
    return { x: pt.x, y: pt.y, inside: pt.x > r.left && pt.x < r.right };
  }, id);
  expect(target.inside).toBe(true);
  const box = await tile.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 30, target.y + 30, { steps: 8 });
  await page.mouse.up();
  const pl = await page.evaluate((pid) => window.__game.placements[pid], id);
  expect(pl).toBeTruthy();
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});

test('dragging a placed part on the board moves it and a double-click returns it to the tray', async ({ page }) => {
  await open(page);
  const id = await page.evaluate(() => { const g = window.__game; const i = g.trayOrder[0]; g.place(i, 0.2, 0.2); return i; });
  const poly = page.locator(`#board .part[data-id="${id}"] polygon`).first();
  const b = await poly.boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 40, { steps: 6 });
  await page.mouse.up();
  const moved = await page.evaluate((pid) => window.__game.placements[pid], id);
  expect(moved.dx).not.toBe(0.2);
  await page.locator(`#board .part[data-id="${id}"] polygon`).first().dblclick();
  expect(await page.evaluate((pid) => !!window.__game.placements[pid], id)).toBe(false);
});

test('hide labels removes part names from the tray', async ({ page }) => {
  await page.goto(URL + '&hidelabels=1');
  await page.waitForFunction(() => window.__game?.parts?.length > 1, null, { timeout: 30000 });
  const labels = await page.locator('#tray .tile .label').allTextContents();
  expect(labels.length).toBeGreaterThan(0);
  expect(new Set(labels)).toEqual(new Set(['Part']));
});

test('decoys join the tray and a placed one is named after Check', async ({ page }) => {
  await page.goto(URL + '&decoys=1');
  await page.waitForFunction(() => window.__game?.parts?.length > 1, null, { timeout: 30000 });
  const decoy = await page.evaluate(() => { const g = window.__game; for (const p of g.parts) if (p.id !== g.anchorId) g.place(p.id, 0, 0); return g.decoys[0]?.id; });
  expect(decoy).toBeTruthy();
  await page.evaluate((id) => window.__game.place(id, 0.3, 0.3), decoy);
  await page.click('#check-btn');
  await expect(page.locator('#score')).toContainText('Do not belong');
});

test('a detail handed over from the workspace is playable', async ({ page }) => {
  await open(page);
  const payload = await page.evaluate(async () => {
    const get = (p) => fetch(`nmb-two-storey.oebf/${p}`).then((r) => r.json());
    const detail = await get('details/detail-nmb-ew-slab-edge-section.json');
    const profiles = [];
    for (const m of detail.members ?? []) profiles.push([m.profile_id, await get(`profiles/${m.profile_id}.json`)]);
    const lib = await get('materials/library.json');
    return { name: 'Handed', detail, profiles, materials: lib.materials.map((m) => [m.id, m]) };
  });
  await page.evaluate((p) => localStorage.setItem('oebf-game-handoff', JSON.stringify(p)), payload);
  await page.goto('game.html?handoff=1&seed=3');
  await page.waitForFunction(() => window.__game?.parts?.length > 1, null, { timeout: 30000 });
  expect(await page.evaluate(() => localStorage.getItem('oebf-game-handoff'))).toBeNull();
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});
