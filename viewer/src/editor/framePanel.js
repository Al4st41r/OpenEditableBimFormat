/**
 * framePanel.js — The grid frame generator's panel (#104).
 *
 * A floating panel over the 3D view (the view stays live, so the preview can be orbited) that edits the parameters
 * buildFrame() takes: the grid (bays in x and y, uniform or per bay), the levels (storey heights), the member sizes
 * and materials, and the options. Lengths are shown in the editor's display unit and held in metres.
 *
 * The parameter updates are small pure functions, exported so they can be tested without a DOM. Each returns a new
 * params object and leaves its input as it was.
 *
 *   const panel = openFramePanel({ parent, materials, initial, units, onChange, onApply, onCancel });
 *   panel.getParams(); panel.close();
 */

import { DEFAULT_FRAME_PARAMS, FRAME_LIMITS, frameBoxes, normaliseFrameParams } from './frameGenerator.js';

// ── Pure parameter updates ────────────────────────────────────────────────────

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 1e6) / 1e6;   // keep 6.000000001 from a slider out of the files
const bayKey = (axis) => (axis === 'y' ? 'baysY' : 'baysX');

/** A deep copy of the params, so an update never changes the object it was given. */
const copy = (params) => structuredClone(params);

/** Whether every value in a list is the same (a uniform grid or uniform storeys). */
export function isUniform(list) {
  return list.length > 0 && list.every((v) => Math.abs(v - list[0]) < 1e-9);
}

/** The value a uniform slider shows for a list: the first value (the list may not be uniform). */
export const uniformValue = (list) => list[0] ?? 0;

/**
 * Change the number of bays along an axis. Bays added take the width of the last bay; bays removed go from the end.
 * @param {object} params
 * @param {'x'|'y'} axis
 * @param {number} n
 */
export function setBayCount(params, axis, n) {
  const next = copy(params);
  const key = bayKey(axis);
  const count = clamp(Math.round(Number(n) || 1), 1, FRAME_LIMITS.maxBays);
  const bays = next[key];
  const fill = bays.at(-1) ?? DEFAULT_FRAME_PARAMS[key][0];
  next[key] = Array.from({ length: count }, (_, i) => bays[i] ?? fill);
  return next;
}

/** Set every bay along an axis to one width (the grid becomes uniform along it). */
export function setUniformSpacing(params, axis, s) {
  const next = copy(params);
  const key = bayKey(axis);
  const w = round(clamp(Number(s), FRAME_LIMITS.minSpacing, FRAME_LIMITS.maxSpacing));
  if (!Number.isFinite(w)) return next;
  next[key] = next[key].map(() => w);
  return next;
}

/** Set the width of one bay (the grid may stop being uniform). */
export function setBayWidth(params, axis, index, w) {
  const next = copy(params);
  const key = bayKey(axis);
  const v = round(clamp(Number(w), FRAME_LIMITS.minSpacing, FRAME_LIMITS.maxSpacing));
  if (!Number.isFinite(v) || index < 0 || index >= next[key].length) return next;
  next[key][index] = v;
  return next;
}

/** Change the number of storeys. Storeys added take the height of the top one. */
export function setStoreyCount(params, n) {
  const next = copy(params);
  const count = clamp(Math.round(Number(n) || 1), 1, FRAME_LIMITS.maxStoreys);
  const hs = next.storeyHeights;
  const fill = hs.at(-1) ?? DEFAULT_FRAME_PARAMS.storeyHeights[0];
  next.storeyHeights = Array.from({ length: count }, (_, i) => hs[i] ?? fill);
  return next;
}

/** Set every storey to one floor-to-floor height. */
export function setUniformStoreyHeight(params, h) {
  const next = copy(params);
  const v = round(clamp(Number(h), FRAME_LIMITS.minHeight, FRAME_LIMITS.maxHeight));
  if (!Number.isFinite(v)) return next;
  next.storeyHeights = next.storeyHeights.map(() => v);
  return next;
}

/** Set the floor-to-floor height of one storey. */
export function setStoreyHeight(params, index, h) {
  const next = copy(params);
  const v = round(clamp(Number(h), FRAME_LIMITS.minHeight, FRAME_LIMITS.maxHeight));
  if (!Number.isFinite(v) || index < 0 || index >= next.storeyHeights.length) return next;
  next.storeyHeights[index] = v;
  return next;
}

/** The roof level above the origin: the sum of the storey heights. */
export function roofLevel(params) {
  return round(params.storeyHeights.reduce((a, b) => a + b, 0));
}

/** Move the grid's origin (any value: the origin is not limited). */
export function setOrigin(params, axis, v) {
  const next = copy(params);
  const n = Number(v);
  if (Number.isFinite(n)) next.origin = { ...next.origin, [axis]: round(n) };
  return next;
}

/**
 * Set a member size (metres): setMemberSize(p, 'column', 'width_m', 0.4), setMemberSize(p, 'floor', 'thickness_m', 0.25).
 * Sizes are limited to FRAME_LIMITS.minSize..maxSize.
 */
export function setMemberSize(params, member, key, v) {
  const next = copy(params);
  const n = round(clamp(Number(v), FRAME_LIMITS.minSize, FRAME_LIMITS.maxSize));
  if (Number.isFinite(n)) next[member] = { ...next[member], [key]: n };
  return next;
}

/** Set a member's material: setMaterial(p, 'beam', 'mat-steel'). */
export function setMaterial(params, member, materialId) {
  const next = copy(params);
  next[member] = { ...next[member], material_id: materialId };
  return next;
}

/** Set an option: setOption(p, 'junctions', false), setOption(p, 'floor.ground_slab', true), setOption(p, 'roof.type', 'flat'). */
export function setOption(params, name, value) {
  const next = copy(params);
  const [a, b] = name.split('.');
  if (b) next[a] = { ...next[a], [b]: value };
  else next[a] = value;
  return next;
}

/**
 * What the frame will hold, counted from the boxes the preview draws: { columns, beams, slabs, junctions }.
 * A roof counts as a slab; a junction is made at the top of each column when junctions are on.
 */
export function frameCounts(params) {
  const p = normaliseFrameParams(params);
  const counts = { columns: 0, beams: 0, slabs: 0, junctions: 0 };
  for (const b of frameBoxes(p)) {
    if (b.kind === 'column') counts.columns++;
    else if (b.kind === 'beam') counts.beams++;
    else counts.slabs++;
  }
  counts.junctions = p.junctions ? counts.columns : 0;
  return counts;
}

/** "24 columns, 34 beams, 3 slabs, 24 junctions" (a junction count of 0 is left out). */
export function describeCounts({ columns, beams, slabs, junctions }) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const parts = [n(columns, 'column', 'columns'), n(beams, 'beam', 'beams'), n(slabs, 'slab', 'slabs')];
  if (junctions) parts.push(n(junctions, 'junction', 'junctions'));
  return parts.join(', ');
}

// ── The panel ────────────────────────────────────────────────────────────────

/** Slider steps in the display unit. */
const STEPS = { mm: { spacing: 50, height: 50, size: 10 }, m: { spacing: 0.05, height: 0.05, size: 0.01 } };

/**
 * Open the frame panel.
 *
 * @param {object} opts
 * @param {HTMLElement} opts.parent - where the panel goes (the 3D view's container)
 * @param {{ id: string, name?: string }[]} opts.materials
 * @param {object} [opts.initial] - starting params (DEFAULT_FRAME_PARAMS when absent)
 * @param {{ toDisplay: (m: number) => number, fromDisplay: (v: number) => number, label: string }} opts.units
 * @param {(params: object) => void} [opts.onChange] - on every edit, for the preview
 * @param {(params: object) => void} [opts.onApply]
 * @param {() => void} [opts.onCancel]
 * @returns {{ close: () => void, getParams: () => object }}
 */
export function openFramePanel({ parent, materials = [], initial, units, onChange, onApply, onCancel }) {
  let params = normaliseFrameParams(structuredClone(initial ?? DEFAULT_FRAME_PARAMS));
  const { toDisplay, fromDisplay, label: unit } = units;
  const steps = STEPS[unit] ?? STEPS.mm;
  const doc = parent.ownerDocument;
  const el = (tag, props = {}, ...kids) => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k in e && typeof v !== 'string') e[k] = v;
      else e.setAttribute(k, v);
    }
    e.append(...kids);
    return e;
  };
  const disp = (m) => toDisplay(m);
  const syncers = [];        // functions that set each control from params (skipping the one being edited)

  const panel = el('div', { class: 'frame-panel', role: 'dialog', 'aria-label': 'Grid frame' });
  const update = (next, { rebuild = false } = {}) => {
    params = next;
    if (rebuild) buildLists();
    sync();
    onChange?.(params);
  };

  /**
   * A slider and a number field that edit one value. `get` reads it from params (metres or a count); `set` returns
   * new params. Lengths are converted to the display unit; counts are not.
   */
  const pair = (labelText, { get, set, min, max, step, length = true, rebuild = false, id }) => {
    const toUi = (v) => (length ? disp(v) : v);
    const fromUi = (v) => (length ? fromDisplay(v) : v);
    const range = el('input', { type: 'range', min: String(toUi(min)), max: String(toUi(max)), step: String(step), 'aria-label': labelText });
    const num = el('input', { type: 'number', min: String(toUi(min)), max: String(toUi(max)), step: 'any', 'aria-label': labelText });
    if (id) { range.id = `${id}-range`; num.id = id; }
    range.addEventListener('input', () => update(set(params, fromUi(Number(range.value))), { rebuild }));
    num.addEventListener('change', () => {
      const v = Number(num.value);
      if (num.value.trim() === '' || !Number.isFinite(v)) { num.value = String(toUi(get(params))); return; }
      update(set(params, fromUi(v)), { rebuild });
    });
    syncers.push(() => {
      const v = toUi(get(params));
      if (doc.activeElement !== range) range.value = String(v);
      if (doc.activeElement !== num) num.value = String(v);
    });
    return el('div', { class: 'fp-row' },
      el('label', { text: length ? `${labelText} (${unit})` : labelText }),
      el('div', { class: 'fp-pair' }, range, num));
  };

  const numberField = (labelText, { get, set, id, min, max }) => {
    const num = el('input', { type: 'number', step: 'any', 'aria-label': labelText });
    if (min !== undefined) num.min = String(disp(min));
    if (max !== undefined) num.max = String(disp(max));
    if (id) num.id = id;
    num.addEventListener('change', () => {
      const v = Number(num.value);
      if (num.value.trim() === '' || !Number.isFinite(v)) { num.value = String(disp(get(params))); return; }
      update(set(params, fromDisplay(v)));
    });
    const node = el('label', { class: 'fp-field' }, el('span', { text: labelText }), num);
    const syncer = () => { if (doc.activeElement !== num) num.value = String(disp(get(params))); };
    syncer.field = node;   // buildLists drops the syncers of list fields it has removed
    syncers.push(syncer);
    return node;
  };

  const materialSelect = (member, labelText) => {
    const sel = el('select', { id: `frame-${member}-material`, 'aria-label': `${labelText} material` });
    const known = new Set();
    for (const m of materials) {
      if (known.has(m.id)) continue;
      known.add(m.id);
      sel.append(el('option', { value: m.id, text: m.name || m.id }));
    }
    if (!known.has(params[member].material_id)) sel.append(el('option', { value: params[member].material_id, text: params[member].material_id }));
    sel.addEventListener('change', () => update(setMaterial(params, member, sel.value)));
    syncers.push(() => { sel.value = params[member].material_id; });
    return el('div', { class: 'fp-row' }, el('label', { text: 'Material' }), sel);
  };

  const checkbox = (labelText, name, id) => {
    const box = el('input', { type: 'checkbox', id });
    const get = () => name.split('.').reduce((o, k) => o[k], params);
    box.addEventListener('change', () => update(setOption(params, name, box.checked)));
    syncers.push(() => { box.checked = !!get(); });
    return el('label', { class: 'fp-check' }, box, el('span', { text: labelText }));
  };

  const section = (title, ...kids) => el('section', { class: 'fp-section' }, el('h4', { text: title }), ...kids);

  // ── Grid ──
  const bayLists = { x: el('div', { class: 'fp-list' }), y: el('div', { class: 'fp-list' }) };
  const uniformNote = { x: el('span', { class: 'fp-note' }), y: el('span', { class: 'fp-note' }) };
  const storeyList = el('div', { class: 'fp-list' });
  const storeyNote = el('span', { class: 'fp-note' });

  const gridAxis = (axis) => {
    const key = bayKey(axis);
    const details = el('details', { class: 'fp-details' },
      el('summary', {}, el('span', { text: 'Per bay ' }), uniformNote[axis]), bayLists[axis]);
    return [
      pair(`Bays in ${axis}`, { id: `frame-bays-${axis}`, get: (p) => p[key].length, set: (p, n) => setBayCount(p, axis, n), min: 1, max: FRAME_LIMITS.maxBays, step: 1, length: false, rebuild: true }),
      pair(`Spacing in ${axis}`, { id: `frame-spacing-${axis}`, get: (p) => uniformValue(p[key]), set: (p, s) => setUniformSpacing(p, axis, s), min: FRAME_LIMITS.minSpacing, max: FRAME_LIMITS.maxSpacing, step: steps.spacing }),
      details,
    ];
  };

  function buildLists() {
    for (const axis of ['x', 'y']) {
      const key = bayKey(axis);
      if (bayLists[axis].children.length === params[key].length) continue;
      bayLists[axis].replaceChildren(...params[key].map((_, i) => numberField(`Bay ${i + 1}`, {
        get: (p) => p[key][i] ?? 0, set: (p, w) => setBayWidth(p, axis, i, w), min: FRAME_LIMITS.minSpacing, max: FRAME_LIMITS.maxSpacing,
      })));
    }
    if (storeyList.children.length !== params.storeyHeights.length) {
      storeyList.replaceChildren(...params.storeyHeights.map((_, i) => numberField(`Storey ${i + 1}`, {
        get: (p) => p.storeyHeights[i] ?? 0, set: (p, h) => setStoreyHeight(p, i, h), min: FRAME_LIMITS.minHeight, max: FRAME_LIMITS.maxHeight,
      })));
    }
    // a list field that has been replaced no longer needs setting
    for (let i = syncers.length - 1; i >= 0; i--) if (syncers[i].field && !panel.contains(syncers[i].field)) syncers.splice(i, 1);
  }

  const roofOut = el('output', { id: 'frame-roof-level' });
  const summary = el('p', { class: 'fp-summary', id: 'frame-summary', 'aria-live': 'polite' });

  const roofType = el('select', { id: 'frame-roof-type', 'aria-label': 'Roof type' },
    el('option', { value: 'flat', text: 'Flat' }),
    el('option', { value: 'mono-pitch', text: 'Mono-pitch (later)', disabled: true }),
    el('option', { value: 'gable', text: 'Gable (later)', disabled: true }));
  roofType.addEventListener('change', () => update(setOption(params, 'roof.type', roofType.value)));
  syncers.push(() => { roofType.value = params.roof.type ?? 'flat'; });

  const sizePair = (labelText, member, key, id) => pair(labelText, {
    id, get: (p) => p[member][key], set: (p, v) => setMemberSize(p, member, key, v),
    min: FRAME_LIMITS.minSize, max: FRAME_LIMITS.maxSize, step: steps.size,
  });

  const applyBtn = el('button', { type: 'button', class: 'primary', id: 'frame-apply', text: 'Apply' });
  const cancelBtn = el('button', { type: 'button', id: 'frame-cancel', text: 'Cancel' });

  panel.append(
    el('header', { class: 'fp-header' }, el('h3', { text: 'Grid frame' }),
      el('p', { class: 'fp-note', text: 'Columns on a grid, beams between them at each level, a slab at each floor and a roof.' })),
    el('div', { class: 'fp-scroll' },
    section('Grid',
      ...gridAxis('x'), ...gridAxis('y'),
      el('div', { class: 'fp-inline' },
        numberField('Origin x', { id: 'frame-origin-x', get: (p) => p.origin.x, set: (p, v) => setOrigin(p, 'x', v) }),
        numberField('Origin y', { id: 'frame-origin-y', get: (p) => p.origin.y, set: (p, v) => setOrigin(p, 'y', v) }))),
    section('Levels',
      pair('Storeys', { id: 'frame-storeys', get: (p) => p.storeyHeights.length, set: setStoreyCount, min: 1, max: FRAME_LIMITS.maxStoreys, step: 1, length: false, rebuild: true }),
      pair('Storey height', { id: 'frame-storey-height', get: (p) => uniformValue(p.storeyHeights), set: setUniformStoreyHeight, min: FRAME_LIMITS.minHeight, max: FRAME_LIMITS.maxHeight, step: steps.height }),
      el('details', { class: 'fp-details' }, el('summary', {}, el('span', { text: 'Per storey ' }), storeyNote), storeyList),
      el('p', { class: 'fp-readout' }, el('span', { text: `Roof level (${unit}) ` }), roofOut)),
    section('Columns', sizePair('Width', 'column', 'width_m', 'frame-column-width'), sizePair('Depth', 'column', 'depth_m', 'frame-column-depth'), materialSelect('column', 'Column')),
    section('Beams', sizePair('Width', 'beam', 'width_m', 'frame-beam-width'), sizePair('Depth', 'beam', 'depth_m', 'frame-beam-depth'), materialSelect('beam', 'Beam')),
    section('Floors', sizePair('Thickness', 'floor', 'thickness_m', 'frame-floor-thickness'), materialSelect('floor', 'Floor'),
      checkbox('Ground-floor slab', 'floor.ground_slab', 'frame-ground-slab')),
    section('Roof', el('div', { class: 'fp-row' }, el('label', { text: 'Type' }), roofType),
      sizePair('Thickness', 'roof', 'thickness_m', 'frame-roof-thickness'), materialSelect('roof', 'Roof')),
    section('Options', checkbox('Create junctions at column tops', 'junctions', 'frame-junctions'))),
    el('footer', { class: 'fp-footer' }, summary, el('div', { class: 'fp-actions' }, cancelBtn, applyBtn)),
  );

  function sync() {
    for (const fn of syncers) fn();
    for (const axis of ['x', 'y']) uniformNote[axis].textContent = isUniform(params[bayKey(axis)]) ? '(uniform)' : '(varies)';
    storeyNote.textContent = isUniform(params.storeyHeights) ? '(uniform)' : '(varies)';
    roofOut.textContent = String(disp(roofLevel(params)));
    let text;
    try { text = describeCounts(frameCounts(params)); } catch (e) { text = `The frame cannot be made: ${e.message}`; }
    summary.textContent = text;
  }

  let closed = false;
  const onKey = (e) => {
    if (e.key !== 'Escape' || closed) return;
    if (doc.querySelector('dialog[open]')) return;   // a dialog over the panel takes its own Esc
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    doc.removeEventListener('keydown', onKey, true);
    panel.remove();
  };
  const cancel = () => { close(); onCancel?.(); };
  applyBtn.addEventListener('click', () => onApply?.(structuredClone(params)));
  cancelBtn.addEventListener('click', cancel);
  doc.addEventListener('keydown', onKey, true);

  buildLists();
  sync();
  parent.append(panel);
  onChange?.(params);
  return { close, getParams: () => structuredClone(params), element: panel };
}
