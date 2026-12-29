/**
 * entityFields.js — pure description of the editable fields of each entity,
 * with parsing, validation and the path / storey helpers the properties panel
 * needs (#83). No DOM, so it is unit-testable.
 *
 * A spec is { key, label, kind, options?, labels?, hint? } where kind is one of:
 *   'text' | 'ifc' | 'enum' | 'length' | 'number' | 'name'
 */

import { parseDimension } from '../snap/dimension.js';
import { parsePath } from '../loader/loadPath.js';
import { hasEdgeSlopes } from '../geometry/roofSlopes.js';
import { materialOptions } from '../ui/materialNames.js';

export const IFC_ELEMENT_TYPES = [
  'IfcWall', 'IfcWallStandardCase', 'IfcSlab', 'IfcBeam', 'IfcColumn', 'IfcMember',
  'IfcCovering', 'IfcRoof', 'IfcStair', 'IfcRailing', 'IfcFooting', 'IfcPlate', 'IfcBuildingElementProxy',
];

const SWEEP_MODES = ['perpendicular', 'fixed', 'twisted'];
const CAPS = ['flat', 'angled', 'open', 'junction'];

/** Fields of a swept element. The twist rate is only shown for twisted sweeps. */
export function elementFieldSpecs(element, pathData) {
  const specs = [
    { key: 'ifc_type',    label: 'IFC type',    kind: 'ifc' },
    { key: 'description', label: 'Description', kind: 'text' },
    { key: 'sweep_mode',  label: 'Sweep mode',  kind: 'enum', options: SWEEP_MODES },
  ];
  if (element?.sweep_mode === 'twisted') {
    specs.push({ key: 'twist_per_metre', label: 'Twist (deg/m)', kind: 'number' });
  }
  specs.push(
    { key: 'cap_start',    label: 'Start cap',    kind: 'enum', options: CAPS },
    { key: 'cap_end',      label: 'End cap',      kind: 'enum', options: CAPS },
    { key: 'start_offset', label: 'Start offset', kind: 'length', hint: 'Metres removed from the start; negative extends' },
    { key: 'end_offset',   label: 'End offset',   kind: 'length', hint: 'Metres removed from the end; negative extends' },
  );
  // a sloping top (#187): the start/end form is edited here; a plane given by point and normal, or a list, in the JSON
  const top = element?.top;
  const straight = pathData === undefined || isStraightPath(pathData);
  if (straight) {
    if (!top || isStartEndTop(top)) {
      specs.push(
        { key: TOP_START, label: 'Top at start', kind: 'length', optional: true, hint: 'Height of the top above the path start; empty: level at the profile height' },
        { key: TOP_END,   label: 'Top at end',   kind: 'length', optional: true, hint: 'Height of the top above the path end; empty: level at the profile height' },
      );
    }
  } else {
    // one plane through the first and last points is rarely what a bent wall needs (#222)
    const has = isStartEndTop(top);
    specs.push({ key: 'top_bent_note', kind: 'note', text: (has
      ? 'Warning: this wall follows a bent path, but its top is one plane through the path start and end. Check the result. '
      : 'This path is bent, so the start/end top heights are not offered. ')
      + 'Set a sloping top in the JSON as a plane by point and normal, or as a list of planes.' });
    if (has) {
      specs.push(
        { key: TOP_START, label: 'Top at start', kind: 'length', optional: true, readOnly: true, hint: 'Read only on a bent path' },
        { key: TOP_END,   label: 'Top at end',   kind: 'length', optional: true, readOnly: true, hint: 'Read only on a bent path' },
      );
    }
  }
  // a top attached to a slab or roof above (#305) is set in the JSON; the panel says what it is attached to
  if (typeof element?.top_attach === 'string' && element.top_attach) {
    specs.push({ key: 'top_attach_note', kind: 'note', text: `Top attached to the underside of "${element.top_attach}". The wall's top also follows that underside, wherever it is lower than the heights above. Change or remove top_attach in the JSON.` });
  }
  return specs;
}

/**
 * True when a path is one straight leg in plan: only line segments, and every
 * point collinear (extra collinear points allowed). Arcs, splines and closed
 * paths are not straight.
 */
export function isStraightPath(pathData, tol = 1e-6) {
  const segs = pathData?.segments;
  if (!Array.isArray(segs) || !segs.length || pathData.closed) return false;
  const pts = [];
  for (const s of segs) {
    if (s.type !== undefined && s.type !== 'line') return false;
    if (!s.start || !s.end) return false;
    pts.push(s.start, s.end);
  }
  const a = pts[0];
  const b = pts.find(p => Math.hypot(p.x - a.x, p.y - a.y) > tol);
  if (!b) return true;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return pts.every(p => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len <= tol);
}

/** The editor's names for the two heights of an element's start/end top (#187); they are not keys of the entity. */
export const TOP_START = 'top_start_m';
export const TOP_END = 'top_end_m';

/** The fields of an element's ends and top: caps, offsets, top heights and the bent-path note (#187, #222). */
const END_KEYS = new Set(['cap_start', 'cap_end', 'start_offset', 'end_offset', TOP_START, TOP_END, 'top_bent_note', 'top_attach_note']);

/**
 * Split field specs for the properties panel (#270): `ends` go in the Ends and top section, `main` in General.
 * Each keeps the order of `specs`.
 */
export function splitEndFields(specs) {
  return { main: specs.filter((s) => !END_KEYS.has(s.key)), ends: specs.filter((s) => END_KEYS.has(s.key)) };
}

/** True for a top that is one plane in the start/end-height form. */
export function isStartEndTop(top) {
  return !!top && !Array.isArray(top) && typeof top.height_at_start_m === 'number' && typeof top.height_at_end_m === 'number';
}

/** The value a field shows: the entity's own key, or a start/end top height (undefined when there is no top). */
export function fieldValue(entity, key) {
  if (key === TOP_START || key === TOP_END) {
    const top = entity?.top;
    if (!isStartEndTop(top)) return undefined;
    return key === TOP_START ? top.height_at_start_m : top.height_at_end_m;
  }
  return entity?.[key];
}

/** Fields of a slab. material_id is chosen from the project's materials by the panel; thickness and top face set its vertical extent. */
export function slabFieldSpecs(slab) {
  const sloped = hasEdgeSlopes(slab);
  const specs = [
    { key: 'ifc_type',    label: 'IFC type',    kind: 'ifc' },
    { key: 'description', label: 'Description', kind: 'text' },
    { key: 'material_id', label: 'Material',    kind: 'enum', options: null },
    { key: 'thickness_m', label: 'Thickness',   kind: 'length', positive: true, hint: 'Metres, measured down from the top face' },
    sloped
      ? { key: 'elevation_m', label: 'Eaves Z', kind: 'length', hint: 'Height of the top face at the outline (the eaves line)' }
      : { key: 'elevation_m', label: 'Top face Z', kind: 'length', hint: 'Height of the slab top face; defaults to the storey level' },
  ];
  // the slopes of a pitched roof (#338) are set in the JSON; the panel says what they are
  if (sloped) {
    const slopes = slab.edge_slopes_deg.map((v) => (v === null ? 'gable' : `${v}°`)).join(', ');
    specs.push({ key: 'edge_slopes_note', kind: 'note', text: `Pitched roof, with these slopes by boundary edge in path order: ${slopes}. The thickness is measured vertically. Change or remove edge_slopes_deg in the JSON; it needs one value per boundary edge, and follows a boundary node added or removed here.` });
  }
  return specs;
}

/**
 * The specs with material_id offered from the project's materials: by name, in name order, with the id as the value
 * (#178). `labels` maps an option value to the text shown; a value with no label shows as itself.
 *
 * @param {object[]} specs
 * @param {Object<string, { name?: string }>} materials - by id
 */
export function withMaterialOptions(specs, materials = {}) {
  const opts = materialOptions(Object.keys(materials), materials);
  return specs.map((s) => (s.key === 'material_id'
    ? { ...s, options: opts.map((o) => o.value), labels: Object.fromEntries(opts.map((o) => [o.value, o.label])) }
    : s));
}

/**
 * The slab specs when the slab is laid up from a profile (#249 follow-up): the profile's layers decide what is drawn,
 * so material_id is shown read-only, with a note. The schema still requires material_id, so it is kept in the file.
 */
export function withProfileMaterial(specs, profileId) {
  if (!profileId) return specs;
  const out = [];
  for (const s of specs) {
    if (s.key !== 'material_id') { out.push(s); continue; }
    out.push({ ...s, readOnly: true, hint: `Set by the profile ${profileId}: its layers decide the materials drawn` });
    out.push({ kind: 'note', text: `Material set by the profile (${profileId}); see Materials below.` });
  }
  return out;
}

export function storeyFieldSpecs() {
  return [
    { key: 'name', label: 'Name',      kind: 'name' },
    { key: 'z_m',  label: 'Elevation', kind: 'length' },
  ];
}

/**
 * Parse a raw input string for a spec.
 * @returns {{ok:true, value:*}|{ok:false, error:string}}
 */
export function parseFieldValue(spec, raw, { unit = 'mm' } = {}) {
  const text = String(raw ?? '');
  switch (spec.kind) {
    case 'text': return { ok: true, value: text.trim() };
    case 'name': {
      const v = text.trim();
      return v ? { ok: true, value: v } : { ok: false, error: 'A name is required.' };
    }
    case 'ifc': {
      const v = text.trim();
      return /^Ifc[A-Za-z0-9]+$/.test(v) ? { ok: true, value: v } : { ok: false, error: 'An IFC type starts with "Ifc", for example IfcWall.' };
    }
    case 'enum': {
      const v = text.trim();
      if (spec.options && !spec.options.includes(v)) return { ok: false, error: `${spec.label} must be one of ${spec.options.join(', ')}.` };
      return v ? { ok: true, value: v } : { ok: false, error: `${spec.label} is required.` };
    }
    case 'length': {
      if (spec.optional && text.trim() === '') return { ok: true, value: null };
      const m = parseDimension(text, { unit });
      if (m === null) return { ok: false, error: `Could not read "${text}" as a length. Try 250, 0.25m or 100+150.` };
      if (spec.positive && !(m > 0)) return { ok: false, error: `${spec.label} must be greater than zero.` };
      return { ok: true, value: m };
    }
    case 'number': {
      const n = Number(text.trim());
      return text.trim() !== '' && Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: `Could not read "${text}" as a number.` };
    }
    default: return { ok: false, error: 'Unknown field.' };
  }
}

/** A copy of the entity with one field set. */
export function applyFieldValue(entity, key, value) {
  if (key === TOP_START || key === TOP_END) {
    // clearing either height removes the top; setting one on a wall with no top gives a level top at that height
    const { top, ...rest } = entity;
    if (value === null) return rest;
    const was = isStartEndTop(top) ? top : { height_at_start_m: value, height_at_end_m: value };
    return { ...rest, top: { type: 'plane', height_at_start_m: key === TOP_START ? value : was.height_at_start_m,
      height_at_end_m: key === TOP_END ? value : was.height_at_end_m } };
  }
  return { ...entity, [key]: value };
}

// ─── Paths ───────────────────────────────────────────────────────────────────

/**
 * Length and node list of a path. Each node names a segment end it can be
 * edited through: { x, y, z, segIdx, role }. A closed path does not repeat its
 * first node.
 */
export function pathSummary(pathData) {
  const segs = pathData?.segments ?? [];
  if (!segs.length) return { length: 0, nodes: [] };
  let length = 0;
  try {
    const pts = parsePath(pathData).points;
    for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, (pts[i].z ?? 0) - (pts[i - 1].z ?? 0));
  } catch { /* unreadable segment types give length 0 */ }

  const node = (p, segIdx, role) => ({ x: p.x, y: p.y, z: p.z ?? 0, segIdx, role });
  // a spline has no start and end of its own: they are its first and last points
  const startOf = (s) => s.start ?? s.points?.[0];
  const endOf = (s) => s.end ?? s.points?.at(-1);
  const nodes = segs.map((s, i) => node(startOf(s), i, 'start'));
  if (!pathData.closed) nodes.push(node(endOf(segs.at(-1)), segs.length - 1, 'end'));
  return { length, nodes };
}

/**
 * Set one axis of a node, keeping the neighbouring segment end in step.
 * Mutates pathData.
 */
export function setPathNodeAxis(pathData, node, axis, metres) {
  const segs = pathData.segments;
  const { segIdx, role } = node;
  segs[segIdx][role][axis] = metres;
  if (role === 'start') {
    if (segIdx > 0) segs[segIdx - 1].end[axis] = metres;
    else if (pathData.closed) segs.at(-1).end[axis] = metres;
  } else if (segIdx < segs.length - 1) {
    segs[segIdx + 1].start[axis] = metres;
  }
  return pathData;
}

// ─── Storeys ─────────────────────────────────────────────────────────────────

/** Map of storey id to its height up to the next storey (null for the top one). */
export function storeyHeights(storeys) {
  const sorted = [...storeys].sort((a, b) => a.z_m - b.z_m);
  const out = new Map();
  sorted.forEach((s, i) => out.set(s.id, i < sorted.length - 1 ? sorted[i + 1].z_m - s.z_m : null));
  return out;
}
