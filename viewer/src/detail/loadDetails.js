/**
 * loadDetails.js
 *
 * Shared by every bundle loader (FSA directory, .oebfz archive, editor
 * adapter): loads model.details and, for each junction that references a
 * detail, attaches
 *
 *   junction.detailGeometry   junction-geometry built from the detail
 *   junction.detailWarnings   parameter warnings (only when there are some)
 *
 * Failures never throw. A missing detail, path or location is reported with
 * console.warn and that junction renders without detail geometry, matching how
 * the other loaders degrade ("a partial scene is better than a blank one").
 */

import { parsePath } from '../loader/loadPath.js';
import { detailToGeometry } from './detailToGeometry.js';
import { withStoreyGroups, loadStoreyGroups } from './levelResolver.js';
import { cornerContext } from './cornerContext.js';
import { resolveTopAttach } from '../geometry/topAttach.js';

/**
 * The Detail entities of model.details, in order. One that cannot be read is skipped with a warning.
 * @param {(relativePath: string) => object|Promise<object>} readJson
 * @param {object} model - parsed model.json
 * @returns {Promise<object[]>}
 */
export async function readDetails(readJson, model) {
  const details = [];
  for (const id of (model.details ?? [])) {
    try {
      const detail = await readJson(`details/${id}.json`);
      details.push(detail.id ? detail : { ...detail, id });
    } catch (err) {
      console.warn(`[OEBF] Skipping detail ${id}: ${err.message}`);
    }
  }
  return details;
}

/**
 * What junctionBonds needs to take the layer ends at a corner from its detail (#206): the details, and the profiles
 * their members use (those the elements already use are not read again). Never throws.
 * @param {(relativePath: string) => object|Promise<object>} readJson
 * @param {object} model
 * @param {Map<string, object>} known - profile entities already read, by id
 * @returns {Promise<{details: object[], profiles: Map<string, object>}>}
 */
export async function detailContext(readJson, model, known = new Map()) {
  const details = await readDetails(readJson, model);
  const profiles = new Map(known);
  for (const id of new Set(details.flatMap((d) => (d.members ?? []).map((m) => m.profile_id)))) {
    if (!id || profiles.has(id)) continue;
    try { profiles.set(id, await readJson(`profiles/${id}.json`)); } catch { /* the detail's ends are then not used */ }
  }
  return { details, profiles };
}

/**
 * @param {object} args
 * @param {(relativePath: string) => object|Promise<object>} args.readJson
 * @param {object} args.model - parsed model.json
 * @param {object[]} args.junctions - mutated: detailGeometry / detailWarnings added
 * @param {object[]} args.grids - parsed grid entities
 * @param {object[]} [args.details] - the details, when already read (readDetails); else they are read here
 * @returns {Promise<object[]>} the loaded Detail entities
 */
export async function loadDetails({ readJson, model, junctions, grids, details: preread }) {
  // Levels: the hierarchy's storeys, plus storey groups for bundles made in the editor.
  const levelModel = withStoreyGroups(model, await loadStoreyGroups(readJson, model));

  const details = preread ?? await readDetails(readJson, model);
  const byId = new Map(details.map((d) => [d.id, d]));

  // Slabs are only needed to resolve a "bottom" datum.
  let slabs;
  if (details.some((d) => d.datum?.reference === 'bottom')) {
    slabs = [];
    for (const id of (model.slabs ?? [])) {
      try { slabs.push(await readJson(`slabs/${id}.json`)); }
      catch (err) { console.warn(`[OEBF] Skipping slab ${id}: ${err.message}`); }
    }
  }

  const elementCache = new Map(); // elementId -> Promise<element>
  const elementFor = (elementId) => {
    if (!elementCache.has(elementId)) elementCache.set(elementId, (async () => resolveTopAttach(await readJson(`elements/${elementId}.json`), readJson))());   // #305
    return elementCache.get(elementId);
  };
  const pathCache = new Map(); // elementId -> Promise<points>
  const pointsFor = (elementId) => {
    if (!pathCache.has(elementId)) {
      pathCache.set(elementId, (async () => {
        const element = await elementFor(elementId);
        const pathData = await readJson(`paths/${element.path_id}.json`);
        return parsePath(pathData).points;
      })());
    }
    return pathCache.get(elementId);
  };

  /**
   * A wall with no top of its own stands at its profile's height_limit_m (profileSweepHeight): give it that as a level
   * top, so the regions of a plan detail placed on it stop there too rather than rising the full extrusion_m (#266).
   * Plan details only: a section draws its regions at their true heights, and a roof or floor may sit on the wall,
   * so there only an element's own `top` cuts them (#370).
   */
  const withProfileTop = async (element) => {
    if (element?.top || !element?.profile_id) return element;
    try {
      const profile = await profileFor(element.profile_id);
      const h = profile?.height_limit_m;
      return typeof h === 'number' && h > 0 ? { ...element, top: { height_at_start_m: h, height_at_end_m: h } } : element;
    } catch {
      return element;
    }
  };

  const profileCache = new Map(); // profileId -> Promise<profile>
  const profileFor = (profileId) => {
    if (!profileCache.has(profileId)) profileCache.set(profileId, readJson(`profiles/${profileId}.json`));
    return profileCache.get(profileId);
  };

  // A plan detail at a corner is placed by the walls it joins (#207): the two walls as junctionBonds sees them, and the
  // profiles the detail's members use. Null (the frame then follows the primary member) when any of it cannot be read.
  const cornerFor = async (detail, junction) => {
    if ((detail.plane ?? 'section') !== 'plan' || (junction.rule !== 'butt' && junction.rule !== 'mitre')) return null;
    if (!Array.isArray(junction.elements) || junction.elements.length !== 2) return null;
    // read what cornerContext needs first: it is synchronous, shared with the workspace's wall tops (#274)
    const elements = new Map(), points = new Map(), profiles = new Map();
    try {
      for (const id of junction.elements) {
        const element = await elementFor(id);
        elements.set(id, element);
        points.set(id, await pointsFor(id));
        profiles.set(element.profile_id, await profileFor(element.profile_id));
      }
      for (const m of detail.members ?? []) if (m.profile_id) profiles.set(m.profile_id, await profileFor(m.profile_id));
    } catch {
      return null;
    }
    return cornerContext(detail, junction, { elementOf: (id) => elements.get(id), pointsOf: (id) => points.get(id), profileOf: (id) => profiles.get(id) });
  };

  for (const junction of junctions) {
    if (!junction.detail_id) continue;
    try {
      const detail = byId.get(junction.detail_id);
      if (!detail) throw new Error(`detail "${junction.detail_id}" is not loaded`);
      if (!junction.location) throw new Error('it has a detail_id but no location');

      const primaryId = junction.priority?.[0] ?? junction.elements[0];
      const elementPaths = new Map([[primaryId, await pointsFor(primaryId)]]);

      // The other elements and their paths, so the regions can follow the walls' tops (#253). One that cannot be read
      // is left out: the regions near it are then extruded as before.
      const elements = new Map();
      const plan = (detail.plane ?? 'section') === 'plan';
      const profiles = new Map();   // the walls' profiles: a region stands at its height outside a bounded top (#278)
      for (const id of junction.elements ?? []) {
        try {
          const element = await elementFor(id);
          elements.set(id, plan ? await withProfileTop(element) : element);
          if (!elementPaths.has(id)) elementPaths.set(id, await pointsFor(id));
          if (element?.profile_id) profiles.set(element.profile_id, await profileFor(element.profile_id).catch(() => null));
        } catch { /* not matched to a top */ }
      }

      const corner = await cornerFor(detail, junction);

      const { geometry, warnings } = detailToGeometry(detail, junction, { model: levelModel, grids, elementPaths, elements, profiles, slabs, corner });
      if (geometry) junction.detailGeometry = geometry;
      if (warnings.length) junction.detailWarnings = warnings;
    } catch (err) {
      console.warn(`[OEBF] Detail geometry skipped for junction ${junction.id}: ${err.message}`);
    }
  }

  return details;
}
