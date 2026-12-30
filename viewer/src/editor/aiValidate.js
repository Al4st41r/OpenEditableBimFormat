/**
 * aiValidate.js — validate an OEBF bundle in the browser (a port of ifc-tools/src/oebf/validate.py, and with the
 * design rules of ifc-tools/src/oebf/rules.py through aiRules.js, so the default matches `oebf check`).
 *
 * Problem codes and messages match the Python tool, so the two agree on what is wrong with a bundle.
 * Browser-safe: no Node APIs. The schemas are those in spec/schema/, embedded at build time (the Python tool reads
 * the copies a bundle carries in schema/; they are the same files, so the "schemas-missing" and "schema-unknown"
 * checks have no equivalent here except for a $schema id this build does not know).
 */

import Ajv from 'ajv';
import { isNotFound } from './storageAdapter.js';
import CODES from '../../../spec/validation-codes.json';
import { isError, formatProblem, pointerToken } from './aiProblems.js';
import { deriveSpaceBoundary } from '../spaces/spaceBoundary.js';
import { isBoundingWall, wallFaceOffsets } from '../spaces/bundleSpaces.js';
import { checkRules } from './aiRules.js';
import { checkMemberOverlaps } from './aiMemberOverlaps.js';
import { checkDetailEnds } from '../detail-editor/detailEnds.js';
import { CONTAINER_TYPES, isContainerIfcType } from '../ifc/ifcSpatial.js';
import { axesProblem } from '../grid/gridAxis.js';
import { hasEdgeSlopes, roofFaces } from '../geometry/roofSlopes.js';
import { schemaId, canonicalSchemaId, isOebfSchemaId } from '../schemaId.js';

export { isError, formatProblem, pointerToken };

const SCHEMA_FILES = import.meta.glob('../../../spec/schema/*.schema.json', { eager: true, import: 'default' });

const MATERIALS_ID = schemaId('materials');
const MAX_SCHEMA_ERRORS = 5;     // per file, as in validate.py

/** Folder -> key in model.json that lists its entities (null: not listed in the model). */
const ENTITY_FOLDERS = {
  paths: null, profiles: null, symbols: null, groups: null,
  elements: 'elements', slabs: 'slabs', junctions: 'junctions', arrays: 'arrays',
  grids: 'grids', openings: 'openings', objects: 'objects', details: 'details', spaces: 'spaces',
};

/** Folder -> schema name for the entity folders. Junction geometry files share junctions/ (see schemaFor). */
const SCHEMA_BY_FOLDER = {
  paths: 'path', elements: 'element', slabs: 'slab', junctions: 'junction', arrays: 'array', grids: 'grid',
  openings: 'opening', objects: 'object', details: 'detail', profiles: 'profile', symbols: 'symbol', groups: 'group',
  spaces: 'space',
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

function getValidator(id) {
  const key = canonicalSchemaId(id);
  if (_validators.has(key)) return _validators.get(key);
  const fn = getAjv().getSchema(key) ?? null;
  _validators.set(key, fn);
  return fn;
}

/** The schema problems of `doc` against a schema id, as { pointer, text } (at most five); null if no such schema. */
function schemaProblemList(id, doc) {
  const validate = getValidator(id);
  if (!validate) return null;
  if (validate(doc)) return [];
  return (validate.errors ?? []).slice(0, MAX_SCHEMA_ERRORS)
    .map(err => ({ pointer: err.instancePath || '', text: `${err.instancePath || '(root)'}: ${err.message}` }));
}

/** The schema problems of `doc` against a schema id, as "where: message" strings (at most five). */
function schemaProblems(id, doc) {
  return schemaProblemList(id, doc)?.map(p => p.text) ?? null;
}

/** The schema `$id` for a bundle path, or null when no schema applies. */
export function schemaFor(path) {
  if (path === 'model.json') return schemaId('model');
  if (path === 'manifest.json') return schemaId('manifest');
  if (path === 'materials/library.json') return MATERIALS_ID;
  if (path === 'ifc/mapping.json') return schemaId('ifc-mapping');
  const m = /^([^/]+)\/[^/]+\.json$/.exec(path);
  if (m && SCHEMA_BY_FOLDER[m[1]]) return schemaId(SCHEMA_BY_FOLDER[m[1]]);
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
  if (id && isEntity && isObj(data) && data.type === 'JunctionGeometry') id = schemaId('junction-geometry');
  if (isEntity) {
    const sid = isObj(data) ? data.$schema : null;
    if (!isOebfSchemaId(sid)) {
      out.push('$schema: missing "$schema" (expected an OEBF schema id)');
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

/** Ids of the hierarchy's spatial containers (#326): nodes of type Site, Building, Facility or FacilityPart. */
function containerIds(node, out = new Set()) {
  if (isObj(node)) {
    if (CONTAINER_TYPES.includes(node.type) && 'id' in node) out.add(node.id);
    for (const child of node.children ?? []) containerIds(child, out);
  }
  return out;
}

/** {entity id: storey id} from the children of each Storey in the hierarchy (the nearest Storey above; first wins). */
function storeyMembers(node, storeyId = null, out = new Map()) {
  if (isObj(node)) {
    const sid = node.type === 'Storey' ? node.id : storeyId;
    for (const child of node.children ?? []) storeyMembers(child, sid, out);
  } else if (typeof node === 'string' && storeyId && !out.has(node)) {
    out.set(node, storeyId);
  }
  return out;
}

/**
 * The walls bounding spaces on a storey (spaces.py space_walls): elements whose ifc_type starts with IfcWall or is
 * IfcCurtainWall, whose parent_group_id is the storey or which the storey lists (hierarchy or storey group).
 */
function spaceWalls(members, elements, paths, profiles, groups, storeyId) {
  const listed = new Set(isObj(groups[storeyId]) ? groups[storeyId].children ?? [] : []);
  const out = [];
  for (const [eid, e] of Object.entries(elements)) {
    if (!isObj(e) || !isBoundingWall(e)) continue;
    if (!(e.parent_group_id === storeyId || members.get(eid) === storeyId || listed.has(eid))) continue;
    const path = paths[e.path_id], profile = profiles[e.profile_id];
    if (!isObj(path) || !isObj(profile)) continue;
    out.push({ id: eid, segments: path.segments ?? [], closed: !!path.closed, ...wallFaceOffsets(profile) });
  }
  return out;
}

function outOfRange(value, spec) {
  return ('min' in spec && value < spec.min) || ('max' in spec && value > spec.max);
}

function checkRegionRepeat(region, ri, rel, add) {
  const at = `/geometry/regions/${ri}`;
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
      add('repeat-pitch-missing', rel, `region ${ri}: count_${axis} needs repeat_${axis}_m`, `${at}/count_${axis}`);
    } else if (pitch !== undefined && pitch !== null && count > 1 && pitch < size[axis] - 1e-9) {
      add('repeat-overlap', rel, `region ${ri}: repeat_${axis}_m (${pitch}) is smaller than the unit (${round4(size[axis])} m), so the units overlap`, `${at}/repeat_${axis}_m`);
    }
  }
  const axis = 'repeat_x_m' in region ? 'x' : 'repeat_y_m' in region ? 'y' : null;
  if (axis && 'depth_m' in region && Math.abs(size[axis] - region.depth_m) > 0.001) {
    add('repeat-depth-mismatch', rel, `region ${ri}: depth_m (${region.depth_m}) does not match the drawn unit size along ${axis} (${round4(size[axis])} m)`, `${at}/depth_m`);
  }
}

const LAYER_REPEAT_FIELDS = ['depth_m', 'repeat_x_m', 'repeat_y_m', 'offset_x_m', 'offset_y_m'];

function checkLayerRepeat(layer, li, rel, add) {
  const at = `/assembly/${li}`;
  const name = `layer ${py(layer.layer)}`;
  const fields = LAYER_REPEAT_FIELDS.filter(k => k in layer);
  if (!fields.length) return;
  if (layer.type !== 'region') {
    add('layer-repeat-band', rel, `${name}: ${fields.join(', ')} only apply to a region layer (type region); a band layer ignores them`, at);
    return;
  }
  const depth = layer.depth_m ?? null;
  const pitch = layer.repeat_x_m ?? null;
  if ((depth === null) !== (pitch === null)) {
    add('layer-repeat-incomplete', rel, `${name}: units along the run need both depth_m (the unit's length) and repeat_x_m (the pitch)`, `${at}/${depth === null ? 'depth_m' : 'repeat_x_m'}`);
  } else if (depth !== null && pitch < depth - 1e-9) {
    add('layer-repeat-overlap', rel, `${name}: repeat_x_m (${pitch}) is smaller than the unit's length depth_m (${depth}), so the units overlap`, `${at}/repeat_x_m`);
  }
  const rows = layer.repeat_y_m;
  const ys = (layer.vertices ?? []).map(v => v?.y);
  if (rows !== undefined && rows !== null && ys.length && ys.every(isNum)) {
    const height = Math.max(...ys) - Math.min(...ys);
    if (rows < height - 1e-9) {
      add('layer-repeat-overlap', rel, `${name}: repeat_y_m (${rows}) is smaller than the unit's height (${round4(height)} m), so the rows overlap`, `${at}/repeat_y_m`);
    }
  }
}

/** A map_conversion needs an x direction and a named projected_crs; wrongly typed values are not judged here. */
function checkGeoreference(georef, add) {
  const conv = isObj(georef) ? georef.map_conversion : null;
  if (!isObj(conv)) return;
  const { x_axis_abscissa: a = 1, x_axis_ordinate: o = 0 } = conv;
  if (a === 0 && o === 0) {
    add('georeference-axis-zero', 'model.json', "map_conversion's x axis (x_axis_abscissa, x_axis_ordinate) has zero length, so there is no x direction",
      '/georeference/map_conversion');
  }
  const crs = georef.projected_crs === undefined ? {} : georef.projected_crs;
  if (isObj(crs) && (crs.name === undefined || crs.name === '')) {
    add('georeference-no-crs', 'model.json', 'georeference has a map_conversion but no projected_crs name, so IFC export leaves the conversion out',
      '/georeference');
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
 * Returns Problem[] ({ code, path, pointer, message, hint, severity }) sorted by path, code and pointer, like
 * `oebf validate --json`. hint and severity come from spec/validation-codes.json; pointer is an RFC 6901 pointer into
 * the file ('' for the whole file).
 *
 * The design rules (tier "rules" in the catalogue: an opening wider than its wall, a detail drawn for another build-up,
 * a membrane that stops at a junction, overlapping detail regions) run too, as `oebf check` (= `oebf validate
 * --rules`), and the browser-only rules region-member-overlap and detail-ends-loose (tier "browser-rules"); pass { rules: false } for the first tier only, as plain `oebf validate`.
 */
export async function validateBundle(reader, { rules = true } = {}) {
  const problems = [];
  const add = (code, path, message, pointer = '') => {
    const entry = CODES.codes[code];
    if (!entry) throw new Error(`problem code "${code}" is not in spec/validation-codes.json`);
    problems.push({ code, path: String(path), pointer, message, hint: entry.hint, severity: entry.severity });
  };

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
  checkGeoreference(model.georeference, add);

  const checkSchema = (rel, doc, sid) => {
    const found = schemaProblemList(sid, doc);
    if (found === null) { add('schema-unknown', rel, `no schema "${sid}" in this build`, '/$schema'); return; }
    for (const m of found) add('schema', rel, m.text, m.pointer);
  };

  if (Object.keys(SCHEMA_FILES).length === 0) add('schemas-missing', 'schema/', 'no schemas are embedded in this build, so files cannot be checked against them');
  if ('manifest.json' in docs) checkSchema('manifest.json', docs['manifest.json'], schemaId('manifest'));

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
      if (!isOebfSchemaId(sid)) {
        add('schema-field', rel, 'missing "$schema" (expected an OEBF schema id)', '/$schema');
      } else {
        checkSchema(rel, doc, sid);
      }
      const docId = isObj(doc) ? doc.id : undefined;
      if (docId !== id) add('id-filename', rel, `id "${py(docId)}" does not match the file name "${id}"`, '/id');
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
      checkSchema('ifc/mapping.json', r.doc, schemaId('ifc-mapping'));
      for (const mid of Object.keys(r.doc.materials ?? {}).sort()) {
        if (hasMaterials && !(mid in materials)) {
          add('material-missing', 'ifc/mapping.json', `mapped material "${mid}" is not in the materials library`, `/materials/${pointerToken(mid)}`);
        }
      }
    }
  }

  // ── model.json registration ──
  for (const [folder, key] of Object.entries(ENTITY_FOLDERS)) {
    if (key === null) continue;
    const listedArr = Array.isArray(model[key]) ? model[key] : [];
    const listed = new Set(listedArr);
    const files = new Set(Object.keys(entities[folder]).filter(f => !payloads[folder].has(f)));
    for (const missing of [...listed].filter(x => !files.has(x)).sort()) {
      add('missing-file', 'model.json', `${key} lists "${missing}" but ${folder}/${missing}.json does not exist`, `/${key}/${listedArr.indexOf(missing)}`);
    }
    for (const extra of [...files].filter(x => !listed.has(x)).sort()) {
      add('unlisted-file', `${folder}/${extra}.json`, `not listed in model.json "${key}"`);
    }
  }

  // Assembly groups (#324): every id model.json lists has a file
  if (Array.isArray(model.groups)) {
    for (const gid of model.groups) {
      if (!Object.prototype.hasOwnProperty.call(entities.groups, gid)) {
        add('missing-file', 'model.json', `groups lists "${gid}" but groups/${gid}.json does not exist`, `/groups/${model.groups.indexOf(gid)}`);
      }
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
    (p.assembly ?? []).forEach((layer, li) => {
      const rel = `profiles/${pid}.json`;
      checkLayerRepeat(layer, li, rel, add);
      const mid = layer.material_id;
      if (mid && matMissing(mid)) add('material-missing', rel, `layer material "${mid}" is not in the materials library`, `/assembly/${li}/material_id`);
      const jid = layer.joint_material_id;
      if (jid && matMissing(jid)) add('material-missing', rel, `layer joint material "${jid}" is not in the materials library`, `/assembly/${li}/joint_material_id`);
    });
  }
  for (const [eid, e] of Object.entries(elements)) {
    if (!has(paths, e.path_id)) add('path-missing', `elements/${eid}.json`, `path "${py(e.path_id)}" does not exist`, '/path_id');
    if (!has(profiles, e.profile_id)) add('profile-missing', `elements/${eid}.json`, `profile "${py(e.profile_id)}" does not exist`, '/profile_id');
    if (typeof e.top_attach === 'string' && e.top_attach) {
      if (e.top_attach === eid) add('top-attach-missing', `elements/${eid}.json`, 'top_attach names the element itself', '/top_attach');
      else if (!has(entities.slabs, e.top_attach) && !has(elements, e.top_attach)) add('top-attach-missing', `elements/${eid}.json`, `top_attach "${e.top_attach}" is neither a slab nor an element of the bundle`, '/top_attach');
    }
  }
  for (const [sid, s] of Object.entries(entities.slabs)) {
    if (!has(paths, s.boundary_path_id)) add('path-missing', `slabs/${sid}.json`, `boundary path "${py(s.boundary_path_id)}" does not exist`, '/boundary_path_id');
    if (hasEdgeSlopes(s) && has(paths, s.boundary_path_id)) {
      let error;
      try { ({ error } = roofFaces(s, paths[s.boundary_path_id])); } catch { /* a malformed path has its own schema problem */ }
      if (error) add('edge-slopes-invalid', `slabs/${sid}.json`, `edge slopes give no roof: ${error}`, '/edge_slopes_deg');
    }
    if (matMissing(s.material_id)) add('material-missing', `slabs/${sid}.json`, `material "${py(s.material_id)}" is not in the materials library`, '/material_id');
    if (s.profile_id !== undefined) {
      const sp = profiles[s.profile_id];
      if (!has(profiles, s.profile_id)) add('profile-missing', `slabs/${sid}.json`, `profile "${py(s.profile_id)}" does not exist`, '/profile_id');
      else if (sp?.profile_type !== 'slab' || !['top-face', 'bottom-face'].includes(sp?.alignment)) add('slab-profile-invalid', `slabs/${sid}.json`, `profile "${py(s.profile_id)}" is not a slab profile aligned to a face (top-face or bottom-face)`, '/profile_id');
      else {
        const total = (sp.assembly ?? []).filter((l) => l?.type !== 'region').reduce((n, l) => n + (l?.thickness ?? 0), 0);
        if (Math.abs(total - (s.thickness_m ?? 0)) > 0.001) add('slab-thickness-mismatch', `slabs/${sid}.json`, `thickness_m ${s.thickness_m} differs from the band total ${Math.round(total * 1e6) / 1e6} of profile "${py(s.profile_id)}"`, '/thickness_m');
      }
    }
  }
  for (const [aid, a] of Object.entries(entities.arrays)) {
    if (!has(paths, a.path_id)) add('path-missing', `arrays/${aid}.json`, `path "${py(a.path_id)}" does not exist`, '/path_id');
    if (!(has(entities.symbols, a.source_id) || has(elements, a.source_id) || has(entities.objects, a.source_id))) {
      add('source-missing', `arrays/${aid}.json`, `source "${py(a.source_id)}" does not exist`, '/source_id');
    }
  }
  for (const [sid, sym] of Object.entries(entities.symbols)) {
    const parts = sym.parts ?? [];
    parts.forEach((part, i) => {
      if (part.material_id && matMissing(part.material_id)) {
        add('material-missing', `symbols/${sid}.json`, `part ${i + 1} uses material "${part.material_id}", which is not in the materials library`, `/parts/${i}/material_id`);
      }
      if (part.shape === 'box' && !('size_m' in part)) add('part-incomplete', `symbols/${sid}.json`, `part ${i + 1} is a box with no size_m`, `/parts/${i}/size_m`);
      if (part.shape === 'cylinder' && !(part.radius_m && part.length_m)) {
        add('part-incomplete', `symbols/${sid}.json`, `part ${i + 1} is a cylinder and needs radius_m and length_m`, `/parts/${i}`);
      }
    });
    if (sym.geometry_definition === 'parts' && !parts.length) {
      add('part-incomplete', `symbols/${sid}.json`, 'geometry_definition is "parts" but there is no parts list', '/parts');
    }
  }
  for (const [oid, o] of Object.entries(entities.objects)) {
    const rel = `objects/${oid}.json`;
    const arr = o.array || {};
    if ((arr.count_along ?? 1) * (arr.count_up ?? 1) > 500) {
      add('array-too-large', rel, 'an array of more than 500 instances; use a smaller grid or an Array along a path', '/array');
    }
    if (!has(entities.symbols, o.symbol_id)) add('symbol-missing', rel, `symbol "${py(o.symbol_id)}" does not exist`, '/symbol_id');
    if (!('position' in o)) {   // a hosted object; a free-standing one (#316) names a position and no host or path
      if (!has(elements, o.host_element_id)) add('element-missing', rel, `host element "${py(o.host_element_id)}" does not exist`, '/host_element_id');
      if (!has(paths, o.path_id)) add('path-missing', rel, `path "${py(o.path_id)}" does not exist`, '/path_id');
    }
    if (o.opening_id && !has(entities.openings, o.opening_id)) add('opening-missing', rel, `opening "${o.opening_id}" does not exist`, '/opening_id');
  }
  // a group's parent may be a storey or a spatial container: a site, building or facility (#326)
  const containers = containerIds(model.hierarchy);
  for (const [gid, g] of Object.entries(entities.groups)) if (isObj(g) && isContainerIfcType(g.ifc_type)) containers.add(gid);
  for (const [gid, g] of Object.entries(entities.groups)) {
    const parent = g.parent_group_id;
    if (parent !== undefined && parent !== null && !storeys.has(parent) && !containers.has(parent)) {
      add('storey-missing', `groups/${gid}.json`, `parent group "${py(parent)}" is not a storey or a site, building or facility in model.json`, '/parent_group_id');
    }
    (g.children ?? []).forEach((child, ci) => {
      // a zone lists spaces, a system may list openings (#325)
      if (!(has(elements, child) || has(entities.slabs, child) || has(entities.objects, child) || has(entities.groups, child)
        || has(entities.spaces, child) || has(entities.openings, child))) {
        add('child-missing', `groups/${gid}.json`, `child "${child}" does not exist`, `/children/${ci}`);
      }
    });
  }
  for (const [oid, o] of Object.entries(entities.openings)) {
    const rel = `openings/${oid}.json`, host = o.host_element_id;
    if ('boundary_path_id' in o) {
      // a slab opening (#258): a closed plan outline through the host slab's depth
      if (!has(entities.slabs, host)) {
        const why = has(elements, host) ? 'is an element, not a slab' : 'does not exist';
        add('slab-missing', rel, `host slab "${py(host)}" ${why}; an opening with a boundary_path_id cuts a slab`, '/host_element_id');
      }
      const bp = has(paths, o.boundary_path_id) ? paths[o.boundary_path_id] : null;
      if (bp === null) add('path-missing', rel, `boundary path "${py(o.boundary_path_id)}" does not exist`, '/boundary_path_id');
      else if (bp?.closed !== true) add('path-not-closed', rel, `boundary path "${py(o.boundary_path_id)}" is not closed, so it gives no outline to cut`, '/boundary_path_id');
      continue;
    }
    if (!has(elements, host)) {
      const why = has(entities.slabs, host) ? ' (it is a slab; a slab opening needs boundary_path_id instead of path_id)' : '';
      add('element-missing', rel, `host element "${py(host)}" does not exist${why}`, '/host_element_id');
    }
    if (!has(paths, o.path_id)) add('path-missing', rel, `path "${py(o.path_id)}" does not exist`, '/path_id');
  }

  // ── spaces (#302): the storey must exist; the boundary is derived from its walls, never stored ──
  {
    const members = storeyMembers(model.hierarchy);
    const plans = new Map();
    for (const [sid, sp] of Object.entries(entities.spaces)) {
      const rel = `spaces/${sid}.json`, storeyId = sp.storey_id, seed = sp.seed;
      if (!storeys.has(storeyId)) {
        add('storey-missing', rel, `storey "${py(storeyId)}" is not a storey in model.json or a storey group`, '/storey_id');
        continue;
      }
      if (!(isObj(seed) && isNum(seed.x) && isNum(seed.y))) continue;   // the schema check reports it
      let status;
      try {
        if (!plans.has(storeyId)) plans.set(storeyId, spaceWalls(members, elements, paths, profiles, entities.groups, storeyId));
        status = deriveSpaceBoundary(plans.get(storeyId), seed).status;
      } catch { continue; }   // a wall that cannot be read is reported on the wall
      if (status === 'not-enclosed') {
        add('space-not-enclosed', rel, `the walls of storey "${storeyId}" do not enclose the seed (${seed.x}, ${seed.y}), so the space has no boundary or area`, '/seed');
      } else if (status === 'seed-in-wall') {
        add('space-seed-in-wall', rel, `the seed (${seed.x}, ${seed.y}) lies inside a wall on storey "${storeyId}"`, '/seed');
      }
    }
  }

  // ── details ──
  for (const [did, d] of Object.entries(details)) {
    const rel = `details/${did}.json`;
    const members = d.members ?? [];
    const roles = members.map(m => m.role);
    const dupes = [...new Set(roles.filter(r => roles.filter(x => x === r).length > 1))].sort();
    for (const r of dupes) add('role-duplicate', rel, `role "${py(r)}" is used more than once`, `/members/${roles.indexOf(r, roles.indexOf(r) + 1)}`);
    members.forEach((m, mi) => {
      if (!has(profiles, m.profile_id)) {
        add('profile-missing', rel, `member "${py(m.role)}" uses profile "${py(m.profile_id)}", which does not exist`, `/members/${mi}/profile_id`);
      }
    });
    const params = d.parameters ?? {};
    for (const [name, spec] of Object.entries(params)) {
      if ('min' in spec && 'max' in spec && spec.min > spec.max) add('param-min-max', rel, `parameter "${name}": min ${spec.min} is above max ${spec.max}`, `/parameters/${pointerToken(name)}`);
      if ('default' in spec && outOfRange(spec.default, spec)) add('param-default-range', rel, `parameter "${name}": default ${spec.default} is outside its range`, `/parameters/${pointerToken(name)}/default`);
    }
    (d.geometry?.regions ?? []).forEach((region, ri) => {
      if (matMissing(region.material_id)) add('material-missing', rel, `region ${ri} material "${py(region.material_id)}" is not in the materials library`, `/geometry/regions/${ri}/material_id`);
      checkRegionRepeat(region, ri, rel, add);
      const stands = region.stands_for;
      if (isObj(stands) && typeof stands.profile_id === 'string' && !has(profiles, stands.profile_id)) {
        add('profile-missing', rel, `region ${ri} stands for a layer of profile "${py(stands.profile_id)}", which does not exist`, `/geometry/regions/${ri}/stands_for/profile_id`);
      }
      (region.vertices ?? []).forEach((v, vi) => {
        for (const axis of ['x', 'y']) {
          const c = v?.[axis];
          if (isObj(c) && !has(params, c.param)) {
            add('param-undeclared', rel, `region ${ri} vertex ${vi} ${axis} uses undeclared parameter "${py(c.param)}"`, `/geometry/regions/${ri}/vertices/${vi}/${axis}/param`);
          }
        }
      });
    });
    const cut = d.cut_height_m;
    if (isNum(cut)) {
      const extrusion = d.geometry?.extrusion_m;
      if ((d.plane ?? 'section') !== 'plan') {
        add('cut-height-plane', rel, 'cut_height_m applies to plan details only; a section is cut on its own plane', '/cut_height_m');
      } else if (isNum(extrusion) && cut > extrusion) {
        add('cut-height-range', rel, `cut_height_m (${cut}) is above the top of the detail (extrusion_m ${extrusion}), so nothing is cut`, '/cut_height_m');
      }
    }
    const datum = d.datum ?? {};
    if (datum.kind === 'grid_elevation' && (datum.reference === 'top' || datum.reference === 'bottom')) {
      add('datum-combination', rel, 'datum kind "grid_elevation" only supports reference "elevation"', '/datum/reference');
    }
    const cond = d.condition ?? {};
    if ('member_count' in cond && cond.member_count !== members.length) {
      add('condition-count', rel, `condition member_count is ${cond.member_count} but the detail has ${members.length} members`, '/condition/member_count');
    }
    if ('member_kinds' in cond) {
      const a = [...cond.member_kinds].sort().join('\u0000');
      const b = members.map(m => m.kind).sort().join('\u0000');
      if (a !== b) add('condition-kinds', rel, 'condition member_kinds does not match the kinds of the members', '/condition/member_kinds');
    }
  }

  // ── junctions ──
  for (const [jid, j] of Object.entries(entities.junctions)) {
    if (j.type !== 'Junction') continue;
    const rel = `junctions/${jid}.json`;
    const els = j.elements ?? [];
    // a junction may join a slab too: a wall on a slab, a floor bearing on a wall (#310)
    els.forEach((eid, i) => { if (!has(elements, eid) && !has(entities.slabs, eid)) add('element-missing', rel, `element "${eid}" does not exist`, `/elements/${i}`); });
    if (!(j.priority ?? []).every(x => els.includes(x))) {
      add('priority-subset', rel, "priority lists an element that is not one of the junction's elements", '/priority');
    }

    const detailId = j.detail_id ?? null;
    if (detailId !== null && !has(details, detailId)) add('detail-missing', rel, `detail "${detailId}" does not exist`, '/detail_id');
    const overrides = j.detail_overrides ?? {};
    const hasOverrides = Object.keys(overrides).length > 0;
    if (hasOverrides && detailId === null) {
      add('override-no-detail', rel, 'detail_overrides is set but the junction has no detail_id', '/detail_overrides');
    } else if (hasOverrides && has(details, detailId)) {
      const params = details[detailId].parameters ?? {};
      for (const [name, value] of Object.entries(overrides)) {
        if (!(name in params)) add('override-undeclared', rel, `override "${name}" is not a parameter of detail "${detailId}"`, `/detail_overrides/${pointerToken(name)}`);
        else if (outOfRange(value, params[name])) add('override-range', rel, `override "${name}" = ${value} is outside the range of detail "${detailId}"`, `/detail_overrides/${pointerToken(name)}`);
      }
    }

    const loc = j.location;
    if (loc) {
      const grid = has(grids, loc.grid_id) ? grids[loc.grid_id] : null;
      if (grid === null) {
        add('location-grid', rel, `grid "${py(loc.grid_id)}" does not exist`, '/location/grid_id');
      } else {
        const axes = {};
        for (const a of Array.isArray(grid.axes) ? grid.axes : []) if (isObj(a) && typeof a.id === 'string') axes[a.id] = a;
        const found = [];
        (Array.isArray(loc.axes) ? loc.axes : []).forEach((aid, i) => {
          if (typeof aid !== 'string' || !has(axes, aid)) add('location-axis', rel, `axis "${aid}" is not in grid "${loc.grid_id}"`, `/location/axes/${i}`);
          else found.push(axes[aid]);
        });
        const problem = found.length === 2 ? axesProblem(found[0], found[1]) : null;
        if (problem?.endsWith('are parallel and do not intersect')) {
          add('location-parallel', rel, `axes "${found[0].id}" and "${found[1].id}" are parallel and do not intersect`, '/location/axes');
        } else if (problem) {
          add('location-axes', rel, problem, '/location/axes');
        }
      }
      if (!storeys.has(loc.level_id)) add('location-level', rel, `level "${py(loc.level_id)}" is not a storey in model.json`, '/location/level_id');
    }
  }

  // ── design rules (#286): on the entities as read; each rule skips what it cannot judge ──
  if (rules) {
    const { paths: p, profiles: pr, elements: el, slabs, junctions, details: de, openings } = entities;
    checkRules({ paths: p, profiles: pr, elements: el, slabs, junctions, details: de, openings, materials }, add);
    // tier "browser-rules": needs the JS member geometry, so oebf check has no twin (#294)
    try {
      checkMemberOverlaps({ profiles: pr, details: de, materials }, add);
    } catch {
      // malformed data the first tier reports
    }
    try {
      checkDetailEnds({ profiles: pr, details: de }, add);
    } catch {
      // malformed data the first tier reports
    }
  }

  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  return problems.sort((a, b) => cmp(a.path, b.path) || cmp(a.code, b.code) || cmp(a.pointer, b.pointer));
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

/** The report `oebf validate --json` prints: counts by severity, and the problems. */
export function toJsonReport(problems, bundle = '') {
  const errors = problems.filter(isError).length;
  return { bundle, ok: errors === 0, errors, warnings: problems.length - errors, problems };
}
