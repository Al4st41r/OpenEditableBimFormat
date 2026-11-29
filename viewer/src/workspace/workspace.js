/**
 * workspace.js — The workspace page (workspace.html, #224): profiles and details of one bundle in one window.
 *
 *   library     every profile and detail in the bundle, with a filter (library.js); the item picked chooses the
 *               tool set (workspaceState.js): a detail has the detail editor's tools, a profile is described and
 *               opens in the profile editor until #225 brings its tools here (profileView.js)
 *   2D pane     the detail editor (detail-editor/editor.js, mounted with hooks); in review mode the drawing as it
 *               prints instead (reviewPane.js)
 *   3D pane     the detail on its own (buildAxoModel, AxoViewer), rebuilt from the unsaved state a moment after
 *               each edit (liveModel.js)
 *   selection   shared both ways between the panes (sharedSelection.js)
 *
 * The bundle is a session of the shared store (#223), opened here or joined with ?session=<id>; Save writes every
 * window's changes, and undo is the detail editor's own, so it undoes only the edits made in this window.
 */

import { startDetailEditor } from '../detail-editor/editor.js';
import { toJsonText } from '../detail-editor/detailSerializer.js';
import { isDirty } from '../detail-editor/pageState.js';
import { AxoViewer } from '../detail-axo/axoScene.js';
import { AXO_VIEWS } from '../detail-axo/detailAxo.js';
import { buildLibrary } from './library.js';
import { createSharedSelection } from './sharedSelection.js';
import { createLiveModel } from './liveModel.js';
import { createWorkspaceState, selectItem, setMode, togglePane, parseWorkspaceUrl, workspaceSearch } from './workspaceState.js';
import { createReviewPane } from './reviewPane.js';
import { profileViewHtml, detailsUsingProfile } from './profileView.js';
import { esc } from '../detail-review/reviewInfo.js';
import { fitSelectToChoice } from '../ui/selectWidth.js';
import { attachSplit } from '../ui/splitPane.js';
import { isPhone } from '../ui/smallScreen.js';

const $ = (id) => document.getElementById(id);
const BASE = import.meta.env.BASE_URL;
const LIVE_DELAY_MS = 120;

let ws = createWorkspaceState(parseWorkspaceUrl(location.search));
const wanted = { ...ws };          // what the URL asked for, applied once the bundle is open
const shared = createSharedSelection();
const live = createLiveModel();
let editor = null;
let lastBundle = null;
let original = { id: null, doc: null };   // the detail as it is in the bundle's files (compare, Download edit)
let showOriginal = false;
let filter = '';

// ── 3D pane ──────────────────────────────────────────────────────────────────
const viewer = new AxoViewer($('axo-canvas'));
$('view-select').innerHTML = Object.entries(AXO_VIEWS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
$('view-select').value = viewer.view;
$('view-select').addEventListener('change', (e) => viewer.setView(e.target.value));
fitSelectToChoice($('view-select'));
document.fonts?.ready.then(() => fitSelectToChoice($('view-select')));
for (const [btn, key] of [['members-btn', 'members'], ['regions-btn', 'regions'], ['edges-btn', 'edges'], ['guides-btn', 'guides'], ['clip-btn', 'clip']]) {
  $(btn).addEventListener('click', () => {
    const on = !viewer.show[key];
    $(btn).classList.toggle('active', on);
    viewer.setShow({ [key]: on });
  });
}
$('png-btn').addEventListener('click', async () => {
  const blob = await viewer.snapshot();
  if (!blob) { editor.status('Could not save the view.', true); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${editor.state()?.doc.id ?? 'detail'}-${viewer.view}.png`;
  a.click();
  URL.revokeObjectURL(a.href);
});
// a click in 3D selects (in both panes); a drag orbits and does not
let down = null;
$('axo-canvas').addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
$('axo-canvas').addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
  pick(viewer.pick(e.clientX, e.clientY));
});

attachSplit({ divider: $('divider'), container: $('panes'), first: $('canvas-wrap'), second: $('pane-3d'), onResize: () => viewer.resize() });
new ResizeObserver(() => viewer.resize()).observe($('pane-3d'));

// ── review mode ──────────────────────────────────────────────────────────────
const review = createReviewPane({
  $, viewer, baseUrl: BASE,
  onPick: (id) => pick(id),
  onOverlay: () => paint3dSelection(),
  status: (text, error) => editor.status(text, error),
});

// ── shared selection ─────────────────────────────────────────────────────────
/** A solid picked in 3D or in the review drawing (null: nothing): the 2D selects its member or region. */
function pick(id) {
  const model = live.current();
  const r = shared.pick(model, id);
  if (r.changed) {
    editor.select(r.selection);   // refreshes the editor, which calls onRefresh
    shared.fromEditor(model, editor.state()?.selection);   // the editor refuses a hidden or locked layer
  }
  paintSelection();
}

/** The 3D highlight and colours, from the shared selection and the review overlay. */
function paint3dSelection() {
  const overlay = ws.mode === 'review' ? review.overlayColours() : null;
  viewer.setOverlay(overlay, shared.highlighted(live.current()));
}
function paintSelection() {
  paint3dSelection();
  if (ws.mode === 'review') review.redraw({ highlighted: shared.highlighted(live.current()), item: shared.item() });
}

// ── the live model ───────────────────────────────────────────────────────────
let liveTimer = null;
function scheduleLive(now = false) {
  clearTimeout(liveTimer);
  if (now) updateLive(); else liveTimer = setTimeout(updateLive, LIVE_DELAY_MS);
}
/** The detail the panes show: as edited, or as it is in the files while comparing. */
function shownDoc() {
  const doc = editor.state()?.doc ?? null;
  return showOriginal && doc && original.id === doc.id && original.doc ? original.doc : doc;
}
function updateLive() {
  clearTimeout(liveTimer); liveTimer = null;
  if (ws.kind === 'profile') return;   // the panes are hidden; the detail's model is kept for when it comes back
  const b = editor.bundle();
  const doc = ws.kind === 'detail' ? shownDoc() : null;   // no item: nothing to show
  const r = live.update(doc, b?.ctx.profiles ?? {});
  if (r.error) editor.status(`The 3D view could not follow the last edit: ${r.error}`, true);
  if (r.changed) {
    if (r.model) viewer.setModel(r.model, (id) => b.ctx.materials[id]?.colour_hex, r.sameDetail);
    $('empty-3d').hidden = !!r.model?.prisms.length;
    $('empty-3d').textContent = r.model ? 'This detail has no solids to draw in 3D.' : 'The 3D view of the detail you pick appears here.';
    $('caption').hidden = !r.model;
    if (r.model) $('caption').textContent = `${r.model.plane} detail · ${r.model.prisms.length} solids · Z up${showOriginal ? ' · original' : ''}`;
    shared.fromEditor(r.model, editor.state()?.selection);
  }
  paint3dSelection();
  if (ws.mode === 'review' && doc) {
    review.update({
      model: r.model, doc, current: editor.state().doc, ctx: b.ctx, original: editedSinceOriginal() ? original.doc : null,
      showingOriginal: showOriginal, highlighted: shared.highlighted(r.model), item: shared.item(), hairline: editor.isThin(),
    });
  }
}

// ── the original (compare, Download edit) ────────────────────────────────────
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
async function loadOriginal(id) {
  const s = editor.session();
  let doc = null;
  try { doc = s ? await s.store.base.readJson(`details/${id}.json`) : null; } catch { /* a new detail: no original */ }
  if (editor.state()?.doc.id !== id) return;
  original = { id, doc };
  syncReviewButtons();
  scheduleLive(true);
}
const editedSinceOriginal = () => {
  const doc = editor.state()?.doc;
  return !!doc && original.id === doc.id && !!original.doc && stable(original.doc) !== stable(doc);
};
function syncReviewButtons() {
  const edited = editedSinceOriginal();
  if (!edited && showOriginal) showOriginal = false;
  const btn = $('compare-btn');
  btn.hidden = !edited;
  btn.classList.toggle('active', showOriginal);
  btn.querySelector('.lbl').textContent = showOriginal ? 'Showing original' : 'Original';
  btn.setAttribute('aria-label', btn.querySelector('.lbl').textContent);
  $('download-btn').hidden = !edited;
}
$('compare-btn').addEventListener('click', () => { showOriginal = !showOriginal; syncReviewButtons(); scheduleLive(true); });
$('download-btn').addEventListener('click', () => {
  const doc = editor.state()?.doc;
  if (!doc) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toJsonText(doc)], { type: 'application/json' }));
  a.download = `${doc.id}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ── library ──────────────────────────────────────────────────────────────────
function renderLibrary() {
  const b = editor.bundle();
  const list = $('library-list');
  if (!b) { list.innerHTML = '<div class="note">No bundle open.</div>'; return; }
  const st = editor.state();
  const lib = buildLibrary({
    profiles: b.ctx.profiles, profileIds: b.ctx.profileIds, details: b.ctx.details, junctions: b.ctx.junctions,
    open: st ? { id: st.doc.id, plane: st.doc.plane, description: st.doc.description, dirty: isDirty(st) } : null,
    unsavedPaths: editor.session()?.store.dirtyPaths() ?? [],
  }, filter);
  const row = (it) => `<div class="lib-item${ws.kind === it.kind && ws.id === it.id ? ' selected' : ''}" data-kind="${it.kind}" data-id="${esc(it.id)}" title="${esc(it.title)}" role="button" tabindex="0">` +
    `<span class="name">${esc(it.label)}</span>${it.unsaved ? '<span class="unsaved" title="Unsaved changes">●</span>' : ''}<span class="meta">${esc(it.meta)}</span></div>`;
  const section = (title, items, total) => `<h3>${title}<span class="count">${items.length === total ? total : `${items.length} of ${total}`}</span></h3>` +
    (items.length ? items.map(row).join('') : `<div class="note">${total ? 'None match the filter.' : 'None in this bundle.'}</div>`);
  list.innerHTML = section('Details', lib.details, lib.total.details) + section('Profiles', lib.profiles, lib.total.profiles);
}
$('library-filter').addEventListener('input', (e) => { filter = e.target.value; renderLibrary(); });
$('library-list').addEventListener('click', (e) => {
  const item = e.target.closest('.lib-item');
  if (item) openItem(item.dataset.kind, item.dataset.id);
});
$('library-list').addEventListener('keydown', (e) => {
  const item = e.target.closest('.lib-item');
  if (item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openItem(item.dataset.kind, item.dataset.id); }
});

/** Open an item of the library: its tool set follows its kind. */
async function openItem(kind, id) {
  if (kind === 'detail') {
    if (!await editor.openDetail(id)) return;   // kept the detail on screen (unsaved changes)
    ws = selectItem(ws, 'detail', id);
    if (isPhone()) document.body.classList.remove('show-left');
  } else {
    ws = selectItem(ws, 'profile', id);
    renderProfile();
  }
  sync();
}

function renderProfile() {
  const b = editor.bundle();
  if (!b || ws.kind !== 'profile') return;
  $('profile-view').innerHTML = profileViewHtml(ws.id, b.ctx.profiles[ws.id], {
    materials: b.ctx.materials, usedBy: detailsUsingProfile(ws.id, b.ctx.details),
  });
}
$('profile-view').addEventListener('click', (e) => {
  const btn = e.target.closest('#open-profile-editor-btn');
  const s = editor.session();
  if (!btn || !s) return;
  const tab = window.open(`${BASE}${s.url('profile-editor.html', { profile: btn.dataset.profile })}`, '_blank');
  if (!tab) editor.status('The browser blocked the profile editor tab. Allow pop-ups for this site.', true);
});

// ── modes and panes ──────────────────────────────────────────────────────────
function setWorkspaceMode(mode) {
  const before = ws.mode;
  ws = setMode(ws, mode);
  if (ws.mode === before) return;
  if (ws.mode === 'review') { editor.chooseTool('select'); review.resetZoom(); }
  else showOriginal = false;
  sync();
  if (ws.mode === 'review') review.fitControls();
  scheduleLive(true);
}
$('mode-edit-btn').addEventListener('click', () => setWorkspaceMode('edit'));
$('mode-review-btn').addEventListener('click', () => setWorkspaceMode('review'));
/** The panes changed size (a pane or the library opened or closed): fit both drawings to their new room. */
function refitPanes() {
  setTimeout(() => { viewer.resize(); if (editor.state() && ws.kind === 'detail') editor.fit(); review.resetZoom(); }, 60);   // after the layout settles
}
$('pane2d-btn').addEventListener('click', () => { ws = togglePane(ws, '2d'); sync(); refitPanes(); });
$('library-btn').addEventListener('click', () => {
  if (isPhone()) {
    const open = document.body.classList.toggle('show-left');
    document.body.classList.remove('show-right');
    $('library-btn').setAttribute('aria-expanded', String(open));
    return;
  }
  const hidden = document.body.classList.toggle('library-hidden');
  $('library-btn').classList.toggle('active', !hidden);
  $('library-btn').setAttribute('aria-expanded', String(!hidden));
  try { localStorage.setItem('oebf-workspace-library', hidden ? '0' : '1'); } catch { /* optional */ }
  refitPanes();
});
try { if (localStorage.getItem('oebf-workspace-library') === '0' && !isPhone()) $('library-btn').click(); } catch { /* optional */ }
$('right-btn').addEventListener('click', () => {
  const open = document.body.classList.toggle('show-right');
  document.body.classList.remove('show-left');
  $('right-btn').setAttribute('aria-expanded', String(open));
  $('right-btn').classList.toggle('active', open);
});

/** The page as the state says: body classes, toolbar states, the URL. */
function sync() {
  const body = document.body.classList;
  const st = editor?.state();
  body.toggle('kind-profile', ws.kind === 'profile');
  body.toggle('kind-detail', ws.kind === 'detail');
  body.toggle('no-detail', !st && ws.kind !== 'profile');
  body.toggle('mode-review', ws.mode === 'review' && ws.kind === 'detail');
  body.toggle('mode-edit', ws.mode !== 'review');
  body.toggle('no-2d', !ws.panes['2d']);
  body.toggle('no-3d', !ws.panes['3d']);
  for (const [btn, on] of [['mode-edit-btn', ws.mode !== 'review'], ['mode-review-btn', ws.mode === 'review']]) {
    $(btn).classList.toggle('active', on);
    $(btn).setAttribute('aria-pressed', String(on));
  }
  $('mode-review-btn').disabled = !st;
  $('pane2d-btn').classList.toggle('active', ws.panes['2d']);
  $('view3d-btn').classList.toggle('active', ws.panes['3d']);
  $('profile-view').hidden = ws.kind !== 'profile';
  $('review-2d').hidden = !(ws.mode === 'review' && ws.kind === 'detail');
  syncReviewButtons();
  renderLibrary();
  const search = workspaceSearch(location.search, ws);
  if (search !== location.search) history.replaceState(null, '', `${location.pathname}${search}`);
  if (ws.kind === 'profile') document.title = `${ws.id} — OEBF Workspace`;
  viewer.resize();
}

// ── the detail editor, mounted here ──────────────────────────────────────────
// A Save in any window: the files now hold the edits, so the original is the saved detail. The session changes only
// when a bundle is opened, which always refreshes the editor.
let watchedSession = null;
let offSaved = () => {};
function watchSaves(s) {
  offSaved();
  watchedSession = s;
  offSaved = s ? s.store.onChange(({ origin }) => { if (origin === 'saved' && editor.state()) loadOriginal(editor.state().doc.id); }) : () => {};
}

function onRefresh(api) {
  const b = api.bundle();
  const st = api.state();
  if (api.session() !== watchedSession) watchSaves(api.session());
  if (b !== lastBundle) {
    // another bundle: forget what was shown of the last one, and apply what the URL asked for once
    lastBundle = b;
    live.reset();
    original = { id: null, doc: null };
    showOriginal = false;
    if (wanted) {
      if (wanted.kind === 'profile' && b.ctx.profileIds.includes(wanted.id)) ws = selectItem(ws, 'profile', wanted.id);
      if (wanted.mode === 'review') { ws = setMode({ ...ws, kind: 'detail' }, 'review'); requestAnimationFrame(() => review.fitControls()); }
      wanted.kind = null; wanted.mode = 'edit';
    }
  }
  // the detail editor changed detail itself (a new one, the paired view, the URL): the library follows
  if (st && ws.kind !== 'profile' && (ws.kind !== 'detail' || ws.id !== st.doc.id)) ws = { ...selectItem(ws, 'detail', st.doc.id), mode: ws.mode };
  if (!st && ws.kind === 'detail') ws = { ...ws, kind: null, id: null };
  if (st && original.id !== st.doc.id) { original = { id: st.doc.id, doc: null }; showOriginal = false; loadOriginal(st.doc.id); }
  shared.fromEditor(live.current(), st?.selection);
  if (ws.kind === 'profile') renderProfile();
  sync();
  scheduleLive();
}

editor = startDetailEditor({
  title: 'OEBF Workspace',
  onRefresh,
  view3d: () => { ws = togglePane(ws, '3d'); sync(); scheduleLive(true); refitPanes(); },
  onFit: () => { viewer.fit(); review.resetZoom(); },
  onThin: () => scheduleLive(true),
  keysEnabled: () => ws.kind === 'detail' && ws.mode === 'edit',
  smallScreen: { key: 'workspace', text: 'The workspace is made for a larger screen. Here you can open and look at a detail; the buttons at the ends of the toolbar show the library and the properties.' },
});

$('nmb-btn').addEventListener('click', () => editor.openServed('nmb-two-storey.oebf', 'detail-nmb-ew-slab-edge-section'));
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (ws.mode === 'review' && e.key.toLowerCase() === 'f') { viewer.fit(); review.resetZoom(); }
});

sync();

// Read-only hook for headless checks and bug reports (the detail editor's own is window.__detailEditor).
window.__workspace = {
  state: () => ws,
  model: () => live.current(),
  highlighted: () => shared.highlighted(live.current()),
  item: () => shared.item(),
  viewer: () => viewer,
  original: () => original,
};
