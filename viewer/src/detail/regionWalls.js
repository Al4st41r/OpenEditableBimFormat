/**
 * regionWalls.js — which wall's top a detail region takes, and how high it stands where that top sets nothing (#278).
 * Pure: no DOM, no Three.js.
 *
 * Shared by the model's placed detail (detailToGeometry.js, in world plan) and the workspace's detail 3D (memberTops.js
 * gives the walls in the detail's plan coordinates, detailAxo.js picks), so both give a region the same top. With the
 * mitres between the walls (geometry/mitreSectors.js) these are the three rules:
 *
 *   mitres    a plan detail at two or more walls whose arms can be split: each part of a region takes the top of the
 *             wall whose sector it lies in (#268, #274, #275).
 *   nearest   otherwise (a section detail; a plan at a single wall; a plan at two or more walls where no split can be
 *             made, eg one element has no horizontal run): the region, or each unit of a repeating region, takes the
 *             top of the wall whose path runs nearest its centroid at the junction (w = 0) in plan (nearestWall). A
 *             section region is cut down to that top, never raised (#278), and only an
 *             element's own `top` cuts it, not its profile's height_limit_m (#370).
 *   standing  where a wall's top sets no height (outside every bounded plane, with no unbounded one), a plan region
 *             stands at the wall's profile height_limit_m, as the wall itself does (wallTop.js), else at the detail's
 *             extrusion_m (wallStanding, #278).
 *
 *   stacked   before any of these, in a plan: a wall whose top is at or below the datum gives way to a wall that stands
 *             above the datum along the same line, eg the wall of the storey below (standingWalls, #393).
 *
 * Any plan coordinates will do for nearestWall, as long as the paths and the point are in the same ones and they are a
 * rotation or a reflection of the world plan (distances are kept). planAxes gives such coordinates for a detail frame.
 */

import { wallArms } from '../geometry/mitreSectors.js';

/** Two arms run the same way when they are within about 1 degree of each other. */
const SAME_WAY = Math.cos(Math.PI / 180);

/**
 * The walls whose tops a plan detail's regions can take (#393): all of them, less each wall whose top at the junction
 * is at or below the datum when walls that stand above the datum leave the junction in every direction it does. Such a
 * wall is under them (the storey below), and would take away the regions in its share of the plan. A low wall with
 * nothing over it stays, so the regions in it are still left out.
 * @template {{ points: Array<{x, y}> }} W
 * @param {W[]} walls
 * @param {{x, y}} o - the junction point, in the coordinates of the paths
 * @param {(wall: W) => number|null|undefined} heightOf - its top above the datum there; not finite when nothing sets it
 * @returns {W[]}
 */
export function standingWalls(walls, o, heightOf) {
  const low = walls.map((w) => { const h = heightOf(w); return Number.isFinite(h) && h <= 1e-6; });
  if (!low.some(Boolean)) return walls;
  const arms = walls.map((w) => wallArms(w.points, o)?.dirs ?? []);
  const over = arms.filter((_, i) => !low[i]).flat();
  return walls.filter((_, i) => !low[i] || !arms[i].length
    || !arms[i].every((a) => over.some((b) => a.x * b.x + a.y * b.y >= SAME_WAY)));
}

/** Plan distance from (x, y) to a polyline [{x, y}, ...]. */
export function distanceToPath(points, x, y) {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[Math.min(i + 1, points.length - 1)];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(a.x + t * dx - x, a.y + t * dy - y));
  }
  return best;
}

/**
 * The wall whose path runs nearest a point in plan; the first of them on a tie; null when none has a path.
 * @template {{ points: Array<{x, y}> }} W
 * @param {W[]} walls
 * @param {{x, y}} p
 * @returns {W|null}
 */
export function nearestWall(walls, p) {
  let best = null, d = Infinity;
  for (const wall of walls) {
    if (!wall.points?.length) continue;
    const dw = distanceToPath(wall.points, p.x, p.y);
    if (dw < d) { d = dw; best = wall; }
  }
  return best;
}

/** The centroid of a polygon's vertices (the mean, as the region rules have always used). */
export const centroidOf = (pts) => pts.reduce((s, p) => ({ x: s.x + p.x / pts.length, y: s.y + p.y / pts.length }), { x: 0, y: 0 });

/**
 * How high a plan region stands where its wall's top sets no height: the wall's profile height_limit_m, as the wall
 * stands there (wallTop.js), else the detail's extrusion_m.
 * @param {object|null|undefined} profile - the wall's profile
 * @param {number} extrusion - the detail's extrusion_m
 */
export function wallStanding(profile, extrusion) {
  const h = profile?.height_limit_m;
  return typeof h === 'number' && h > 0 ? h : extrusion;
}

/**
 * The detail's two horizontal axes, for plan coordinates in which a region's point at the junction lies at
 * regionPlanPoint: (u, v) for a plan detail, (u, w) for a section (v is up). Null when they do not span the plan.
 * @param {{ origin, u, v, w }} frame
 * @param {'plan'|'section'} plane
 * @returns {((XY: [number, number]) => {x, y})|null} world plan point -> those coordinates
 */
export function planAxes({ origin: o, u, v, w }, plane) {
  const h = plane === 'plan' ? v : w;
  const det = u.x * h.y - u.y * h.x;
  if (Math.abs(det) < 1e-12) return null;
  return ([X, Y]) => {
    const dx = X - o.x, dy = Y - o.y;
    return { x: (dx * h.y - dy * h.x) / det, y: (u.x * dy - u.y * dx) / det };
  };
}

/** A detail-space point (a region's centroid) in planAxes' coordinates, at the junction (w = 0). */
export const regionPlanPoint = (plane, p) => (plane === 'plan' ? { x: p.x, y: p.y } : { x: p.x, y: 0 });
