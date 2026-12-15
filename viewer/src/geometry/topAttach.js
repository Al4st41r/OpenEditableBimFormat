/**
 * topAttach.js — a wall top attached to the underside of a slab or roof element above it (#305).
 *
 * An element's optional `top_attach` names a Slab or an Element. At load time the underside of that entity becomes a
 * plane of the wall's `top` (wallTop.js), added to any planes the element gives itself, so the lowest still wins. The
 * plane is unbounded: it applies along the whole wall, also past the edge of the slab or roof in plan.
 *
 * Supported undersides (flat and single-slope; per-edge roof slopes are a later step):
 *   Slab     level at elevation_m - thickness_m (elevation_m defaults to 0).
 *   Element  the profile's lowest point swept along a path that is either level (every point at one height, in any
 *            plan shape) or one straight sloping line in plan with its height changing evenly along it. The sweep
 *            keeps profile Y vertical and profile X level (sweep.js), so the underside of such an element is the plane
 *            through the path lowered by the profile's lowest y, level at right angles to the path in plan.
 * Anything else (a path that bends in plan and changes height, a vertical path, an entity that cannot be read) gives
 * no plane, with a warning, and the wall keeps its own `top` or profile height.
 *
 * ifc-tools/src/oebf/top_attach.py does the same for the Python exporter.
 */

import { parsePath } from '../loader/loadPath.js';
import { buildProfileShape } from '../loader/loadProfile.js';

const EPS = 1e-6;
const r9 = (v) => Math.round(v * 1e9) / 1e9 + 0;

/** A plane in the element schema's point-and-normal form. */
const plane = (point, normal) => ({
  type: 'plane',
  point: { x: r9(point[0]), y: r9(point[1]), z: r9(point[2]) },
  normal: { x: r9(normal[0]), y: r9(normal[1]), z: r9(normal[2]) },
});

/** The underside of a slab: level at elevation_m - thickness_m. */
export function slabUnderside(slab) {
  const t = slab?.thickness_m;
  if (typeof t !== 'number' || !Number.isFinite(t)) return null;
  return plane([0, 0, (slab.elevation_m ?? 0) - t], [0, 0, 1]);
}

/** The lowest profile y of a profile (0 for a profile of bands; a region may reach below). */
export function profileBottom(profileData) {
  let y = Infinity;
  for (const s of buildProfileShape(profileData)) for (const p of s.points) y = Math.min(y, p.y);
  return Number.isFinite(y) ? y : 0;
}

/**
 * The underside of an element swept along `points` (its path, tessellated) with its profile's lowest y at `bottom`, or
 * null when the path is neither level nor one straight sloping line.
 * @param {Array<{x,y,z}>} points
 * @param {number} bottom
 */
export function elementUnderside(points, bottom) {
  if (!points?.length) return null;
  const a = points[0];
  const za = a.z ?? 0;
  if (points.every(p => Math.abs((p.z ?? 0) - za) < EPS)) return plane([a.x, a.y, za + bottom], [0, 0, 1]);
  // one straight line in plan, from a to the point furthest from it, with z changing evenly along it
  let b = a, L = 0;
  for (const p of points) { const d = Math.hypot(p.x - a.x, p.y - a.y); if (d > L) { L = d; b = p; } }
  if (!(L > EPS)) return null;   // vertical: no underside to attach to
  const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
  const slope = ((b.z ?? 0) - za) / L;
  for (const p of points) {
    const s = (p.x - a.x) * ux + (p.y - a.y) * uy;
    const off = -(p.x - a.x) * uy + (p.y - a.y) * ux;
    if (Math.abs(off) > EPS || Math.abs(za + slope * s - (p.z ?? 0)) > EPS) return null;
  }
  const n = [-slope * ux, -slope * uy, 1];
  const l = Math.hypot(...n);
  return plane([a.x, a.y, za + bottom], n.map(v => v / l));
}

/** The id an element attaches its top to, or null. */
export const topAttachId = (element) => (typeof element?.top_attach === 'string' && element.top_attach ? element.top_attach : null);

/**
 * The underside plane of the entity an element's top is attached to, or null (with a warning) when there is none.
 * `read(rel)` reads a bundle file as JSON, synchronously or as a promise, and throws (or rejects) when it is missing.
 * The id is looked up as a slab first, then as an element.
 */
export async function attachedUnderside(element, read) {
  const id = topAttachId(element);
  if (!id) return null;
  const warn = (why) => { console.warn(`[OEBF] Element ${element.id}: top_attach "${id}" ${why}; its top is not attached`); return null; };
  if (id === element.id) return warn('names the element itself');
  const tryRead = async (rel) => { try { return await read(rel); } catch { return null; } };
  const slab = await tryRead(`slabs/${id}.json`);
  if (slab) return slabUnderside(slab) ?? warn('is a slab with no thickness_m');
  const target = await tryRead(`elements/${id}.json`);
  if (!target) return warn('is neither a slab nor an element of the bundle');
  const pathData = await tryRead(`paths/${target.path_id}.json`);
  const profile = await tryRead(`profiles/${target.profile_id}.json`);
  if (!pathData || !profile) return warn('has no readable path or profile');
  let under;
  try { under = elementUnderside(parsePath(pathData).points, profileBottom(profile)); } catch (err) { return warn(`could not be read (${err.message})`); }
  return under ?? warn('has a path that is neither level nor one straight sloping line');
}

/** `top` with one more plane: a single plane or a list becomes a list. */
export function withTopPlane(top, extra) {
  if (!extra) return top;
  if (!top) return extra;
  return [...(Array.isArray(top) ? top : [top]), extra];
}

/**
 * The element with its attached underside added to its `top` (#305); the element itself when it has no top_attach or
 * the attachment gives no plane. The input is not changed.
 */
export async function resolveTopAttach(element, read) {
  if (!topAttachId(element)) return element;
  const under = await attachedUnderside(element, read);
  return under ? { ...element, top: withTopPlane(element.top, under) } : element;
}
