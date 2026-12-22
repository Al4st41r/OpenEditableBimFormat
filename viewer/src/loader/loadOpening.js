/**
 * loadOpening.js — Build a 3D outline for an OEBF Opening entity.
 *
 * The hole itself is cut through the host's meshes by geometry/openingCut.js (three-bvh-csg). There are two kinds:
 *
 *   wall opening  positioned along its host element's path using path_position (distance in metres from path start),
 *                 width_m (along path), height_m (vertical) and sill_height_m (base offset above storey Z). Drawn as
 *                 a rectangular line loop at the opening face.
 *   slab opening  hosted by a Slab, with a closed plan outline (boundary_path_id, z ignored) taken straight down
 *                 through the slab's whole depth (#258). Drawn as the outline at the slab's top and bottom, joined at
 *                 the corners.
 */

import { parsePath } from './loadPath.js';
import { hasEdgeSlopes, roofFaces } from '../geometry/roofSlopes.js';

/**
 * Build line-segment positions forming the rectangular outline of an opening.
 *
 * Without `faces` the rectangle is drawn on the path. With them (geometry/openingCut.js openingFaces) it is drawn on
 * both faces of the wall, joined at the corners, so it frames the hole from either side instead of sitting inside the
 * wall, where it looked offset from the hole (#153).
 *
 * @param {object} opening   — parsed opening JSON
 * @param {object} pathData  — parsed path JSON for the host wall path
 * A slab opening (isSlabOpening) is passed to buildSlabOpeningOutline, with `faces` as `{ top, bottom }`.
 *
 * @param {{ near: number, far: number }} [faces] — the wall faces' offsets along the path's left-hand normal
 * @returns {{ positions: Float32Array, openingId: string }}
 */
export function buildOpeningOutline(opening, pathData, faces = null) {
  if (isSlabOpening(opening)) return buildSlabOpeningOutline(opening, pathData, faces);
  const { path_position, width_m, height_m, sill_height_m = 0 } = opening;

  const { points } = parsePath(pathData);

  const startPt = _pointAlongPath(points, path_position);
  const endPt   = _pointAlongPath(points, path_position + width_m);

  const sz = sill_height_m;

  // Four corners of the opening rectangle, moved `d` across the wall
  const dx = endPt[0] - startPt[0], dy = endPt[1] - startPt[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const rect = (d) => {
    const bl = [startPt[0] + nx * d, startPt[1] + ny * d, startPt[2] + sz];
    const br = [endPt[0]   + nx * d, endPt[1]   + ny * d, endPt[2]   + sz];
    const tr = [br[0], br[1], endPt[2]   + sz + height_m];
    const tl = [bl[0], bl[1], startPt[2] + sz + height_m];
    return [bl, br, tr, tl];
  };
  const loop = (c) => [...c[0], ...c[1], ...c[1], ...c[2], ...c[2], ...c[3], ...c[3], ...c[0]];

  if (!faces) return { positions: new Float32Array(loop(rect(0))), openingId: opening.id };   // 4 segments (24 floats)

  const a = rect(faces.near), b = rect(faces.far);
  const joins = a.flatMap((p, i) => [...p, ...b[i]]);
  return { positions: new Float32Array([...loop(a), ...loop(b), ...joins]), openingId: opening.id };   // 12 segments
}

/** Whether an opening is a slab opening (#258): it has a plan outline (boundary_path_id) rather than a host path. */
export function isSlabOpening(opening) {
  return typeof opening?.boundary_path_id === 'string';
}

/** The path an opening is drawn from: its plan outline for a slab opening, its host wall's path for a wall opening. */
export function openingPathId(opening) {
  return isSlabOpening(opening) ? opening.boundary_path_id : opening?.path_id;
}

/**
 * A slab opening's plan outline (#258): the boundary path's points in plan, the closing point that repeats the first
 * dropped. Arcs are tessellated as parsePath tessellates them.
 *
 * @param {object} pathData — the opening's boundary path
 * @returns {Array<{x:number,y:number}>}
 */
export function slabOpeningPolygon(pathData) {
  const pts = parsePath(pathData).points.map((p) => ({ x: p.x, y: p.y }));
  while (pts.length > 1) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-9) break;
    pts.pop();
  }
  return pts;
}

/**
 * The outline of a slab opening (#258): the plan polygon at the slab's top and bottom, joined at the corners. Without
 * `faces` (the host's top and bottom are not known yet) the polygon is drawn once, at the path's own z.
 *
 * @param {object} opening
 * @param {object} pathData — the opening's boundary path
 * @param {{ top: number, bottom: number }} [faces]
 * @returns {{ positions: Float32Array, openingId: string }}
 */
export function buildSlabOpeningOutline(opening, pathData, faces = null) {
  const poly = slabOpeningPolygon(pathData);
  const out = [];
  const loop = (z) => poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length]; out.push(p.x, p.y, z, q.x, q.y, z); });
  if (!faces) {
    const z = parsePath(pathData).points[0]?.z ?? 0;
    if (poly.length >= 2) loop(z);
    return { positions: new Float32Array(out), openingId: opening.id };
  }
  if (poly.length >= 2) {
    loop(faces.top);
    loop(faces.bottom);
    for (const p of poly) out.push(p.x, p.y, faces.top, p.x, p.y, faces.bottom);
  }
  return { positions: new Float32Array(out), openingId: opening.id };
}

/**
 * A slab's top and bottom faces, as loadSlab places them: top at elevation_m (default 0), bottom thickness_m below.
 * With `pathData` (its boundary path) the top of a slab with edge slopes (#338) is its highest ridge, so an opening's
 * outline spans the whole depth of the roof, as its cutter does.
 */
export function slabFaces(slab, pathData = null) {
  if (!slab || !(typeof slab.thickness_m === 'number' && slab.thickness_m > 0)) return null;
  const top = typeof slab.elevation_m === 'number' ? slab.elevation_m : 0;
  const rise = pathData && hasEdgeSlopes(slab) ? roofFaces(slab, pathData).rise ?? 0 : 0;
  return { top: top + rise, bottom: top - slab.thickness_m };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Interpolate a point at the given arc-length distance along a polyline.
 * Clamps to the last point if distance exceeds total path length.
 *
 * @param {Array<{x:number,y:number,z:number}>} points
 * @param {number} distance
 * @returns {[number, number, number]}
 */
function _pointAlongPath(points, distance) {
  let remaining = distance;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const segLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (remaining <= segLen) {
      const t = segLen === 0 ? 0 : remaining / segLen;
      return [a.x + dx * t, a.y + dy * t, a.z + dz * t];
    }
    remaining -= segLen;
  }
  const last = points[points.length - 1];
  return [last.x, last.y, last.z];
}
