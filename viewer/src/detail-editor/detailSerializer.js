/**
 * detailSerializer.js
 *
 * Detail document <-> bundle file text. Writes a stable key order and omits
 * defaults (scale 1, offset 0, empty collections) so per-file git diffs stay
 * small and readable.
 */

import { SCHEMA_ID } from './detailConstants.js';
import { addMember } from './detailDocument.js';

export function slugify(text) {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function uniqueId(base, existing = []) {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/**
 * A new, minimal, valid detail.
 *
 * @param {{ name: string, description: string, plane?: string, members: Array<{kind, profile_id, role?}>, existingIds?: string[] }} spec
 */
export function createDetail({ name, description, plane = 'section', members, existingIds = [] }) {
  const slug = slugify(name);
  if (slug === '') throw new Error('The detail name needs at least one letter or number');
  if (!Array.isArray(members) || members.length < 2) throw new Error('A detail needs at least two members');
  let doc = {
    $schema: SCHEMA_ID,
    id: uniqueId(`detail-${slug}`, existingIds),
    type: 'Detail',
    description,
    members: [],
    datum: { kind: 'storey', reference: 'elevation' },
    plane,
  };
  for (const m of members) doc = addMember(doc, m);
  return doc;
}

const coordOut = (c) => {
  if (typeof c === 'number' || !c || typeof c !== 'object') return c;
  const o = { param: c.param };
  if (c.scale !== undefined && c.scale !== 1) o.scale = c.scale;
  if (c.offset !== undefined && c.offset !== 0) o.offset = c.offset;
  return o;
};

const REGION_FIELDS = ['depth_m', 'repeat_x_m', 'repeat_y_m', 'stagger_x_m', 'count_x', 'count_y', 'priority', 'tags', 'outline_mm', 'stands_for'];

/** Ordered, default-free plain object ready for JSON.stringify. */
export function serializeDetail(doc) {
  const out = { $schema: SCHEMA_ID, id: doc.id, type: 'Detail', description: doc.description };

  if (doc.condition && Object.keys(doc.condition).length > 0) {
    const c = {};
    for (const k of ['rule', 'member_count', 'member_kinds']) if (doc.condition[k] !== undefined) c[k] = structuredClone(doc.condition[k]);
    out.condition = c;
  }

  out.members = (doc.members ?? []).map((m) => {
    const o = {
      role: m.role, kind: m.kind, profile_id: m.profile_id,
      ...(m.drawn_for ? { drawn_for: structuredClone(m.drawn_for) } : {}),
      placement: {
        offset_x_m: m.placement?.offset_x_m, offset_y_m: m.placement?.offset_y_m, rotation_deg: m.placement?.rotation_deg,
      },
    };
    if (m.placement?.reference && Object.keys(m.placement.reference).length) o.placement.reference = structuredClone(m.placement.reference);
    if (m.extent !== undefined) o.extent = m.extent;
    if (m.length_m !== undefined) o.length_m = m.length_m;
    if (m.draw === false) o.draw = false;   // true is the default
    if (m.layer_ends?.length) o.layer_ends = structuredClone(m.layer_ends);
    if (m.insertion) o.insertion = { layer: m.insertion.layer, at: m.insertion.at };
    if (m.layer_units?.length) o.layer_units = structuredClone(m.layer_units);
    if (m.layer_bonds?.length) o.layer_bonds = structuredClone(m.layer_bonds);
    if (m.layer_starts?.length) o.layer_starts = structuredClone(m.layer_starts);
    return o;
  });

  if (doc.datum) out.datum = { kind: doc.datum.kind, reference: doc.datum.reference };
  if (doc.plane !== undefined) out.plane = doc.plane;
  if (doc.cut_height_m !== undefined) out.cut_height_m = doc.cut_height_m;
  if (doc.corner_bond !== undefined) out.corner_bond = doc.corner_bond;
  if (doc.view_direction !== undefined) out.view_direction = doc.view_direction;

  const g = {};
  if (doc.geometry?.extrusion_m !== undefined) g.extrusion_m = doc.geometry.extrusion_m;
  if (doc.geometry?.regions?.length) {
    g.regions = doc.geometry.regions.map((r) => {
      const o = { material_id: r.material_id, vertices: r.vertices.map((v) => ({ x: coordOut(v.x), y: coordOut(v.y) })) };
      // the optional fields, in schema order; priority 0 is the default and is left out
      for (const k of REGION_FIELDS) {
        if (r[k] === undefined || (k === 'priority' && r[k] === 0)) continue;
        if (k === 'tags' && (!r.tags || Object.keys(r.tags).length === 0)) continue;
        o[k] = structuredClone(r[k]);
      }
      return o;
    });
  }
  if (Object.keys(g).length > 0) out.geometry = g;

  if (doc.reference_lines?.length) out.reference_lines = structuredClone(doc.reference_lines);
  if (doc.clip && Object.keys(doc.clip).length) out.clip = structuredClone(doc.clip);
  if (doc.annotations?.length) out.annotations = structuredClone(doc.annotations);

  if (doc.parameters && Object.keys(doc.parameters).length > 0) {
    out.parameters = Object.fromEntries(Object.entries(doc.parameters).map(([k, p]) => {
      const o = { default: p.default };
      if (p.min !== undefined) o.min = p.min;
      if (p.max !== undefined) o.max = p.max;
      return [k, o];
    }));
  }

  if (doc.tags?.length) out.tags = [...doc.tags];
  return out;
}

export const toJsonText = (doc) => JSON.stringify(serializeDetail(doc), null, 2) + '\n';

/** Fill defaults (plane section, scale 1, offset 0) so documents compare by meaning. */
export function normaliseDetail(doc) {
  const d = structuredClone(doc);
  d.plane ??= 'section';
  for (const r of d.geometry?.regions ?? []) {
    for (const v of r.vertices ?? []) {
      for (const axis of ['x', 'y']) {
        if (v[axis] && typeof v[axis] === 'object') v[axis] = { param: v[axis].param, scale: v[axis].scale ?? 1, offset: v[axis].offset ?? 0 };
      }
    }
  }
  return d;
}
