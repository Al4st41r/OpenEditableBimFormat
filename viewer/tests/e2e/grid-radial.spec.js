/**
 * Radial and arc grid axes in the model editor (#389): listed, drawn, edited and placeable in the junction dialog.
 * The bundle is the terraced house with a fan added to its grid, packed with tools/pack_oebfz.py
 * (needs uv and the zstandard package; the test skips when packing fails).
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutPickers } from './savedArchive.js';
import { autoAnswerDialogs } from './dialogAnswers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const GRID = 'grids/grid-structural.json';
const CURVED = [
  { id: 'R1', direction: 'radial', angle_deg: 30 },
  { id: 'R2', direction: 'radial', angle_deg: 60 },
  { id: 'C1', direction: 'arc', radius_m: 7 },
];

test.describe.configure({ timeout: 120_000 });

let archive = null;
test.beforeAll(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grid-radial-'));
  const bundle = path.join(dir, 'terraced-house.oebf');
  fs.cpSync(path.join(ROOT, 'example/terraced-house.oebf'), bundle, { recursive: true });
  const grid = JSON.parse(fs.readFileSync(path.join(bundle, GRID), 'utf8'));
  grid.axes.push(...CURVED);
  fs.writeFileSync(path.join(bundle, GRID), JSON.stringify(grid));
  const out = path.join(dir, 'fan.oebfz');
  try {
    execFileSync('uv', ['run', '--project', path.join(ROOT, 'ifc-tools'), '--with', 'zstandard', 'python',
      path.join(ROOT, 'tools/pack_oebfz.py'), bundle, out], { stdio: 'pipe' });
    archive = out;
  } catch { archive = null; }
});

test('radial and arc axes are listed, edited and written, and meet in the junction dialog', async ({ page }) => {
  test.skip(!archive, 'could not pack the bundle (needs uv and zstandard)');
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const answer = await autoAnswerDialogs(page);
  await withoutPickers(page);
  await page.goto('editor.html');
  await page.waitForFunction(() => window.__editor);
  await page.locator('#welcome-overlay').evaluate((el) => el.classList.add('hidden'));
  await page.locator('input[type=file][accept*=".oebfz"]').setInputFiles(archive);
  await page.waitForFunction(() => window.__editor.adapter() && !document.getElementById('save-btn').disabled, null, { timeout: 60_000 });

  const list = page.locator('#grids-list');
  await expect(list).toContainText('R1 (30°)');
  await expect(list).toContainText('C1 (r = 7000 mm)');
  await expect(list).toContainText('(X=5400 mm)');

  await page.locator('#view-plan').click();
  await page.screenshot({ path: test.info().outputPath('plan.png') });

  await answer({ angle: '45' });
  await list.locator('.tree-item', { hasText: 'R1' }).dispatchEvent('dblclick');
  await expect(list).toContainText('R1 (45°)');
  const read = () => page.evaluate((p) => window.__editor.adapter().readJson(p), GRID);
  await expect.poll(async () => (await read()).axes.find((a) => a.id === 'R1').angle_deg).toBe(45);
  const { axes } = await read();
  expect(axes.slice(4)).toEqual([{ ...CURVED[0], angle_deg: 45 }, CURVED[1], CURVED[2]]);

  await page.evaluate(() => window.__editor.openJunctionDialog());
  await expect(page.locator('#junction-dialog')).toContainText('First axis');
  await page.locator('#jd-axis-ns').selectOption('R1');
  await page.locator('#jd-axis-ew').selectOption('C1');
  await expect(page.locator('#jd-where')).toContainText('At x 4949.7');
  await page.locator('#jd-axis-ns').selectOption('1');   // x = 0 crosses the arc twice, so the second axis moves on
  await expect(page.locator('#jd-axis-ew')).toHaveValue('A');
  await page.locator('#jd-axis-ew').selectOption('C1');
  await expect(page.locator('#jd-where')).toContainText('two points');
  await page.locator('#jd-cancel').dispatchEvent('click');

  expect(errors.filter((e) => !/favicon|fonts\.g/.test(e))).toEqual([]);
});
