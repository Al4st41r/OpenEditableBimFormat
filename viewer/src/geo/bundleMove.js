/**
 * bundleMove.js — moving a later IFC file into the bundle's frame on a merge (#360,
 * docs/plans/2026-12-29-ifc-merge-map-conversion.md; checked against fixtures/geo/merge-move.json). A move is
 * {dx_m, dy_m, dz_m, turn_deg, scale}: x' = dx + k(x cos t - y sin t), y' = dy + k(x sin t + y cos t),
 * z' = dz + k z. Positions are scaled; sizes are not. Grids are not moved: the browser importer restores none.
 */
import { alignment, unitMetres } from './georeference.js';

const NAMES = { neither: 'neither the bundle nor the file', a: 'the bundle', b: 'the file', tagA: 'bundle', tagB: 'file' };

/** The storey made up for products under none: it stays at its height. */
const MADE_UP_STOREY = 'storey-imported';

const _r6 = (n) => Math.round(n * 1e6) / 1e6 + 0;   // no negative zero

/** Whether two JSON values are equal, whatever their key order. */
export function sameJson(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameJson(a[k], b[k]));
}

/**
 * How a file with georeference `file` relates to the bundle's `bundle`: {move, moved, reason}. `move` (unrounded) is
 * null unless moved; `reason` says why not, and is null when there is nothing to move.
 */
export function relation(bundle, file) {
  const stay = (reason = null) => ({ move: null, moved: false, reason });
  if (!file || sameJson(bundle, file)) return stay();
  if (!bundle) return stay('the bundle has no georeference');
  const { matrix, reason } = alignment(bundle, file, NAMES);
  if (!matrix) return stay(reason);
  // turn and scale from the map conversions themselves: the matrix's columns are differences of numbers near the
  // eastings and northings, too coarse for "no turn"; its origin is the difference of those, so it is exact
  const axis = (g) => {
    const mc = g.map_conversion;
    const a = mc.x_axis_abscissa ?? 1, o = mc.x_axis_ordinate ?? 0, len = Math.hypot(a, o);
    return { a: a / len, o: o / len, s: (mc.scale ?? 1) * unitMetres(g.projected_crs?.map_unit ?? 'METRE') };
  };
  const b = axis(bundle), f = axis(file);
  const scale = f.s / b.s;
  if (!(scale >= 0.99 && scale <= 1.01)) {
    return stay(`the relative scale is ${Number(scale.toPrecision(6))}, outside 0.99 to 1.01, so one file's scale or map unit is probably wrong`);
  }
  const turn = Math.atan2(b.a * f.o - b.o * f.a, b.a * f.a + b.o * f.o);
  const [dx, dy, dz] = matrix.slice(12, 15);
  if (Math.abs(turn) < 1e-9 && Math.abs(scale - 1) < 1e-9 && Math.hypot(dx, dy, dz) < 1e-6) return stay();
  return { move: { dx_m: dx, dy_m: dy, dz_m: dz, turn_deg: turn * 180 / Math.PI, scale }, moved: true, reason: null };
}

/** The `georeference_differs` entry of the import report for `file`, its georeference and its relation. */
export function differsEntry(file, georeference, { move, moved, reason }) {
  return { file, georeference, moved, reason, move: move && Object.fromEntries(Object.entries(move).map(([k, v]) => [k, _r6(v)])) };
}

/** A differsEntry in plain English, for the import's warnings. */
export function differsText({ file, moved, reason, move }) {
  if (moved) {
    const scaled = move.scale === 1 ? '' : `, positions scaled by ${move.scale} (sizes are kept)`;
    return `${file}: its georeference differs from the bundle's, so it was moved into the bundle's coordinates: `
      + `shifted x ${move.dx_m} m, y ${move.dy_m} m, z ${move.dz_m} m, turned ${move.turn_deg} degrees anticlockwise${scaled}; the bundle's georeference is kept`;
  }
  if (!reason) return `${file}: its georeference is written differently from the bundle's but places it the same, so it was not moved; the bundle's georeference is kept`;
  return `${file}: not moved into the bundle's coordinates: ${reason}; ${reason === 'the bundle has no georeference' ? "the bundle was not given the file's" : "the bundle's georeference is kept"}`;
}

/** [x, y] turned by the move, not shifted or scaled. */
function _turned(x, y, move) {
  const t = move.turn_deg * Math.PI / 180;
  return [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)];
}

/** Move point `p` ({x, y, z?}) in place; `plan`: its z is kept. */
function _movePoint(p, move, plan = false) {
  if (!p) return;
  const [x, y] = _turned(p.x, p.y, move);
  p.x = _r6(move.dx_m + move.scale * x);
  p.y = _r6(move.dy_m + move.scale * y);
  if (!plan && typeof p.z === 'number') p.z = _r6(move.dz_m + move.scale * p.z);
}

/** Turn direction `v` ({x, y}) in place. */
function _turnVector(v, move) {
  if (!v) return;
  const [x, y] = _turned(v.x, v.y, move);
  v.x = _r6(x);
  v.y = _r6(y);
}

/** A level of the file in the bundle's frame. */
export const moveZ = (z, move) => _r6(move.dz_m + move.scale * z);

/**
 * A copy of entity `doc` of `folder` (paths, slabs, elements, objects, openings, spaces, groups) moved by `move`.
 * `boundary`: a path that bounds a slab or slab opening, which moves in plan only.
 */
export function moveDoc(folder, doc, move, { boundary = false } = {}) {
  const out = structuredClone(doc);
  const k = move.scale;
  if (folder === 'paths') {
    for (const s of out.segments ?? []) {
      for (const p of [s.start, s.mid, s.end, s.cp1, s.cp2, ...(s.points ?? [])]) _movePoint(p, move, boundary);
    }
    if (typeof out.z_m === 'number') out.z_m = moveZ(out.z_m, move);   // a guide plane
  } else if (folder === 'slabs') {
    out.elevation_m = moveZ(out.elevation_m ?? 0, move);
    if (out.profile_id && !out.profile_x_axis) out.profile_x_axis = { x: 1, y: 0 };
    _turnVector(out.profile_x_axis, move);
  } else if (folder === 'elements') {
    for (const top of [out.top ?? []].flat()) {
      _movePoint(top.point, move);
      _turnVector(top.normal, move);
      for (const p of top.boundary ?? []) _movePoint(p, move, true);
    }
  } else if (folder === 'objects' || folder === 'openings') {
    if (out.position) {
      _movePoint(out.position, move);
      let r = ((out.rotation_deg ?? 0) + move.turn_deg) % 360;
      if (r > 180) r -= 360;
      r = _r6(r <= -180 ? r + 360 : r);
      if (out.rotation_deg !== undefined || r) out.rotation_deg = r === -180 ? 180 : r;
    }
    if (typeof out.path_position === 'number') out.path_position = _r6(out.path_position * k);
  } else if (folder === 'spaces') {
    _movePoint(out.seed, move, true);
  } else if (folder === 'groups' && out.id !== MADE_UP_STOREY) {
    for (const key of ['z_m', 'elevation_m']) if (typeof out[key] === 'number') out[key] = moveZ(out[key], move);
  }
  return out;
}

/**
 * The section of a column in the bundle's frame: on a vertical path it lies in world axes (sweep.js _computeFrames),
 * so its [x, y] regions turn with the move, by t on a path running up and -t on one running down (there profile y is
 * world -Y).
 */
export function turnRegions(regions, move, up) {
  const turn = { ...move, turn_deg: up ? move.turn_deg : -move.turn_deg };
  return regions.map(r => r.map(([x, y]) => _turned(x, y, turn).map(_r6)));
}
