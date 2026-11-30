// pages.test.js — The app pages hang together: each is built, each app links home and takes the shared control styles,
// and the launch page offers every app (#157, #164).
import { test, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const APPS = ['viewer.html', 'editor.html', 'workspace.html'];
const REDIRECTS = ['profile-editor.html', 'detail-editor.html', 'detail-axo.html'];   // kept for one release (#227)

test('every page in viewer/ is a Vite input, so none is a 404 once deployed', () => {
  const config = read('vite.config.js');
  const pages = readdirSync(root).filter((f) => f.endsWith('.html'));
  for (const page of pages) expect(config, page).toContain(`'${page}'`);
});

test('each app takes the shared control styles and links back to the applications page', () => {
  for (const app of APPS) {
    const html = read(app);
    expect(html, app).toContain('<link rel="stylesheet" href="/src/ui/ui.css">');
    expect(html, app).toMatch(/<a href="launch.html" class="home-link"[^>]*aria-label="[^"]+"/);
  }
});

test('the workspace (#224) takes the shared control styles, links home, and mounts the detail editor rather than copying it', () => {
  const html = read('workspace.html');
  expect(html).toContain('<link rel="stylesheet" href="/src/ui/ui.css">');
  expect(html).toContain('<link rel="stylesheet" href="/src/detail-editor/detailEditor.css">');
  expect(html).toMatch(/<a href="launch.html" class="home-link"[^>]*aria-label="[^"]+"/);
  expect(read('src/workspace/workspace.js')).toContain("import { startDetailEditor } from '../detail-editor/editor.js';");
  expect(read('src/workspace/reviewPane.js')).toContain("from '../detail-review/reviewInfo.js'");
  expect(read('src/workspace/reviewPane.js')).toContain("from '../detail-review/zoomPane.js'");
});

test('pages link public files without the base, so Vite adds /oebf/ once in dev and build (#175)', () => {
  for (const page of readdirSync(root).filter((f) => f.endsWith('.html'))) {
    expect(read(page), page).not.toMatch(/(href|src)="\/oebf\//);
  }
});

test('the old pages are redirects to the workspace and nothing else (#227)', () => {
  for (const page of REDIRECTS) {
    const html = read(page);
    expect(html, page).toContain(`data-redirect="${page}"`);
    expect(html, page).toContain('/src/workspace/redirectPage.js');
    expect(html, page).not.toContain('detail-editor/editor.js');
  }
});

test('the launch page has a card for the viewer, the model editor and the workspace, and none for the old pages, and a title of its own', () => {
  const launch = read('launch.html');
  expect(launch.match(/<a href="[^"]+" class="card">/g)).toHaveLength(3);
  for (const app of APPS) expect(launch, app).toContain(`<a href="${app}" class="card">`);
  for (const title of ['Viewer', 'Model editor', 'Workspace']) expect(launch, title).toContain(`<span class="card-title">${title}</span>`);
  for (const page of REDIRECTS) expect(launch, page).not.toContain(page);
  const title = (html) => html.match(/<title>([^<]+)<\/title>/)[1];
  expect(title(launch)).not.toBe(title(read('index.html')));
});

test('the Edit profile button has one shared style and one label in both editors (#205)', () => {
  expect(read('src/ui/ui.css')).toMatch(/\.edit-profile-btn\s*\{[^}]*background: #2a4a2a[^}]*color: #8f8/);
  for (const f of ['src/editor/editor.js', 'src/detail-editor/panels.js']) {
    const src = read(f);
    expect(src, f).toContain("edit-profile-btn");
    expect(src, f).toContain("'Edit profile'");
  }
  expect(read('src/editor/editor.js')).not.toMatch(/Edit profile[\s\S]{0,200}background:#2a4a2a/);
  expect(read('src/detail-editor/editor.js')).toContain('editProfile: (id) => openProfileEditor(id)');
});

test('the 3D editor has no dialog of its own for adding a material; it uses the shared one (#203)', () => {
  const html = read('editor.html');
  expect(html).not.toContain('material-dialog');
  expect(html).not.toMatch(/id="material-(name|colour|ok|cancel|form)/);
  const src = read('src/editor/editor.js');
  expect(src).toContain('askNewMaterial(');
  expect(src).not.toContain('_askMaterial');
});
