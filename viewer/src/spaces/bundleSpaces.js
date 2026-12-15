/**
 * bundleSpaces.js
 *
 * Spaces (#302) in a loaded bundle: collects the walls on a space's storey, with the face offsets of their profiles,
 * and derives each space's boundary, areas and perimeter (spaceBoundary.js). Nothing derived is stored. Pure apart
 * from readSpaceInputs, which reads the files through a `readJson(path)` function.
 *
 * Which walls bound a space: the Elements on its storey whose ifc_type starts with IfcWall or is IfcCurtainWall. An
 * element is on the storey when its parent_group_id is the storey id or the storey's children[] in the hierarchy
 * lists it. Openings do not break the boundary.
 *
 * Face offsets: profile x runs to the right of the path. The left face is origin.x to the left of the path, the right
 * face width - origin.x to the right. width is the sum of the band layer thicknesses, else the profile width; origin.x
 * defaults to half the width. start_offset and end_offset are not applied.
 */

import { deriveSpaceBoundary } from './spaceBoundary.js';
import { normaliseProfile, DEFAULT_WALL_HEIGHT_M } from '../loader/loadProfile.js';
import { withStoreyGroups, storeyGroupPaths } from '../detail/levelResolver.js';

/** The height given to a space on the top storey, or on a storey with nothing above it. */
export const DEFAULT_SPACE_HEIGHT_M = DEFAULT_WALL_HEIGHT_M;

/** What a space whose boundary could not be derived is called in the interface (the room schedule, the panel). */
export const SPACE_STATUS_TEXT = { 'not-enclosed': 'not enclosed', 'seed-in-wall': 'seed in wall' };

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const values = (m) => (m instanceof Map ? [...m.values()] : Array.isArray(m) ? m : Object.values(m ?? {}));
const lookup = (m, id) => (m instanceof Map ? m.get(id) : Array.isArray(m) ? m.find((x) => x?.id === id) : m?.[id]);

/** Whether an element bounds spaces: its ifc_type starts with IfcWall or is IfcCurtainWall. */
export function isBoundingWall(element) {
  const t = element?.ifc_type;
  return typeof t === 'string' && (t.startsWith('IfcWall') || t === 'IfcCurtainWall');
}

/**
 * The distances from a wall's path to its left and right faces, from its profile.
 *
 * @param {object} profile - a bundle or library profile
 * @returns {{ left_m: number, right_m: number }}
 */
export function wallFaceOffsets(profile) {
  let p = profile;
  try { p = normaliseProfile(profile); } catch { /* a profile with no layers: its width alone */ }
  const bands = (p?.assembly ?? []).filter((l) => l?.type !== 'region' && isNum(l?.thickness));
  const width = bands.length ? bands.reduce((s, l) => s + l.thickness, 0) : (isNum(p?.width) ? p.width : 0);
  const originX = isNum(p?.origin?.x) ? p.origin.x : width / 2;
  return { left_m: originX, right_m: width - originX };
}

/**
 * Every storey of the model, from its hierarchy and from storey groups, lowest first.
 *
 * @param {object} model - model.json
 * @param {object[]} [groups] - storey group files (groups/<id>.json) for storeys the hierarchy does not describe
 * @returns {Array<{ id: string, name: string, elevation: number, height: number, members: Set<string> }>}
 *   height is the next storey's elevation minus this one, else DEFAULT_SPACE_HEIGHT_M; members are the ids the
 *   storey's children[] list
 */
export function modelStoreys(model, groups = []) {
  const full = withStoreyGroups(model ?? {}, groups);
  const out = [];
  const seen = new Set();
  const collect = (node, set) => {
    for (const c of node?.children ?? []) {
      if (typeof c === 'string') set.add(c);
      else if (c && typeof c === 'object' && c.type !== 'Storey') collect(c, set);
    }
  };
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Storey' && isNum(node.elevation) && !seen.has(node.id)) {
      seen.add(node.id);
      const members = new Set();
      collect(node, members);
      out.push({ id: node.id, name: node.description || node.name || node.id, elevation: node.elevation, members });
    }
    for (const c of node.children ?? []) walk(c);
  };
  walk(full.hierarchy);
  out.sort((a, b) => a.elevation - b.elevation);
  for (const [i, s] of out.entries()) {
    const above = out.slice(i + 1).find((n) => n.elevation > s.elevation + 1e-9);
    s.height = above ? above.elevation - s.elevation : DEFAULT_SPACE_HEIGHT_M;
  }
  return out;
}

/**
 * The walls that bound spaces on a storey, in the form deriveSpaceBoundary takes. A wall whose path or profile is
 * missing is left out.
 *
 * @param {{ elements: object[]|Map, paths: object[]|Map|object, profiles: object[]|Map|object }} data
 * @param {{ id: string, members?: Set<string> }|string} storey - a storey from modelStoreys, or a storey id
 * @returns {Array<{ id: string, segments: object[], closed: boolean, left_m: number, right_m: number }>}
 */
export function storeyWalls({ elements, paths, profiles }, storey) {
  const id = typeof storey === 'string' ? storey : storey?.id;
  const members = typeof storey === 'object' ? storey?.members : null;
  const walls = [];
  for (const el of values(elements)) {
    if (!isBoundingWall(el)) continue;
    if (el.parent_group_id !== id && !members?.has(el.id)) continue;
    const path = lookup(paths, el.path_id);
    const profile = lookup(profiles, el.profile_id);
    if (!path || !profile || !Array.isArray(path.segments)) continue;
    walls.push({ id: el.id, segments: path.segments, closed: !!path.closed, ...wallFaceOffsets(profile) });
  }
  return walls;
}

/**
 * Derive every space of a bundle.
 *
 * @param {{ model: object, spaces: object[], elements: object[]|Map, paths: object[]|Map|object,
 *           profiles: object[]|Map|object, groups?: object[] }} data
 * @param {{ tol?: number }} [options]
 * @returns {Array<{ space: object, status: 'ok'|'not-enclosed'|'seed-in-wall', boundary: Array<{x,y}>|null,
 *   net_area_m2: number|null, gross_area_m2: number|null, net_perimeter_m: number|null,
 *   gross_boundary: Array<{x,y}>|null, storey_id: string, storey_name: string|null, elevation_m: number|null,
 *   height_m: number }>}
 *   elevation_m is null when the space's storey is not found (the space then has no walls and is not enclosed)
 */
export function deriveSpaces({ model, spaces = [], elements = [], paths = [], profiles = [], groups = [] }, options = {}) {
  const storeys = modelStoreys(model, groups);
  const wallsByStorey = new Map();
  return values(spaces).map((space) => {
    const storey = storeys.find((s) => s.id === space.storey_id) ?? null;
    if (!wallsByStorey.has(space.storey_id)) {
      wallsByStorey.set(space.storey_id, storeyWalls({ elements, paths, profiles }, storey ?? space.storey_id));
    }
    return deriveOneSpace(space, wallsByStorey.get(space.storey_id), storey, options);
  });
}

/**
 * Derive one space from the walls on its storey (eg while the editor drags its seed).
 *
 * @param {object} space - a Space entity
 * @param {Array<object>} walls - from storeyWalls
 * @param {{ id, name, elevation, height }|null} storey - from modelStoreys
 */
export function deriveOneSpace(space, walls, storey, { tol = 0.01 } = {}) {
  const seed = space?.seed;
  const r = seed && isNum(seed.x) && isNum(seed.y) ? deriveSpaceBoundary(walls, seed, { tol }) : { status: 'not-enclosed' };
  return {
    space,
    status: r.status,
    boundary: r.boundary ?? null,
    net_area_m2: r.net_area_m2 ?? null,
    gross_area_m2: r.gross_area_m2 ?? null,
    net_perimeter_m: r.net_perimeter_m ?? null,
    gross_boundary: r.gross_boundary ?? null,
    storey_id: space?.storey_id,
    storey_name: storey?.name ?? null,
    elevation_m: storey ? storey.elevation : null,
    height_m: storey?.height ?? DEFAULT_SPACE_HEIGHT_M,
  };
}

/**
 * Read what deriveSpaces needs: model.json's spaces and elements, the paths and profiles of the walls, and the storey
 * groups the hierarchy does not describe. A file that cannot be read is left out.
 *
 * @param {(path: string) => Promise<object>|object} readJson
 * @param {object} [model] - model.json, when already read
 * @returns {Promise<{ model, spaces, elements, paths: Map, profiles: Map, groups }>}
 */
export async function readSpaceInputs(readJson, model = null) {
  const tryRead = async (p) => { try { return await readJson(p); } catch { return null; } };
  model = model ?? (await tryRead('model.json')) ?? {};
  const list = async (key, dir) => {
    const out = [];
    for (const id of Array.isArray(model[key]) ? model[key] : []) {
      if (typeof id !== 'string') continue;
      const d = await tryRead(`${dir}/${id}.json`);
      if (d) out.push({ ...d, id: d.id ?? id });
    }
    return out;
  };
  const spaces = await list('spaces', 'spaces');
  const elements = spaces.length ? (await list('elements', 'elements')).filter(isBoundingWall) : [];
  const byId = async (ids, dir) => {
    const map = new Map();
    for (const id of new Set(ids.filter((x) => typeof x === 'string'))) {
      const d = await tryRead(`${dir}/${id}.json`);
      if (d) map.set(id, d);
    }
    return map;
  };
  const paths = await byId(elements.map((e) => e.path_id), 'paths');
  const profiles = await byId(elements.map((e) => e.profile_id), 'profiles');
  const groups = [];
  for (const p of storeyGroupPaths(model)) {
    const g = await tryRead(p);
    if (g) groups.push(g);
  }
  return { model, spaces, elements, paths, profiles, groups };
}
