// The detail workspace resolves a wall's attached top (#393, #305): its 3D pane cuts the wall at the slab's underside.
// The example bundle is not changed: the element and slab files are altered as they are served.
import { test, expect } from '@playwright/test';

const URL_PATH = 'workspace.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-gs-external-wall-section';
const WALL = 'element-wall-south-gf';
const SLAB = 'slab-ff-clt';
const ROLE = 'through-wall';   // the member that stands for WALL at the detail's only junction
const UNDERSIDE = 0.5;         // metres above the detail's datum (the ground floor level)

async function alterJson(page, rel, change) {
  await page.route((url) => url.pathname.endsWith(`/nmb-two-storey.oebf/${rel}`), async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), ...change } });
  });
}

/** Open the detail and give the heights of the wall member's solids in the 3D pane's model. */
async function wallHeights(page) {
  await page.goto(URL_PATH);
  await page.waitForFunction((role) => window.__workspace?.model()?.prisms.some((p) => p.role === role), ROLE);
  return page.evaluate((role) => {
    const tops = window.__workspace.model().prisms.filter((p) => p.kind === 'member' && p.role === role)
      .map((p) => Math.max(...p.points.map((pt) => pt.y)));
    return { count: tops.length, highest: Math.max(...tops), lowest: Math.min(...tops) };
  }, ROLE);
}

test('the workspace 3D cuts a wall at the underside of the slab its top is attached to (#393)', async ({ page }) => {
  const full = await wallHeights(page);
  expect(full.count).toBeGreaterThan(0);
  expect(full.highest).toBeGreaterThan(UNDERSIDE + 0.2);

  await alterJson(page, `elements/${WALL}.json`, { top_attach: SLAB });
  await alterJson(page, `slabs/${SLAB}.json`, { elevation_m: UNDERSIDE + 0.2, thickness_m: 0.2 });
  const attached = await wallHeights(page);
  expect(attached.count).toBeGreaterThan(0);
  expect(attached.highest).toBeCloseTo(UNDERSIDE, 6);
  expect(attached.lowest).toBeCloseTo(UNDERSIDE, 6);
  await expect(page.locator('#caption')).toContainText('wall tops at junction-gs-external-wall-south-gf');

  // the resolved top is for drawing only: the element's file is not given it
  const element = await page.evaluate((id) => window.__detailEditor.adapter().readJson(`elements/${id}.json`), WALL);
  expect(element.top_attach).toBe(SLAB);
  expect(element).not.toHaveProperty('top');
});
