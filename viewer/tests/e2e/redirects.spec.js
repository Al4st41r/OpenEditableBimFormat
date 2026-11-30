// The old pages redirect to the workspace for one release (#227); remove this spec with them.
import { test, expect } from '@playwright/test';

const selected = (page) => page.locator('#library-list .lib-item.selected');

test('profile-editor.html opens the profile in the workspace', async ({ page }) => {
  await page.goto('profile-editor.html?bundle=terraced-house.oebf&profile=profile-cavity-250');
  await expect(page).toHaveURL(/workspace\.html\?.*profile=profile-cavity-250/);
  await expect(selected(page)).toHaveAttribute('data-id', 'profile-cavity-250', { timeout: 30_000 });
  await expect(page.locator('#profile-svg')).toBeVisible();
});

test('detail-editor.html?demo=1 opens the served example in the workspace', async ({ page }) => {
  await page.goto('detail-editor.html?demo=1');
  await expect(page).toHaveURL(/workspace\.html/);
  await page.waitForFunction(() => window.__detailEditor?.state()?.doc.id === 'detail-corner-cavity-butt', null, { timeout: 30_000 });
  await expect(selected(page)).toHaveAttribute('data-id', 'detail-corner-cavity-butt');
});

test('detail-editor.html keeps ?bundle= and ?detail=', async ({ page }) => {
  await page.goto('detail-editor.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section');
  await expect(page).toHaveURL(/workspace\.html/);
  await page.waitForFunction(() => window.__detailEditor?.state()?.doc.id === 'detail-nmb-ew-slab-edge-section', null, { timeout: 30_000 });
});

test('detail-axo.html opens the detail in review mode in the workspace', async ({ page }) => {
  await page.goto('detail-axo.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section');
  await expect(page).toHaveURL(/workspace\.html\?.*mode=review/);
  await expect(selected(page)).toHaveAttribute('data-id', 'detail-nmb-ew-slab-edge-section', { timeout: 30_000 });
  await page.waitForSelector('#drawing svg polygon[data-item]', { timeout: 30_000 });
});

test('detail-axo.html without ?bundle= opens the NMB example, as the old page did (#231)', async ({ page }) => {
  await page.goto('detail-axo.html?detail=detail-nmb-ew-slab-edge-section');
  await expect(page).toHaveURL(/workspace\.html\?.*bundle=nmb-two-storey\.oebf/);
  await expect(selected(page)).toHaveAttribute('data-id', 'detail-nmb-ew-slab-edge-section', { timeout: 30_000 });
});

test('loading the NMB example requests no groups/ files that are not there (#234)', async ({ page }) => {
  const failed = [];
  page.on('response', (r) => { if (r.status() === 404) failed.push(r.url()); });
  await page.goto('workspace.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section');
  await expect(selected(page)).toHaveAttribute('data-id', 'detail-nmb-ew-slab-edge-section', { timeout: 30_000 });
  expect(failed.filter((u) => u.includes('/groups/'))).toEqual([]);
});
