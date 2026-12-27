/**
 * topAttach.js — a wall top attached to the underside of a slab or roof element above it (#305).
 *
 * An element's optional `top_attach` names a Slab or an Element. At load time the underside of that entity becomes one
 * or more planes of the wall's `top` (wallTop.js), added to any planes the element gives itself, so the lowest still
 * wins.
 *
 * Supported undersides:
 *   Slab     level at elevation_m - thickness_m (elevation_m defaults to 0): one plane that applies along the whole
 *            wall, also past the edge of the slab in plan. With `edge_slopes_deg` (#338) one plane per sloping edge
 *            (roofSlopes.js): unbounded on a convex outline, bounded by its face on a re-entrant one.
 *   Element  the profile's lowest point swept along its path. The sweep keeps profile Y vertical and profile X level
 *            (sweep.js), so a path that is level, or one straight sloping line, gives one unbounded plane: through the
 *            path lowered by the profile's lowest y, level at right angles to the path in plan. A path of several legs
 *            that changes height (#338) gives one plane per leg, bounded by the mitre lines where the legs meet.
 * Anything else (a path with a vertical part or that turns back on itself, slopes that give no roof, an entity that
 * cannot be read) gives no plane, with a warning, and the wall keeps its own `top` or profile height.
 *
 * ifc-tools/src/oebf/top_attach.py does the same for the Python exporter.
 */

import { parsePath } from '../loader/loadPath.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { hasEdgeSlopes, roofUnderside } from './roofSlopes.js';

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

/** How far, in metres, the plane of one leg runs either side of its path and past the path's ends, where it can. */
const LEG_REACH_M = 100;

/**
 * The underside of an element whose path has several legs and changes height (#338): one plane per leg, each bounded in
 * plan by the mitre lines where it meets the next (square to the path where only the slope changes). The strips reach
 * as far to the sides as the shortest leg on the inside of a bend allows. Null when a part of the path is vertical or
 * it turns straight back.
 * @param {Array<{x,y,z}>} points
 * @param {number} bottom
 * @returns {object[]|null}
 */
export function legUndersides(points, bottom) {
  const legs = [];
  for (let i = 1; i < (points?.length ?? 0); i++) {
    const a = points[i - 1], b = points[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y), rise = (b.z ?? 0) - (a.z ?? 0);
    if (!(L > EPS)) { if (Math.abs(rise) > EPS) return null; continue; }
    const leg = { a, b, ux: (b.x - a.x) / L, uy: (b.y - a.y) / L, g: rise / L };
    const last = legs.at(-1);
    if (last && Math.hypot(last.ux - leg.ux, last.uy - leg.uy) < EPS && Math.abs(last.g - leg.g) < EPS) last.b = b;
    else legs.push(leg);
  }
  if (!legs.length) return null;
  // the direction across the path at each leg's start and end: along the mitre, long enough to stay at one offset
  const across = [];
  for (let k = 0; k <= legs.length; k++) {
    const e = legs[k - 1] ?? legs[k], f = legs[k] ?? legs[k - 1];
    const c = 1 + e.ux * f.ux + e.uy * f.uy;
    if (c < 1e-3) return null;
    across.push([-(e.uy + f.uy) / c, (e.ux + f.ux) / c]);
  }
  for (let reach = LEG_REACH_M; reach > 0.01; reach /= 2) {
    const quads = legs.map(({ a, b, ux, uy }, k) => {
      const back = k === 0 ? reach : 0, on = k === legs.length - 1 ? reach : 0;
      const at = (p, run, m, side) => ({ x: p.x + ux * run + m[0] * side * reach, y: p.y + uy * run + m[1] * side * reach });
      return [at(a, -back, across[k], -1), at(b, on, across[k + 1], -1), at(b, on, across[k + 1], 1), at(a, -back, across[k], 1)];
    });
    const runs = (p, q, { ux, uy }) => (q.x - p.x) * ux + (q.y - p.y) * uy > EPS;
    if (!quads.every(([p, q, r, s], k) => runs(p, q, legs[k]) && runs(s, r, legs[k]))) continue;
    return legs.map(({ a, ux, uy, g }, k) => {
      const l = Math.hypot(g, 1);
      return { ...plane([a.x, a.y, (a.z ?? 0) + bottom], [-g * ux / l, -g * uy / l, 1 / l]), boundary: quads[k].map(p => ({ x: r9(p.x), y: r9(p.y) })) };
    });
  }
  return null;
}

/** The id an element attaches its top to, or null. */
export const topAttachId = (element) => (typeof element?.top_attach === 'string' && element.top_attach ? element.top_attach : null);

/**
 * The lookup behind attachedUnderside, shared by the async and sync forms: yields each bundle file it needs and is
 * given its JSON back, or null when it cannot be read.
 */
function* undersideSteps(element, warnWith) {
  const id = topAttachId(element);
  if (!id) return null;
  const warn = (why) => { warnWith(`[OEBF] Element ${element.id}: top_attach "${id}" ${why}; its top is not attached`); return null; };
  if (id === element.id) return warn('names the element itself');
  const slab = yield `slabs/${id}.json`;
  if (slab) {
    const level = slabUnderside(slab);
    if (!level) return warn('is a slab with no thickness_m');
    if (!hasEdgeSlopes(slab)) return level;
    const { planes, error } = roofUnderside(slab, yield `paths/${slab.boundary_path_id}.json`);
    return planes ?? warn(`has edge slopes that give no roof: ${error}`);
  }
  const target = yield `elements/${id}.json`;
  if (!target) return warn('is neither a slab nor an element of the bundle');
  const pathData = yield `paths/${target.path_id}.json`;
  const profile = yield `profiles/${target.profile_id}.json`;
  if (!pathData || !profile) return warn('has no readable path or profile');
  let under;
  try {
    const { points } = parsePath(pathData), bottom = profileBottom(profile);
    under = elementUnderside(points, bottom) ?? legUndersides(points, bottom);
  } catch (err) { return warn(`could not be read (${err.message})`); }
  return under ?? warn('has a path with a vertical part or that turns back on itself');
}

/**
 * The underside of the entity an element's top is attached to: a plane, a list of planes, or null (with a warning).
 * `read(rel)` reads a bundle file as JSON, synchronously or as a promise, and throws (or rejects) when it is missing.
 * The id is looked up as a slab first, then as an element. `warn(message)` defaults to console.warn.
 */
export async function attachedUnderside(element, read, { warn = console.warn } = {}) {
  const steps = undersideSteps(element, warn);
  let step = steps.next();
  while (!step.done) {
    let data;
    try { data = await read(step.value); } catch { data = null; }
    step = steps.next(data);
  }
  return step.value;
}

/** attachedUnderside for a `read` that returns the JSON itself, not a promise (the design rules, aiRules.js). */
export function attachedUndersideSync(element, read, { warn = console.warn } = {}) {
  const steps = undersideSteps(element, warn);
  let step = steps.next();
  while (!step.done) {
    let data;
    try { data = read(step.value); } catch { data = null; }
    step = steps.next(data);
  }
  return step.value;
}

/** `top` with one more plane, or a list of them: a single plane or a list becomes a list. */
export function withTopPlane(top, extra) {
  if (!extra) return top;
  if (!top) return extra;
  return [...(Array.isArray(top) ? top : [top]), ...(Array.isArray(extra) ? extra : [extra])];
}

const withUnderside = (element, under) => (under ? { ...element, top: withTopPlane(element.top, under) } : element);

/**
 * The element with its attached underside added to its `top` (#305); the element itself when it has no top_attach or
 * the attachment gives no plane. The input is not changed.
 */
export async function resolveTopAttach(element, read, options) {
  if (!topAttachId(element)) return element;
  return withUnderside(element, await attachedUnderside(element, read, options));
}

/** resolveTopAttach for a synchronous `read`. */
export function resolveTopAttachSync(element, read, options) {
  if (!topAttachId(element)) return element;
  return withUnderside(element, attachedUndersideSync(element, read, options));
}
