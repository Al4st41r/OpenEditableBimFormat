/**
 * detailStore.js
 *
 * Everything the detail editor page reads from and writes to a bundle, through
 * the editor's storage adapter (readJson / writeJson / listDir), so one code
 * path serves file-system bundles and in-memory ones.
 */

import { validateDetail } from './detailValidate.js';
import { serializeDetail } from './detailSerializer.js';
import { listLevels, withStoreyGroups, loadStoreyGroups } from '../detail/levelResolver.js';
import { parsePath } from '../loader/loadPath.js';
import { pathPolyline, surveyRoofFields } from '../detail/junctionSurvey.js';
import { drawnFor } from '../editor/aiRules.js';
import { looseEnds } from './detailEnds.js';
import { readJsonOr } from '../editor/storageAdapter.js';
import { resolveTopAttach } from '../geometry/topAttach.js';

export class DetailSaveError extends Error {
  constructor(messages) {
    super(`Detail not saved: ${messages.slice(0, 3).map((m) => m.message).join('; ')}${messages.length > 3 ? ` (and ${messages.length - 3} more)` : ''}`);
    this.name = 'DetailSaveError';
    this.messages = messages;
  }
}

async function readAll(adapter, ids, pathFor, what, warnings) {
  const out = [];
  for (const id of ids) {
    try { out.push(await adapter.readJson(pathFor(id))); }
    catch (err) { warnings.push(`${what} "${id}" could not be read: ${err.message}`); }
  }
  return out;
}

/**
 * @returns {Promise<{ mode: 'adapter', projectName: string, details: object[], detailIds: string[],
 *   profiles: Object<string, object>, profileIds: string[], materials: Object<string, object>, materialIds: string[],
 *   junctions: object[], elements: Object<string, object>, grids: object[], levels: Array<{id, elevation}>,
 *   elementPaths: Object<string, Array<{x, y, z}>>, slabs: object[], survey: { elements: object[], profiles: object },
 *   warnings: string[] }>}
 *   survey: elements and slabs with their polylines, and profile widths and heights, as junctionSurvey.js takes
 *   them, to place section junctions that have no location (junctionPosition.js)
 *   slabs: every slab in model.slabs, as the model viewer reads them (loadDetails.js), so a detail whose datum is
 *   "bottom" (measured from the slab under its storey: detail/datum.js) can be placed to draw the walls' tops (#257)
 *   elements: by id, each with its attached top resolved into `top` (#305, #393). For drawing only: they must never be
 *   written back to the bundle
 */
export async function loadDetailContext(adapter) {
  const warnings = [];
  const model = await adapter.readJson('model.json');

  let projectName = adapter.name ?? 'Untitled';
  try { projectName = (await adapter.readJson('manifest.json')).project_name ?? projectName; } catch { /* optional */ }

  const details = await readAll(adapter, model.details ?? [], (id) => `details/${id}.json`, 'Detail', warnings);

  const profiles = {};
  const profileFiles = (await adapter.listDir('profiles')).filter((n) => n.endsWith('.json'));
  for (const name of profileFiles) {
    const id = name.replace(/\.json$/, '');
    try { profiles[id] = await adapter.readJson(`profiles/${name}`); }
    catch (err) { warnings.push(`Profile "${id}" could not be read: ${err.message}`); }
  }

  const materials = {};
  try {
    for (const m of (await adapter.readJson('materials/library.json')).materials ?? []) materials[m.id] = m;
  } catch (err) { warnings.push(`Materials library could not be read: ${err.message}`); }

  // Symbols are found by listing the folder: they are not registered in model.json
  const symbols = {};
  try {
    for (const name of (await adapter.listDir('symbols')).filter((n) => n.endsWith('.json'))) {
      try { symbols[name.replace(/\.json$/, '')] = await adapter.readJson(`symbols/${name}`); }
      catch (err) { warnings.push(`Symbol "${name}" could not be read: ${err.message}`); }
    }
  } catch { /* no symbols folder */ }

  const junctions = await readAll(adapter, model.junctions ?? [], (id) => `junctions/${id}.json`, 'Junction', warnings);
  const elements = Object.fromEntries(
    (await readAll(adapter, model.elements ?? [], (id) => `elements/${id}.json`, 'Element', warnings)).map((e) => [e.id, e]));
  // tops attached to what is above (#305, #393), as loadDetails.js resolves them for the model
  for (const e of Object.values(elements)) {
    elements[e.id] = await resolveTopAttach(e, (p) => adapter.readJson(p), { warn: (m) => warnings.push(m) });
  }

  // What assigning a detail to a junction needs: the grids, the levels, and where each element runs.
  const grids = await readAll(adapter, model.grids ?? [], (id) => `grids/${id}.json`, 'Grid', warnings);
  const elementPaths = {};
  const surveyElements = [];
  const surveyed = (e, path) => ({ id: e.id, ifc_type: e.ifc_type, profile_id: e.profile_id ?? null, points: pathPolyline(path), ...(e.top_attach ? { top_attach: e.top_attach } : {}) });
  for (const el of Object.values(elements)) {
    try {
      const path = await adapter.readJson(`paths/${el.path_id}.json`);
      elementPaths[el.id] = parsePath(path).points;
      surveyElements.push(surveyed(el, path));
    } catch (err) { warnings.push(`Path of element "${el.id}" could not be read: ${err.message}`); }
  }
  const slabs = await readAll(adapter, model.slabs ?? [], (id) => `slabs/${id}.json`, 'Slab', warnings);
  for (const s of slabs) {
    try {
      const path = await adapter.readJson(`paths/${s.boundary_path_id}.json`);
      surveyElements.push({ ...surveyed(s, path), ifc_type: s.ifc_type ?? 'IfcSlab', elevation_m: s.elevation_m, thickness_m: s.thickness_m, boundary_path_id: s.boundary_path_id, ...surveyRoofFields(s, path) });
    } catch (err) { warnings.push(`Boundary of slab "${s.id}" could not be read: ${err.message}`); }
  }
  const surveyProfiles = Object.fromEntries(Object.entries(profiles).map(([id, p]) => [id, { width: p?.width, height: p?.height_limit_m }]));

  return {
    mode: 'adapter', projectName, details, detailIds: details.map((d) => d.id),
    profiles, profileIds: Object.keys(profiles), materials, materialIds: Object.keys(materials),
    junctions, elements, grids, elementPaths, slabs, symbols, warnings,
    survey: { elements: surveyElements, profiles: surveyProfiles },
    levels: listLevels(withStoreyGroups(model, await loadStoreyGroups((p) => adapter.readJson(p), model))),
  };
}

/**
 * The document with `record(profile, held)` applied to each member and each region's stands_for whose profile is known:
 * `held` is the object that carries drawn_for, `member` its index (null for a region). The same document when nothing
 * changes.
 */
function withRecords(doc, profiles, record) {
  if (!profiles) return doc;
  let changed = false;
  const stamp = (held, member) => {
    const profile = profiles[held.profile_id];
    if (!profile || typeof profile !== 'object') return held;
    try {
      const next = record(profile, held, member);
      if (next === null || JSON.stringify(next) === JSON.stringify(held.drawn_for)) return held;
      changed = true;
      return { ...held, drawn_for: next };
    } catch { return held; }
  };
  const members = Array.isArray(doc.members) ? doc.members.map(stamp) : doc.members;
  const regions = doc.geometry?.regions?.map((r) => {
    if (!r?.stands_for) return r;
    const stands = stamp(r.stands_for, null);
    return stands === r.stands_for ? r : { ...r, stands_for: stands };
  });
  if (!changed) return doc;
  return { ...doc, members, ...(regions ? { geometry: { ...doc.geometry, regions } } : {}) };
}

/**
 * The detail with a profile record (drawn_for, #300) on each member and each region's stands_for that has none. A record
 * already there is kept, even when its profile has changed since: only markChecked renews it (#343). A member without
 * one whose layer_ends no longer meet the other members' layers (looseEnds) is not stamped, so that warning stays.
 */
export function stampDrawnFor(doc, profiles) {
  let loose = null;
  return withRecords(doc, profiles, (profile, held, member) => {
    if (held.drawn_for !== undefined) return null;
    if (member !== null) {
      loose ??= looseEnds(doc, profiles);
      if (loose[member]?.length) return null;
    }
    return drawnFor(profile);
  });
}

/** The detail checked against its profiles as they are now: every member and stands_for records them (#343). */
export const markChecked = (doc, profiles) => withRecords(doc, profiles, (profile) => drawnFor(profile));

/**
 * Validate and write details/<id>.json, and add the id to model.details when
 * it is not listed yet. Nothing is written if validation fails.
 *
 * A member or stands_for with no profile record is given one (stampDrawnFor, #300); saving keeps a record that no longer
 * matches its profile, so the warning stays until the detail is marked as checked (#343).
 *
 * @param {{ profileIds?: string[], materialIds?: string[], profiles?: Object<string, object> }} [validationCtx]
 * @returns {Promise<{ path: string, modelUpdated: boolean }>}
 */
export async function saveDetail(adapter, doc, validationCtx) {
  const messages = validateDetail(doc, validationCtx);
  if (messages.length > 0) throw new DetailSaveError(messages);

  const path = `details/${doc.id}.json`;
  await adapter.writeJson(path, serializeDetail(stampDrawnFor(doc, validationCtx?.profiles)));

  const model = await adapter.readJson('model.json');
  let modelUpdated = false;
  if (!Array.isArray(model.details) || !model.details.includes(doc.id)) {
    model.details = [...(model.details ?? []), doc.id];
    await adapter.writeJson('model.json', model);
    modelUpdated = true;
  }
  return { path, modelUpdated };
}

/**
 * Write a profile saved in the profile editor into a bundle: its JSON, its SVG, and the materials it added merged
 * into materials/library.json (materials already there are kept as they are). Used by the 3D editor and by the detail
 * editor for a bundle it can write (#143). A library that cannot be read is an error, never a fresh library.
 *
 * @param {object} adapter - FsaAdapter, MemoryAdapter or ServerAdapter
 * @param {{ id: string, json: object, svg?: string, newMaterials?: object[] }} saved
 */
export async function saveProfileEdit(adapter, { id, json, svg, newMaterials = [] }) {
  await adapter.writeJson(`profiles/${id}.json`, json);
  if (svg && adapter.writeRaw) await adapter.writeRaw(`profiles/${id}.svg`, svg);
  await saveNewMaterials(adapter, newMaterials);
}

/**
 * Change one material in materials/library.json: `change(material)` returns the material to keep (#269: its opacity).
 * A material that is not in the library is an error. Returns the changed material.
 *
 * @param {object} adapter
 * @param {string} id
 * @param {(material: object) => object} change
 */
export async function saveMaterialEdit(adapter, id, change) {
  const lib = await adapter.readJson('materials/library.json');
  const i = (lib.materials ?? []).findIndex((m) => m.id === id);
  if (i < 0) throw new Error(`${id} is not in the materials library`);
  const material = change(lib.materials[i]);
  lib.materials = lib.materials.map((m, k) => (k === i ? material : m));
  await adapter.writeJson('materials/library.json', lib);
  return material;
}

/**
 * Add materials to materials/library.json (ones already there are kept as they are, and a material whose id is taken is
 * left out). A library that cannot be read is an error, never a fresh library; a bundle with no library gets one.
 *
 * @returns {Promise<object[]>} the materials that were added
 */
export async function saveNewMaterials(adapter, newMaterials) {
  if (!newMaterials.length) return [];
  const lib = await readJsonOr(adapter, 'materials/library.json', { $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/materials.schema.json', materials: [] });
  const have = new Set((lib.materials ?? []).map((m) => m.id));
  const added = newMaterials.filter((m) => !have.has(m.id));
  lib.materials = [...(lib.materials ?? []), ...added];
  await adapter.writeJson('materials/library.json', lib);
  return added;
}
