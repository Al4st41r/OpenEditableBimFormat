// Profiles in the workspace (#225): the profile editor's flows (profile-editor-yup.spec.js, profile-editor.spec.js) run
// on the editor mounted in the workspace, with the sample sweep in the 3D pane following the unsaved state and the
// selection shared both ways.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { autoAnswerDialogs } from './dialogAnswers.js';

const example = (bundle, id) => JSON.parse(readFileSync(new URL(`../../../example/${bundle}/profiles/${id}.json`, import.meta.url), 'utf8'));

async function open(page, bundle, id) {
  await page.goto(`workspace.html?bundle=${bundle}&profile=${id}`);
  await page.waitForFunction((id) => window.__workspace?.profileEditor()?.current() === id && window.__workspace.model()?.plane === 'sweep', id, { timeout: 30_000 });
  await expect(page.locator('#layer-list input').first()).toBeVisible();
}
const model = (page) => page.evaluate(() => {
  const m = window.__workspace.model();
  return m && { kind: m.kind, length: m.length, height: m.height, ids: m.prisms.map((p) => p.id), kinds: m.prisms.map((p) => p.kind), bounds: m.bounds, lines: m.lines.map((l) => l.kind) };
});
/** The profile as the bundle's store now holds it (the shared, unsaved state). */
const stored = (page, id) => page.evaluate((id) => window.__detailEditor.session().store.readJson(`profiles/${id}.json`), id);
const at = (page, x, y) => page.evaluate(([x, y]) => {
  const svg = document.getElementById('profile-svg');
  const pt = svg.createSVGPoint(); pt.x = x; pt.y = svg.dataset.yUp === '0' ? y : -y;
  const p = pt.matrixTransform(svg.getScreenCTM());
  return { x: p.x, y: p.y };
}, [x, y]);

test('a profile opens in the workspace with the profile tools, both panes and its sample sweep', async ({ page }) => {
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  await expect(page.locator('#library-list .lib-item.selected')).toHaveAttribute('data-id', 'profile-cavity-250');
  for (const id of ['#profile-svg', '#profile-panel', '#pane-3d', '#save-btn', '#undo-btn', '#redo-btn', '#tool-rect-btn', '#tool-poly-btn', '#add-h-guide-btn', '#dup-btn', '#rename-btn', '#delete-btn', '#profile-new-btn', '#sample-length']) {
    await expect(page.locator(id), id).toBeVisible();
  }
  for (const id of ['#tool-rect', '#mode-switch', '#right-panel', '#clip-btn']) await expect(page.locator(id), id).toBeHidden();
  await expect(page.locator('#save-btn')).toHaveText('Save');   // one Save, labelled, for both kinds (#233)
  const m = await model(page);
  expect(m).toMatchObject({ kind: 'wall', length: 1.2, height: 2.7, ids: ['layer-0', 'layer-1', 'layer-2', 'layer-3'] });
  expect(m.bounds.max.x).toBeCloseTo(1.2, 5);
  expect(m.bounds.max.y - m.bounds.min.y).toBeCloseTo(0.29, 5);
  await expect(page.locator('#caption')).toContainText('Wall');
  await expect(page.locator('#caption')).toContainText('1200 mm sample');
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});

test('a layer thickness edit updates the sample sweep, the shared bundle and the open details before Save; the window\'s undo takes it back', async ({ page }) => {
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  await page.locator('#units-select').selectOption('mm');
  const width = async () => { const b = (await model(page)).bounds; return b.max.y - b.min.y; };
  const thick = page.locator('#layer-list .layer-thick').first();
  await thick.fill('152');
  await thick.dispatchEvent('input');
  await thick.dispatchEvent('change');
  await expect.poll(width).toBeCloseTo(0.34, 5);                 // the 3D, from the unsaved state
  await expect.poll(async () => (await stored(page, 'profile-cavity-250')).assembly[0].thickness).toBeCloseTo(0.152, 6);   // the store
  await expect.poll(() => page.evaluate(() => window.__workspace.bundle().ctx.profiles['profile-cavity-250'].assembly[0].thickness)).toBeCloseTo(0.152, 6);
  await expect(page.locator('#library-list .lib-item.selected .unsaved')).toBeVisible();
  await expect(page.locator('#dirty')).toBeVisible();

  // Ctrl+Z undoes the profile edit, the window's only step
  await page.locator('#profile-svg').click({ position: { x: 2, y: 2 } });   // focus off the field
  await page.keyboard.press('Control+z');
  await expect.poll(width).toBeCloseTo(0.29, 5);
  await expect.poll(async () => (await stored(page, 'profile-cavity-250')).assembly[0].thickness).toBeCloseTo(0.102, 6);
  await expect(page.locator('#undo-btn')).toBeDisabled();
  await page.locator('#redo-btn').click();
  await expect.poll(width).toBeCloseTo(0.34, 5);
});

test('selection is shared: a layer picked in 2D lights its solid in 3D, a solid picked in 3D selects its layer', async ({ page }) => {
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  await page.locator('#profile-svg rect[fill]').nth(2).dispatchEvent('click');
  await expect.poll(() => page.evaluate(() => window.__workspace.profileEditor().selected())).toBe(2);
  const lit = await page.evaluate(() => {
    const viewer = window.__workspace.viewer();
    return viewer.group.children.filter((o) => o.isMesh && o.material === viewer.highlight).map((o) => o.userData.itemId);
  });
  expect(lit).toEqual(['layer-2']);

  const target = await page.evaluate(() => {
    const viewer = window.__workspace.viewer();
    const r = document.getElementById('axo-canvas').getBoundingClientRect();
    for (let y = 0.3; y <= 0.7; y += 0.04) for (let x = 0.2; x <= 0.8; x += 0.04) {
      const p = { x: r.left + r.width * x, y: r.top + r.height * y };
      const id = viewer.pick(p.x, p.y);
      if (id && id !== 'layer-2') return { ...p, id };
    }
    return null;
  });
  expect(target).not.toBeNull();
  await page.mouse.click(target.x, target.y);
  const index = Number(target.id.replace('layer-', ''));
  await expect.poll(() => page.evaluate(() => window.__workspace.profileEditor().selected())).toBe(index);
  // the layer's row in the form is highlighted, and its outline in the drawing
  await expect(page.locator('#layer-list .layer-row').nth(index)).toHaveCSS('background-color', 'rgb(42, 58, 74)');
  // a click on the same solid clears the selection
  await page.mouse.click(target.x, target.y);
  await expect.poll(() => page.evaluate(() => window.__workspace.profileEditor().selected())).toBeNull();
});

test('a height limit and a region drawn in 2D show in the sample sweep at once, and save into the bundle', async ({ page }) => {
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  await page.locator('#units-select').selectOption('mm');
  await page.locator('#height-limit-input').fill('2400');
  await page.locator('#height-limit-input').dispatchEvent('change');
  await expect(page.locator('#profile-svg line[stroke="#cc8800"]')).toHaveCount(1);
  await expect.poll(async () => (await model(page)).height).toBe(2.4);
  expect((await model(page)).lines.filter((k) => k === 'limit')).toHaveLength(4);

  const a = await at(page, 0.02, 0.1), b = await at(page, 0.08, 0.3);
  await page.locator('#tool-rect-btn').click();
  await page.mouse.move(a.x, a.y);
  await page.keyboard.down('Alt');   // no snapping
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect.poll(async () => (await model(page)).kinds.filter((k) => k === 'region').length).toBe(1);

  await page.locator('#save-btn').click();
  await expect(page.locator('#profile-status')).toContainText('Saved');
  const json = await stored(page, 'profile-cavity-250');
  expect(json.height_limit_m).toBeCloseTo(2.4, 6);
  const region = json.assembly.find((l) => l.type === 'region');
  const ys = region.vertices.map((v) => v.y);
  expect(Math.min(...ys)).toBeCloseTo(0.1, 1);
  expect(Math.max(...ys)).toBeCloseTo(0.3, 1);
});

test('the sample length is adjustable in the 3D pane, in the display unit', async ({ page }) => {
  await open(page, 'terraced-house.oebf', 'profile-brick-leaf-coursed');
  await page.locator('#units-select').selectOption('mm');
  await expect(page.locator('#sample-length')).toHaveValue('1200');
  const tris = () => page.evaluate(() => window.__workspace.model().prisms[0].mesh.indices.length);
  const before = await tris();
  await page.locator('#sample-length').fill('2400');
  await page.locator('#sample-length').dispatchEvent('change');
  await expect.poll(async () => (await model(page)).length).toBe(2.4);
  expect((await model(page)).bounds.max.x).toBeCloseTo(2.4, 5);
  expect(await tris()).toBeGreaterThan(before * 1.5);   // more bricks in each course
  await page.locator('#units-select').selectOption('m');
  await expect(page.locator('#sample-length')).toHaveValue('2.4');
});

test('at 1400 px the 3D toolbar keeps to one row in profile mode, with the sample length below it (#241)', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  const rows = () => page.evaluate(() => new Set([...document.querySelectorAll('#axo-bar > *')].filter((c) => c.offsetParent).map((c) => Math.round(c.getBoundingClientRect().top / 8))).size);
  expect(await rows()).toBe(1);
  await expect(page.locator('#sample-length')).toBeVisible();
  const [bar, len] = await Promise.all(['#axo-bar', '#sample-length-label'].map((s) => page.locator(s).boundingBox()));
  expect(len.y).toBeGreaterThan(bar.y + bar.height);
});

test('with no bundle open the panes fill the width: no empty properties strip (#241)', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('workspace.html');
  await expect(page.locator('#empty')).toBeVisible();
  await expect(page.locator('#right-panel')).toBeHidden();
  const right = await page.evaluate(() => document.getElementById('editing').getBoundingClientRect().right);
  expect(right).toBeGreaterThan(1400 - 2);
});

test('on a phone the toolbar shows that it scrolls, and both panel buttons are on screen at its left (#241)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('workspace.html?bundle=terraced-house.oebf');
  await expect(page.locator('#header')).toHaveClass(/scroll-more-right/);
  await expect(page.locator('#header')).not.toHaveClass(/scroll-more-left/);
  for (const id of ['#library-btn', '#right-btn']) {
    const box = await page.locator(id).boundingBox();
    expect(box.x + box.width, id).toBeLessThan(390 - 28);
  }
  await expect(page.locator('.oebf-small-note')).toContainText('left of the toolbar');
  await page.locator('#header').evaluate((h) => { h.scrollLeft = h.scrollWidth; });
  await expect(page.locator('#header')).toHaveClass(/scroll-more-left/);
  await expect(page.locator('#header')).not.toHaveClass(/scroll-more-right/);
  // the menus open below the row and are not clipped by it
  await page.locator('#header').evaluate((h) => { h.scrollLeft = 0; });
  await page.locator('#file-summary').click();
  await expect(page.locator('#open-btn')).toBeVisible();
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});

test('a coursed brick leaf is swept in courses, keeps its left-face alignment and saves unchanged', async ({ page }) => {
  await open(page, 'terraced-house.oebf', 'profile-brick-leaf-coursed');
  await expect(page.locator('#profile-alignment-select')).toHaveValue('left-face');
  await expect(page.locator('#height-limit-input')).toHaveValue('');
  const m = await model(page);
  expect(m.kinds).toEqual(['region']);
  expect(m.bounds.max.z).toBeLessThanOrEqual(2.7 + 1e-6);
  await page.locator('#save-btn').click();
  await expect(page.locator('#profile-status')).toContainText('Saved');
  expect(await stored(page, 'profile-brick-leaf-coursed')).toEqual(example('terraced-house.oebf', 'profile-brick-leaf-coursed'));
});

test('a slab profile aligned to its top face is laid flat in 3D and draws as bands in 2D', async ({ page }) => {
  await open(page, 'nmb-two-storey.oebf', 'profile-nmb-fl-01');
  await expect(page.locator('#profile-alignment-select')).toHaveValue('top-face');
  expect(await page.locator('#profile-svg rect[fill]').count()).toBeGreaterThan(4);   // the bands
  const m = await model(page);
  expect(m.kind).toBe('stacked-slab');
  expect(m.bounds.max.z).toBeCloseTo(0, 5);
  expect(m.bounds.min.z).toBeCloseTo(-example('nmb-two-storey.oebf', 'profile-nmb-fl-01').height, 3);
  expect(m.bounds.max.y - m.bounds.min.y).toBeCloseTo(1, 5);
  await expect(page.locator('#caption')).toContainText('laid flat');
});

test('new, duplicate, rename and delete work in the workspace, and the library follows', async ({ page }) => {
  const answer = await autoAnswerDialogs(page);
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  const items = page.locator('#library-list .lib-item[data-kind="profile"]');
  await expect(items).toHaveCount(3);

  await answer('profile-cavity-copy');
  await page.locator('#dup-btn').click();
  await expect.poll(() => page.evaluate(() => window.__workspace.profileEditor().current())).toBe('profile-cavity-copy');
  await expect(page.locator('#library-list .lib-item.selected')).toHaveAttribute('data-id', 'profile-cavity-copy');
  await expect(items).toHaveCount(4);
  expect(new URL(page.url()).searchParams.get('profile')).toBe('profile-cavity-copy');
  expect((await stored(page, 'profile-cavity-copy')).assembly).toHaveLength(4);

  await answer('profile-cavity-renamed');
  await page.locator('#rename-btn').click();
  await expect(page.locator('#library-list .lib-item.selected')).toHaveAttribute('data-id', 'profile-cavity-renamed');
  await expect(items).toHaveCount(4);
  await expect(items.filter({ hasText: 'profile-cavity-copy' })).toHaveCount(0);

  await page.locator('#delete-btn').click();   // confirmed by the dialog helper
  await expect(items).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => window.__workspace.state().kind)).toBeNull();

  // with no profile open, the library's New makes one
  await answer('profile-fresh');
  await page.locator('#library-list [data-new="profile"]').click();
  await expect(page.locator('#library-list .lib-item.selected')).toHaveAttribute('data-id', 'profile-fresh');
  await expect.poll(async () => (await model(page))?.ids).toEqual(['layer-0']);
  await page.locator('#add-layer-btn').click();
  await expect(page.locator('#layer-list .layer-row')).toHaveCount(2);
  // and the toolbar's New, from a profile on screen
  await answer('profile-fresh-two');
  await page.locator('#profile-new-btn').click();
  await expect(page.locator('#library-list .lib-item.selected')).toHaveAttribute('data-id', 'profile-fresh-two');
  await expect(items).toHaveCount(5);
});

test('a material added from a layer row is in the bundle and the detail editor\'s list', async ({ page }) => {
  const answer = await autoAnswerDialogs(page);
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  await answer({ name: 'Oak test', id: 'mat-oak-test', colour: '#aa7733' });
  await page.locator('#layer-list .layer-mat').first().selectOption('__new__');
  await expect(page.locator('#layer-list .layer-mat').first()).toHaveValue('mat-oak-test');
  await expect.poll(() => page.evaluate(async () => (await window.__detailEditor.session().store.readJson('materials/library.json')).materials.some((m) => m.id === 'mat-oak-test'))).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__workspace.bundle().ctx.materialIds.includes('mat-oak-test'))).toBe(true);
  // the sweep colours the layer with it
  await expect.poll(() => page.evaluate(() => window.__workspace.model().prisms[0].materialId)).toBe('mat-oak-test');
});

test('Edit profile on a detail opens the member\'s profile in the workspace, and the detail is there to go back to', async ({ page }) => {
  await page.goto('workspace.html?demo=1');
  await page.waitForFunction(() => window.__detailEditor?.state() && window.__workspace?.model());
  const detail = await page.evaluate(() => window.__detailEditor.state().doc.id);
  const profile = await page.evaluate(() => window.__detailEditor.state().doc.members[0].profile_id);
  await page.locator('#profile-btn').click();
  await expect.poll(() => page.evaluate(() => window.__workspace.state())).toMatchObject({ kind: 'profile', id: profile });
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.plane)).toBe('sweep');
  await expect(page.locator('#profile-svg')).toBeVisible();
  // no edit made in this window yet: Ctrl+Z leaves the detail as it is
  const doc = await page.evaluate(() => JSON.stringify(window.__detailEditor.state().doc));
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => JSON.stringify(window.__detailEditor.state().doc))).toBe(doc);
  await page.locator(`#library-list .lib-item[data-kind="detail"][data-id="${detail}"]`).click();
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.plane)).toBe('plan');
  await expect(page.locator('#tool-rect')).toBeVisible();
  await expect(page.locator('#profile-svg')).toBeHidden();
});

test('one undo for the window (#233): a detail edit, then a profile edit; Undo twice takes back both, going back to the detail', async ({ page }) => {
  await page.goto('workspace.html?demo=1');
  await page.waitForFunction(() => window.__detailEditor?.state() && window.__workspace?.model());
  await page.locator('#units-select').selectOption('mm');
  const detail = await page.evaluate(() => window.__detailEditor.state().doc.id);
  const member = await page.evaluate(() => window.__detailEditor.state().doc.members[0]);
  const offset = () => page.evaluate((role) => window.__detailEditor.state().doc.members.find((m) => m.role === role).placement.offset_x_m ?? 0, member.role);
  const before = await offset();

  // the detail: the first member's insertion x, through its properties
  await page.locator('#left-panel .item', { hasText: member.role }).first().click();
  const insertX = page.locator('#right-panel .row', { hasText: /^Insert x/ }).locator('input');
  await insertX.fill(String(Math.round(before * 1000) + 25));
  await insertX.dispatchEvent('change');
  await expect.poll(offset).toBeCloseTo(before + 0.025, 6);
  await expect(page.locator('#undo-btn')).toBeEnabled();

  // the member's profile, in the same window: one layer thicker
  await page.locator('#profile-btn').click();
  await expect.poll(() => page.evaluate(() => window.__workspace.state())).toMatchObject({ kind: 'profile', id: member.profile_id });
  const thickness = () => page.evaluate(() => window.__workspace.profileEditor().profileJson()?.assembly[0].thickness);
  const t0 = await thickness();
  const thick = page.locator('#layer-list .layer-thick').first();
  await thick.fill(String(Math.round(t0 * 1000) + 30));
  await thick.dispatchEvent('input');
  await thick.dispatchEvent('change');
  await expect.poll(thickness).toBeCloseTo(t0 + 0.03, 6);
  await expect.poll(() => page.evaluate(() => window.__workspace.undoSteps().past)).toEqual([{ kind: 'detail', id: detail }, { kind: 'profile', id: member.profile_id }]);

  // Undo: the profile edit, with the profile still on show
  await page.locator('#undo-btn').click();
  await expect.poll(thickness).toBeCloseTo(t0, 6);
  await expect.poll(async () => (await stored(page, member.profile_id)).assembly[0].thickness).toBeCloseTo(t0, 6);
  expect(await page.evaluate(() => window.__workspace.state().kind)).toBe('profile');
  expect(await offset()).toBeCloseTo(before + 0.025, 6);

  // Undo again (Ctrl+Z): the detail edit, made before the profile was opened; the detail comes back on show
  await page.locator('#profile-svg').click({ position: { x: 2, y: 2 } });   // focus off the field
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.__workspace.state())).toMatchObject({ kind: 'detail', id: detail });
  await expect.poll(offset).toBeCloseTo(before, 6);
  await expect(page.locator('#tool-rect')).toBeVisible();
  await expect(page.locator('#undo-btn')).toBeDisabled();

  // Redo twice: the detail edit here, then the profile's, which opens it again
  await page.locator('#redo-btn').click();
  await expect.poll(offset).toBeCloseTo(before + 0.025, 6);
  await page.keyboard.press('Control+y');
  await expect.poll(() => page.evaluate(() => window.__workspace.state())).toMatchObject({ kind: 'profile', id: member.profile_id });
  await expect.poll(thickness).toBeCloseTo(t0 + 0.03, 6);
  await expect(page.locator('#redo-btn')).toBeDisabled();

  // one Save, labelled, writes both
  await expect(page.locator('#save-btn')).toHaveText('Save');
  await page.locator('#save-btn').click();
  await expect(page.locator('#dirty')).toBeHidden();   // neither the detail nor the profile has unsaved edits
  await expect(page.locator('#profile-status')).toContainText('Saved');
  expect((await stored(page, member.profile_id)).assembly[0].thickness).toBeCloseTo(t0 + 0.03, 6);
  expect(await page.evaluate(() => window.__errors)).toEqual([]);
});

test('guides, FFL, profile type and alignment: the 2D and the sample sweep follow', async ({ page }) => {
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  await page.locator('#units-select').selectOption('mm');
  const guides = () => page.locator('#profile-svg line[stroke-dasharray]').count();
  const before = await guides();
  await page.locator('#add-h-guide-btn').click();
  await page.locator('#add-v-guide-btn').click();
  await expect.poll(guides).toBeGreaterThanOrEqual(before + 2);

  await page.locator('#ffl-input').fill('150');
  await page.locator('#ffl-input').dispatchEvent('change');
  await expect.poll(async () => (await model(page)).lines.filter((k) => k === 'ffl').length).toBe(2);

  await page.locator('#profile-type-select').selectOption('slab');
  await page.locator('#profile-alignment-select').selectOption('top-face');
  await expect.poll(async () => (await model(page)).kind).toBe('stacked-slab');
  await expect.poll(async () => (await stored(page, 'profile-cavity-250')).alignment).toBe('top-face');
  await page.locator('#profile-alignment-select').selectOption('center');
  await expect.poll(async () => (await model(page)).kind).toBe('slab');
});

test('a profile edit in the workspace reaches another window on the bundle before Save', async ({ page, context }) => {
  await page.goto('workspace.html?demo=1&profile=profile-cavity-250');
  await page.waitForFunction(() => window.__workspace?.profileEditor()?.current() === 'profile-cavity-250', null, { timeout: 30_000 });
  const id = await page.evaluate(() => window.__detailEditor.session().id);
  const other = await context.newPage();
  await other.goto(`workspace.html?session=${id}&profile=profile-cavity-250`);
  await expect(other.locator('#profile-select')).toHaveValue('profile-cavity-250', { timeout: 30_000 });
  await page.locator('#units-select').selectOption('mm');
  const thick = page.locator('#layer-list .layer-thick').first();
  await thick.fill('140');
  await thick.dispatchEvent('input');
  await thick.dispatchEvent('change');
  await expect.poll(async () => Number(await other.locator('#layer-list .layer-thick').first().inputValue()), { timeout: 15_000 })
    .toBeCloseTo(await other.locator('#units-select').inputValue() === 'm' ? 0.14 : 140, 3);
});

test('the profile tools fit one toolbar row at 1400 px', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await open(page, 'terraced-house.oebf', 'profile-cavity-250');
  await page.waitForFunction(() => document.fonts.status === 'loaded');
  const rows = await page.evaluate(() => {
    const mids = [...document.querySelectorAll('#header > *, #header .tools > *')]
      .filter((c) => c.getClientRects().length && getComputedStyle(c).display !== 'contents')
      .map((c) => { const r = c.getBoundingClientRect(); return r.top + r.height / 2; }).sort((a, b) => a - b);
    let n = mids.length ? 1 : 0;
    for (let i = 1; i < mids.length; i++) if (mids[i] - mids[i - 1] > 8) n++;
    return n;
  });
  expect(rows).toBe(1);
});
