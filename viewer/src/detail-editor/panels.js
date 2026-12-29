/**
 * panels.js — renders the detail editor's side panels from a panel model
 * (DOM layer, no logic). Every control calls an action; editor.js applies the
 * action to the document and re-renders.
 *
 * Inputs use `change`, not `input`, so one edit is one undo step. The
 * parameter preview sliders use `input` and only repaint the canvas.
 */

import { toDisplay, unitLabel, getUnit } from '../editor/units.js';
import { parseDimension } from '../snap/dimension.js';
import { UNIT_PRESETS, KINDS, PLANES, EXTENTS, DATUM_KINDS, DATUM_REFERENCES, RULES, PARAM_NAME } from './detailConstants.js';
import { ask } from '../ui/dialog.js';
import { PACKAGES, BARRIERS, FIRE_ROLES, SHEARING_LAYERS } from '../detail-review/classification.js';
import { drawReference } from './reference.js';
import { PEN_SERIES } from '../lineweights.js';
import { LINE_STYLES } from './annotationOps.js';
import { REFERENCE_KINDS, AXES, CLIP_SIDES } from './referenceOps.js';
import { CORNER_BONDS } from './cornerBond.js';
import { LAYERS, LAYER_LABELS } from './layers.js';
import { materialOptions } from './materialNames.js';
import { NEW_MATERIAL, NEW_MATERIAL_LABEL, IMPORT_MATERIAL, IMPORT_MATERIAL_LABEL } from './newMaterial.js';
import { opacityPercent, opacityProblem } from '../editor/materialForm.js';
import { h, tabBar, rememberFolds } from '../ui/panelTabs.js';

/** Why Mirrored is off at a corner the detail fits (#276). */
export const MIRROR_FITTED_NOTE = 'Mirrored has no effect here: the detail fits the two walls of this corner, so the walls place it either way round.';

const options = (values, current) => values.map((v) => h('option', { value: v, selected: v === current }, v));
const select = (values, current, onChange, attrs = {}) => h('select', { ...attrs, onchange: (e) => onChange(e.target.value) }, options(values, current));
/**
 * The options of a material picker: names shown, ids stored (#163), then "New material…" (#194) and "Import from library…" (#197). Choosing that one is
 * handled by pickMaterial, so the sentinel value never reaches an edit.
 */
const materialChoices = (ids, materials, current, { blank } = {}) => [
  blank !== undefined ? h('option', { value: '', selected: !current }, blank) : null,
  ...materialOptions(ids, materials).map((o) => h('option', { value: o.value, selected: o.value === current, title: o.value }, o.label)),
  h('option', { value: NEW_MATERIAL }, NEW_MATERIAL_LABEL),
  h('option', { value: IMPORT_MATERIAL }, IMPORT_MATERIAL_LABEL)];
/** A picker's change: a material goes to onChange; "New material…" asks for one first, and a cancelled dialog puts the picker back. */
const pickMaterial = (a, e, onChange) => {
  const v = e.target.value;
  if (v === NEW_MATERIAL) { a.newMaterial((id) => onChange(id), () => a.refresh()); return; }
  if (v === IMPORT_MATERIAL) { a.importMaterial((id) => onChange(id), () => a.refresh()); return; }
  onChange(v);
};
/**
 * The opacity of a material, as a percentage, beside its picker (#269). It edits the material in the library, so every
 * use of it changes, in every 3D view. 0 draws only the outline.
 */
export function materialOpacityRow(materialId, materials, a) {
  const material = materials?.[materialId];
  if (!material) return null;
  const shown = opacityPercent(material);
  return row('Opacity (%)', h('input', {
    type: 'number', min: 0, max: 100, step: 1, value: shown, class: 'material-opacity',
    title: `How solid ${material.name ?? materialId} is drawn in 3D, wherever it is used: 100 is solid, 0 draws only its outline. Changes the material in the library.`,
    onchange: (e) => {
      const problem = opacityProblem(e.target.value);
      if (problem) { notify(`Opacity: ${problem}`); e.target.value = shown; return; }
      a.setMaterialOpacity(materialId, e.target.value.trim() === '' ? 100 : e.target.value);
    },
  }));
}

/** A material picker. */
const materialSelect = (ids, current, materials, a, onChange) => h('select', { title: current ?? '', onchange: (e) => pickMaterial(a, e, onChange) },
  materialChoices(ids, materials, current));
const row = (label, control) => h('div', { class: 'row' }, h('label', {}, label), control);
const text = (value, onChange, attrs = {}) => h('input', { type: 'text', value, ...attrs, onchange: (e) => onChange(e.target.value) });
let notify = () => {};   // set by renderPanels: shows a message in the status line

/**
 * A length field. Accepts a plain number in the display unit, or a typed
 * dimension with units and arithmetic ("2.4m", "1200+300"); see snap/dimension.js.
 */
const num = (metres, onChange, { blank = false, ...attrs } = {}) => {
  const shown = metres === null || metres === undefined ? '' : String(toDisplay(metres));
  return h('input', {
    type: 'text', inputmode: 'decimal', value: shown, title: 'Type a value: 2400, 2.4m or 1200+300', ...attrs,
    onchange: (e) => {
      const raw = e.target.value;
      if (blank && raw.trim() === '') { onChange(null); return; }
      const m = parseDimension(raw, { unit: getUnit() });
      if (m === null) { notify(`Could not read "${raw}" as a length. Try 2400, 2.4m or 1200+300.`); e.target.value = shown; return; }
      onChange(m);
    },
  });
};
/** A length field that may be left blank: blank calls onChange(null). */
const optNum = (metres, onChange, attrs = {}) => num(metres, onChange, { ...attrs, blank: true });
const plain = (value, onChange, attrs = {}) => h('input', {
  type: 'number', value: value ?? '', step: 'any', ...attrs,
  onchange: (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) onChange(v); },
});

/**
 * @param {{ left: HTMLElement, right: HTMLElement }} roots
 * @param {object} pm - buildPanelModel() result
 * @param {{ profileIds: string[], materialIds: string[], materials: object, previewValues: object|null }} bundle
 * @param {object} a - actions
 */
export function renderPanels({ left, right }, pm, bundle, a) {
  notify = a.notify ?? (() => {});
  // a conditional that gives null or false would otherwise print as the text "null"
  const real = (nodes) => nodes.filter((n) => n !== null && n !== undefined && n !== false);
  const scroll = { left: left.scrollTop, right: right.scrollTop, tab: ui.tab };
  syncTab(pm);
  left.replaceChildren(...real(leftPanel(pm, bundle, a)));
  right.replaceChildren(...real(rightPanel(pm, bundle, a)));
  for (const root of [left, right]) rememberFolds(root, foldOpen);
  left.scrollTop = scroll.left;
  right.scrollTop = ui.tab === scroll.tab ? scroll.right : 0;   // a new tab starts at the top
}

// ── panel state: the active tab and which folds are open ────────────────────
// Re-rendering rebuilds every node, so without this each edit would close the folds and jump back to the top.

const ui = { tab: 'detail', selKey: null };
const foldOpen = new Map();   // fold title -> open

/** Selecting something opens the Properties tab; clearing the selection leaves it. */
function syncTab(pm) {
  const key = pm.selectedMember ? `m:${pm.selectedMember.role}` : pm.selectedRegion ? `r:${pm.selectedRegion.index}` : pm.selectedAnnotation ? `a:${pm.selectedAnnotation.index}` : null;
  if (key !== ui.selKey) {
    if (key) ui.tab = 'properties';
    else if (ui.tab === 'properties') ui.tab = 'detail';
    ui.selKey = key;
  }
  if (!key && ui.tab === 'properties') ui.tab = 'detail';
}

// ── left: members and regions ───────────────────────────────────────────────

function leftPanel(pm, bundle, a) {
  const kind = h('select', {}, options(KINDS, 'wall'));
  const profile = h('select', {}, options(bundle.profileIds, bundle.profileIds[0]));
  return [
    h('details', { class: 'fold first', open: false },
      h('summary', { title: 'Show, hide and lock the members, regions and marks' }, 'Layers'),
      ...LAYERS.map((key) => {
        const l = bundle.layers[key];
        return h('div', { class: 'layer' },
          h('button', { class: l.visible ? 'on' : '', title: l.visible ? 'Hide' : 'Show', onclick: () => a.setLayer(key, 'visible', !l.visible) }, l.visible ? 'Shown' : 'Hidden'),
          h('button', { class: l.locked ? 'on' : '', title: l.locked ? 'Unlock' : 'Lock: drawn and snapped to, but not picked', onclick: () => a.setLayer(key, 'locked', !l.locked) }, l.locked ? 'Locked' : 'Open'),
          h('span', { class: l.visible ? '' : 'off' }, LAYER_LABELS[key]));
      })),
    h('h3', {}, 'Members'),
    ...pm.members.map((m) => h('div', { class: `item${m.selected ? ' selected' : ''}`, onclick: () => a.select({ type: 'member', role: m.role }) },
      h('span', {}, m.role),
      h('span', { class: `meta${m.profileMissing ? ' warn' : ''}` }, m.profileMissing ? `${m.profileId} missing` : `${m.kind} · ${m.profileId}${m.draw === false ? ' · reference' : ''}`))),
    h('div', { class: 'row' }, kind, profile,
      h('button', { disabled: bundle.profileIds.length === 0, onclick: () => a.addMember(kind.value, profile.value) }, '+')),

    h('h3', {}, 'Regions'),
    ...(pm.regions.length === 0 ? [h('div', { class: 'note' }, 'None yet. Use the Rect or Polygon tool.')] : []),
    ...pm.regions.map((r) => h('div', { class: `item${r.selected ? ' selected' : ''}`, onclick: () => a.select({ type: 'region', index: r.index }) },
      h('span', { class: 'swatch', style: `background:${bundle.materials[r.materialId]?.colour_hex ?? '#888'}` }),
      h('span', {}, `Region ${r.index}`),
      h('span', { class: `meta${r.materialMissing ? ' warn' : ''}` }, r.materialMissing ? `${r.materialId} missing` : `${r.vertexCount} pts${r.boundCount ? ` · ${r.boundCount} bound` : ''}`))),
    ...(pm.marks.length ? [h('h3', {}, 'Marks')] : []),
    ...pm.marks.map((m) => h('div', { class: `item${m.selected ? ' selected' : ''}`, onclick: () => a.select({ type: 'annotation', index: m.index }) },
      h('span', {}, m.label))),
  ];
}

// ── right: properties, selection, parameters, usage ─────────────────────────

const TABS = [['properties', 'Properties'], ['detail', 'Detail'], ['usage', 'Used at'], ['checks', 'Checks']];

function rightPanel(pm, bundle, a) {
  const tabs = tabBar(TABS, {
    active: ui.tab,
    disabled: (id) => id === 'properties' && ui.tab !== 'properties' && !(pm.selectedMember || pm.selectedRegion || pm.selectedAnnotation),
    badge: (id) => (id === 'checks' ? pm.messages.length : null),
    onSelect: (id) => { ui.tab = id; a.rerender(); },
  });
  const body = { properties: propertiesTab, detail: detailTab, usage: usageTab, checks: checksTab }[ui.tab] ?? detailTab;
  return [tabs, ...body(pm, bundle, a)];
}

/** The selected member, region or mark. */
function propertiesTab(pm, bundle, a) {
  const out = [];
  if (pm.selectedMember) out.push(...memberEditor(pm.selectedMember, bundle, a));
  if (pm.selectedRegion) out.push(...regionEditor(pm.selectedRegion, pm, bundle, a));
  if (pm.selectedAnnotation) out.push(...annotationEditor(pm.selectedAnnotation, a));
  if (!out.length) out.push(h('div', { class: 'note' }, 'Select a member, region or mark to edit it.'));
  return out;
}

/** What the whole detail is: description, view, datum, setting-out, clip, parameters and condition. */
function detailTab(pm, bundle, a) {
  const hd = pm.header;
  return [
    h('h3', {}, 'Detail'),
    row('Description', text(hd.description, a.setDescription)),
    row('View', select(PLANES, hd.plane, a.setPlane)),
    row('Datum', h('div', { class: 'row', style: 'flex:1;margin:0' },
      select(DATUM_KINDS, hd.datumKind, (v) => a.setDatum(v, hd.datumReference)),
      select(DATUM_REFERENCES, hd.datumReference, (v) => a.setDatum(hd.datumKind, v)))),
    row(`Extrusion (${unitLabel()})`, num(hd.extrusion_m, a.setExtrusion, { min: 0 })),
    hd.plane === 'plan' ? row(`Cut height (${unitLabel()})`, optNum(hd.cut_height_m, a.setCutHeight, { id: 'cut-height', placeholder: 'first course', title: 'Height above the datum at which the plan is cut (1000 is usual). Blank: the first course is cut and the courses above are left out.' })) : null,
    h('div', { class: 'note' }, hd.plane === 'plan'
      ? 'Plan: regions rise from the level by the extrusion. A solid the cut height passes through is drawn cut; one wholly below it is drawn seen; one wholly above it is left out.'
      : 'Section: regions run along the primary member, centred.'),
    hd.plane === 'plan' ? row('Corner bond', select(CORNER_BONDS, hd.corner_bond, a.setCornerBond, { id: 'corner-bond', title: 'bonded: coursed leaves of the same units meeting at a corner interlock, alternate courses running through; at a corner other than a right angle (30 to 150 degrees) the courses between are cut on the bisector. butt: every layer ends straight (a movement joint, a cavity barrier).' })) : null,
    ...(hd.plane === 'plan' ? hd.bondPairs.map((p, i) => h('div', { class: 'row', id: `corner-bond-pair-${i}`, style: 'flex-wrap:wrap;gap:4px' },
      ...[p.a, p.b].flatMap((s) => [
        h('span', { class: 'note', style: 'margin:0' }, `${s.role} layer ${s.layer}`),
        select(CORNER_BONDS, s.corner_bond, (v) => a.setLayerCornerBond(s.role, s.layer, v), { title: 'This layer: bonded or butt. A pair bonds only when both layers are bonded.' }),
      ]))) : []),
    hd.plane === 'plan' ? h('div', { class: 'note', id: 'corner-bond-note' }, hd.bondPairs.length > 0
      ? `${hd.bondPairs.length} pair${hd.bondPairs.length === 1 ? '' : 's'} of coursed layers meet at a corner, T or cross: ${hd.bondedPairs} bond${hd.bondedPairs === 1 ? 's' : ''} (alternate courses run through, or tooth in at a T), ${hd.straightPairs} end${hd.straightPairs === 1 ? 's' : ''} straight. A pair bonds only when both layers are bonded.`
      : 'No coursed layers that can bond meet at a corner, T or cross. To bond two leaves, select each member and draw the leaf as brick or block units (Properties).') : null,
    ...referenceEditor(pm, a), ...clipEditor(pm, a),
    h('h3', {}, 'Parameters'),
    ...(pm.parameters.length === 0 ? [h('div', { class: 'note' }, 'None. Add one, then bind a vertex coordinate to it.')] : []),
    ...pm.parameters.map((p) => parameterBox({ ...p, siblings: pm.parameters.map((q) => q.name) }, bundle, a)),
    newParameterForm(a),
    h('h3', {}, 'Condition'), ...conditionEditor(pm, a),
  ];
}

/** Where the detail is used in the building. */
function usageTab(pm, bundle, a) {
  return [h('h3', {}, 'Used at'), ...referenceSection(bundle.reference, a), ...usageSection(pm, bundle.reference?.highlight ?? null, a)];
}

function checksTab(pm) {
  return [
    h('h3', {}, 'Checks'),
    ...(pm.messages.length === 0 ? [h('div', { class: 'note' }, 'No problems found.')] : []),
    ...pm.messages.map((m) => h('div', { class: 'msg err' }, h('span', { class: 'note' }, `${m.path || 'detail'}: `), m.message)),
  ];
}

function referenceSection(ref, a) {
  if (!ref) return [];
  const d = ref.data;
  const out = [];
  if (ref.levels.length > 1) {
    out.push(h('div', { class: 'row' }, h('label', {}, 'Level'),
      h('select', { onchange: (e) => a.referenceLevel(e.target.value || null) },
        h('option', { value: '', selected: !ref.levelId }, 'All levels'),
        ref.levels.map((l) => h('option', { value: l.id, selected: l.id === ref.levelId }, `${l.id} (${l.elevation} m)`)))));
  }
  out.push(h('div', { class: 'ref' }, drawReference(d, { highlight: ref.highlight, onPick: a.referencePick })));
  out.push(h('div', { class: 'legend' },
    d.legend.map((l) => h('span', { class: 'lg', title: l.current ? 'The detail being edited' : 'Another detail' },
      h('i', { style: `background:${l.colour}` }), `${l.detailId} (${l.count})`)),
    h('span', { class: 'lg' }, h('i', { class: 'hollow' }), `no detail (${d.unassigned})`)));
  if (d.unplaced.length) out.push(h('div', { class: 'note warn' }, `No position for: ${d.unplaced.map((u) => u.id).join(', ')}`));
  if (ref.highlight) {
    out.push(h('div', { class: 'row' }, h('strong', {}, ref.highlight),
      h('button', { style: 'margin-left:auto', disabled: !ref.canShow3D, title: ref.canShow3D ? 'Select it and frame it in the model editor' : 'Open the model editor on this bundle to use this',
        onclick: () => a.referenceShow3D(ref.highlight) }, 'Show in model editor')));
  } else {
    out.push(h('div', { class: 'note' }, 'Click a marker to find it in the list below.'));
  }
  return out;
}

function usageSection(pm, highlight, a) {
  const u = pm.usage;
  const locked = u.needsSave;
  const out = [];
  if (locked) out.push(h('div', { class: 'note warn' }, 'Save the detail before assigning it to junctions or changing their settings.'));
  if (u.junctions.length === 0) out.push(h('div', { class: 'note' }, 'No junction uses this detail yet.'));

  for (const j of u.junctions) {
    out.push(h('div', { class: `box${j.id === highlight ? ' hl' : ''}`, 'data-id': j.id, onclick: () => a.referencePick(j.id) },
      h('div', { class: 'row' }, h('strong', {}, j.id), h('span', { class: 'note', style: 'margin-left:auto' }, j.location ?? 'no location')),
      h('div', { class: 'row' },
        h('button', { disabled: locked, onclick: () => a.junctionLocation(j.id) }, 'Change location'),
        h('button', { disabled: locked, onclick: () => a.junctionUnassign(j.id) }, 'Unassign'),
        h('label', { style: 'flex:1;display:flex;gap:4px;align-items:center;font-size:12px;opacity:1', title: j.fitsCorner ? MIRROR_FITTED_NOTE : '' },
          // at a corner the detail fits, the walls place it and the flag does nothing (#276); a flag already set can be cleared
          h('input', { type: 'checkbox', checked: j.mirrored, disabled: locked || (j.fitsCorner && !j.mirrored), onchange: (e) => a.junctionMirror(j.id, e.target.checked) }), 'Mirrored')),
      ...(j.fitsCorner ? [h('div', { class: 'note', 'data-role': 'mirror-fitted' }, j.mirrored ? `${MIRROR_FITTED_NOTE} Untick it to clear the flag.` : MIRROR_FITTED_NOTE)] : []),
      ...j.parameters.map((p) => h('div', { class: 'row' },
        h('label', { title: `${p.min ?? ''} to ${p.max ?? ''}` }, p.name),
        h('input', { type: 'number', step: 'any', value: p.value, min: p.min, max: p.max, disabled: locked,
          onchange: (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) a.junctionOverride(j.id, p.name, v); } }),
        p.overridden ? h('button', { disabled: locked, title: 'Back to the detail default', onclick: () => a.junctionOverride(j.id, p.name, null) }, 'Reset') : h('span', { class: 'note' }, 'default'))),
      ...j.warnings.map((w) => h('div', { class: 'msg warn' }, w))));
  }

  if (u.candidates.length) {
    out.push(h('h3', {}, 'Could also apply to'));
    for (const c of u.candidates) {
      out.push(h('div', { class: `item${c.id === highlight ? ' selected' : ''}`, 'data-id': c.id, onclick: () => a.referencePick(c.id) },
        h('span', {}, c.id),
        h('span', { class: 'meta' }, c.suggestion ? `${c.suggestion}${c.approximate ? ' (approx)' : ''}` : 'no suggestion'),
        h('button', { disabled: locked, onclick: () => a.junctionAssign(c.id) }, 'Assign…')));
    }
  }
  if (u.others.length) {
    const pick = h('select', {}, u.others.map((o) => h('option', { value: o.id }, `${o.id} (${o.rule})`)));
    out.push(
      h('h3', {}, 'Other junctions'),
      h('div', { class: 'note' }, 'These do not match the detail\'s condition, but you can still assign it.'),
      h('div', { class: 'row' }, pick, h('button', { disabled: locked, onclick: () => a.junctionAssign(pick.value) }, 'Assign…')));
  }
  return out;
}

function memberEditor(m, bundle, a) {
  const role = m.role;
  return [
    h('h3', {}, `Member: ${role}`),
    row('Role', text(role, (v) => a.renameMember(role, v))),
    row('Kind', select(KINDS, m.kind, (v) => a.setMemberKind(role, v))),
    row('Profile', select(bundle.profileIds.includes(m.profileId) ? bundle.profileIds : [m.profileId, ...bundle.profileIds], m.profileId, (v) => a.setMemberProfile(role, v))),
    h('button', { class: 'edit-profile-btn', disabled: !bundle.profileIds.includes(m.profileId), title: 'Open this member\'s profile in the workspace', onclick: () => a.editProfile(m.profileId) }, 'Edit profile'),
    row('Plan extent', select(EXTENTS, m.extent, (v) => a.setMemberExtent(role, v))),
    row(`Length (${unitLabel()})`, optNum(m.length_m, (v) => a.setMemberLength(role, v), {
      class: 'member-length', placeholder: 'default',
      title: 'How far the member is drawn here: along the run in a plan, or across a section for a slab or roof aligned to a face (from the insertion point, as the extent says). Blank for the default.',
    })),
    row('Draw layers', h('input', { type: 'checkbox', class: 'member-draw', checked: m.draw !== false, title: 'Untick to make the member a reference: it still stands for its element, but its profile layers are not drawn (the regions draw the build-up)', onchange: (e) => a.setMemberDraw(role, e.target.checked) })),
    insertionPointRow(m, role, a),
    insertionRow('x', m, role, a),
    insertionRow('y', m, role, a),
    row('Rotation (deg)', plain(m.rotation_deg, (v) => a.rotateMember(role, v))),
    layerStartsFold(m, role, a),
    layerEndsFold(m, role, a),
    layerDetailFold(m, role, bundle, a),
    moveCopyFold(a, 'the member (its insertion point; a copy gets a new role)'),
    h('div', { class: 'row' }, h('button', { onclick: () => a.removeMember(role) }, 'Remove member')),
  ];
}

function regionEditor(r, pm, bundle, a) {
  const params = pm.parameters.map((p) => p.name);
  const vertexRows = r.vertices.map((v, i) => h('div', { class: `vtx${v.selected ? ' selected' : ''}`, onclick: (e) => { if (e.target.closest?.('input, select, button, textarea')) return; a.select({ type: 'region', index: r.index, vertex: i }); } },
    h('span', { class: 'note' }, i),
    axisCell(v.x, v.boundX, params, (val) => a.moveVertex(r.index, i, { x: val }), (p) => a.bind(r.index, i, 'x', p), () => a.unbind(r.index, i, 'x')),
    axisCell(v.y, v.boundY, params, (val) => a.moveVertex(r.index, i, { y: val }), (p) => a.bind(r.index, i, 'y', p), () => a.unbind(r.index, i, 'y'))));
  return [
    h('h3', {}, `Region ${r.index}`),
    r.pickedCount > 1 ? h('div', { class: 'note warn' }, `${r.pickedCount} regions are selected. Changes here apply to region ${r.index} only.`) : null,
    row('Material', materialSelect(bundle.materialIds.includes(r.materialId) ? bundle.materialIds : [r.materialId, ...bundle.materialIds], r.materialId, bundle.materials, a, (v) => a.setRegionMaterial(r.index, v))),
    materialOpacityRow(r.materialId, bundle.materials, a),
    row('Priority', h('input', {
      type: 'number', step: 1, min: -99, max: 99, value: r.priority, id: 'region-priority',
      title: 'The higher priority is drawn on top (detail editor, 2D drawing, detail 3D view; membranes always on top) and owns the shared area in this detail\'s carbon total. Not used by the building model or its quantities. Members have 0; among equal priorities the smaller wins.',
      onchange: (e) => {
        const raw = e.target.value.trim();
        const v = raw === '' ? 0 : Number(raw);
        if (!Number.isInteger(v) || v < -99 || v > 99) { notify('Priority must be a whole number from -99 to 99.'); e.target.value = r.priority; return; }
        a.setRegionPriority(r.index, v);
      },
    })),
    ...regionTransformEditor(r, a),
    ...regionOffsetEditor(r, pm, a),
    ...regionCornerEditor(r, a),
    ...regionRepeatEditor(r, a),
    ...regionTagEditor(r, a),
    ...dimensionEditor(r, bundle, a),
    h('details', { class: 'fold', open: r.vertices.some((v) => v.selected) },
      h('summary', {}, 'Vertices'),
      h('div', { class: 'note' }, `${r.vertices.length} vertices (x, y in ${unitLabel()}). Bind a coordinate to a parameter to make it adjustable per junction.`),
      ...vertexRows),
    h('div', { class: 'row' }, h('button', { onclick: () => a.removeRegion(r.index) }, 'Remove region')),
  ];
}

/** Offset a region, stand a layer on one of its edges, or trim it by another region. Acts on the first selected region. */
const offsetDraft = { distance: 0.01, thickness: 0.05, edge: 0, by: 0, side: 'right' };
function regionOffsetEditor(r, pm, a) {
  const n = r.vertices.length;
  const others = pm.regions.filter((o) => o.index !== r.index);
  const edge = Math.min(offsetDraft.edge, n - 1);
  const by = others.some((o) => o.index === offsetDraft.by) ? offsetDraft.by : others[0]?.index;
  return [h('details', { class: 'fold' },
    h('summary', {}, 'Offset, layer, trim'),
    row(`Distance (${unitLabel()})`, num(offsetDraft.distance, (m) => { offsetDraft.distance = m; })),
    h('div', { class: 'row' },
      h('button', { title: 'Grow the region by the distance', onclick: () => a.offsetRegion(offsetDraft.distance, false) }, 'Offset out'),
      h('button', { title: 'Shrink the region by the distance', onclick: () => a.offsetRegion(-offsetDraft.distance, false) }, 'Offset in'),
      h('button', { title: 'Keep the region and add the grown copy', onclick: () => a.offsetRegion(offsetDraft.distance, true) }, 'Copy out')),
    row('Edge', select(Array.from({ length: n }, (_, i) => String(i)), String(edge), (v) => { offsetDraft.edge = Number(v); })),
    row(`Thickness (${unitLabel()})`, num(offsetDraft.thickness, (m) => { offsetDraft.thickness = m; })),
    h('div', { class: 'row' }, h('button', { title: 'Add a region of this thickness outside the chosen edge (vertex n to n+1)', onclick: () => a.layerOnEdge(offsetDraft.edge, offsetDraft.thickness) }, 'Add layer on edge')),
    others.length
      ? row('Trim by', select(others.map((o) => String(o.index)), String(by), (v) => { offsetDraft.by = Number(v); }))
      : h('div', { class: 'note' }, 'Add another region to trim by it.'),
    others.length ? h('div', { class: 'row' },
      h('button', { title: 'Cut away the part of this region that the other covers (rectangles only)', onclick: () => a.trimBy(by) }, 'Trim'),
      select(['left', 'right', 'bottom', 'top'], offsetDraft.side, (v) => { offsetDraft.side = v; }, { title: 'Side to extend' }),
      h('button', { title: 'Run that side out to the nearest face of the other region (rectangles only)', onclick: () => a.extendTo(offsetDraft.side, by) }, 'Extend to')) : null,
    h('div', { class: 'note' }, 'Offset and trim need plain-number vertices. Trim and extend here work on rectangles; for lines, arcs and circles use Trim and Extend in the Marks menu. Trim there also cuts the outline of any region along a straight edge (into separate regions where the cut leaves pieces), and Extend runs a region edge on to the next edge.'))];
}

/** Round or chamfer corners of the selected region. The corner defaults to the selected vertex. */
const cornerDraft = { size: 0.02, vertex: null };
function regionCornerEditor(r, a) {
  const n = r.vertices.length;
  const picked = r.vertices.findIndex((v) => v.selected);
  const vertex = cornerDraft.vertex !== null && cornerDraft.vertex < n ? cornerDraft.vertex : Math.max(0, picked);
  return [h('details', { class: 'fold' },
    h('summary', {}, 'Round or chamfer corners'),
    row(`Size (${unitLabel()})`, num(cornerDraft.size, (m) => { cornerDraft.size = m; })),
    row('Corner', select(['all', ...Array.from({ length: n }, (_, i) => String(i))], cornerDraft.vertex === 'all' ? 'all' : String(vertex), (v) => { cornerDraft.vertex = v === 'all' ? 'all' : Number(v); })),
    h('div', { class: 'row' },
      h('button', { title: 'Replace the corner with an arc of this radius', onclick: () => a.cornerRegion(cornerDraft.vertex === 'all' ? 'all' : vertex, cornerDraft.size, 'fillet') }, 'Round'),
      h('button', { title: 'Cut the corner off, this far back along each edge', onclick: () => a.cornerRegion(cornerDraft.vertex === 'all' ? 'all' : vertex, cornerDraft.size, 'chamfer') }, 'Chamfer')),
    h('div', { class: 'note' }, 'A rounded corner is drawn as short straight segments. Needs plain-number vertices.'))];
}

/**
 * Move, copy, rotate and mirror, typed or picked on the canvas. Acts on every selected region; rotate and mirror turn
 * about the selection's centre, the origin, or a base point typed or clicked. Marks and members have moveCopyFold.
 */
const transformDraft = { dx: 0, dy: 0, deg: 90, about: 'centre', ax: 0, ay: 0 };
const aboutOf = () => (transformDraft.about === 'origin' ? { x: 0, y: 0 } : transformDraft.about === 'point' ? { x: transformDraft.ax, y: transformDraft.ay } : undefined);
function regionTransformEditor(r, a) {
  const scope = r.pickedCount > 1 ? `${r.pickedCount} regions` : 'this region';
  return [h('details', { class: 'fold' },
    h('summary', {}, 'Move, copy, rotate, mirror'),
    row(`Move x (${unitLabel()})`, num(transformDraft.dx, (m) => { transformDraft.dx = m; })),
    row(`Move y (${unitLabel()})`, num(transformDraft.dy, (m) => { transformDraft.dy = m; })),
    h('div', { class: 'row' },
      h('button', { onclick: () => a.moveBy(transformDraft.dx, transformDraft.dy, false) }, 'Move'),
      h('button', { onclick: () => a.moveBy(transformDraft.dx, transformDraft.dy, true) }, 'Copy')),
    h('div', { class: 'row' },
      h('button', { title: 'Click a base point on the canvas, then where it goes', onclick: () => pickMove(a, false) }, 'Move by 2 points'),
      h('button', { title: 'Click a base point on the canvas, then where the copy goes', onclick: () => pickMove(a, true) }, 'Copy by 2 points')),
    row('Angle (deg)', plain(transformDraft.deg, (v) => { transformDraft.deg = v; })),
    h('div', { class: 'row' }, h('label', {}, 'About'),
      select(['centre', 'origin', 'point'], transformDraft.about, (v) => { transformDraft.about = v; a.refresh?.(); }),
      h('button', { title: 'Click the base point on the canvas', onclick: () => pickBase(a) }, 'Pick')),
    ...(transformDraft.about === 'point' ? [
      row(`Point x (${unitLabel()})`, num(transformDraft.ax, (m) => { transformDraft.ax = m; })),
      row(`Point y (${unitLabel()})`, num(transformDraft.ay, (m) => { transformDraft.ay = m; }))] : []),
    h('div', { class: 'row' },
      h('button', { onclick: () => a.transform({ rotate_deg: transformDraft.deg, about: aboutOf() }) }, 'Rotate left'),
      h('button', { onclick: () => a.transform({ rotate_deg: -transformDraft.deg, about: aboutOf() }) }, 'Rotate right')),
    h('div', { class: 'row' },
      h('button', { onclick: () => a.transform({ mirror: 'x', about: aboutOf() }) }, 'Mirror left-right'),
      h('button', { onclick: () => a.transform({ mirror: 'y', about: aboutOf() }) }, 'Mirror top-bottom')),
    h('div', { class: 'note' }, `Applies to ${scope}. Rotate and mirror turn about the centre of the selection, the drawing's origin, or a point you type or pick on the canvas (the mirror line passes through it).`))];
}

/** Move or copy a mark or a member, typed or by two points picked on the canvas (#166). Shares the region fold's draft. */
function moveCopyFold(a, what) {
  return h('details', { class: 'fold' },
    h('summary', {}, 'Move or copy'),
    row(`Move x (${unitLabel()})`, num(transformDraft.dx, (m) => { transformDraft.dx = m; })),
    row(`Move y (${unitLabel()})`, num(transformDraft.dy, (m) => { transformDraft.dy = m; })),
    h('div', { class: 'row' },
      h('button', { onclick: () => a.moveBy(transformDraft.dx, transformDraft.dy, false) }, 'Move'),
      h('button', { onclick: () => a.moveBy(transformDraft.dx, transformDraft.dy, true) }, 'Copy')),
    h('div', { class: 'row' },
      h('button', { title: 'Click a base point on the canvas, then where it goes', onclick: () => pickMove(a, false) }, 'Move by 2 points'),
      h('button', { title: 'Click a base point on the canvas, then where the copy goes', onclick: () => pickMove(a, true) }, 'Copy by 2 points')),
    h('div', { class: 'note' }, `Moves ${what}, or adds a copy and selects it.`));
}

/** Click the base point for rotate and mirror on the canvas. */
function pickBase(a) {
  a.pickPoints(1, ([p]) => {
    Object.assign(transformDraft, { about: 'point', ax: p.x, ay: p.y });
    a.refresh?.();
    a.info?.(`Base point set at ${toDisplay(p.x)}, ${toDisplay(p.y)} ${unitLabel()}. Now rotate or mirror.`);
  }, 'Click the base point.');
}

/** Move or copy the selection by two clicked points: from the first to the second. */
function pickMove(a, copy) {
  a.pickPoints(2, ([p, q]) => {
    Object.assign(transformDraft, { dx: q.x - p.x, dy: q.y - p.y });
    a.moveBy(q.x - p.x, q.y - p.y, copy);
  }, `Click the base point, then where it ${copy ? 'is copied to' : 'goes'}.`);
}

/** Depth and repeat of a region: one unit is drawn, repeated at a pitch (brick 210 deep every 220, tile 90 deep on 98). */
function regionRepeatEditor(r, a) {
  const n = r.numbers;
  const len = (field, label, title) => row(label, num(n[field], (m) => a.setRegionNumber(r.index, field, m), { title, placeholder: '-' }));
  const count = (field, label) => row(label, h('input', {
    type: 'number', min: 1, step: 1, value: n[field] ?? '', placeholder: '-',
    onchange: (e) => a.setRegionNumber(r.index, field, e.target.value === '' ? null : parseInt(e.target.value, 10)),
  }));
  const used = Object.values(n).some((v) => v !== null);
  return [h('details', { class: 'fold', open: used },
    h('summary', {}, 'Depth and repeat'),
    len('depth_m', `Depth (${unitLabel()})`, 'How far the unit extends in plan or section'),
    len('repeat_x_m', `Pitch x (${unitLabel()})`, 'Distance between units along x, from start to start'),
    len('repeat_y_m', `Pitch y (${unitLabel()})`, 'Distance between units along y'),
    count('count_x', 'Count x'), count('count_y', 'Count y'),
    len('stagger_x_m', `Stagger x (${unitLabel()})`, 'Shift of each row along x, for bond'),
    h('div', { class: 'note' }, 'The vertices draw one unit; the gap to the next is left empty.'))];
}

/** Classification tags on a region: an override of its material's defaults. */
function regionTagEditor(r, a) {
  const t = r.tags;
  const pick = (label, key, values) => row(label, h('select', { onchange: (e) => a.setRegionTag(r.index, key, e.target.value || null) },
    h('option', { value: '' }, 'from material'), ...values.map((v) => h('option', { value: v, selected: v === t[key] }, v))));
  const barrier = h('div', { class: 'row' }, h('label', {}, 'Barrier'), h('div', {}, ...BARRIERS.map((b) => h('label', { style: 'margin-right:8px;font-size:12px' },
    h('input', { type: 'checkbox', checked: (t.barrier ?? []).includes(b), onchange: (e) => {
      const set = new Set(t.barrier ?? []);
      if (e.target.checked) set.add(b); else set.delete(b);
      a.setRegionTag(r.index, 'barrier', [...set]);
    } }), ` ${b}`))));
  return [h('details', { class: 'fold', open: Object.keys(t).length > 0 || r.outline !== null },
    h('summary', {}, 'Tags and outline'),
    pick('Package', 'package', PACKAGES), barrier, pick('Fire', 'fire_role', FIRE_ROLES), pick('Shearing', 'shearing_layer', SHEARING_LAYERS),
    row('Sequence', h('input', {
      type: 'number', min: 1, max: 99, step: 1, value: t.sequence ?? '', placeholder: 'from material',
      onchange: (e) => a.setRegionTag(r.index, 'sequence', e.target.value === '' ? null : parseInt(e.target.value, 10)),
    })),
    row('Outline (mm)', h('select', { title: 'Pen weight of the region\'s outline in the 2D drawings', onchange: (e) => a.setRegionOutline(r.index, e.target.value === '' ? null : Number(e.target.value)) },
      h('option', { value: '' }, 'from material'), ...PEN_SERIES.map((w) => h('option', { value: w, selected: w === r.outline }, String(w))))),
    h('div', { class: 'note' }, 'A tag or outline weight here overrides the material for this region only.'))];
}

/**
 * Swap a layer for repeating units: pick a preset (brick, block) or edit the sizes. The unit is as thick as the layer
 * and repeats along the wall in plan, up it in section. The joint is empty unless a joint material is chosen.
 */
function layerDetailFold(m, role, bundle, a) {
  const bands = m.layers.filter((l) => l.type !== 'region');
  if (m.stacked || !bands.length) return null;
  const axis = m.plane === 'plan' ? 'plan' : 'section';
  const matSelect = (current, onChange, blank) => h('select', { onchange: (e) => pickMaterial(a, e, (v) => onChange(v || undefined)) },
    materialChoices(bundle.materialIds, bundle.materials, current, { blank }));
  const rows = bands.map((l) => {
    const u = l.unit;
    const preset = u ? (UNIT_PRESETS.find((p) => Math.abs(p[axis][0] - u.depth_m) < 1e-9 && Math.abs(p[axis][1] - u.repeat_m) < 1e-9)?.id ?? 'custom') : 'strip';
    const pick = (id) => {
      if (id === 'strip') { a.setLayerUnit(role, l.key, null); return; }
      const p = UNIT_PRESETS.find((x) => x.id === id);
      const [depth, repeat] = p ? p[axis] : [u?.depth_m ?? 0.1, u?.repeat_m ?? 0.11];
      // a plan detail also gets the courses and a running bond, which the 3D view builds
      const courses = p && axis === 'plan' ? { height_m: p.course[0], course_m: p.course[1], bond: u?.bond ?? 'running' } : {};
      // joints default to the bundle's mortar, when it has one, so the bed joint shows as it would on site
      const mortar = Object.values(bundle.materials).find((mt) => mt.category === 'mortar')?.id;
      const joint = u?.joint_material_id ?? (p && mortar ? mortar : undefined);
      a.setLayerUnit(role, l.key, { ...(u ?? {}), depth_m: depth, repeat_m: repeat, ...courses, joint_material_id: joint });
    };
    const edit = (patch) => a.setLayerUnit(role, l.key, { ...u, ...patch });
    return [
      h('div', { class: 'row' }, h('label', { title: l.name }, `${l.key}. ${l.name || 'layer'}`),
        h('select', { onchange: (e) => pick(e.target.value) },
          h('option', { value: 'strip', selected: preset === 'strip' }, 'strip (simple)'),
          ...UNIT_PRESETS.map((p) => h('option', { value: p.id, selected: preset === p.id }, p.label)),
          h('option', { value: 'custom', selected: preset === 'custom' }, 'custom units'))),
      u ? h('div', { class: 'unitbox' },
        row(`Size (${unitLabel()})`, num(u.depth_m, (v) => edit({ depth_m: v }), { min: 0, title: m.plane === 'plan' ? 'Length of one unit along the wall' : 'Height of one unit' })),
        row(`Pitch (${unitLabel()})`, num(u.repeat_m, (v) => edit({ repeat_m: v }), { min: 0, title: 'Distance from one unit to the next; the joint is pitch minus size' })),
        row('Count', optionalCount(u.count, (v) => edit({ count: v }))),
        row(`Start (${unitLabel()})`, num(u.start_m ?? 0, (v) => edit({ start_m: v === 0 ? undefined : v }))),
        // courses: always listed for a plan detail; setting the course or the bond on a unit with no height gives it a brick's
        axis === 'plan' ? row(`Height (${unitLabel()})`, optionalLength(u.height_m ?? null, (v) => edit({ height_m: v ?? undefined, course_m: v === null ? undefined : u.course_m ?? v, bond: v === null ? undefined : u.bond }), { placeholder: 'full height', title: 'Height of one unit, for the 3D courses (102.5 mm for a brick on its face)' })) : null,
        axis === 'plan' ? row(`Course (${unitLabel()})`, num(u.course_m ?? u.height_m ?? 0.075, (v) => edit({ course_m: v, height_m: u.height_m ?? Math.min(0.065, v) }), { min: 0, title: 'Vertical pitch of the courses; the bed joint is the course pitch minus the height' })) : null,
        axis === 'plan' ? row('Bond', select(['stack', 'running'], u.bond ?? 'stack', (v) => edit({ bond: v, height_m: u.height_m ?? 0.065, course_m: u.course_m ?? 0.075 }), { title: 'Running offsets every second course by half a unit' })) : null,
        row('Unit material', matSelect(u.material_id, (v) => edit({ material_id: v }), 'the layer\'s own')),
        row('Joints', matSelect(u.joint_material_id, (v) => edit({ joint_material_id: v }), 'empty')),
        h('div', { class: 'note' }, `Joint ${toDisplay(Math.max(0, u.repeat_m - u.depth_m))} ${unitLabel()}. ${m.plane === 'plan' ? 'Units run along the wall; the drawing shows the first course, the 3D view all of them.' : 'Units run up the wall.'}`)) : null,
    ];
  });
  return h('details', { class: 'fold', open: bands.some((l) => l.unit) },
    h('summary', {}, 'Layer detail (units)'),
    ...rows.flat(),
    h('div', { class: 'note' }, 'Draw a layer as bricks, blocks or other repeating units instead of a plain strip. For this use only.'));
}

/** A whole number that may be left blank (blank fills the run). */
const optionalCount = (value, onChange) => h('input', {
  type: 'number', min: 1, step: 1, value: value ?? '', placeholder: 'fill',
  onchange: (e) => onChange(e.target.value === '' ? undefined : Math.max(1, parseInt(e.target.value, 10) || 1)),
});

/** Let layers start or finish at different points along the wall: the extension at each end, negative to shorten. */
function layerEndsFold(m, role, a) {
  const bands = m.layers.filter((l) => l.type !== 'region');
  if (m.stacked || !bands.length) return null;
  const optional = (value, onChange, title) => h('input', {
    type: 'text', inputmode: 'decimal', value: value === undefined ? '' : String(toDisplay(value)), placeholder: '0', title,
    onchange: (e) => {
      const raw = e.target.value.trim();
      if (raw === '') { onChange(null); return; }
      const v = parseDimension(raw, { unit: getUnit() });
      if (v === null) { notify(`Could not read "${raw}" as a length.`); return; }
      onChange(v);
    },
  });
  const rows = bands.map((l) => h('div', { class: 'layerend' },
    h('span', { title: l.name }, `${l.key}. ${l.name || 'layer'}`),
    optional(l.ends.near_m, (v) => a.setLayerEnds(role, l.key, { near_m: v }), 'Extension at the origin end; negative shortens'),
    optional(l.ends.far_m, (v) => a.setLayerEnds(role, l.key, { far_m: v }), 'Extension at the far end; negative shortens'),
    h('button', { disabled: l.ends.near_m === undefined && l.ends.far_m === undefined, title: 'Back to the full length', onclick: () => a.setLayerEnds(role, l.key, { near_m: null, far_m: null }) }, '↺')));
  return h('details', { class: 'fold', open: bands.some((l) => l.ends.near_m !== undefined || l.ends.far_m !== undefined) },
    h('summary', {}, 'Layer ends (stagger)'),
    h('div', { class: 'layerend head' }, h('span', {}, ''), h('span', {}, 'origin end'), h('span', {}, 'far end'), h('span', {}, '')),
    ...rows,
    h('div', { class: 'note' }, `Extend (+) or shorten (−) each layer at either end, in ${unitLabel()}, so layers can start and finish at different points. Drag the orange squares on the canvas.`));
}

/** Which point of the profile is the insertion point: its own origin, or a face or centre of one of its layers. */
function insertionPointRow(m, role, a) {
  if (m.stacked || !m.layers.length) return null;
  const ins = m.insertion;
  const layerSel = h('select', { title: 'The layer the insertion point sits on', onchange: (e) => (e.target.value === '' ? a.setMemberInsertion(role, null) : a.setMemberInsertion(role, { layer: Number(e.target.value), at: ins?.at ?? 'left-face' })) },
    h('option', { value: '' }, 'profile origin'),
    ...m.layers.map((l) => h('option', { value: l.key, selected: ins?.layer === l.key }, `${l.key}. ${l.name || 'layer'}`)));
  const atSel = h('select', { disabled: !ins, onchange: (e) => a.setMemberInsertion(role, { layer: ins.layer, at: e.target.value }) },
    ...[['left-face', 'left face'], ['centre', 'centre'], ['right-face', 'right face']].map(([v, label]) => h('option', { value: v, selected: ins?.at === v }, label)));
  return h('div', { class: 'insertion' },
    h('div', { class: 'row' }, h('label', {}, 'Inserted at'), layerSel),
    ins ? h('div', { class: 'row' }, h('label', {}, ''), atSel) : null,
    ins ? h('div', { class: 'note' }, 'The origin sits on that face; the left face is the first layer\'s side.') : null);
}

/** Where each layer of the member's profile starts across its width. Blank follows the layer before it. */
function layerStartsFold(m, role, a) {
  if (m.stacked) return h('div', { class: 'note' }, 'This profile stacks its layers from a face, so layer starts are not set here.');
  if (!m.layers.length) return null;
  const rows = m.layers.map((l) => h('div', { class: 'layerstart' },
    h('span', { title: l.name }, `${l.key}. ${l.name || 'layer'}`),
    h('span', { class: 'meta' }, l.type === 'region' ? 'region' : `${toDisplay(l.thickness)}`),
    optionalLength(l.override ?? null, (v) => a.setLayerStart(role, l.key, v), { placeholder: `${toDisplay(l.natural)}` }),
    h('button', { disabled: l.override === undefined, title: 'Follow the previous layer again', onclick: () => a.setLayerStart(role, l.key, null) }, '↺')));
  return h('details', { class: 'fold', open: m.layers.some((l) => l.override !== undefined) },
    h('summary', {}, 'Layer starts'),
    ...rows,
    h('div', { class: 'note' }, `Distance from the profile's left face (${unitLabel()}). Blank: follows the layer before. Drag the teal diamonds on the canvas to set them.`));
}

/** One axis of a member's insertion point: measured from the origin or from a reference line, with the absolute position shown. */
function insertionRow(axis, m, role, a) {
  const field = `offset_${axis}_m`;
  const picked = m.reference[axis] ?? '';
  const lines = m.lines[axis];
  const unknown = picked && !lines.some((l) => l.id === picked);   // a reference the validator will flag
  return h('div', { class: 'insertion' },
    row(`Insert ${axis} (${unitLabel()})`, num(m[field], (v) => a.moveMember(role, { [field]: v }))),
    h('div', { class: 'row' },
      h('label', {}, 'from'),
      h('select', { title: `Measure this distance from the origin or from a ${axis === 'x' ? 'vertical' : 'horizontal'} reference line`, onchange: (e) => a.setMemberReference(role, axis, e.target.value || null) },
        h('option', { value: '' }, 'origin'),
        ...lines.map((l) => h('option', { value: l.id, selected: l.id === picked }, `${l.label} (${axis} = ${toDisplay(l.offset_m)})`)),
        unknown ? h('option', { value: picked, selected: true }, `${picked} (missing)`) : null)),
    picked ? h('div', { class: 'note' }, `At ${axis} = ${toDisplay(m.absolute[axis])} ${unitLabel()}; follows the line.`) : null);
}

/** A length that may be left blank: blank gives null, otherwise the parsed value in metres. */
const optionalLength = (metres, onChange, attrs = {}) => {
  const shown = metres === null || metres === undefined ? '' : String(toDisplay(metres));
  return h('input', {
    type: 'text', inputmode: 'decimal', value: shown, placeholder: 'not clipped', ...attrs,
    onchange: (e) => {
      const raw = e.target.value.trim();
      if (raw === '') { onChange(null); return; }
      const m = parseDimension(raw, { unit: getUnit() });
      if (m === null) { notify(`Could not read "${raw}" as a length.`); e.target.value = shown; return; }
      onChange(m);
    },
  });
};

const refDraft = { kind: 'level', axis: 'y', offset: 0 };
/** Named lines the drawing is set out from: grid, FFL, level or custom. */
function referenceEditor(pm, a) {
  const rows = pm.referenceLines.map((l, i) => h('div', { class: 'refline' },
    select(REFERENCE_KINDS, l.kind, (v) => a.updateReferenceLine(i, { kind: v })),
    select(AXES, l.axis, (v) => a.updateReferenceLine(i, { axis: v }), { title: 'x: a vertical line at that x. y: a horizontal line at that y.' }),
    num(l.offset_m, (m) => a.updateReferenceLine(i, { offset_m: m }), { title: 'Position' }),
    text(l.name ?? '', (v) => a.updateReferenceLine(i, { name: v.trim() === '' ? undefined : v.trim() }), { placeholder: 'name', title: 'Label; blank uses the kind' }),
    h('button', { title: 'Remove this line', onclick: () => a.removeReferenceLine(i) }, '×')));
  return [h('details', { class: 'fold', open: pm.referenceLines.length > 0 },
    h('summary', {}, 'Reference lines'),
    pm.referenceLines.length ? rows : h('div', { class: 'note' }, `Showing the implied ${pm.impliedLines.join(' and ')} through the origin. Add a line to set your own.`),
    h('div', { class: 'refline add' },   // the same columns as the lines above (#163)
      select(REFERENCE_KINDS, refDraft.kind, (v) => { refDraft.kind = v; }, { title: 'Kind' }),
      select(AXES, refDraft.axis, (v) => { refDraft.axis = v; }, { title: 'x: a vertical line at that x. y: a horizontal line at that y.' }),
      num(refDraft.offset, (m) => { refDraft.offset = m; }, { title: 'Position' }),
      h('button', { onclick: () => a.addReferenceLine({ kind: refDraft.kind, axis: refDraft.axis, offset_m: refDraft.offset }) }, 'Add')),
    h('div', { class: 'note' }, `Offsets are in ${unitLabel()}. Lines are drawn only; they do not change the geometry.`))];
}

/** The part of the detail to show. The 3D view cuts to it and the drawings fade the rest. */
function clipEditor(pm, a) {
  const labels = { x_min_m: 'Left (x min)', x_max_m: 'Right (x max)', y_min_m: 'Bottom (y min)', y_max_m: 'Top (y max)' };
  return [h('details', { class: 'fold', open: !!pm.clip },
    h('summary', {}, 'Clip region'),
    ...CLIP_SIDES.map((side) => row(`${labels[side]}`, optionalLength(pm.clip?.[side], (m) => a.setClip({ [side]: m })))),
    h('div', { class: 'row' },
      h('button', { title: 'Start from the extent of the drawing, then drag the CLIP handles or type values', onclick: () => a.enableClip() }, 'Clip to drawing'),
      h('button', { disabled: !pm.clip, onclick: () => a.setClip({ x_min_m: null, x_max_m: null, y_min_m: null, y_max_m: null }) }, 'Clear')),
    h('div', { class: 'note' }, 'Drag a CLIP handle on the canvas, or type a value. The 3D view and the drawings show only what is inside.'))];
}

/** Properties of the selected line, dimension or note. */
function annotationEditor(n, a) {
  const title = { line: 'Line', arc: 'Arc', circle: 'Circle', dimension: 'Dimension', note: 'Note' }[n.type];
  const out = [h('h3', {}, `${title} ${n.index}`)];
  if (n.type === 'line') {
    out.push(row('Style', select(LINE_STYLES, n.style, (v) => a.updateAnnotation(n.index, { style: v === 'solid' ? undefined : v }))),
      h('div', { class: 'note' }, `${n.points} points. Drag a point to move it.`));
  } else if (n.type === 'arc' || n.type === 'circle') {
    out.push(row('Style', select(LINE_STYLES, n.style, (v) => a.updateAnnotation(n.index, { style: v === 'solid' ? undefined : v }))),
      row(`Radius (${unitLabel()})`, num(n.radius_m, (v) => a.updateAnnotation(n.index, { radius_m: v }), { min: 0 })));
    if (n.type === 'arc') {
      out.push(row('Start (deg)', plain(n.start_deg, (v) => a.updateAnnotation(n.index, { start_deg: v }))),
        row('End (deg)', plain(n.end_deg, (v) => a.updateAnnotation(n.index, { end_deg: v }))),
        h('div', { class: 'note' }, 'Anticlockwise from start to end. Drag a handle to change it.'));
    }
  } else if (n.type === 'dimension') {
    out.push(row(`Length (${unitLabel()})`, h('input', { type: 'text', value: String(Math.round(toDisplay(n.length) * 1000) / 1000), disabled: true })),
      row(`Line offset (${unitLabel()})`, num(n.offset_m, (v) => a.updateAnnotation(n.index, { offset_m: v }))),
      h('div', { class: 'note' }, 'Measured between the two points. A negative offset puts the line on the other side.'));
  } else {
    out.push(row('Text', text(n.text, (v) => a.updateAnnotation(n.index, { text: v }))),
      n.hasLeader ? row('Leader', h('button', { onclick: () => a.updateAnnotation(n.index, { leader_to: undefined }) }, 'Remove leader')) : null);
  }
  out.push(moveCopyFold(a, `the ${title.toLowerCase()}`));
  out.push(h('button', { class: 'danger', onclick: () => a.removeAnnotation(n.index) }, `Delete ${title.toLowerCase()}`));
  return out;
}

/** Edge lengths and rectangle size for the selected region, typed directly (issue #105). */
function dimensionEditor(r, bundle, a) {
  const anchors = bundle.anchors ?? { edge: 'start', rect: 'bottom-left' };
  const out = [];
  if (r.rect) {
    out.push(
      h('h3', {}, 'Size'),
      row(`Width (${unitLabel()})`, num(r.rect.width, (v) => a.setRegionSize(r.index, v, undefined), { disabled: !r.rect.editable, min: 0 })),
      row(`Height (${unitLabel()})`, num(r.rect.height, (v) => a.setRegionSize(r.index, undefined, v), { disabled: !r.rect.editable, min: 0 })),
      row('Resize about', select(['bottom-left', 'bottom-right', 'top-left', 'top-right', 'centre'], anchors.rect, (v) => a.setAnchor('rect', v))),
      r.rect.editable ? null : h('div', { class: 'note' }, 'A vertex is driven by a parameter: unbind it to resize by size.'));
  }
  out.push(h('details', { class: 'fold' },
    h('summary', {}, 'Edge lengths'),
    h('div', { class: 'note' }, 'The edge from each vertex to the next.'),
    ...r.edges.map((e) => row(`Edge ${e.index} (${unitLabel()})`, num(e.length, (v) => a.setEdgeLength(r.index, e.index, v), { disabled: e.bound, min: 0, title: e.bound ? 'An end vertex is driven by a parameter' : undefined }))),
    row('Hold fixed', select(['start', 'end', 'centre'], anchors.edge, (v) => a.setAnchor('edge', v)))));
  return out;
}

function axisCell(value, boundParam, params, onValue, onBind, onUnbind) {
  if (boundParam) {
    return h('div', {}, h('span', { class: 'bound' }, `${boundParam} `), h('span', { class: 'note' }, `= ${toDisplay(value)} `), h('button', { onclick: (e) => { e.stopPropagation(); onUnbind(); } }, 'Unbind'));
  }
  const bind = params.length
    ? h('select', { title: 'Bind to a parameter', onchange: (e) => { if (e.target.value) onBind(e.target.value); } }, h('option', { value: '' }, 'bind…'), options(params))
    : null;
  return h('div', {}, num(value, onValue, { style: 'width:100%' }), bind);
}

function parameterBox(p, bundle, a) {
  const live = bundle.previewValues?.[p.name] ?? p.default;
  const label = h('span', { class: 'note' }, `preview ${live}`);
  const slider = (p.min !== undefined && p.max !== undefined)
    ? h('input', {
      type: 'range', min: p.min, max: p.max, step: (p.max - p.min) / 100, value: live,
      oninput: (e) => { label.textContent = `preview ${e.target.value}`; a.preview(p.name, parseFloat(e.target.value)); },
      onchange: (e) => { if (parseFloat(e.target.value) === p.default) a.preview(p.name, null); },
    })
    : null;
  return h('div', { class: 'param' },
    h('div', { class: 'row' }, h('strong', {}, p.name), h('span', { class: 'note', style: 'margin-left:auto' }, `used by ${p.usedBy}`)),
    row('Default', plain(p.default, (v) => a.updateParameter(p.name, { default: v }))),
    row('Min', plain(p.min, (v) => a.updateParameter(p.name, { min: v }))),
    row('Max', plain(p.max, (v) => a.updateParameter(p.name, { max: v }))),
    slider, slider ? label : null,
    h('div', { class: 'row' },
      h('button', { onclick: async () => {
        const n = await ask('New name', p.name, {
          title: `Rename parameter ${p.name}`, ok: 'Rename', hint: 'snake_case, eg width_m',
          validate: (v) => (!PARAM_NAME.test(v.trim()) ? 'Use lowercase letters, numbers and underscores, starting with a letter.'
            : v.trim() !== p.name && p.siblings?.includes(v.trim()) ? `There is already a parameter ${v.trim()}.` : null),
        });
        if (n && n !== p.name) a.renameParameter(p.name, n);
      } }, 'Rename'),
      h('button', { onclick: () => a.removeParameter(p.name) }, 'Remove')));
}

function newParameterForm(a) {
  // the name on a line of its own, so no placeholder is cut (#163)
  const name = h('input', { type: 'text', placeholder: 'new parameter name, eg width_m', title: 'Name: snake_case', class: 'pname' });
  const def = h('input', { type: 'number', step: 'any', placeholder: 'default', title: 'Default value' });
  const min = h('input', { type: 'number', step: 'any', placeholder: 'min', title: 'Least value' });
  const max = h('input', { type: 'number', step: 'any', placeholder: 'max', title: 'Greatest value' });
  const val = (i) => (i.value === '' ? undefined : parseFloat(i.value));
  return h('div', { class: 'paramnew' }, name, def, min, max, h('button', { onclick: () => a.addParameter(name.value.trim(), { default: val(def), min: val(min), max: val(max) }) }, 'Add'));
}

function conditionEditor(pm, a) {
  const doc = pm.condition;
  return [
    h('div', { class: 'note' }, 'Advisory only: describes where the detail is meant to be used, so the model editor can suggest junctions.'),
    h('div', { class: 'row' },
      h('label', {}, 'Rule'),
      select(['(none)', ...RULES], doc?.rule ?? '(none)', (v) => a.setConditionRule(v === '(none)' ? null : v))),
    doc ? h('div', { class: 'note' }, `${doc.member_count ?? '?'} members: ${(doc.member_kinds ?? []).join(', ')} (kept in step with the members)`) : null,
  ];
}
