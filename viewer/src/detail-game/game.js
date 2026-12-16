/**
 * game.js: the detail game page (#131). Reads a served bundle, turns a detail's cut solids into parts
 * (detailGame.js), and lets the player rebuild the detail from a shuffled tray. Scoring is in detailGame.js.
 *
 * Detail space is metres, y up. The board is an SVG whose viewBox is in metres with y negated; a part moved by
 * (dx, dy) is drawn with transform translate(dx, -dy).
 */

import { httpReader, loadDetailData } from '../detail-axo/loadDetailData.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { buildParts, chooseAnchor, shuffle, scoreGame, BARRIERS } from './detailGame.js';
import { renderIcons } from '../ui/icons.js';
import { readArchiveFiles } from '../loader/loadBundleZstd.js';
import { HANDOFF_KEY } from './handoff.js';

const BASE = import.meta.env.BASE_URL;
const NS = 'http://www.w3.org/2000/svg';
const SNAP_PX = 8;
const DRAG_PX = 5;
const BARRIER_COLOUR = { water: '#1f77b4', air: '#2ca02c', vapour: '#9467bd', fire: '#ff7f0e' };
const BARRIER_NAME = { water: 'Water barrier', air: 'Air barrier', vapour: 'Vapour barrier', fire: 'Fire (cavity barrier) continuity' };

const $ = (id) => document.getElementById(id);
const board = $('board');
const trayEl = $('tray');

const state = {
  data: null,           // loadDetailData result
  bundle: null,
  detailId: null,
  parts: [],
  partById: new Map(),
  bounds: null,
  anchorId: null,
  seed: 1,
  trayOrder: [],        // shuffled ids, anchor excluded
  placements: {},       // id -> { dx, dy, order }
  nextOrder: 1,
  selected: null,       // a placed part id
  trayPick: null,       // a tray tile id, waiting for a click on the board
  result: null,         // scoreGame result after Check
  revealed: false,
  view: null,           // { minX, minY, w, h } of the board viewBox (y negated)
  drag: null,
  snap: null,
  decoys: [],           // parts of other details, in the tray to mislead; placing one costs points
  hideLabels: false,
  timer: { on: false, start: null, elapsed: null, handle: null },
  source: null,         // { kind: 'served'|'local', label }
};

const el = (name, attrs = {}, parent) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pointsAttr = (poly, flipY = true) => poly.map((p) => `${p.x},${flipY ? -p.y : p.y}`).join(' ');
const labelOf = (id) => state.partById.get(id)?.label ?? id;
const shownLabel = (p) => (state.hideLabels ? 'Part' : p.label);
const setStatus = (msg, warn = false) => { const s = $('status'); s.textContent = msg; s.classList.toggle('warn', warn); };

// ---------- Loading ----------

function normaliseBundle(name) {
  if (!name) return 'terraced-house.oebf';
  return name.endsWith('.oebf') ? name : `${name}.oebf`;
}

async function loadBundle(bundle, wantedDetail) {
  setStatus('Loading…');
  state.bundle = bundle;
  state.source = { kind: 'served', label: bundle };
  state.data = await loadDetailData(httpReader(`${BASE}${bundle}/`));
  openData(wantedDetail);
}

/** Use the data in state.data: fill the detail list and start the wanted (or first) detail. */
function openData(wantedDetail) {
  const sel = $('detail-select');
  sel.innerHTML = '';
  for (const d of state.data.details) {
    const o = document.createElement('option');
    o.value = d.id; o.textContent = d.name ? `${d.name} (${d.id})` : d.id;
    sel.appendChild(o);
  }
  const id = state.data.details.some((d) => d.id === wantedDetail) ? wantedDetail : state.data.details[0]?.id;
  if (!id) { setStatus('This bundle has no details.', true); startDetail(null); return; }
  sel.value = id;
  startDetail(id);
}

/** A local bundle (folder or archive): list it in the bundle menu and play it. Not reachable by URL. */
async function loadLocal(label, readJson) {
  setStatus('Loading…');
  state.bundle = null;
  state.source = { kind: 'local', label };
  state.data = await loadDetailData(readJson);
  const sel = $('bundle-select');
  const o = document.createElement('option');
  o.value = `local:${label}`; o.textContent = `${label} (local)`;
  sel.appendChild(o); sel.value = o.value;
  openData();
}

function folderReader(root) {
  return async (path) => {
    let dir = root;
    const names = path.split('/');
    const file = names.pop();
    for (const n of names) dir = await dir.getDirectoryHandle(n);
    return JSON.parse(await (await (await dir.getFileHandle(file)).getFile()).text());
  };
}

function archiveReader(bytes) {
  const files = readArchiveFiles(bytes);
  return async (path) => {
    const text = files.get(path);
    if (text === undefined) throw new Error(`Missing file in archive: ${path}`);
    return JSON.parse(text);
  };
}

/** A detail sent from the workspace review mode ("Play this detail"), read once. */
function loadHandoff() {
  let h = null;
  try { h = JSON.parse(localStorage.getItem(HANDOFF_KEY) ?? 'null'); localStorage.removeItem(HANDOFF_KEY); } catch { h = null; }
  if (!h?.detail) return false;
  state.bundle = null;
  state.source = { kind: 'local', label: h.name ?? 'Workspace' };
  state.data = {
    projectName: h.name ?? 'Workspace', details: [h.detail], junctions: [],
    profiles: new Map(h.profiles ?? []), materials: new Map(h.materials ?? []), warnings: [],
  };
  const sel = $('bundle-select');
  const o = document.createElement('option');
  o.value = 'local:workspace'; o.textContent = `${state.source.label} (from the workspace)`;
  sel.appendChild(o); sel.value = o.value;
  openData(h.detail.id);
  return true;
}

function startDetail(detailId, seed) {
  state.detailId = detailId;
  state.parts = []; state.partById = new Map(); state.anchorId = null; state.bounds = null;
  const detail = state.data?.details.find((d) => d.id === detailId);
  let warnings = [];
  if (detail) {
    const model = buildAxoModel(detail, { profiles: state.data.profiles });
    const built = buildParts(model, { materials: state.data.materials, profiles: state.data.profiles, detail });
    state.parts = built.parts; state.bounds = built.bounds;
    warnings = [...(model.warnings ?? []), ...(built.warnings ?? [])];
    state.partById = new Map(state.parts.map((p) => [p.id, p]));
    state.anchorId = state.parts.length ? chooseAnchor(state.parts) : null;
  }
  state.seed = seed ?? Math.floor(Math.random() * 1e9);
  state.decoys = [];
  resetBoard();
  syncUrl();
  if (!state.parts.length) setStatus('This detail has no cut parts to play with.', true);
  else if (state.parts.length < 2) setStatus('This detail has only one part.', true);
  else setStatus(warnings.length ? `${state.parts.length} parts. ${warnings[0]}` : `${state.parts.length} parts. Drag the parts onto the board.`, warnings.length > 0);
}

/** Up to three parts from other details of the bundle, with ids that cannot clash with the real parts. */
function buildDecoys() {
  const out = [];
  const others = (state.data?.details ?? []).filter((d) => d.id !== state.detailId);
  for (const d of shuffle(others.map((x) => x.id), state.seed)) {
    const detail = others.find((x) => x.id === d);
    try {
      const model = buildAxoModel(detail, { profiles: state.data.profiles });
      const built = buildParts(model, { materials: state.data.materials, profiles: state.data.profiles, detail });
      const mine = new Set(state.parts.map((p) => p.label));
      const pick = shuffle(built.parts.map((p) => p.id), state.seed).map((id) => built.parts.find((p) => p.id === id)).find((p) => !mine.has(p.label));
      if (pick) out.push({ ...pick, id: `decoy:${d}:${pick.id}`, barriers: [], decoy: true });
    } catch { /* a detail that does not build gives no decoy */ }
    if (out.length >= 3) break;
  }
  return out;
}

function syncDecoys() {
  state.partById = new Map(state.parts.map((p) => [p.id, p]));
  state.decoys = $('decoys-on').checked && state.parts.length > 1 ? buildDecoys() : [];
  for (const p of state.decoys) state.partById.set(p.id, p);
}

function resetBoard() {
  syncDecoys();
  stopTimer(true);
  const ids = [...state.parts.map((p) => p.id).filter((id) => id !== state.anchorId), ...state.decoys.map((p) => p.id)];
  state.trayOrder = shuffle(ids, state.seed);
  state.placements = {};
  if (state.anchorId) state.placements[state.anchorId] = { dx: 0, dy: 0, order: 0 };
  state.nextOrder = 1;
  state.selected = null; state.trayPick = null; state.result = null; state.revealed = false;
  computeView();
  render();
}

function syncUrl() {
  if (!state.bundle) return;
  const q = new URLSearchParams({ bundle: state.bundle, detail: state.detailId ?? '', seed: String(state.seed) });
  history.replaceState(null, '', `?${q}`);
}

// ---------- State changes ----------

function invalidate() { state.result = null; state.snap = null; }

function place(id, dx, dy) {
  const p = state.partById.get(id);
  if (!p || id === state.anchorId) return false;
  const existing = state.placements[id];
  state.placements[id] = { dx, dy, order: existing ? existing.order : state.nextOrder++ };
  state.trayPick = null;
  startTimer();
  invalidate();
  render();
  return true;
}

function remove(id) {
  if (id === state.anchorId || !state.placements[id]) return;
  delete state.placements[id];
  if (state.selected === id) state.selected = null;
  // Keep the turn numbers a continuous run.
  const placed = Object.entries(state.placements).filter(([k]) => k !== state.anchorId).sort((a, b) => a[1].order - b[1].order);
  placed.forEach(([k], i) => { state.placements[k].order = i + 1; });
  state.nextOrder = placed.length + 1;
  invalidate();
  render();
}

function check() {
  state.result = scoreGame(state.parts, state.placements, { anchorId: state.anchorId, decoyIds: state.decoys.map((p) => p.id) });
  if (state.result.complete) stopTimer(false);
  render();
}

// ---------- Timer ----------

const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
function paintTimer() {
  const t = state.timer;
  const ms = t.elapsed ?? (t.start ? Date.now() - t.start : 0);
  $('timer').textContent = clock(ms);
}
function startTimer() {
  const t = state.timer;
  if (!t.on || t.start || t.elapsed !== null) return;
  t.start = Date.now();
  t.handle = setInterval(paintTimer, 250);
}
/** Stop the clock; reset clears it for a new board. */
function stopTimer(reset) {
  const t = state.timer;
  if (t.handle) clearInterval(t.handle);
  if (!reset && t.start) t.elapsed = Date.now() - t.start;
  if (reset) { t.start = null; t.elapsed = null; }
  t.handle = null; t.start = reset ? null : t.start;
  $('timer').hidden = !t.on;
  paintTimer();
}

// ---------- Board geometry ----------

function computeView() {
  const b = state.bounds ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const w = Math.max(b.maxX - b.minX, 0.05), h = Math.max(b.maxY - b.minY, 0.05);
  const pad = 0.25 * Math.max(w, h);
  state.view = { minX: b.minX - pad, minY: -(b.maxY + pad), w: w + 2 * pad, h: h + 2 * pad };
}

const scalePx = () => board.getScreenCTM()?.a || 1;   // pixels per metre
function toWorld(evt) {
  const ctm = board.getScreenCTM();
  const pt = new DOMPoint(evt.clientX, evt.clientY).matrixTransform(ctm.inverse());
  return { x: pt.x, y: -pt.y };
}

function verticesOf(id, dx, dy) {
  const out = [];
  for (const poly of state.partById.get(id).polygons) for (const v of poly) out.push({ x: v.x + dx, y: v.y + dy });
  return out;
}

/** Nudge (dx, dy) so a vertex of the dragged part lands on a vertex of another placed part, within SNAP_PX. */
function snapDelta(id, dx, dy) {
  const limit = SNAP_PX / scalePx();
  const mine = verticesOf(id, dx, dy);
  let best = null;
  for (const [oid, pl] of Object.entries(state.placements)) {
    if (oid === id) continue;
    for (const o of verticesOf(oid, pl.dx, pl.dy)) {
      for (const m of mine) {
        const d = Math.hypot(o.x - m.x, o.y - m.y);
        if (d <= limit && (!best || d < best.d)) best = { d, ex: o.x - m.x, ey: o.y - m.y, at: o };
      }
    }
  }
  return best ? { dx: dx + best.ex, dy: dy + best.ey, at: best.at } : { dx, dy, at: null };
}

// ---------- Rendering ----------

function render() {
  renderBoard();
  renderTray();
  renderScore();
  $('remove-btn').disabled = !(state.selected && state.selected !== state.anchorId);
  window.__game.ready = state.parts.length > 0;
}

function renderBoard() {
  const v = state.view;
  board.setAttribute('viewBox', `${v.minX} ${v.minY} ${v.w} ${v.h}`);
  board.replaceChildren();
  if (!state.parts.length) return;

  if (state.revealed) {
    const g = el('g', { class: 'ghost' }, board);
    for (const p of state.parts) for (const poly of p.polygons) el('polygon', { points: pointsAttr(poly) }, g);
  }

  const wrong = new Set(state.result ? [...state.result.location.wrong] : []);
  const placed = Object.entries(state.placements).sort((a, b) => a[1].order - b[1].order);
  for (const [id, pl] of placed) {
    const p = state.partById.get(id);
    const locked = id === state.anchorId;
    const g = el('g', {
      class: `part${locked ? ' locked' : ''}${state.selected === id ? ' selected' : ''}${wrong.has(id) ? ' wrong' : ''}`,
      'data-id': id, transform: `translate(${pl.dx} ${-pl.dy})`,
    }, board);
    const title = el('title', {}, g); title.textContent = locked ? `${shownLabel(p)} (anchor, locked)` : shownLabel(p);
    for (const poly of p.polygons) el('polygon', { points: pointsAttr(poly), fill: p.colour }, g);
    if (state.result) drawBarrierOutlines(g, p);
    drawBadge(g, p, pl.order, locked);
  }
  if (state.snap) {
    el('circle', { class: 'snap-marker', cx: state.snap.x, cy: -state.snap.y, r: 6 / scalePx() }, board);
  }
}

function drawBarrierOutlines(g, p) {
  for (const b of p.barriers ?? []) {
    if (!BARRIER_COLOUR[b]) continue;
    for (const poly of p.polygons) el('polygon', { points: pointsAttr(poly), class: `barrier-${b}` }, g);
  }
}

function drawBadge(g, p, order, locked) {
  const r = 9 / scalePx();
  const bg = el('g', { class: 'order-badge', 'pointer-events': 'none' }, g);
  el('circle', { cx: p.centroid.x, cy: -p.centroid.y, r }, bg);
  const t = el('text', { x: p.centroid.x, y: -p.centroid.y, 'font-size': 11 / scalePx() }, bg);
  t.setAttribute('style', `font-size:${11 / scalePx()}px`);
  t.textContent = locked ? '⚓︎' : String(order);
}

function thumbnail(p) {
  const b = p.bbox, w = Math.max(b.maxX - b.minX, 1e-3), h = Math.max(b.maxY - b.minY, 1e-3);
  const pad = 0.08 * Math.max(w, h);
  const svg = el('svg', { viewBox: `${b.minX - pad} ${-(b.maxY + pad)} ${w + 2 * pad} ${h + 2 * pad}`, preserveAspectRatio: 'xMidYMid meet' });
  for (const poly of p.polygons) el('polygon', { points: pointsAttr(poly), fill: p.colour, stroke: '#000', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, svg);
  return svg;
}

function chipsOf(p) {
  const wrap = document.createElement('div');
  wrap.className = 'chips';
  for (const b of p.barriers ?? []) {
    const c = document.createElement('span');
    c.className = `chip ${b}`; c.textContent = b;
    wrap.appendChild(c);
  }
  return wrap;
}

function renderTray() {
  trayEl.replaceChildren();
  const waiting = state.trayOrder.filter((id) => !state.placements[id]);
  const real = waiting.filter((id) => !state.partById.get(id)?.decoy);
  $('tray-count').textContent = state.parts.length ? `(${real.length} left${state.decoys.length ? `, ${waiting.length - real.length} may be decoys` : ''})` : '';
  if (state.parts.length && !real.length) {
    const m = document.createElement('p');
    m.className = 'hint'; m.textContent = 'Every part is on the board. Press Check.';
    trayEl.appendChild(m);
  }
  for (const id of waiting) {
    const p = state.partById.get(id);
    const tile = document.createElement('div');
    tile.className = `tile${state.trayPick === id ? ' selected' : ''}`;
    tile.dataset.id = id;
    tile.appendChild(thumbnail(p));
    const lab = document.createElement('div');
    lab.className = 'label'; lab.textContent = shownLabel(p);
    tile.appendChild(lab);
    if (p.barriers?.length && !state.hideLabels) tile.appendChild(chipsOf(p));
    tile.addEventListener('pointerdown', (e) => trayPointerDown(e, id, tile));
    trayEl.appendChild(tile);
  }
}

function renderScore() {
  const host = $('score');
  const r = state.result;
  if (!r) { host.innerHTML = '<p class="hint">Place the parts, then press Check.</p>'; return; }
  const list = (ids) => `<ul>${ids.map((i) => `<li>${esc(labelOf(i))}</li>`).join('')}</ul>`;
  const parts = [];
  parts.push(`<div class="total">${Math.round(r.total)}<small> / 100</small></div>`);
  if (state.timer.on && state.timer.elapsed !== null) parts.push(`<p class="hint">Time ${clock(state.timer.elapsed)}</p>`);
  if (!r.complete) parts.push('<p class="hint">Not every part is placed yet; unplaced parts score nothing.</p>');

  const loc = r.location;
  let s = `<div class="cat"><h3>Location <span>${loc.score} / ${loc.max}</span></h3>`;
  if (!loc.wrong.length && !loc.unplaced.length) s += '<p>Every part is in place.</p>';
  const wrongReal = loc.wrong.filter((i) => !state.partById.get(i)?.decoy), wrongDecoy = loc.wrong.filter((i) => state.partById.get(i)?.decoy);
  if (wrongReal.length) s += `<p class="sub">Out of place (more than 10 mm):</p>${list(wrongReal)}`;
  if (wrongDecoy.length) s += `<p class="sub">Do not belong to this detail:</p>${list(wrongDecoy)}`;
  if (loc.unplaced.length) s += `<p class="sub">Not placed:</p>${list(loc.unplaced)}`;
  parts.push(s + '</div>');

  const ord = r.order;
  s = `<div class="cat"><h3>Order <span>${ord.scored ? `${ord.score} / ${ord.max}` : 'not scored'}</span></h3>`;
  if (!ord.scored) s += '<p>This detail has fewer than two construction sequence numbers.</p>';
  else if (!ord.outOfOrder.length) s += '<p>The build order matches the construction sequence.</p>';
  else s += `<p class="sub">Built in the wrong order:</p><ul>${ord.outOfOrder.map((o) => `<li>${esc(labelOf(o.a))} comes before ${esc(labelOf(o.b))}</li>`).join('')}</ul>`;
  parts.push(s + '</div>');

  for (const name of BARRIERS) {
    const b = r.barriers[name];
    s = `<div class="cat"><h3><span class="key ${name}"></span>${BARRIER_NAME[name]} <span>${b.scored ? `${b.score} / ${b.max}` : 'not scored'}</span></h3>`;
    if (!b.scored) s += '<p>No part carries this barrier.</p>';
    else {
      s += `<p>${b.parts.map((i) => esc(labelOf(i))).join(', ')}</p>`;
      if (!b.breaks.length) s += '<p>Continuous.</p>';
      else s += `<p class="sub">Breaks:</p><ul>${b.breaks.map((x) => `<li>${esc(labelOf(x.a))} - ${esc(labelOf(x.b))}</li>`).join('')}</ul>`;
    }
    parts.push(s + '</div>');
  }
  host.innerHTML = parts.join('');
}

// ---------- Tray drag ----------

function trayPointerDown(e, id, tile) {
  if (e.button !== 0) return;
  e.preventDefault();
  const start = { x: e.clientX, y: e.clientY };
  let ghost = null;
  const move = (ev) => {
    if (!ghost && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > DRAG_PX) {
      ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.appendChild(thumbnail(state.partById.get(id)));
      document.body.appendChild(ghost);
    }
    if (ghost) { ghost.style.left = `${ev.clientX - 75}px`; ghost.style.top = `${ev.clientY - 28}px`; }
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (ghost) {
      ghost.remove();
      const r = board.getBoundingClientRect();
      if (ev.type === 'pointerup' && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
        dropAt(id, toWorld(ev));
      }
    } else if (ev.type === 'pointerup') {
      state.trayPick = state.trayPick === id ? null : id;
      state.selected = null;
      render();
      if (state.trayPick) setStatus(`Click the board to place ${state.hideLabels ? 'the part' : labelOf(id)}.`);
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

/** Put a tray part with its centroid at the world point, then snap it to a neighbour's vertex. */
function dropAt(id, w) {
  const c = state.partById.get(id).centroid;
  const s = snapDelta(id, w.x - c.x, w.y - c.y);
  place(id, s.dx, s.dy);
  state.selected = id;
  render();
}

// ---------- Board interaction ----------

board.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const g = e.target.closest?.('.part');
  if (!g) {
    if (state.trayPick) { dropAt(state.trayPick, toWorld(e)); return; }
    if (state.selected) { state.selected = null; render(); }
    return;
  }
  const id = g.dataset.id;
  if (id === state.anchorId) { state.selected = id; render(); setStatus('The anchor is locked.'); return; }
  e.preventDefault();
  state.selected = id;
  const pl = state.placements[id];
  state.drag = { id, w0: toWorld(e), dx0: pl.dx, dy0: pl.dy, moved: false, g };
  board.setPointerCapture(e.pointerId);
  g.classList.add('dragging');
  $('remove-btn').disabled = false;
  for (const o of board.querySelectorAll('.part.selected')) o.classList.remove('selected');
  g.classList.add('selected');
});

board.addEventListener('pointermove', (e) => {
  const d = state.drag;
  if (!d) return;
  const w = toWorld(e);
  const s = snapDelta(d.id, d.dx0 + (w.x - d.w0.x), d.dy0 + (w.y - d.w0.y));
  d.moved = true;
  const pl = state.placements[d.id];
  pl.dx = s.dx; pl.dy = s.dy;
  d.g.setAttribute('transform', `translate(${s.dx} ${-s.dy})`);
  state.snap = s.at;
  board.querySelector('.snap-marker')?.remove();
  if (s.at) el('circle', { class: 'snap-marker', cx: s.at.x, cy: -s.at.y, r: 6 / scalePx() }, board);
});

const endDrag = () => {
  const d = state.drag;
  if (!d) return;
  state.drag = null;
  // A click that did not move the part leaves the board alone: rebuilding it would swap out the element under a double-click.
  if (d.moved) { invalidate(); render(); } else d.g.classList.remove('dragging');
};
board.addEventListener('pointerup', endDrag);
board.addEventListener('pointercancel', endDrag);

board.addEventListener('dblclick', (e) => {
  // Pointer capture on the board makes it the event target, so find the part under the pointer instead.
  const g = e.target.closest?.('.part') ?? document.elementsFromPoint(e.clientX, e.clientY).map((n) => n.closest?.('.part')).find(Boolean);
  if (g) remove(g.dataset.id);
});

window.addEventListener('keydown', (e) => {
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) remove(state.selected);
});
window.addEventListener('resize', () => { if (state.parts.length) renderBoard(); });

// ---------- Controls ----------

$('check-btn').addEventListener('click', check);
$('reveal-btn').addEventListener('click', () => { state.revealed = !state.revealed; $('reveal-btn').textContent = state.revealed ? 'Hide answer' : 'Reveal'; renderBoard(); });
$('reset-btn').addEventListener('click', () => { resetBoard(); $('reveal-btn').textContent = 'Reveal'; });
$('remove-btn').addEventListener('click', () => { if (state.selected) remove(state.selected); });
$('shuffle-btn').addEventListener('click', () => { startDetail(state.detailId); $('reveal-btn').textContent = 'Reveal'; });
$('detail-select').addEventListener('change', (e) => { startDetail(e.target.value); });
$('bundle-select').addEventListener('change', (e) => {
  if (e.target.value.startsWith('local:')) return;   // a local bundle already open is the one on screen
  loadBundle(e.target.value).catch(fail);
});
$('hide-labels').addEventListener('change', (e) => { state.hideLabels = e.target.checked; render(); });
$('timer-on').addEventListener('change', (e) => { state.timer.on = e.target.checked; resetBoard(); });
$('decoys-on').addEventListener('change', () => { startDetail(state.detailId, state.seed); });

if (window.showDirectoryPicker) {
  $('open-folder-btn').addEventListener('click', async () => {
    try {
      const dir = await window.showDirectoryPicker();
      await loadLocal(dir.name, folderReader(dir));
    } catch (err) { if (err?.name !== 'AbortError') fail(err); }
  });
} else {
  $('open-folder-btn').hidden = true;   // no File System Access API: use an archive
}
$('open-file-btn').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try { await loadLocal(f.name.replace(/\.(oebfz|zip)$/i, ''), archiveReader(new Uint8Array(await f.arrayBuffer()))); } catch (err) { fail(err); }
});

function fail(err) {
  console.error(err);
  window.__errors.push(String(err?.message ?? err));
  setStatus(`Could not load the bundle: ${err?.message ?? err}`, true);
}

// ---------- Test hook and start ----------

window.__game = {
  ready: false,
  get parts() { return state.parts; },
  get placements() { return state.placements; },
  get anchorId() { return state.anchorId; },
  get trayOrder() { return state.trayOrder; },
  place,
  score: () => scoreGame(state.parts, state.placements, { anchorId: state.anchorId, decoyIds: state.decoys.map((p) => p.id) }),
  get decoys() { return state.decoys; },
  get hideLabels() { return state.hideLabels; },
};

renderIcons();
{
  const q = new URLSearchParams(location.search);
  const bundle = normaliseBundle(q.get('bundle'));
  const seed = Number.parseInt(q.get('seed'), 10);
  if (![...$('bundle-select').options].some((o) => o.value === bundle)) {
    const o = document.createElement('option'); o.value = bundle; o.textContent = bundle; $('bundle-select').appendChild(o);
  }
  $('bundle-select').value = bundle;
  state.seed = Number.isInteger(seed) ? seed : undefined;
  state.hideLabels = q.get('hidelabels') === '1'; $('hide-labels').checked = state.hideLabels;
  state.timer.on = q.get('timer') === '1'; $('timer-on').checked = state.timer.on;
  $('decoys-on').checked = q.get('decoys') === '1';
  if (q.get('handoff') === '1' && loadHandoff()) {
    // played from the workspace: nothing more to load
  } else loadBundle(bundle, q.get('detail')).then(() => {
    if (Number.isInteger(seed) && state.parts.length) { state.seed = seed; resetBoard(); syncUrl(); }
  }).catch(fail);
}
