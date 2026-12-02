/**
 * Context jumps between the model editor and the workspace (#226), in both directions, with either window opened
 * first: Edit profile and Edit detail from the model editor reuse one workspace window; Show in model from the
 * workspace highlights a profile's elements and steps through a detail's junctions; a member's profile opens in the
 * workspace's own page and Back returns to the detail.
 */
import { test, expect } from '@playwright/test';

const DETAIL = 'detail-corner-cavity-butt';

async function openModel(page, url = 'editor.html?demo=1') {
  await page.goto(url);
  await page.waitForFunction(() => window.__editor?.session() && window.__editor.junctions().length > 0 && window.__editor.registry().length > 0, null, { timeout: 60_000 });
}
const wsReady = (ws) => ws.waitForFunction(() => window.__workspace && window.__detailEditor?.state() !== undefined && window.__workspace.bundle(), null, { timeout: 60_000 });
const wsItem = (ws) => ws.evaluate(() => { const s = window.__workspace.state(); return { kind: s.kind, id: s.id, mode: s.mode }; });
/** No new window opens in `ms` (the workspace window is reused). */
async function noNewPage(context, fn, ms = 1500) {
  const before = context.pages().length;
  await fn();
  await new Promise((r) => setTimeout(r, ms));
  expect(context.pages().length).toBe(before);
}

test('model editor first: Edit profile and Edit detail reuse one workspace; Show in model; member profile and Back', async ({ page, context }) => {
  test.setTimeout(240_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openModel(page);

  // a wall and its profile
  const wall = await page.evaluate(() => window.__editor.registry().map(([id]) => id).find((id) => id.startsWith('element-wall')));
  const profileId = await page.evaluate(async (id) => (await window.__editor.adapter().readJson(`elements/${id}.json`)).profile_id, wall);
  await page.locator(`#elements-list .tree-item[data-element-id="${wall}"]`).click();

  // model → workspace: Edit profile opens the workspace on the session with that profile
  const [ws] = await Promise.all([context.waitForEvent('page'), page.locator('#props-content .edit-profile-btn').click()]);
  const wsErrors = [];
  ws.on('pageerror', (e) => wsErrors.push(e.message));
  await wsReady(ws);
  await expect.poll(() => wsItem(ws), { timeout: 30_000 }).toMatchObject({ kind: 'profile', id: profileId });
  expect(new URL(ws.url()).searchParams.get('session')).toBe(await page.evaluate(() => window.__editor.session().id));
  await expect.poll(() => page.evaluate(() => window.__editor.hasWorkspace())).toBe(true);
  await expect.poll(() => ws.evaluate(() => window.__workspace.hasModel())).toBe(true);

  // Edit detail on a detail in the scene tree: the same workspace switches, no second tab
  await noNewPage(context, () => page.locator(`#details-list .tree-item[data-detail-id="${DETAIL}"] .tree-item-name`).click());
  await expect.poll(() => wsItem(ws), { timeout: 15_000 }).toMatchObject({ kind: 'detail', id: DETAIL, mode: 'edit' });

  // review from the scene tree: the same workspace, review mode
  await noNewPage(context, () => page.locator(`#details-list .tree-item[data-detail-id="${DETAIL}"] .tree-item-btn`).click());
  await expect.poll(() => wsItem(ws), { timeout: 15_000 }).toMatchObject({ kind: 'detail', id: DETAIL, mode: 'review' });
  await ws.locator('#mode-edit-btn').click();

  // Edit profile again: the same workspace goes back to the profile
  await page.locator(`#elements-list .tree-item[data-element-id="${wall}"]`).click();
  await noNewPage(context, () => page.locator('#props-content .edit-profile-btn').click());
  await expect.poll(() => wsItem(ws), { timeout: 15_000 }).toMatchObject({ kind: 'profile', id: profileId });

  // Edit detail on a selected junction (its properties)
  const junction = await page.evaluate((d) => window.__editor.junctions().find((j) => j.detail_id === d).id, DETAIL);
  await page.evaluate((id) => window.__editor.showJunction(id), junction);
  await noNewPage(context, () => page.locator('#props-content button', { hasText: 'Edit detail' }).click());
  await expect.poll(() => wsItem(ws), { timeout: 15_000 }).toMatchObject({ kind: 'detail', id: DETAIL });

  // workspace → model, a detail: Show in model lists every junction that uses it and steps the camera through them
  const usages = await page.evaluate((d) => window.__editor.junctions().filter((j) => j.detail_id === d).map((j) => j.id), DETAIL);
  expect(usages.length).toBeGreaterThan(1);
  await ws.locator('#show-model-btn').click();
  await expect.poll(() => ws.evaluate(() => window.__workspace.nav()?.junctions)).toEqual(usages);
  await expect(ws.locator('#model-nav select option')).toHaveCount(usages.length);
  // the strip sits above the panes and covers no control in the 3D toolbar (#238), at desktop and phone width
  const overlaps = () => ws.evaluate(() => {
    const nav = document.getElementById('model-nav').getBoundingClientRect();
    return [...document.querySelectorAll('#axo-bar > *')].filter((c) => c.offsetParent).some((c) => {
      const r = c.getBoundingClientRect();
      return r.left < nav.right && r.right > nav.left && r.top < nav.bottom && r.bottom > nav.top;
    });
  });
  const size = ws.viewportSize();
  for (const width of [1400, 390]) {
    await ws.setViewportSize({ width, height: 800 });
    await expect.poll(overlaps).toBe(false);
  }
  if (size) await ws.setViewportSize(size);
  const markers = await page.evaluate(() => Object.fromEntries(window.__editor.junctionMarkers().map((m) => [m.id, m])));
  const near = (t, id) => Math.hypot(t.x - markers[id].x, t.y - markers[id].y, t.z - markers[id].z) < 1e-6;
  await expect.poll(() => page.evaluate(() => window.__editor.cameraTarget()).then((t) => near(t, usages[0])), { timeout: 15_000 }).toBe(true);
  const visited = [usages[0]];
  for (let i = 1; i < usages.length; i++) {
    await ws.locator('#model-nav button[data-nav="next"]').click();
    await expect.poll(() => page.evaluate(() => window.__editor.cameraTarget()).then((t) => near(t, usages[i])), { timeout: 15_000 }).toBe(true);
    visited.push(usages[i]);
  }
  expect(visited).toEqual(usages);   // every usage the review page lists
  await ws.locator('#model-nav button[data-nav="prev"]').click();
  await expect.poll(() => page.evaluate(() => window.__editor.cameraTarget()).then((t) => near(t, usages.at(-2))), { timeout: 15_000 }).toBe(true);
  await ws.locator('#model-nav button[data-nav="close"]').click();
  await expect(ws.locator('#model-nav')).toBeHidden();

  // inside the workspace: the detail editor's Edit profile stays in the page, and Back returns to the detail
  await noNewPage(context, () => ws.locator('#profile-btn').click());
  await expect.poll(() => wsItem(ws)).toMatchObject({ kind: 'profile' });
  const memberProfile = (await wsItem(ws)).id;
  await expect(ws.locator('#back-btn')).toBeVisible();
  await expect(ws.locator('#back-btn')).toHaveAttribute('title', `Back to the detail ${DETAIL}`);

  // workspace → model, a profile: the model editor highlights and lists every element that uses it
  await ws.locator('#show-model-btn').click();
  await expect.poll(() => page.evaluate(() => window.__editor.profileShown().id), { timeout: 15_000 }).toBe(memberProfile);
  const shown = await page.evaluate(() => window.__editor.profileShown().elementIds);
  const expected = await page.evaluate(async (p) => {
    const A = window.__editor.adapter();
    const out = [];
    for (const [id] of window.__editor.registry()) {
      let e = null;
      for (const dir of ['elements', 'slabs']) { try { e = await A.readJson(`${dir}/${id}.json`); break; } catch { /* the other */ } }
      if (e?.profile_id === p) out.push(id);
    }
    return out;
  }, memberProfile);
  expect(shown.sort()).toEqual(expected.sort());
  expect(shown.length).toBeGreaterThan(0);
  await expect.poll(() => ws.evaluate(() => window.__workspace.nav()?.count)).toBe(shown.length);
  await expect(ws.locator('#model-nav')).toContainText(`${shown.length} element`);
  await expect(page.locator('#props-content .profile-users')).toContainText(`Used by ${shown.length}`);

  // Back: the detail again, and no Back left
  await ws.locator('#back-btn').click();
  await expect.poll(() => wsItem(ws)).toMatchObject({ kind: 'detail', id: DETAIL });
  // the items opened before it are still there to go back to, newest first
  await expect(ws.locator('#back-btn')).toHaveAttribute('title', `Back to the profile ${profileId}`);
  expect(context.pages().length).toBe(2);
  expect(errors).toEqual([]);
  expect(wsErrors).toEqual([]);
});

test('workspace first: Show in model offers a model editor on the session, whose Edit profile then reuses the workspace', async ({ page, context }) => {
  test.setTimeout(180_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('workspace.html?demo=1');
  await wsReady(page);
  await page.waitForFunction(() => window.__detailEditor.session());
  const profileId = 'profile-cavity-250';   // the walls' profile
  await page.locator(`#library-list .lib-item[data-kind="profile"][data-id="${profileId}"]`).click();
  await expect.poll(() => wsItem(page)).toMatchObject({ kind: 'profile', id: profileId });

  // no model editor on this bundle: Show in model says so and offers one
  await page.locator('#show-model-btn').click();
  await expect(page.locator('#model-nav')).toContainText('No model editor is open on this bundle.');
  const [model] = await Promise.all([context.waitForEvent('page'), page.locator('#model-nav button[data-nav="open"]').click()]);
  const modelErrors = [];
  model.on('pageerror', (e) => modelErrors.push(e.message));
  await model.waitForFunction(() => window.__editor?.session() && window.__editor.registry().length > 0, null, { timeout: 60_000 });
  expect(new URL(model.url()).searchParams.get('session')).toBe(await page.evaluate(() => window.__detailEditor.session().id));
  await expect.poll(() => model.evaluate(() => window.__editor.profileShown().id), { timeout: 15_000 }).toBe(profileId);
  await expect.poll(() => page.evaluate(() => window.__workspace.nav()?.count), { timeout: 15_000 }).toBeGreaterThan(0);

  // the model editor, opened second, finds the workspace: Edit profile switches it, no second workspace
  const wall = await model.evaluate((p) => window.__editor.profileShown().elementIds[0], profileId);
  await model.locator(`#elements-list .tree-item[data-element-id="${wall}"]`).click();
  await page.locator(`#library-list .lib-item[data-kind="detail"][data-id="${DETAIL}"]`).click();
  await expect.poll(() => wsItem(page)).toMatchObject({ kind: 'detail', id: DETAIL });
  await noNewPage(context, () => model.locator('#props-content .edit-profile-btn').click());
  await expect.poll(() => wsItem(page), { timeout: 15_000 }).toMatchObject({ kind: 'profile', id: profileId });
  await expect(page.locator('#back-btn')).toHaveAttribute('title', `Back to the detail ${DETAIL}`);

  // and Edit detail from the model's scene tree
  await noNewPage(context, () => model.locator(`#details-list .tree-item[data-detail-id="${DETAIL}"] .tree-item-name`).click());
  await expect.poll(() => wsItem(page), { timeout: 15_000 }).toMatchObject({ kind: 'detail', id: DETAIL });
  expect(context.pages().length).toBe(2);
  expect(errors).toEqual([]);
  expect(modelErrors).toEqual([]);
});
