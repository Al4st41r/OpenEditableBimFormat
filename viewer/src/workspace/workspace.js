/**
 * workspace.js — The workspace page (workspace.html, #224): profiles and details of one bundle in one window.
 *
 *   library     every profile and detail in the bundle, with a filter (library.js); the item picked chooses the
 *               tool set (workspaceState.js): a detail has the detail editor's tools, a profile the profile editor's
 *   2D pane     the detail editor (detail-editor/editor.js, mounted with hooks); in review mode the drawing as it
 *               prints instead (reviewPane.js). For a profile, the profile editor (profile-editor/editor.js, mounted
 *               with hooks, #225), its form in the right-hand panel
 *   3D pane     the detail on its own (buildAxoModel, AxoViewer), or the profile swept along a straight sample
 *               (sampleSweep.js, the model editor's sweep), rebuilt from the unsaved state a moment after each edit
 *               (liveModel.js, createSampleLive)
 *   selection   shared both ways between the panes (sharedSelection.js; a profile's layer by its index)
 *
 * The bundle is a session of the shared store (#223), opened here (by the detail editor) or joined with ?session=<id>,
 * and handed to the profile editor. Save writes every window's changes. Undo is one history for the window (#233,
 * windowHistory.js): each editor keeps its own undo, and the window's history notes which editor and item each step
 * was made in, so Ctrl+Z undoes the last edit made in this window, to a detail or a profile, and shows that item
 * first. Edits made in other windows are never undone here. A profile's edits reach the open details here
 * (editor.reload) and every other window on the bundle (the store) before Save.
 */

import { startDetailEditor } from '../detail-editor/editor.js';
import { startProfileEditor } from '../profile-editor/editor.js';
import { toJsonText } from '../detail-editor/detailSerializer.js';
import { isDirty } from '../detail-editor/pageState.js';
import { titleWithUnsaved, sessionUnsaved } from '../store/unsavedTitle.js';
import { AxoViewer } from '../detail-axo/axoScene.js';
import { AXO_VIEWS } from '../detail-axo/detailAxo.js';
import { buildLibrary } from './library.js';
import { createSharedSelection } from './sharedSelection.js';
import { createLiveModel } from './liveModel.js';
import { junctionForDetail, memberTops } from '../detail/memberTops.js';
import { createWindowHistory } from './windowHistory.js';
import { createWorkspaceState, selectItem, setMode, togglePane, parseWorkspaceUrl, workspaceSearch, recordVisit, backTarget, popHistory, pruneHistory } from './workspaceState.js';
import { MSG, ROLES, ROLE_PAGE, windowName, createPresence, openOrReuse, createUsageStepper } from '../store/windowLinks.js';
import { usagesOf } from '../detail-axo/detailAxo.js';
import { createReviewPane } from './reviewPane.js';
import { createSampleLive, solidIdsOfLayer, layerOfSolid, clampSampleLength, DEFAULT_SAMPLE_LENGTH_M } from './sampleSweep.js';
import { toDisplay, fromDisplay, unitLabel } from '../editor/units.js';
import { esc } from '../detail-review/reviewInfo.js';
import { fitSelectToChoice } from '../ui/selectWidth.js';
import { attachSplit } from '../ui/splitPane.js';
import { isPhone } from '../ui/smallScreen.js';
import { watchToolbarScroll } from '../ui/toolbarScroll.js';

const $ = (id) => document.getElementById(id);
const BASE = import.meta.env.BASE_URL;
const LIVE_DELAY_MS = 120;

let ws = createWorkspaceState(parseWorkspaceUrl(location.search));
const wanted = { ...ws, newDetail: new URLSearchParams(location.search).get('new') === 'detail' };   // what the URL asked for, applied once the bundle is open
const shared = createSharedSelection();
const live = createLiveModel();
const sampleLive = createSampleLive();
let shownKind = null;              // what the 3D pane shows: 'detail' or 'profile'
let editor = null;
let profileEditor = null;
let lastBundle = null;
let original = { id: null, doc: null };   // the detail as it is in the bundle's files (compare, Download edit)
let showOriginal = false;
/** What Show in model is showing: { kind, id, stepper (a detail's junctions), count (a profile's elements), offer }. */
let nav = null;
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
  a.download = `${(ws.kind === 'profile' ? ws.id : editor.state()?.doc.id) ?? 'detail'}-${viewer.view}.png`;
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

// the length of a profile's sample sweep, in the display unit
let sampleLength = DEFAULT_SAMPLE_LENGTH_M;
try { sampleLength = clampSampleLength(localStorage.getItem('oebf-sample-length') ?? DEFAULT_SAMPLE_LENGTH_M); } catch { /* optional */ }
function syncSampleLength() {
  $('sample-length').value = toDisplay(sampleLength);
  $('sample-length').step = unitLabel() === 'mm' ? '100' : '0.1';
  $('sample-length-unit').textContent = unitLabel();
}
$('sample-length').addEventListener('change', () => {
  const v = parseFloat($('sample-length').value);
  sampleLength = clampSampleLength(Number.isFinite(v) ? fromDisplay(v) : DEFAULT_SAMPLE_LENGTH_M);
  try { localStorage.setItem('oebf-sample-length', String(sampleLength)); } catch { /* optional */ }
  syncSampleLength();
  scheduleLive(true);
});
// after the editors' own handlers, which set the unit
$('units-select').addEventListener('change', () => setTimeout(() => { syncSampleLength(); scheduleLive(true); }));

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
  if (ws.kind === 'profile') {
    // a solid of the sample is one layer: clicking the selected one again clears the selection
    const index = layerOfSolid(sampleLive.current(), id);
    profileEditor.select(index === profileEditor.selected() ? null : index);
    paint3dSelection();
    return;
  }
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
  if (ws.kind === 'profile') { viewer.setOverlay(null, solidIdsOfLayer(sampleLive.current(), profileEditor?.selected())); return; }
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
/** What the 3D pane draws of the materials (colour and opacity), so an edit to the library restyles it (#269). */
let shownLook = '';
const lookKey = (mats) => JSON.stringify(Object.values(mats ?? {}).map((m) => [m.id, m.colour_hex, m.opacity]));
/** Restyle the 3D pane in place when the materials' colours or opacities changed but the model did not. */
function restyleIfLookChanged(changed, mats, colourOf) {
  const key = lookKey(mats);
  if (!changed && key !== shownLook && viewer.model) viewer.restyle(mats, colourOf);
  shownLook = key;
}
function updateLive() {
  clearTimeout(liveTimer); liveTimer = null;
  const kind = ws.kind === 'profile' ? 'profile' : 'detail';
  if (kind !== shownKind) { shownKind = kind; live.reset(); sampleLive.reset(); }   // the other kind was on show: build afresh
  if (kind === 'profile') { updateProfileLive(); return; }
  const b = editor.bundle();
  const doc = ws.kind === 'detail' ? shownDoc() : null;   // no item: nothing to show
  // The walls' tops (#222): drawn against the junction Show in model is on, or the only junction that uses the detail
  const chosen = nav?.kind === 'detail' && nav.id === doc?.id ? nav.stepper.current()?.id ?? null : null;
  const junction = doc && b ? junctionForDetail(doc.id, b.ctx.junctions, chosen) : null;
  const atJunction = junction ? memberTops(doc, junction, b.ctx) : null;
  const r = live.update(doc, b?.ctx.profiles ?? {}, atJunction?.tops ?? null, atJunction?.mitres ?? null);
  if (r.error) editor.status(`The 3D view could not follow the last edit: ${r.error}`, true);
  if (r.changed) {
    if (r.model) viewer.setModel(r.model, (id) => b.ctx.materials[id]?.colour_hex, r.sameDetail, b.ctx.materials);
    $('empty-3d').hidden = !!r.model?.prisms.length;
    $('empty-3d').textContent = r.model ? 'This detail has no solids to draw in 3D.' : 'The 3D view of the detail you pick appears here.';
    $('caption').hidden = !r.model;
    if (r.model) $('caption').textContent = `${r.model.plane} detail · ${r.model.prisms.length} solids · Z up${atJunction?.tops.size || atJunction?.mitres ? ` · wall tops at ${atJunction.junctionId}` : ''}${showOriginal ? ' · original' : ''}`;
    for (const w of atJunction?.warnings ?? []) editor.status(w, true);
    shared.fromEditor(r.model, editor.state()?.selection);
  }
  if (b) restyleIfLookChanged(r.changed, b.ctx.materials, (id) => b.ctx.materials[id]?.colour_hex);
  paint3dSelection();
  if (ws.mode === 'review' && doc) {
    review.update({
      model: r.model, doc, current: editor.state().doc, ctx: b.ctx, original: editedSinceOriginal() ? original.doc : null,
      showingOriginal: showOriginal, highlighted: shared.highlighted(r.model), item: shared.item(), hairline: editor.isThin(),
    });
  }
}

/** The profile on screen, as edited, swept along the sample length (#225). */
function updateProfileLive() {
  if (!profileEditor) return;
  const r = sampleLive.update(profileEditor.profileJson(), sampleLength);
  if (r.error) profileEditor.status(`The 3D view could not follow the last edit: ${r.error}`, true);
  if (r.changed) {
    const mats = profileEditor.materials();
    if (r.model) viewer.setModel(r.model, (id) => mats[id]?.colour_hex, r.sameProfile, mats);
    $('empty-3d').hidden = !!r.model?.prisms.length;
    $('empty-3d').textContent = r.model ? 'This profile has no layers to sweep.' : 'The sample sweep of the profile you pick appears here.';
    $('caption').hidden = !r.model;
    if (r.model) {
      const what = r.model.kind === 'wall' ? 'Wall' : r.model.kind === 'slab' ? 'Slab' : 'Slab, laid flat';
      $('caption').textContent = `${what} · ${toDisplay(r.model.length)} ${unitLabel()} sample · ${r.model.prisms.length} solid${r.model.prisms.length === 1 ? '' : 's'} · Z up`;
    }
  }
  const libMats = profileEditor.materials();
  restyleIfLookChanged(r.changed, libMats, (id) => libMats[id]?.colour_hex);
  paint3dSelection();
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
  const section = (title, items, total, extra = '') => `<h3>${title}<span class="count">${items.length === total ? total : `${items.length} of ${total}`}</span>${extra}</h3>` +
    (items.length ? items.map(row).join('') : `<div class="note">${total ? 'None match the filter.' : 'None in this bundle.'}</div>`);
  const newProfile = '<button class="lib-new" data-new="profile" title="New profile" aria-label="New profile">+</button>';
  list.innerHTML = section('Details', lib.details, lib.total.details) + section('Profiles', lib.profiles, lib.total.profiles, newProfile);
}
$('library-filter').addEventListener('input', (e) => { filter = e.target.value; renderLibrary(); });
$('library-list').addEventListener('click', (e) => {
  if (e.target.closest('[data-new="profile"]')) { profileEditor.create(); return; }   // opens here once it has an id
  const item = e.target.closest('.lib-item');
  if (item) openItem(item.dataset.kind, item.dataset.id);
});
$('library-list').addEventListener('keydown', (e) => {
  const item = e.target.closest('.lib-item');
  if (item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openItem(item.dataset.kind, item.dataset.id); }
});

/**
 * Open an item of the library: its tool set follows its kind. The item it replaces goes on the history for Back
 * (#226) unless `record` is false (Back itself). `mode` ('edit' or 'review') sets a detail's mode.
 * @returns {Promise<boolean>} false when the item stays as it was (eg the detail on screen has unsaved changes)
 */
async function openItem(kind, id, { record = true, mode = null } = {}) {
  const prev = ws;
  if (kind === 'detail') {
    if (!await editor.openDetail(id)) return false;   // kept the detail on screen (unsaved changes)
    ws = selectItem(ws, 'detail', id);
  } else {
    if (!profileEditor || !await profileEditor.open(id)) return false;
    ws = selectItem(ws, 'profile', id);
  }
  if (isPhone()) document.body.classList.remove('show-left');
  ws = record ? recordVisit(prev, ws) : { ...ws, history: prev.history ?? [] };
  sync();
  if (kind === 'detail' && mode) setWorkspaceMode(mode);
  if (kind === 'profile') afterProfileShown();
  scheduleLive(true);
  return true;
}

/** Back: the item opened before this one, in the mode it was in. */
async function goBack() {
  const target = backTarget(ws);
  if (!target) return;
  if (!await openItem(target.kind, target.id, { record: false, mode: target.kind === 'detail' ? target.mode : null })) return;
  ws = popHistory(ws);
  sync();
}
$('back-btn').addEventListener('click', () => goBack());

/** The profile's drawing has just been shown: draw it for the room its pane has (all of it, as the page opens one). */
function afterProfileShown() {
  requestAnimationFrame(() => { profileEditor.redraw(); viewer.resize(); });
}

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
  setTimeout(() => {   // after the layout settles
    viewer.resize();
    if (editor.state() && ws.kind === 'detail') editor.fit();
    if (ws.kind === 'profile') profileEditor?.redraw();
    review.resetZoom();
  }, 60);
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
watchToolbarScroll($('header'));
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
  $('review-2d').hidden = !(ws.mode === 'review' && ws.kind === 'detail');
  syncBack();
  $('show-model-btn').disabled = !links || !ws.kind || !ws.id;
  if (nav && (nav.kind !== ws.kind || nav.id !== ws.id)) { nav = null; renderNav(); }
  syncReviewButtons();
  renderLibrary();
  const search = workspaceSearch(location.search, ws);
  if (search !== location.search) history.replaceState(null, '', `${location.pathname}${search}`);
  if (ws.kind === 'profile') document.title = `${ws.id} — OEBF Workspace`;
  syncTitle();
  viewer.resize();
}

// ── Back (#226) ──────────────────────────────────────────────────────────────
function itemExists(kind, id) {
  const b = editor?.bundle();
  if (!b) return true;
  return kind === 'profile' ? b.ctx.profileIds.includes(id) : (b.ctx.details ?? []).some((d) => d.id === id);
}
function syncBack() {
  ws = pruneHistory(ws, itemExists);
  const target = backTarget(ws);
  const btn = $('back-btn');
  btn.hidden = !target;
  if (target) {
    btn.title = `Back to the ${target.kind} ${target.id}`;
    btn.setAttribute('aria-label', btn.title);
  }
}

// ── the model editor on this bundle (#226) ───────────────────────────────────
// The workspace names its window after the session, so the model editor's Edit profile and Edit detail find it and
// switch it to the item (a 'workspace-open' message) instead of opening a second one. Show in model tells the model
// editor what to show ('model-show' for a profile, 'focus-junction' for each junction of a detail).
let links = null;   // { session, presence, close }
function linkSession(s) {
  links?.close();
  links = null;
  if (!s) return;
  try { window.name = windowName(ROLES.WORKSPACE, s.id); } catch { /* optional */ }
  const presence = createPresence(s.sync, ROLES.WORKSPACE);
  const offs = [
    s.sync.on(MSG.WORKSPACE_OPEN, async ({ kind, id, mode, action } = {}) => {
      try { window.focus(); } catch { /* the browser may not allow it */ }
      if (action === 'new' && kind === 'detail') { if (!$('new-btn').disabled) $('new-btn').click(); return; }
      if ((kind === 'detail' || kind === 'profile') && id) {
        if (ws.kind === kind && ws.id === id) { if (kind === 'detail' && mode) setWorkspaceMode(mode); return; }
        await openItem(kind, id, { mode });
      }
    }),
    s.sync.on(MSG.MODEL_SHOWN, ({ kind, id, count } = {}) => {
      if (nav?.kind !== kind || nav.id !== id) return;
      nav.count = count;
      nav.offer = false;
      renderNav();
    }),
  ];
  links = { session: s, presence, close() { for (const off of offs) off(); presence.close(); } };
}
window.addEventListener('pagehide', () => links?.close());

function showInModel() {
  if (!links || !ws.kind || !ws.id) return;
  nav = ws.kind === 'profile'
    ? { kind: 'profile', id: ws.id, count: null }
    : { kind: 'detail', id: ws.id, stepper: createUsageStepper(usagesOf(ws.id, editor.bundle()?.ctx.junctions ?? [])) };
  nav.offer = !links.presence.has(ROLES.MODEL);
  if (!nav.offer) sendToModel();
  renderNav();
  scheduleLive(true);
}
$('show-model-btn').addEventListener('click', () => showInModel());

/** Tell the model editor what to show and bring it forward; with `open`, open one on this session if there is none. */
function sendToModel({ open = false } = {}) {
  if (!nav || !links) return;
  const s = links.session;
  const junction = nav.kind === 'detail' ? nav.stepper.current() : null;
  if (nav.kind === 'detail' && !junction) return;
  const message = nav.kind === 'profile'
    ? () => s.sync.send(MSG.MODEL_SHOW, { kind: 'profile', id: nav.id })
    : () => s.sync.send(MSG.FOCUS_JUNCTION, { junctionId: junction.id });
  const params = nav.kind === 'profile' ? { profile: nav.id } : { junction: junction.id };
  const r = openOrReuse({
    windowRef: window, name: windowName(ROLES.MODEL, s.id), url: `${BASE}${s.url(ROLE_PAGE.model, params)}`, page: ROLE_PAGE.model,
    known: !open && links.presence.has(ROLES.MODEL), message,
  });
  if (r === 'blocked') { editor.status('The browser blocked the model editor window. Allow pop-ups for this site.', true); return; }
  if (r === 'opened' || r === 'reused') nav.offer = false;
}

function renderNav() {
  const el = $('model-nav');
  if (!nav) { el.hidden = true; el.innerHTML = ''; return; }
  const id = `<code>${esc(nav.id)}</code>`;
  let html;
  if (nav.offer) {
    html = '<span class="what">No model editor is open on this bundle.</span><button data-nav="open">Open the model editor</button>';
  } else if (nav.kind === 'profile') {
    html = `<span class="what">${nav.count == null ? `Showing the elements that use ${id} in the model editor.`
      : nav.count ? `${nav.count} element${nav.count === 1 ? ' uses' : 's use'} ${id}: highlighted in the model editor.`
        : `No element in the model uses ${id}.`}</span>`;
  } else if (!nav.stepper.list.length) {
    html = `<span class="what">No junction uses ${id}.</span>`;
  } else {
    const st = nav.stepper;
    const where = (u) => [u.axes?.length ? `grid ${u.axes.join('/')}` : '', u.level ?? ''].filter(Boolean).join(', ');
    const options = st.list.map((u, i) => `<option value="${i}"${i === st.index ? ' selected' : ''}>${esc(u.id)}${where(u) ? ` (${esc(where(u))})` : ''}</option>`).join('');
    html = `<button data-nav="prev" title="The previous junction that uses this detail">‹ Previous</button>` +
      `<span class="what">Junction ${st.index + 1} of ${st.list.length}</span>` +
      `<select data-nav="pick" aria-label="Junctions that use this detail">${options}</select>` +
      `<button data-nav="next" title="The next junction that uses this detail">Next ›</button>`;
  }
  el.innerHTML = `${html}<button data-nav="close" title="Close" aria-label="Close">×</button>`;
  el.hidden = false;
}
$('model-nav').addEventListener('click', (e) => {
  const what = e.target.closest('button[data-nav]')?.dataset.nav;
  if (!what || !nav) return;
  if (what === 'close') { nav = null; renderNav(); scheduleLive(true); return; }
  if (what === 'open') { sendToModel({ open: true }); renderNav(); return; }
  if (what === 'prev') nav.stepper.previous();
  if (what === 'next') nav.stepper.next();
  sendToModel();
  renderNav();
  scheduleLive(true);   // the walls' tops follow the junction on show (#222)
  editor.refresh();     // and so does the 2D canvas (#253)
});
$('model-nav').addEventListener('change', (e) => {
  if (e.target.dataset.nav !== 'pick' || !nav?.stepper) return;
  nav.stepper.go(Number(e.target.value));
  sendToModel();
  renderNav();
  scheduleLive(true);
  editor.refresh();
});

// ── one undo history for the window, and one Save (#233) ─────────────────────
const windowHistory = createWindowHistory({
  editors: {
    detail: {
      current: () => editor.state()?.doc.id ?? null,
      canUndo: () => editor.canUndo(), canRedo: () => editor.canRedo(),
      undo: () => editor.undo(), redo: () => editor.redo(),
    },
    profile: {
      current: () => profileEditor?.current() ?? null,
      canUndo: () => profileEditor.canUndo(), canRedo: () => profileEditor.canRedo(),
      undo: () => profileEditor.undo(), redo: () => profileEditor.redo(),
      flush: () => profileEditor?.flush(),
    },
  },
  // the step's item on show, so the undone edit is seen where it was made
  show: async (kind, id) => {
    if (ws.kind === kind && ws.id === id) return true;
    return openItem(kind, id);
  },
  onChange: () => syncHistoryUi(),
});

/** The toolbar's Save, Undo, Redo and unsaved marker, for both editors. */
function syncHistoryUi() {
  if (!editor || !profileEditor) return;
  const profileUnsaved = profileEditor.dirty() || profileEditor.pending();
  $('undo-btn').disabled = !(windowHistory.canUndo || profileEditor.pending());
  $('redo-btn').disabled = !windowHistory.canRedo;
  // Save writes the detail when it is valid; a profile on show can always be saved (as the profile editor's Save was)
  $('save-btn').disabled = !(editor.saveEnabled() || profileUnsaved || (ws.kind === 'profile' && !!profileEditor.current()));
  // this window's unsaved edits (the library marks every unsaved item, from any window)
  $('dirty').hidden = !(editor.isDirty() || profileUnsaved);
  syncTitle();
}

/** ● in the window title while the bundle's shared unsaved state (#223) has changes, from any window (#242). */
function syncTitle() {
  const unsaved = sessionUnsaved(editor?.session()) || !!editor?.isDirty() || !!profileEditor?.dirty() || !!profileEditor?.pending();
  document.title = titleWithUnsaved(document.title, unsaved);
}

/**
 * Save: the detail when it has unsaved changes (it is checked first, and a detail with problems stops the Save), then
 * the profile. Each writes every window's changes to the bundle (the shared Save, #223).
 */
async function saveWindow() {
  profileEditor.flush();
  if (editor.state() && (editor.isDirty() || (ws.kind !== 'profile' && !profileEditor.current()))) {
    if (!await editor.save()) return;
  }
  const s = editor.session();
  if (profileEditor.current() && (profileEditor.dirty() || ws.kind === 'profile' || s?.store.isDirty())) await profileEditor.save();
  syncHistoryUi();
}
$('save-btn').addEventListener('click', () => { if (!$('save-btn').disabled) saveWindow(); });
$('undo-btn').addEventListener('click', () => windowHistory.undo());
$('redo-btn').addEventListener('click', () => windowHistory.redo());
// on window, as the detail editor's keys are; Ctrl+Z in a field undoes the typing, as everywhere
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  const key = e.key.toLowerCase();
  if (key === 's') { e.preventDefault(); saveWindow(); return; }
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName) || e.target?.isContentEditable;
  if (typing) return;
  if (key === 'z') { e.preventDefault(); if (e.shiftKey) windowHistory.redo(); else windowHistory.undo(); }
  else if (key === 'y') { e.preventDefault(); windowHistory.redo(); }
});

// ── the detail editor, mounted here ──────────────────────────────────────────
// A Save in any window: the files now hold the edits, so the original is the saved detail. The session changes only
// when a bundle is opened, which always refreshes the editor.
let watchedSession = null;
let offSaved = () => {};
function watchSaves(s) {
  offSaved();
  watchedSession = s;
  linkSession(s);
  offSaved = s ? s.store.onChange(({ origin }) => { syncTitle(); if (origin === 'saved' && editor.state()) loadOriginal(editor.state().doc.id); }) : () => {};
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
      if (wanted.newDetail) setTimeout(() => $('new-btn').click(), 0);   // ?new=detail: the New detail dialog (#227)
      wanted.kind = null; wanted.mode = 'edit'; wanted.newDetail = false;
    }
  }
  // the detail editor changed detail itself (a new one, the paired view, the URL): the library follows
  if (st && ws.kind !== 'profile' && (ws.kind !== 'detail' || ws.id !== st.doc.id)) ws = { ...selectItem(ws, 'detail', st.doc.id), mode: ws.mode };
  if (!st && ws.kind === 'detail') ws = { ...ws, kind: null, id: null };
  if (st && original.id !== st.doc.id) { original = { id: st.doc.id, doc: null }; showOriginal = false; loadOriginal(st.doc.id); }
  shared.fromEditor(live.current(), st?.selection);
  sync();
  scheduleLive();
  if (api.session() !== profileSession) adoptSession(api.session());
  syncHistoryUi();
}

// ── the profile editor, mounted here (#225) ──────────────────────────────────
// It works on the detail editor's session: handed over whenever a bundle is opened, then the profile the workspace
// shows is opened in it.
let profileSession = null;
async function adoptSession(s) {
  if (!profileEditor || s === profileSession) return;
  profileSession = s;
  if (!s) return;
  try {
    await profileEditor.useSession(s);
    if (s !== profileSession) return;   // another bundle was opened meanwhile
    if (ws.kind === 'profile') {
      if (await profileEditor.open(ws.id)) afterProfileShown();
      else ws = { ...ws, kind: null, id: null };
    }
    sync();
    scheduleLive(true);
  } catch (err) { editor.status(`The profile tools could not open the bundle: ${err.message}`, true); }
}

editor = startDetailEditor({
  title: 'OEBF Workspace',
  onRefresh,
  view3d: () => { ws = togglePane(ws, '3d'); sync(); scheduleLive(true); refitPanes(); },
  onFit: () => { viewer.fit(); review.resetZoom(); },
  onThin: () => scheduleLive(true),
  // the 2D canvas draws the walls' tops at the junction Show in model is on, as the 3D view does (#253)
  junctionId: () => (nav?.kind === 'detail' && nav.id === editor?.state()?.doc?.id ? nav.stepper.current()?.id ?? null : null),
  keysEnabled: () => ws.kind === 'detail' && ws.mode === 'edit',
  active: () => ws.kind !== 'profile',
  editProfile: (id) => openItem('profile', id),   // a member's profile opens here; Back returns to the detail (#226)
  hostHistory: true,   // Save, Undo and Redo are the window's (#233)
  onStep: (id) => windowHistory.record('detail', id),
  onHistoryReset: () => windowHistory.forget('detail'),
  smallScreen: { key: 'workspace', text: 'The workspace is made for a larger screen. Here you can open and look at a detail; the two panel buttons at the left of the toolbar show the library and the properties, and the toolbar scrolls sideways for the rest.' },
});

profileEditor = startProfileEditor({
  // the workspace's toolbar has its own Fit and status for a detail, and the profile's are beside them; Save, Undo and
  // Redo are the window's (#233)
  ids: {
    'save-btn': null, 'undo-btn': null, 'redo-btn': null, dirty: null,
    status: 'profile-status', 'fit-btn': 'profile-fit-btn', 'new-btn': 'profile-new-btn',
    'open-btn': null, 'project-name': null, 'profile-search': null,
  },
  hooks: {
    onChange: () => { if (ws.kind === 'profile') scheduleLive(); },
    onSelect: () => paint3dSelection(),
    onOpen: (id) => {
      ws = id ? recordVisit(ws, selectItem(ws, 'profile', id)) : { ...ws, kind: null, id: null };
      sync();
      scheduleLive(true);
    },
    onWrite: (paths) => editor.reload(paths),   // the details here follow the profile; the library shows it unsaved
    keysEnabled: () => ws.kind === 'profile',
    hostHistory: true,
    onStep: (id) => windowHistory.record('profile', id),
    onHistoryReset: () => windowHistory.forget('profile'),
    onHistory: () => syncHistoryUi(),
  },
});
$('profile-fit-btn').addEventListener('click', () => viewer.fit());
syncSampleLength();
if (editor.session()) adoptSession(editor.session());

$('nmb-btn').addEventListener('click', () => editor.openServed('nmb-two-storey.oebf', 'detail-nmb-ew-slab-edge-section'));
$('membrane-btn').addEventListener('click', () => editor.openServed('membrane-trial.oebf', 'detail-timber-frame-corner'));
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (ws.mode === 'review' && e.key.toLowerCase() === 'f') { viewer.fit(); review.resetZoom(); }
});

sync();

// Read-only hook for headless checks and bug reports (the detail editor's own is window.__detailEditor).
window.__workspace = {
  state: () => ws,
  model: () => (ws.kind === 'profile' ? sampleLive.current() : live.current()),
  profileEditor: () => profileEditor,
  bundle: () => editor.bundle(),
  highlighted: () => shared.highlighted(live.current()),
  item: () => shared.item(),
  viewer: () => viewer,
  original: () => original,
  history: () => ws.history ?? [],
  /** The window's undo steps (#233): { past, future }, each { kind, id }. */
  undoSteps: () => windowHistory.steps(),
  nav: () => (nav ? { kind: nav.kind, id: nav.id, offer: !!nav.offer, count: nav.count ?? null, index: nav.stepper?.index ?? null, junctions: nav.stepper?.list.map((u) => u.id) ?? null } : null),
  hasModel: () => !!links?.presence.has(ROLES.MODEL),
};
