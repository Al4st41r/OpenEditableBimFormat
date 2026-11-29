// The workspace (#224): the detail editor and the detail review in one page, with a library and a live 3D pane.
// The detail editor's in-page checks run here unchanged (the workspace mounts the same editor); the review checks are
// ported from detail-review.spec.js.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { autoAnswerDialogs } from './dialogAnswers.js';

const DEMO = 'workspace.html?demo=1';
const NMB_REVIEW = 'workspace.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section&mode=review';
const readChecks = (name) => fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

async function openDemo(page, url = DEMO) {
  await page.goto(url);
  await page.waitForFunction(() => window.__detailEditor?.state() && window.__workspace?.model());
}

// ── the detail editor's checks, in the workspace ────────────────────────────
for (const [title, file] of [
  ['select, drag, draw, undo, preview, save', 'detail-editor.checks.js'],
  ['trim and extend, move and copy by two points (#166)', 'detail-editor-trim.checks.js'],
  ['region priority and plan cut height (#183, #185)', 'detail-editor-props.checks.js'],
  ['smart cursor and typed edge length', 'detail-editor-snap.checks.js'],
]) {
  test(`workspace, detail tools: ${title}`, async ({ page }) => {
    test.setTimeout(120_000);
    await openDemo(page);
    // the checks were written for the detail editor's canvas, which had the width the 2D and 3D panes share here
    await page.click('#view3d-btn');
    await expect(page.locator('#pane-3d')).toBeHidden();
    await page.waitForFunction(() => window.__detailEditor.size().width > 600 && window.__detailEditor.view().scale > 500);   // refitted to the wider pane
    const report = await page.evaluate(readChecks(file));
    const lines = report ?? await page.waitForFunction(() => document.getElementById('rep')?.textContent.includes('DONE'), null, { timeout: 110_000 })
      .then(() => page.locator('#rep').textContent()).then((t) => t.split('\n').filter((l) => l && l !== 'DONE'));
    expect(lines.filter((line) => !line.startsWith('PASS')), lines.join('\n')).toEqual([]);
  });
}

// ── library ──────────────────────────────────────────────────────────────────
test('workspace: the library lists profiles and details, filters them, and the tools follow the item', async ({ page }) => {
  await openDemo(page);
  const items = (kind) => page.locator(`#library-list .lib-item[data-kind="${kind}"]`);
  await expect(items('detail')).toHaveCount(2);
  await expect(items('profile')).toHaveCount(3);
  await expect(page.locator('#library-list .lib-item.selected')).toHaveAttribute('data-id', 'detail-corner-cavity-butt');

  // the filter narrows both lists
  await page.fill('#library-filter', 'cavity-250');
  await expect(items('profile')).toHaveCount(1);
  await expect(items('detail')).toHaveCount(0);
  await page.fill('#library-filter', '');

  // another detail opens in the editor and the 3D pane, and the URL names it
  await items('detail').filter({ hasText: 'wall-cavity-section' }).click();
  await expect.poll(() => page.evaluate(() => window.__detailEditor.state().doc.id)).toBe('detail-wall-cavity-section');
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.plane)).toBe('section');
  expect(new URL(page.url()).searchParams.get('detail')).toBe('detail-wall-cavity-section');

  // a profile: the detail tools give way to the profile editor's, and the 3D pane to its sample sweep (#225)
  await items('profile').filter({ hasText: 'cavity-250' }).click();
  await expect(page.locator('#profile-svg')).toBeVisible();
  await expect(page.locator('#layer-list .layer-name').first()).toHaveValue('External Brick Leaf');
  await expect(page.locator('#panes')).toBeVisible();
  await expect(page.locator('#tool-rect')).toBeHidden();
  await expect(page.locator('#tool-rect-btn')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.plane)).toBe('sweep');
  expect(new URL(page.url()).searchParams.get('profile')).toBe('profile-cavity-250');

  // and back: the detail is as it was
  await items('detail').filter({ hasText: 'wall-cavity-section' }).click();
  await expect(page.locator('#profile-svg')).toBeHidden();
  await expect(page.locator('#tool-rect')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__workspace.model()?.plane)).toBe('section');
});

// ── live 3D and shared selection ─────────────────────────────────────────────
test('workspace: a 2D edit shows in 3D before Save, and selection is shared both ways', async ({ page }) => {
  await openDemo(page);
  const prisms = () => page.evaluate(() => window.__workspace.model().prisms.length);
  const before = await prisms();

  // draw a rectangle: the 3D pane has one more solid, unsaved
  const added = await page.evaluate(async () => {
    const E = window.__detailEditor, svg = document.getElementById('canvas');
    const r = svg.getBoundingClientRect();
    const px = (x, y) => { const v = E.view(), s = E.size(); return { clientX: r.left + s.width / 2 + (x - v.cx) * v.scale, clientY: r.top + s.height / 2 - (y - v.cy) * v.scale }; };
    const ptr = (t, x, y) => svg.dispatchEvent(new PointerEvent(t, { ...px(x, y), button: 0, pointerId: 1, bubbles: true }));
    document.getElementById('tool-rect').click();
    ptr('pointerdown', 0.2, 0.25); ptr('pointermove', 0.3, 0.3); ptr('pointerup', 0.3, 0.3);
    document.getElementById('tool-select').click();
    return E.state().doc.geometry.regions.length;
  });
  expect(added).toBe(2);
  await expect.poll(prisms).toBe(before + 1);
  await expect(page.locator('#dirty')).toBeVisible();

  // 2D to 3D: a member selected in the list lights every solid swept from it
  await page.locator('#left-panel .item', { hasText: 'butting-wall' }).click();
  const lit = await page.evaluate(() => {
    const ids = window.__workspace.highlighted();
    const model = window.__workspace.model();
    const viewer = window.__workspace.viewer();
    const meshes = viewer.group.children.filter((o) => o.isMesh && o.material === viewer.highlight).length;
    return { ids: ids.length, members: ids.every((id) => model.prisms.find((p) => p.id === id).role === 'butting-wall'), meshes };
  });
  expect(lit.ids).toBeGreaterThan(1);
  expect(lit.members).toBe(true);
  expect(lit.meshes).toBeGreaterThan(0);

  // 3D to 2D: a click on a solid in the 3D pane selects its member or region in 2D
  const target = await page.evaluate(() => {
    const viewer = window.__workspace.viewer();
    const canvas = document.getElementById('axo-canvas');
    const r = canvas.getBoundingClientRect();
    for (let y = 0.3; y <= 0.7; y += 0.05) {
      for (let x = 0.3; x <= 0.7; x += 0.05) {
        const p = { x: r.left + r.width * x, y: r.top + r.height * y };
        if (viewer.pick(p.x, p.y)) return p;
      }
    }
    return null;
  });
  expect(target).not.toBeNull();
  await page.mouse.click(target.x, target.y);
  const picked = await page.evaluate(() => {
    const item = window.__workspace.item();
    const prism = window.__workspace.model().prisms.find((p) => p.id === item);
    const sel = window.__detailEditor.state().selection;
    return { item, kind: prism?.kind, role: prism?.role, region: prism?.regionIndex, sel };
  });
  expect(picked.item).toBeTruthy();
  if (picked.kind === 'member') expect(picked.sel).toEqual({ type: 'member', role: picked.role });
  else expect(picked.sel).toMatchObject({ type: 'region', index: picked.region });
  expect(await page.evaluate(() => window.__workspace.highlighted())).toEqual([picked.item]);
});

// ── review mode (ported from detail-review.spec.js) ──────────────────────────
test('workspace review: line weights, carbon, selection linked to the panel and to 2D, thin, scale and overlays', async ({ page }) => {
  await page.goto(NMB_REVIEW);
  await page.waitForSelector('#drawing svg polygon[data-item]', { timeout: 30_000 });
  await expect(page.locator('#mode-review-btn')).toHaveClass(/active/);
  await expect(page.locator('#tool-rect')).toBeHidden();

  const widths = await page.$$eval('#drawing .outline', (els) => els.map((e) => e.getAttribute('stroke-width')));
  expect(widths.length).toBeGreaterThan(10);
  for (const w of widths) expect(['0.09', '0.13', '0.18', '0.25', '0.35', '0.5', '0.7']).toContain(w);

  await expect(page.locator('#carbon-total')).toContainText(/\d+(\.\d)? kgCO2e/);
  await expect(page.locator('#carbon-total')).toContainText('per m run');

  // a click in the drawing selects the solid, names it, and selects its region in the editor's lists
  await page.locator('#drawing polygon[data-material="mat-nmb-clt"]').first().dispatchEvent('click');
  await expect(page.locator('#drawing .outline.selected')).toHaveCount(1);
  await expect(page.locator('#selected')).toContainText('CLT panel');
  expect(await page.evaluate(() => window.__detailEditor.state().selection?.type)).toMatch(/region|member/);
  await page.locator('#drawing polygon[data-material="mat-nmb-clt"]').first().dispatchEvent('click');
  await expect(page.locator('#drawing .outline.selected')).toHaveCount(0);
  expect(await page.evaluate(() => window.__detailEditor.state().selection)).toBeNull();

  await page.click('#thin-btn');
  await expect(page.locator('#drawing svg.thin')).toHaveCount(1);
  await page.click('#thin-btn');
  const w5 = await page.$eval('#drawing svg', (s) => s.viewBox.baseVal.width);
  await page.selectOption('#scale-select', '10');
  const w10 = await page.$eval('#drawing svg', (s) => s.viewBox.baseVal.width);
  expect(w10).toBeLessThan(w5);

  await page.selectOption('#overlay-select', 'fire');
  await expect(page.locator('#legend')).toContainText('Firestop');
  await expect(page.locator('#legend')).toContainText('Cavity barrier');
  const fits = await page.$eval('#overlay-select', (s) => s.scrollWidth <= s.clientWidth + 1 && s.clientWidth > 100);
  expect(fits).toBe(true);
  await page.selectOption('#overlay-select', '');
  await expect(page.locator('#legend')).toBeEmpty();

  // back to editing: the editing canvas and tools return
  await page.click('#mode-edit-btn');
  await expect(page.locator('#review-2d')).toBeHidden();
  await expect(page.locator('#tool-rect')).toBeVisible();
});

test('workspace review: an SVG sheet with the drawing and the axonometric beside it (#215), and a DXF', async ({ page }) => {
  await page.goto(NMB_REVIEW);
  await page.waitForSelector('#drawing svg polygon[data-item]', { timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.selectOption('#export-select', 'svg+axo')]);
  const text = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
  expect(text).toContain('class="axo-drawing"');
  expect(text).toContain('AXONOMETRIC NTS');
  expect(text).toMatch(/SECTION 1:\d+/);
  await expect(page.locator('#status')).toContainText('Saved');
  const [dxf] = await Promise.all([page.waitForEvent('download'), page.selectOption('#export-select', 'dxf')]);
  expect(dxf.suggestedFilename()).toBe('detail-nmb-ew-slab-edge-section.dxf');
});

test('workspace review: an unsaved edit can be compared with the original and downloaded', async ({ page }) => {
  await openDemo(page);
  await page.click('#mode-review-btn');
  await expect(page.locator('#compare-btn')).toBeHidden();
  // an edit through the properties panel: the description
  await page.click('#mode-edit-btn');
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('#right-panel .tab')].find((b) => b.textContent.startsWith('Detail'));
    tab?.click();
  });
  const input = page.locator('#right-panel .row', { hasText: 'Description' }).locator('input');
  await input.fill('Changed in the workspace');
  await input.dispatchEvent('change');
  await page.click('#mode-review-btn');
  await expect(page.locator('#compare-btn')).toBeVisible();
  await expect(page.locator('#info')).toContainText('Changes from the original');
  await page.click('#compare-btn');
  await expect(page.locator('#info')).toContainText('Showing the original');
  await expect(page.locator('#caption')).toContainText('original');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download-btn')]);
  expect(download.suggestedFilename()).toBe('detail-corner-cavity-butt.json');
});

// ── the shared bundle ────────────────────────────────────────────────────────
test('workspace: joins a session another window has open (?session=), selects ?detail=, and follows its edits', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.goto('detail-editor.html?demo=1');
  await page.waitForFunction(() => window.__detailEditor?.session());
  const id = await page.evaluate(() => window.__detailEditor.session().id);
  const ws = await context.newPage();
  await ws.goto(`workspace.html?session=${id}&detail=detail-wall-cavity-section`);
  await ws.waitForFunction(() => window.__workspace?.model()?.plane === 'section', null, { timeout: 30_000 });
  expect(await ws.evaluate(() => window.__detailEditor.state().doc.id)).toBe('detail-wall-cavity-section');

  // the other window edits the corner detail; the workspace, on it, shows the edit in 3D before any Save
  await ws.locator('#library-list .lib-item', { hasText: 'corner-cavity-butt' }).click();
  await ws.waitForFunction(() => window.__workspace.model()?.plane === 'plan');
  const before = await ws.evaluate(() => window.__workspace.model().prisms.length);
  await page.evaluate(() => {
    const E = window.__detailEditor, svg = document.getElementById('canvas');
    const r = svg.getBoundingClientRect();
    const px = (x, y) => { const v = E.view(), s = E.size(); return { clientX: r.left + s.width / 2 + (x - v.cx) * v.scale, clientY: r.top + s.height / 2 - (y - v.cy) * v.scale }; };
    const ptr = (t, x, y) => svg.dispatchEvent(new PointerEvent(t, { ...px(x, y), button: 0, pointerId: 1, bubbles: true }));
    document.getElementById('tool-rect').click();
    ptr('pointerdown', 0.2, 0.25); ptr('pointermove', 0.3, 0.3); ptr('pointerup', 0.3, 0.3);
  });
  await expect.poll(() => ws.evaluate(() => window.__workspace.model().prisms.length), { timeout: 10_000 }).toBe(before + 1);
});

test('workspace: a blank bundle (#216) opens the New detail dialog and keeps the detail it makes', async ({ page }) => {
  await autoAnswerDialogs(page);   // the name dialog opens on load and is accepted with its default
  await page.goto('workspace.html?blank');
  await expect(page.locator('#new-dialog')).toBeVisible({ timeout: 15_000 });
  await page.locator('#new-dialog input[type=text]').first().fill('Workspace check');
  await page.locator('#new-dialog').getByRole('button', { name: 'Create' }).click();
  await expect.poll(() => page.evaluate(() => window.__detailEditor.state()?.doc.id)).toMatch(/workspace-check/);
  await expect(page.locator('#project-name')).toHaveText('Detail sketch');
  await expect(page.locator('#library-list .lib-item.selected')).toContainText('workspace-check');
  await expect(page.locator('#library-list .lib-item.selected .unsaved')).toBeVisible();
});

// ── layout ───────────────────────────────────────────────────────────────────
test('workspace: one toolbar row at 1400 px in both modes, and no sideways scroll on a phone', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await openDemo(page);
  await page.waitForFunction(() => document.fonts.status === 'loaded');
  const rows = () => page.evaluate(() => {
    const mids = [...document.querySelectorAll('#header > *, #header .tools > *, #mode-switch > *')]
      .filter((c) => c.getClientRects().length && getComputedStyle(c).display !== 'contents' && c.id !== 'mode-switch')
      .map((c) => { const r = c.getBoundingClientRect(); return r.top + r.height / 2; }).sort((a, b) => a - b);
    let n = mids.length ? 1 : 0;
    for (let i = 1; i < mids.length; i++) if (mids[i] - mids[i - 1] > 8) n++;
    return n;
  });
  expect(await rows()).toBe(1);
  await page.click('#mode-review-btn');
  await page.evaluate(() => { for (const id of ['compare-btn', 'download-btn', 'carbon-unit']) document.getElementById(id).hidden = false; });
  expect(await rows()).toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#mode-edit-btn');
  await page.waitForTimeout(300);
  const m = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, innerW: innerWidth, h: document.getElementById('canvas-wrap').getBoundingClientRect().height }));
  expect(m.scrollW).toBeLessThanOrEqual(m.innerW);
  expect(m.h).toBeGreaterThan(150);
  await page.click('#library-btn');
  await expect(page.locator('#library-list')).toBeVisible();
});

test('?new=detail opens the New detail dialog once the bundle is open (the model editor\'s New detail, #227)', async ({ page }) => {
  await page.goto('workspace.html?bundle=terraced-house.oebf&new=detail');
  await expect(page.locator('#new-dialog')).toBeVisible({ timeout: 30_000 });
  await expect(page).not.toHaveURL(/new=detail/);
});
