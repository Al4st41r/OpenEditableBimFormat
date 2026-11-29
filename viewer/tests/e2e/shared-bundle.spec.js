/**
 * One bundle in two windows (#223): the model editor and the profile editor share its unsaved state live, undo is per
 * window, and Save in either window writes both windows' edits. The bundle is a folder in the origin private file
 * system (as in folder-mode.spec.js), so what Save writes can be read back and validated.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { autoAnswerDialogs } from './dialogAnswers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SOURCE = path.join(ROOT, 'example/terraced-house.oebf');

function listFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(full, base) : [{ path: path.relative(base, full), text: fs.readFileSync(full, 'utf8') }];
  });
}
function hasUv() { try { execFileSync('uv', ['--version'], { stdio: 'pipe' }); return true; } catch { return false; } }

/** A file of the folder as it is on disk (not through either window's store). */
const onDisk = (page, rel) => page.evaluate(async (p) => {
  let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('bundle');
  const parts = p.split('/');
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return JSON.parse(await (await (await dir.getFileHandle(parts.at(-1))).getFile()).text());
}, rel);

/** A number that changes when an element's swept geometry changes. */
const meshMeasure = (page, id) => page.evaluate((elementId) => {
  let sum = 0;
  window.__editor.scene().traverse((c) => {
    if (c.userData?.elementId !== elementId || !c.geometry?.attributes?.position) return;
    const a = c.geometry.attributes.position.array;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]);
  });
  return Math.round(sum * 1e4) / 1e4;
}, id);

test('two windows on one bundle: live profile edit, per-window undo, shared save', async ({ page, context }) => {
  test.setTimeout(180_000);
  const answer = await autoAnswerDialogs(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('bundle');
  });
  await page.goto('editor.html');
  await page.waitForFunction(() => window.__editor);
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    try { await root.removeEntry('bundle', { recursive: true }); } catch { /* none yet */ }
    const base = await root.getDirectoryHandle('bundle', { create: true });
    for (const f of files) {
      let dir = base;
      const parts = f.path.split('/');
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable();
      await w.write(f.text);
      await w.close();
    }
  }, listFiles(SOURCE));
  await page.locator('#welcome-overlay').evaluate((el) => el.classList.add('hidden'));
  await page.locator('#open-btn').click();
  await page.getByText('Open .oebf folder (Chrome/Edge)').click();
  await page.waitForFunction(() => window.__editor.session() && !document.getElementById('save-btn').disabled, null, { timeout: 30_000 });

  // a wall and its profile
  const wall = await page.evaluate(() => window.__editor.registry().map(([id]) => id).find((id) => id.startsWith('element-wall')));
  const profileId = await page.evaluate(async (id) => (await window.__editor.adapter().readJson(`elements/${id}.json`)).profile_id, wall);
  const profilePath = `profiles/${profileId}.json`;
  const firstThickness = (await onDisk(page, profilePath)).assembly[0].thickness;
  const before = await meshMeasure(page, wall);

  // window 1 (model editor): add a storey
  await answer({ name: 'Shared floor', z: '6000' });
  await page.locator('#add-storey-btn').click();
  await expect.poll(() => page.evaluate(async () => JSON.stringify(await window.__editor.adapter().readJson('model.json')))).toContain('storey-shared-floor');

  // window 2 (profile editor) joins the bundle on this profile; the passed folder handle works there (FSA over BroadcastChannel)
  const [pe] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate((id) => window.open(window.__editor.session().url('workspace.html', { profile: id })), profileId),
  ]);
  const peErrors = [];
  pe.on('pageerror', (e) => peErrors.push(e.message));
  await expect(pe.locator('#profile-select')).toHaveValue(profileId, { timeout: 30_000 });

  // the storey added in window 1 and not saved is in window 2's copy of the bundle
  expect(JSON.stringify(await pe.evaluate(async () => {
    const { joinSession } = await import('/oebf/src/store/session.js');   // a third, headless reader joins too
    const s = await joinSession(new URLSearchParams(location.search).get('session'));
    const m = await s.adapter.readJson('model.json');
    s.close();
    return m;
  }))).toContain('storey-shared-floor');

  // window 2: make the first layer thicker. The wall redraws in window 1 with no Save.
  const thick = pe.locator('#layer-list .layer-thick').first();
  await thick.fill(String(Math.round(firstThickness * 1000) + 40));
  await thick.dispatchEvent('change');
  await expect.poll(async () => (await page.evaluate(async (p) => (await window.__editor.adapter().readJson(p)).assembly[0].thickness, profilePath)), { timeout: 15_000 })
    .toBeCloseTo(firstThickness + 0.04, 6);
  await expect.poll(() => meshMeasure(page, wall), { timeout: 30_000 }).not.toBe(before);
  expect((await onDisk(page, profilePath)).assembly[0].thickness).toBe(firstThickness);   // nothing written yet
  await expect(page.locator('#save-btn')).toHaveClass(/unsaved/);

  // undo in window 2 undoes only its own edit: the profile goes back, window 1's storey stays
  await pe.locator('#profile-undo-btn').click();
  await expect.poll(async () => (await page.evaluate(async (p) => (await window.__editor.adapter().readJson(p)).assembly[0].thickness, profilePath)), { timeout: 15_000 })
    .toBeCloseTo(firstThickness, 6);
  expect(JSON.stringify(await page.evaluate(() => window.__editor.adapter().readJson('model.json')))).toContain('storey-shared-floor');
  await pe.locator('#profile-redo-btn').click();
  await expect.poll(async () => (await page.evaluate(async (p) => (await window.__editor.adapter().readJson(p)).assembly[0].thickness, profilePath)), { timeout: 15_000 })
    .toBeCloseTo(firstThickness + 0.04, 6);

  // Save in window 2 writes both windows' edits, and both windows are clean after
  await pe.locator('#profile-save-btn').click();
  await expect.poll(async () => (await onDisk(page, profilePath)).assembly[0].thickness, { timeout: 15_000 }).toBeCloseTo(firstThickness + 0.04, 6);
  expect(JSON.stringify(await onDisk(page, 'model.json'))).toContain('storey-shared-floor');
  await expect(page.locator('#save-btn')).not.toHaveClass(/unsaved/);
  expect(await page.evaluate(() => window.__editor.session().store.isDirty())).toBe(false);
  expect(errors).toEqual([]);
  expect(peErrors).toEqual([]);

  // the folder as saved still validates
  test.skip(!hasUv(), 'uv is not installed, so the saved folder was not validated');
  const written = await page.evaluate(async () => {
    const walk = async (dir, prefix = '') => {
      const out = [];
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'directory') out.push(...await walk(handle, `${prefix}${name}/`));
        else out.push({ path: `${prefix}${name}`, text: await (await handle.getFile()).text() });
      }
      return out;
    };
    return walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('bundle'));
  });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-bundle-'));
  for (const f of written) {
    fs.mkdirSync(path.dirname(path.join(out, f.path)), { recursive: true });
    fs.writeFileSync(path.join(out, f.path), f.text);
  }
  let result = '';
  try { result = execFileSync('uv', ['run', '--project', path.join(ROOT, 'ifc-tools'), 'oebf', 'validate', out], { encoding: 'utf8', stdio: 'pipe' }); }
  catch (err) { result = `${err.stdout ?? ''}${err.stderr ?? ''}`; }
  fs.rmSync(out, { recursive: true, force: true });
  expect(result).toMatch(/No problems found/);
});
