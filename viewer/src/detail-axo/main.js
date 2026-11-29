/**
 * main.js — axonometric detail viewer page.
 *
 * Open a bundle (a folder, or the NMB example served with the viewer), pick a detail, and look at it as an
 * axonometric: members swept from their profiles, plus the detail's own regions, extruded. The right panel
 * lists the junctions that use the detail, so a detail can be traced back to where it is drawn in the model.
 *
 *   ?bundle=<name>   bundle folder served next to this page (default nmb-two-storey.oebf)
 *   ?detail=<id>     detail to select on load
 *   ?session=<id>    the bundle another window has open, shared live with it (#223)
 */

import { FsaAdapter } from '../editor/storageAdapter.js';
import { HttpAdapter } from '../detail-editor/httpAdapter.js';
import { hostSession, joinSession, sessionIdFromUrl, onRemoteChange } from '../store/session.js';
import { renderIcons } from '../ui/icons.js';
import { fitSelectToChoice } from '../ui/selectWidth.js';
import { isPhone } from '../ui/smallScreen.js';
import { AxoViewer } from './axoScene.js';
import { buildAxoModel, usagesOf, AXO_VIEWS } from './detailAxo.js';
import { loadDetailData } from './loadDetailData.js';
import { buildDetailSvg } from '../detail-review/detailSvg.js';
import { createSelection } from '../detail-review/selection.js';
import { detailToDxf } from '../detail-editor/dxfExport.js';
import { buildDetailSheet, embeddedFontCss, deliverSheet } from '../detail-review/sheetExport.js';
import { OVERLAYS, applyOverlay } from '../detail-review/overlays.js';
import { esc, changesHtml, infoHtml, selectedHtml, legendHtml, overlayOptionsHtml } from '../detail-review/reviewInfo.js';
import { attachZoomPan } from '../detail-review/zoomPane.js';
import { attachSplit } from '../ui/splitPane.js';

renderIcons();

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DEMO_BUNDLE = params.get('bundle') ?? 'nmb-two-storey.oebf';

const viewer = new AxoViewer($('canvas'));
let data = null;
let selectedId = null;
let model = null;
const selection = createSelection();
const view2d = { on: true, scale: 5, hairline: false, overlay: '', carbonUnit: 'kg' };
let overlayResult = null;
let session = null;   // the bundle, shared live with the other windows on it (#223)
let editorTab = null;
const originals = new Map();  // detail id -> the detail as first loaded, kept once it has been edited
let showOriginal = false;
const edited = new Map();   // detail id -> JSON edited (in any window on the bundle) but not saved

function status(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}

function renderList() {
  const q = $('filter').value.trim().toLowerCase();
  const list = $('list');
  list.innerHTML = '';
  for (const d of data?.details ?? []) {
    if (q && !`${d.id} ${d.description}`.toLowerCase().includes(q)) continue;
    const uses = usagesOf(d.id, data.junctions).length;
    const row = document.createElement('div');
    row.className = 'item' + (d.id === selectedId ? ' selected' : '');
    row.innerHTML = `<span>${esc(d.id.replace(/^detail-nmb-/, '').replace(/^detail-/, ''))}</span>` +
      `<span class="meta">${esc(d.plane ?? 'section')}${uses ? ` · ${uses}` : ''}</span>`;
    row.title = d.description;
    row.addEventListener('click', () => select(d.id));
    list.appendChild(row);
  }
}

function syncCompare() {
  $('compare-btn').hidden = !originals.has(selectedId);
  $('compare-btn').classList.toggle('active', showOriginal);
  $('compare-btn').querySelector('.lbl').textContent = showOriginal ? 'Showing original' : 'Original';
  $('compare-btn').setAttribute('aria-label', $('compare-btn').querySelector('.lbl').textContent);   // the label is hidden below 1600 px
}

function renderInfo(detail, model) {
  $('info').innerHTML = infoHtml(detail, model, {
    materials: data.materials, junctions: data.junctions,
    changes: originals.has(detail.id) ? changesHtml(originals.get(detail.id), data.details.find((d) => d.id === detail.id), showOriginal) : '',
  });
}

function detailById(id) {
  return showOriginal && originals.has(id) ? originals.get(id) : data?.details.find((d) => d.id === id);
}
function currentDetail() { return detailById(selectedId); }

/** Recompute the overlay for the current model and push it to both panes and the legend. */
function applyOverlays() {
  overlayResult = model && view2d.overlay
    ? applyOverlay(view2d.overlay, model, { materials: data.materials, profiles: data.profiles, detail: currentDetail() }, { unit: view2d.carbonUnit })
    : null;
  viewer.setOverlay(overlayResult?.colours ?? null, selection.get());
  draw2d();
  $('legend').innerHTML = legendHtml(overlayResult, view2d.overlay);
}

const EMPTY_2D = $('empty-2d').textContent;
function draw2d() {
  const out = model && view2d.on
    ? buildDetailSvg(model, { materials: data.materials, profiles: data.profiles, scale: view2d.scale, hairline: view2d.hairline, selectedId: selection.get(), fills: overlayResult?.colours })
    : { svg: '' };
  $('drawing').innerHTML = out.svg;
  // the pane says why it is empty rather than showing a blank sheet (#163)
  $('empty-2d').hidden = Boolean(out.svg);
  $('empty-2d').textContent = model ? 'This detail has no solids to draw in 2D.' : EMPTY_2D;
}

function renderSelected() {
  const prism = model?.prisms.find((p) => p.id === selection.get());
  $('selected').innerHTML = selectedHtml(prism, { materials: data?.materials, profiles: data?.profiles, detail: currentDetail() });
}

selection.subscribe((id, source) => {
  if (source !== '3d') viewer.setSelected(id);
  draw2d();
  renderSelected();
});

$('drawing').addEventListener('click', (e) => {
  if (zoom.justPanned()) return;
  const el = e.target.closest?.('[data-item]');
  selection.toggle(el ? el.dataset.item : null, '2d');
});
// A click in 3D selects; a drag (orbit) does not.
let down = null;
$('canvas').addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
$('canvas').addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
  const id = viewer.pick(e.clientX, e.clientY);
  selection.toggle(id, '3d');
});
// ── 2D pane: zoom, pan and the divider ───────────────────────────────────────
const zoom = attachZoomPan($('pane-2d'), $('drawing'));
const resetZoom = () => zoom.reset();

attachSplit({ divider: $('divider'), container: $('panes'), first: $('pane-2d'), second: $('canvas-wrap'), onResize: () => viewer.resize() });

$('pane2d-btn').addEventListener('click', () => {
  view2d.on = !view2d.on;
  $('pane2d-btn').classList.toggle('active', view2d.on);
  $('pane-2d').hidden = !view2d.on;
  $('divider').hidden = !view2d.on;
  viewer.resize();
  draw2d();
});
$('overlay-select').innerHTML = overlayOptionsHtml();
// sized to the chosen overlay, so it is never cut and takes no more room than it needs (#163)
fitSelectToChoice($('overlay-select'));
document.fonts?.ready.then(() => fitSelectToChoice($('overlay-select')));
$('overlay-select').addEventListener('change', (e) => {
  view2d.overlay = e.target.value;
  $('carbon-unit').hidden = view2d.overlay !== 'carbon';
  applyOverlays();
});
$('carbon-unit').addEventListener('change', (e) => { view2d.carbonUnit = e.target.value; applyOverlays(); });
$('scale-select').addEventListener('change', (e) => { view2d.scale = Number(e.target.value); draw2d(); });
$('thin-btn').addEventListener('click', () => {
  view2d.hairline = !view2d.hairline;
  $('thin-btn').classList.toggle('active', view2d.hairline);
  draw2d();
});

function select(id) {
  if (id !== selectedId) { showOriginal = false; resetZoom(); }
  const detail = detailById(id);
  if (!detail) return;
  selectedId = id;
  selection.set(null);
  model = buildAxoModel(detail, { profiles: data.profiles });
  viewer.setModel(model, (mid) => data.materials.get(mid)?.colour_hex);
  $('empty').hidden = true;
  $('caption').hidden = false;
  $('caption').textContent = `${detail.plane ?? 'section'} detail · ${model.prisms.length} solids · Z up`;
  renderInfo(detail, model);
  applyOverlays(); // after renderInfo, which rebuilds the panel that holds the legend
  renderList();
  syncCompare();
  const url = new URL(location.href);
  url.searchParams.set('detail', id);
  history.replaceState(null, '', url);
  status('');
}

/**
 * The details edited since the bundle was opened, in any window on it (#223): each is marked as an edit, Original
 * shows it as it is in the bundle's files, and Download edit keeps it (a served example is never written).
 */
async function markEdits() {
  edited.clear();
  if (!session) return;
  for (const d of data.details) {
    const path = `details/${d.id}.json`;
    if (!session.store.isPathDirty(path)) { originals.delete(d.id); continue; }
    edited.set(d.id, d);
    if (!originals.has(d.id)) {
      try { originals.set(d.id, await session.store.base.readJson(path)); } catch { /* new: no original */ }
    }
  }
  $('download-btn').hidden = edited.size === 0;
}

async function open(readJson, label) {
  try {
    status('Loading…');
    data = await loadDetailData(readJson);
    $('project-name').textContent = data.projectName ?? label;
    if (!data.details?.some((d) => d.id === selectedId)) selectedId = null;
    await markEdits();
    renderList();
    if (!data.details.length) { status('This bundle has no details.', true); return; }
    $('edit-btn').disabled = false;
    const wanted = selectedId ?? params.get('detail');
    select(data.details.some((d) => d.id === wanted) ? wanted : data.details[0].id);
    if (data.warnings.length) status(`${data.warnings.length} file(s) could not be read; see the console.`, true);
    data.warnings.forEach((w) => console.warn('[OEBF]', w));
  } catch (err) {
    console.error(err);
    status(`Could not open ${label}: ${err.message}`, true);
  }
}

// ── the shared bundle (#223) ─────────────────────────────────────────────────
// Whatever this page opens is a session; the detail editor opened from here joins it, and so does this page when
// another window opens it (?session=). Edits from any window on the bundle redraw both panes before Save.
let offRemote = () => {};
async function openSession(s) {
  offRemote();
  session?.close();
  session = s;
  originals.clear();
  offRemote = onRemoteChange(s.store, async (paths) => {
    await open((p) => s.adapter.readJson(p), s.name);
    status(`Changed in another window: ${paths.length} file${paths.length === 1 ? '' : 's'}.`);
  });
  await open((p) => s.adapter.readJson(p), s.name);
}

$('view-select').innerHTML = Object.entries(AXO_VIEWS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
$('view-select').addEventListener('change', (e) => viewer.setView(e.target.value));
fitSelectToChoice($('view-select'));   // as narrow as the chosen view, like the overlay select (#158)
document.fonts?.ready.then(() => fitSelectToChoice($('view-select')));
for (const [btn, key] of [['members-btn', 'members'], ['regions-btn', 'regions'], ['edges-btn', 'edges'], ['guides-btn', 'guides'], ['clip-btn', 'clip']]) {
  $(btn).addEventListener('click', () => {
    const on = !viewer.show[key];
    $(btn).classList.toggle('active', on);
    viewer.setShow({ [key]: on });
  });
}
$('fit-btn').addEventListener('click', () => { viewer.fit(); resetZoom(); });   // both panes (#163)
$('filter').addEventListener('input', renderList);
$('demo-btn').addEventListener('click', async () => {
  try { await openSession(hostSession(await HttpAdapter.open(`${import.meta.env.BASE_URL}${DEMO_BUNDLE}/`, DEMO_BUNDLE.replace(/\.oebf$/, '')))); }
  catch (err) { status(`Could not open ${DEMO_BUNDLE}: ${err.message}`, true); }
});
$('png-btn').addEventListener('click', async () => {
  const blob = await viewer.snapshot();
  if (!blob) { status('Could not save the view.', true); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${selectedId ?? 'detail'}-${viewer.view}.png`;
  a.click();
  URL.revokeObjectURL(a.href);
});
/**
 * The 2D drawing as it stands (without the selection highlight), on a sheet with a title block. With `withAxo` the
 * axonometric is drawn beside it from the 3D view's current direction, cut to the clip region when the view is (#215).
 */
async function currentSheet(withAxo = false) {
  if (!model) throw new Error('Pick a detail first.');
  const legend = overlayResult
    ? { title: OVERLAYS.find((o) => o.id === view2d.overlay).label, rows: overlayResult.legend, noData: overlayResult.noData }
    : null;
  return buildDetailSheet({
    detail: currentDetail(), model, profiles: data.profiles, materials: data.materials, scale: view2d.scale, hairline: view2d.hairline,
    fills: overlayResult?.colours, legend, paper: $('paper-select').value, project: data.projectName ?? '',
    fontCss: await embeddedFontCss(import.meta.env.BASE_URL),
    axo: withAxo ? { direction: viewer.camera.position.clone().sub(viewer.controls.target), clip: viewer.show.clip } : undefined,
  });
}

$('export-select').addEventListener('change', async (e) => {
  const kind = e.target.value;
  e.target.value = '';
  if (!kind) return;
  try {
    if (kind === 'dxf') {
      if (!model) throw new Error('Pick a detail first.');
      const detail = currentDetail();
      const text = detailToDxf(detail, { profiles: Object.fromEntries(data.profiles), materials: Object.fromEntries(data.materials) });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/dxf' }));
      a.download = `${detail.id}.dxf`;
      a.click();
      URL.revokeObjectURL(a.href);
      status('Saved a DXF in millimetres.');
      return;
    }
    const [format, extra] = kind.split('+');
    const built = await currentSheet(extra === 'axo');
    status(deliverSheet(built, format));
  } catch (err) { status(err.message, true); }
});

$('open-btn').addEventListener('click', async () => {
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await openSession(hostSession(new FsaAdapter(handle)));
  } catch (err) {
    if (err.name !== 'AbortError') status(`Could not open the folder: ${err.message}`, true);
  }
});
if (!window.showDirectoryPicker) {
  $('open-btn').disabled = true;
  $('open-btn').title = 'Needs a Chromium-based browser; use the NMB example instead.';
}

// ── panels ───────────────────────────────────────────────────────────────────
// On a phone the panels are drawers over the panes (#160): they start closed, one at a time is open, and opening or
// closing one there is not remembered for a larger screen.
const PANELS = [['left-btn', 'left-panel', 'oebf-axo-left'], ['right-btn', 'right-panel', 'oebf-axo-right']];
const setPanel = (btn, panel, key, on) => {
  $(panel).hidden = !on;
  $(btn).classList.toggle('active', on);
  if (!isPhone()) { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* storage unavailable */ } }
  viewer.resize();
  draw2d();
};
for (const [btn, panel, key] of PANELS) {
  $(btn).addEventListener('click', () => {
    const on = $(panel).hidden;
    if (on && isPhone()) for (const other of PANELS) if (other[0] !== btn && !$(other[1]).hidden) setPanel(...other, false);
    setPanel(btn, panel, key, on);
  });
  let saved = null;
  try { saved = localStorage.getItem(key); } catch { /* storage unavailable */ }
  if (saved === '0' || isPhone()) setPanel(btn, panel, key, false);
}
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '[') $('left-btn').click();
  if (e.key === ']') $('right-btn').click();
});

// ── editing ──────────────────────────────────────────────────────────────────
// The detail editor is its own page, opened on this bundle's session (#223): what it changes is in the shared bundle
// at once and redraws both panes here (openSession).
$('edit-btn').addEventListener('click', () => {
  if (!selectedId || !session) return;
  if (editorTab && !editorTab.closed) { editorTab.focus(); return; }
  editorTab = window.open(`${import.meta.env.BASE_URL}${session.url('detail-editor.html', { detail: selectedId })}`, 'oebf-detail-editor');
  if (!editorTab) status('The browser blocked the editor window. Allow pop-ups for this site.', true);
});

$('compare-btn').addEventListener('click', () => {
  showOriginal = !showOriginal;
  select(selectedId);
});

$('download-btn').addEventListener('click', () => {
  const json = edited.get(selectedId);
  if (!json) { status('This detail has not been edited.', true); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(json, null, 2) + '\n'], { type: 'application/json' }));
  a.download = `${selectedId}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// Opened on another window's bundle (?session=): join it. Otherwise load the example straight away when a detail or
// bundle is named in the URL, so a link opens the picture.
if (sessionIdFromUrl()) {
  status('Joining the bundle open in another window…');
  joinSession(sessionIdFromUrl()).then(openSession, (err) => status(`Could not open the bundle: ${err.message}`, true));
} else if (params.has('detail') || params.has('bundle')) {
  $('demo-btn').click();
}

// Read-only hook for headless checks and bug reports.
window.__axo = { detail: (id) => data?.details.find((d) => d.id === id) ?? null, session: () => session, selected: () => selectedId, status: () => $('status').textContent };
