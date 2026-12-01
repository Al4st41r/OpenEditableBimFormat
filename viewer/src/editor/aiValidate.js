/**
 * aiValidate.js — validate an OEBF bundle in the browser (a port of ifc-tools/src/oebf/validate.py).
 *
 * Problem codes and messages match the Python tool, so the two agree on what is wrong with a bundle.
 * Browser-safe: no Node APIs. The schemas are those in spec/schema/, embedded at build time (the Python tool reads
 * the copies a bundle carries in schema/; they are the same files, so the "schemas-missing" and "schema-unknown"
 * checks have no equivalent here except for a $schema id this build does not know).
 */

import Ajv from 'ajv';
import { isNotFound } from './storageAdapter.js';

const SCHEMA_FILES = import.meta.glob('../../../spec/schema/*.schema.json', { eager: true, import: 'default' });

const ID_PREFIX = 'oebf://schema/0.1/';
const MATERIALS_ID = `${ID_PREFIX}materials`;
const MAX_SCHEMA_ERRORS = 5;     // per file, as in validate.py

/** Folder -> key in model.json that lists its entities (null: not listed in the model). */
const ENTITY_FOLDERS = {
  paths: null, profiles: null, symbols: null, groups: null,
  elements: 'elements', slabs: 'slabs', junctions: 'junctions', arrays: 'arrays',
  grids: 'grids', openings: 'openings', objects: 'objects', details: 'details',
};

/** Folder -> schema name for the entity folders. Junction geometry files share junctions/ (see schemaFor). */
const SCHEMA_BY_FOLDER = {
  paths: 'path', elements: 'element', slabs: 'slab', junctions: 'junction', arrays: 'array', grids: 'grid',
  openings: 'opening', objects: 'object', details: 'detail', profiles: 'profile', symbols: 'symbol', groups: 'group',
};

// ── Schemas ──────────────────────────────────────────────────────────────────

let _ajv = null;
const _validators = new Map();

function getAjv() {
  if (!_ajv) {
    _ajv = new Ajv({ allErrors: true, strict: false });
    for (const schema of Object.values(SCHEMA_FILES)) {
      if (schema?.$id) _ajv.addSchema(schema, schema.$id);
    }
  }
  return _ajv;
}

function getValidator(schemaId) {
  if (_validators.has(schemaId)) return _validators.get(schemaId);
  const ajv = getAjv();
  const fn = ajv.getSchema(schemaId) ?? null;
  _validators.set(schemaId, fn);
  return fn;
}

/** The schema problems of `doc` against a schema id, as "where: message" strings (at most five). */
function schemaProblems(schemaId, doc) {
  const validate = getValidator(schemaId);
  if (!validate) return null;
  if (validate(doc)) return [];
  return (validate.errors ?? []).slice(0, MAX_SCHEMA_ERRORS)
    .map(err => `${err.instancePath || '(root)'}: ${err.message}`);
}

/** The schema `$id` for a bundle path, or null when no schema applies. */
export function schemaFor(path) {
  if (path === 'model.json') return `${ID_PREFIX}model`;
  if (path === 'manifest.json') return `${ID_PREFIX}manifest`;
  if (path === 'materials/library.json') return MATERIALS_ID;
  if (path === 'ifc/mapping.json') return `${ID_PREFIX}ifc-mapping`;
  const m = /^([^/]+)\/[^/]+\.json$/.exec(path);
  if (m && SCHEMA_BY_FOLDER[m[1]]) return `${ID_PREFIX}${SCHEMA_BY_FOLDER[m[1]]}`;
  return null;
}

/** Python-style rendering of a missing value inside a message. */
const py = v => (v === undefined || v === null ? 'None' : String(v));
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const round4 = v => Math.round(v * 1e4) / 1e4;
const stem = path => path.split('/').pop().replace(/\.json$/, '');

/**
 * The problems of one entity file judged on its own: its schema, and (for entity folders) the id matching the file
 * name. Returns [] when there is nothing to check against.
 */
export function validateEntity(path, data) {
  if (!path.endsWith('.json')) return [];
  const out = [];
  const folder = path.split('/')[0];
  const isEntity = path.includes('/') && folder in ENTITY_FOLDERS;
  let id = schemaFor(path);
  if (id && isEntity && isObj(data) && data.type === 'JunctionGeometry') id = `${ID_PREFIX}junction-geometry`;
  if (isEntity) {
    const sid = isObj(data) ? data.$schema : null;
    if (!(typeof sid === 'string' && sid.startsWith('oebf://'))) {
      out.push('$schema: missing "$schema" (expected an oebf:// schema id)');
    }
  }
  if (id) out.push(...(schemaProblems(id, data) ?? []));
  if (isEntity && isObj(data) && data.id !== stem(path)) {
    out.push(`id "${py(data.id)}" does not match the file name "${stem(path)}"`);
  }
  return out;
}

// ── Bundle checks ────────────────────────────────────────────────────────────

function storeyIds(node) {
  const out = new Set();
  if (isObj(node)) {
    if (node.type === 'Storey' && 'id' in node) out.add(node.id);
    for (const child of node.children ?? []) for (const id of storeyIds(child)) out.add(id);
  }
  return out;
}

function outOfRange(value, spec) {
  return ('min' in spec && value < spec.min) || ('max' in spec && value > spec.max);
}

function checkRegionRepeat(region, ri, rel, add) {
  const verts = region.vertices ?? [];
  if (!verts.length || !verts.every(v => isNum(v?.x) && isNum(v?.y))) return;
  const size = {};
  for (const a of ['x', 'y']) {
    const vals = verts.map(v => v[a]);
    size[a] = Math.max(...vals) - Math.min(...vals);
  }
  for (const axis of ['x', 'y']) {
    const pitch = region[`repeat_${axis}_m`];
    const countKey = `count_${axis}`;
    const count = region[countKey] ?? 1;
    if ((pitch === undefined || pitch === null) && countKey in region) {
      add('repeat-pitch-missing', rel, `region ${ri}: count_${axis} needs repeat_${axis}_m`);
    } else if (pitch !== undefined && pitch !== null && count > 1 && pitch < size[axis] - 1e-9) {
      add('repeat-overlap', rel, `region ${ri}: repeat_${axis}_m (${pitch}) is smaller than the unit (${round4(size[axis])} m), so the units overlap`);
    }
  }
  const axis = 'repeat_x_m' in region ? 'x' : 'repeat_y_m' in region ? 'y' : null;
  if (axis && 'depth_m' in region && Math.abs(size[axis] - region.depth_m) > 0.001) {
    add('repeat-depth-mismatch', rel, `region ${ri}: depth_m (${region.depth_m}) does not match the drawn unit size along ${axis} (${round4(size[axis])} m)`);
  }
}

const LAYER_REPEAT_FIELDS = ['depth_m', 'repeat_x_m', 'repeat_y_m', 'offset_x_m', 'offset_y_m'];

function checkLayerRepeat(layer, rel, add) {
  const name = `layer ${py(layer.layer)}`;
  const fields = LAYER_REPEAT_FIELDS.filter(k => k in layer);
  if (!fields.length) return;
  if (layer.type !== 'region') {
    add('layer-repeat-band', rel, `${name}: ${fields.join(', ')} only apply to a region layer (type region); a band layer ignores them`);
    return;
  }
  const depth = layer.depth_m ?? null;
  const pitch = layer.repeat_x_m ?? null;
  if ((depth === null) !== (pitch === null)) {
    add('layer-repeat-incomplete', rel, `${name}: units along the run need both depth_m (the unit's length) and repeat_x_m (the pitch)`);
  } else if (depth !== null && pitch < depth - 1e-9) {
    add('layer-repeat-overlap', rel, `${name}: repeat_x_m (${pitch}) is smaller than the unit's length depth_m (${depth}), so the units overlap`);
  }
  const rows = layer.repeat_y_m;
  const ys = (layer.vertices ?? []).map(v => v?.y);
  if (rows !== undefined && rows !== null && ys.length && ys.every(isNum)) {
    const height = Math.max(...ys) - Math.min(...ys);
    if (rows < height - 1e-9) {
      add('layer-repeat-overlap', rel, `${name}: repeat_y_m (${rows}) is smaller than the unit's height (${round4(height)} m), so the rows overlap`);
    }
  }
}

async function listJsonNames(reader, dir) {
  let entries;
  try { entries = await reader.listDir(dir); }
  catch (err) { if (isNotFound(err)) return []; throw err; }
  return (entries ?? [])
    .map(e => (typeof e === 'string' ? e : e?.name))
    .filter(n => typeof n === 'string' && n.endsWith('.json'))
    .sort();
}

/** Read and parse a JSON file: { doc } or { error: Problem-like code + message }. Missing -> { missing: true }. */
async function load(reader, path) {
  try { return { doc: await reader.readJson(path) }; }
  catch (err) {
    if (isNotFound(err)) return { missing: true };
    return { error: err?.message ?? String(err) };
  }
}

/**
 * Validate a whole bundle. `reader` is { readJson(path), readRaw(path), listDir(dir) } (a storage adapter will do).
 * Returns Problem[] ({ code, path, message }) sorted by path then code, like validate.py.
 */
export async function validateBundle(reader) {
  const problems = [];
  const add = (code, path, message) => problems.push({ code, path: String(path), message });

  // ── required top-level files ──
  const docs = {};
  for (const name of ['manifest.json', 'model.json']) {
    const r = await load(reader, name);
    if (r.missing) add('missing-file', name, 'required file is missing');
    else if (r.error) add('json-invalid', name, r.error);
    else docs[name] = r.doc;
  }
  if (!('model.json' in docs)) return problems;
  const model = docs['model.json'] ?? {};

  const checkSchema = (rel, doc, schemaId) => {
    const found = schemaProblems(schemaId, doc);
    if (found === null) { add('schema-unknown', rel, `no schema "${schemaId}" in this build`); return; }
    for (const m of found) add('schema', rel, m);
  };

  if ('manifest.json' in docs) checkSchema('manifest.json', docs['manifest.json'], `${ID_PREFIX}manifest`);

  // ── entities ──
  const entities = {};
  const payloads = {};
  for (const folder of Object.keys(ENTITY_FOLDERS)) {
    entities[folder] = {};
    payloads[folder] = new Set();
  }
  for (const folder of Object.keys(ENTITY_FOLDERS)) {
    for (const file of await listJsonNames(reader, folder)) {
      const rel = `${folder}/${file}`;
      const id = file.replace(/\.json$/, '');
      const r = await load(reader, rel);
      if (r.missing) continue;
      if (r.error) { add('json-invalid', rel, r.error); continue; }
      const doc = r.doc;
      const sid = isObj(doc) ? doc.$schema : null;
      if (!(typeof sid === 'string' && sid.startsWith('oebf://'))) {
        add('schema-field', rel, 'missing "$schema" (expected an oebf:// schema id)');
      } else {
        checkSchema(rel, doc, sid);
      }
      const docId = isObj(doc) ? doc.id : undefined;
      if (docId !== id) add('id-filename', rel, `id "${py(docId)}" does not match the file name "${id}"`);
      if (isObj(doc) && doc.type === 'JunctionGeometry') payloads[folder].add(id);
      entities[folder][id] = isObj(doc) ? doc : {};
    }
  }

  let materials = {};
  {
    const r = await load(reader, 'materials/library.json');
    if (r.missing) add('missing-file', 'materials/library.json', 'materials library is missing');
    else if (r.error) add('json-invalid', 'materials/library.json', r.error);
    else {
      checkSchema('materials/library.json', r.doc, MATERIALS_ID);
      materials = {};
      for (const m of r.doc?.materials ?? []) materials[m.id] = m;
    }
  }
  const hasMaterials = Object.keys(materials).length > 0;

  // ── ifc/mapping.json (optional) ──
  {
    const r = await load(reader, 'ifc/mapping.json');
    if (r.error) add('json-invalid', 'ifc/mapping.json', r.error);
    else if (isObj(r.doc)) {
      checkSchema('ifc/mapping.json', r.doc, `${ID_PREFIX}ifc-mapping`);
      for (const mid of Object.keys(r.doc.materials ?? {}).sort()) {
        if (hasMaterials && !(mid in materials)) {
          add('material-missing', 'ifc/mapping.json', `mapped material "${mid}" is not in the materials library`);
        }
      }
    }
  }

  // ── model.json registration ──
  for (const [folder, key] of Object.entries(ENTITY_FOLDERS)) {
    if (key === null) continue;
    const listed = new Set(model[key] ?? []);
    const files = new Set(Object.keys(entities[folder]).filter(f => !payloads[folder].has(f)));
    for (const missing of [...listed].filter(x => !files.has(x)).sort()) {
      add('missing-file', 'model.json', `${key} lists "${missing}" but ${folder}/${missing}.json does not exist`);
    }
    for (const extra of [...files].filter(x => !listed.has(x)).sort()) {
      add('unlisted-file', `${folder}/${extra}.json`, `not listed in model.json "${key}"`);
    }
  }

  // Levels: storeys in the hierarchy, plus storey groups.
  const storeys = storeyIds(model.hierarchy);
  for (const [gid, g] of Object.entries(entities.groups)) {
    if (g.ifc_type === 'IfcBuildingStorey' && isNum(g.z_m ?? g.elevation_m)) storeys.add(gid);
  }
  const { paths, profiles, elements, grids, details } = entities;
  const has = (obj, k) => k !== undefined && k !== null && Object.prototype.hasOwnProperty.call(obj, k);
  const matMissing = id => hasMaterials && !has(materials, id);

  // ── profiles, elements, slabs ──
  for (const [pid, p] of Object.entries(profiles)) {
    for (const layer of p.assembly ?? []) {
      checkLayerRepeat(layer, `profiles/${pid}.json`, add);
      const mid = layer.material_id;
      if (mid && matMissing(mid)) add('material-missing', `profiles/${pid}.json`, `layer material "${mid}" is not in the materials library`);
    }
  }
  for (const [eid, e] of Object.entries(elements)) {
    if (!has(paths, e.path_id)) add('path-missing', `elements/${eid}.json`, `path "${py(e.path_id)}" does not exist`);
    if (!has(profiles, e.profile_id)) add('profile-missing', `elements/${eid}.json`, `profile "${py(e.profile_id)}" does not exist`);
  }
  for (const [sid, s] of Object.entries(entities.slabs)) {
    if (!has(paths, s.boundary_path_id)) add('path-missing', `slabs/${sid}.json`, `boundary path "${py(s.boundary_path_id)}" does not exist`);
    if (matMissing(s.material_id)) add('material-missing', `slabs/${sid}.json`, `material "${py(s.material_id)}" is not in the materials library`);
    if (s.profile_id !== undefined) {
      const sp = profiles[s.profile_id];
      if (!has(profiles, s.profile_id)) add('profile-missing', `slabs/${sid}.json`, `profile "${py(s.profile_id)}" does not exist`);
      else if (sp?.profile_type !== 'slab' || !['top-face', 'bottom-face'].includes(sp?.alignment)) add('slab-profile-invalid', `slabs/${sid}.json`, `profile "${py(s.profile_id)}" is not a slab profile aligned to a face (top-face or bottom-face)`);
      else {
        const total = (sp.assembly ?? []).filter((l) => l?.type !== 'region').reduce((n, l) => n + (l?.thickness ?? 0), 0);
        if (Math.abs(total - (s.thickness_m ?? 0)) > 0.001) add('slab-thickness-mismatch', `slabs/${sid}.json`, `thickness_m ${s.thickness_m} differs from the band total ${Math.round(total * 1e6) / 1e6} of profile "${py(s.profile_id)}"`);
      }
    }
  }
  for (const [aid, a] of Object.entries(entities.arrays)) {
    if (!has(paths, a.path_id)) add('path-missing', `arrays/${aid}.json`, `path "${py(a.path_id)}" does not exist`);
    if (!(has(entities.symbols, a.source_id) || has(elements, a.source_id) || has(entities.objects, a.source_id))) {
      add('source-missing', `arrays/${aid}.json`, `source "${py(a.source_id)}" does not exist`);
    }
  }
  for (const [sid, sym] of Object.entries(entities.symbols)) {
    const parts = sym.parts ?? [];
    parts.forEach((part, i) => {
      if (part.material_id && matMissing(part.material_id)) {
        add('material-missing', `symbols/${sid}.json`, `part ${i + 1} uses material "${part.material_id}", which is not in the materials library`);
      }
      if (part.shape === 'box' && !('size_m' in part)) add('part-incomplete', `symbols/${sid}.json`, `part ${i + 1} is a box with no size_m`);
      if (part.shape === 'cylinder' && !(part.radius_m && part.length_m)) {
        add('part-incomplete', `symbols/${sid}.json`, `part ${i + 1} is a cylinder and needs radius_m and length_m`);
      }
    });
    if (sym.geometry_definition === 'parts' && !parts.length) {
      add('part-incomplete', `symbols/${sid}.json`, 'geometry_definition is "parts" but there is no parts list');
    }
  }
  for (const [oid, o] of Object.entries(entities.objects)) {
    const rel = `objects/${oid}.json`;
    const arr = o.array || {};
    if ((arr.count_along ?? 1) * (arr.count_up ?? 1) > 500) {
      add('array-too-large', rel, 'an array of more than 500 instances; use a smaller grid or an Array along a path');
    }
    if (!has(entities.symbols, o.symbol_id)) add('symbol-missing', rel, `symbol "${py(o.symbol_id)}" does not exist`);
    if (!has(elements, o.host_element_id)) add('element-missing', rel, `host element "${py(o.host_element_id)}" does not exist`);
    if (!has(paths, o.path_id)) add('path-missing', rel, `path "${py(o.path_id)}" does not exist`);
    if (o.opening_id && !has(entities.openings, o.opening_id)) add('opening-missing', rel, `opening "${o.opening_id}" does not exist`);
  }
  for (const [gid, g] of Object.entries(entities.groups)) {
    for (const child of g.children ?? []) {
      if (!(has(elements, child) || has(entities.slabs, child) || has(entities.objects, child) || has(entities.groups, child))) {
        add('child-missing', `groups/${gid}.json`, `child "${child}" does not exist`);
      }
    }
  }
  for (const [oid, o] of Object.entries(entities.openings)) {
    if (!has(elements, o.host_element_id)) add('element-missing', `openings/${oid}.json`, `host element "${py(o.host_element_id)}" does not exist`);
    if (!has(paths, o.path_id)) add('path-missing', `openings/${oid}.json`, `path "${py(o.path_id)}" does not exist`);
  }

  // ── details ──
  for (const [did, d] of Object.entries(details)) {
    const rel = `details/${did}.json`;
    const members = d.members ?? [];
    const roles = members.map(m => m.role);
    const dupes = [...new Set(roles.filter(r => roles.filter(x => x === r).length > 1))].sort();
    for (const r of dupes) add('role-duplicate', rel, `role "${py(r)}" is used more than once`);
    for (const m of members) {
      if (!has(profiles, m.profile_id)) {
        add('profile-missing', rel, `member "${py(m.role)}" uses profile "${py(m.profile_id)}", which does not exist`);
      }
    }
    const params = d.parameters ?? {};
    for (const [name, spec] of Object.entries(params)) {
      if ('min' in spec && 'max' in spec && spec.min > spec.max) add('param-min-max', rel, `parameter "${name}": min ${spec.min} is above max ${spec.max}`);
      if ('default' in spec && outOfRange(spec.default, spec)) add('param-default-range', rel, `parameter "${name}": default ${spec.default} is outside its range`);
    }
    (d.geometry?.regions ?? []).forEach((region, ri) => {
      if (matMissing(region.material_id)) add('material-missing', rel, `region ${ri} material "${py(region.material_id)}" is not in the materials library`);
      checkRegionRepeat(region, ri, rel, add);
      (region.vertices ?? []).forEach((v, vi) => {
        for (const axis of ['x', 'y']) {
          const c = v?.[axis];
          if (isObj(c) && !has(params, c.param)) {
            add('param-undeclared', rel, `region ${ri} vertex ${vi} ${axis} uses undeclared parameter "${py(c.param)}"`);
          }
        }
      });
    });
    const cut = d.cut_height_m;
    if (isNum(cut)) {
      const extrusion = d.geometry?.extrusion_m;
      if ((d.plane ?? 'section') !== 'plan') {
        add('cut-height-plane', rel, 'cut_height_m applies to plan details only; a section is cut on its own plane');
      } else if (isNum(extrusion) && cut > extrusion) {
        add('cut-height-range', rel, `cut_height_m (${cut}) is above the top of the detail (extrusion_m ${extrusion}), so nothing is cut`);
      }
    }
    const datum = d.datum ?? {};
    if (datum.kind === 'grid_elevation' && (datum.reference === 'top' || datum.reference === 'bottom')) {
      add('datum-combination', rel, 'datum kind "grid_elevation" only supports reference "elevation"');
    }
    const cond = d.condition ?? {};
    if ('member_count' in cond && cond.member_count !== members.length) {
      add('condition-count', rel, `condition member_count is ${cond.member_count} but the detail has ${members.length} members`);
    }
    if ('member_kinds' in cond) {
      const a = [...cond.member_kinds].sort().join('\u0000');
      const b = members.map(m => m.kind).sort().join('\u0000');
      if (a !== b) add('condition-kinds', rel, 'condition member_kinds does not match the kinds of the members');
    }
  }

  // ── junctions ──
  for (const [jid, j] of Object.entries(entities.junctions)) {
    if (j.type !== 'Junction') continue;
    const rel = `junctions/${jid}.json`;
    const els = j.elements ?? [];
    for (const eid of els) if (!has(elements, eid)) add('element-missing', rel, `element "${eid}" does not exist`);
    if (!(j.priority ?? []).every(x => els.includes(x))) {
      add('priority-subset', rel, "priority lists an element that is not one of the junction's elements");
    }

    const detailId = j.detail_id ?? null;
    if (detailId !== null && !has(details, detailId)) add('detail-missing', rel, `detail "${detailId}" does not exist`);
    const overrides = j.detail_overrides ?? {};
    const hasOverrides = Object.keys(overrides).length > 0;
    if (hasOverrides && detailId === null) {
      add('override-no-detail', rel, 'detail_overrides is set but the junction has no detail_id');
    } else if (hasOverrides && has(details, detailId)) {
      const params = details[detailId].parameters ?? {};
      for (const [name, value] of Object.entries(overrides)) {
        if (!(name in params)) add('override-undeclared', rel, `override "${name}" is not a parameter of detail "${detailId}"`);
        else if (outOfRange(value, params[name])) add('override-range', rel, `override "${name}" = ${value} is outside the range of detail "${detailId}"`);
      }
    }

    const loc = j.location;
    if (loc) {
      const grid = has(grids, loc.grid_id) ? grids[loc.grid_id] : null;
      if (grid === null) {
        add('location-grid', rel, `grid "${py(loc.grid_id)}" does not exist`);
      } else {
        const axes = {};
        for (const a of grid.axes ?? []) axes[a.id] = a;
        const found = [];
        for (const aid of loc.axes ?? []) {
          if (!has(axes, aid)) add('location-axis', rel, `axis "${aid}" is not in grid "${loc.grid_id}"`);
          else found.push(axes[aid]);
        }
        if (found.length === 2 && found[0].direction === found[1].direction) {
          add('location-parallel', rel, `axes "${found[0].id}" and "${found[1].id}" are parallel and do not intersect`);
        }
      }
      if (!storeys.has(loc.level_id)) add('location-level', rel, `level "${py(loc.level_id)}" is not a storey in model.json`);
    }
  }

  return problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/** A stable identity for a problem, to compare before and after an edit. */
export function problemKey(p) {
  return `${p.code}|${p.path}|${p.message}`;
}

/** The problems in `after` that were not in `before`. */
export function newProblems(before, after) {
  const seen = new Set(before.map(problemKey));
  return after.filter(p => !seen.has(problemKey(p)));
}
