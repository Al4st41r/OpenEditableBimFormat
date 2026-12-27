/**
 * junctionPosition.js
 *
 * Where a junction is, for the editor's junction markers (replacing the old
 * "everything at the origin" placeholder):
 *
 *   1. its `location` (grid intersection and level), when it has one;
 *   2. otherwise the midpoint of the closest pair of path end points of its
 *      first two elements, which is where butted walls meet. When those ends
 *      are further apart than MEET_TOLERANCE_M, an end point of one element
 *      projected on the other's polyline is tried too: at a T junction the
 *      branch wall stops on the face of the through wall, whose own ends are
 *      far away (#129).
 *
 * A section junction (stacked walls, wall on slab, slab on wall, slab edge at
 * a wall; #310) with no usable location is instead placed where the survey's
 * `classifyPair` puts it: on the lower wall's top, the slab top or the slab
 * underside. That needs `ctx.survey`, because path end points alone do not
 * carry wall heights or slab levels.
 *
 * Returns null when neither is possible, so the caller can decide what to show.
 */

import { resolveLocation } from './locationResolver.js';
import { classifyPair, topologyPlane } from './junctionSurvey.js';
import { MEET_TOLERANCE_M } from './meetTolerance.js';

export { MEET_TOLERANCE_M };

const usable = (pts) => Array.isArray(pts) && pts.length >= 2;

/** The closest point of the polyline `pts` to `p` (in plan), with its distance in 3D, or null. */
function projectOnPolyline(p, pts) {
  let best = null;
  for (let i = 1; i < pts.length; i++) {
    const s0 = pts[i - 1], s1 = pts[i];
    const dx = s1.x - s0.x, dy = s1.y - s0.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = ((p.x - s0.x) * dx + (p.y - s0.y) * dy) / len2;
    if (t < 0 || t > 1) continue;
    const z0 = s0.z ?? 0, z1 = s1.z ?? 0;
    const q = { x: s0.x + t * dx, y: s0.y + t * dy, z: z0 + t * (z1 - z0) };
    const d = Math.hypot(p.x - q.x, p.y - q.y, (p.z ?? 0) - q.z);
    if (!best || d < best.d) best = { d, q };
  }
  return best;
}

function inferFromElements(junction, elementPaths) {
  const ids = (junction.elements ?? []).slice(0, 2);
  const [a, b] = ids.map((id) => elementPaths?.get(id));
  if (!usable(a) || !usable(b)) return null;

  let best = null;
  for (const p of [a[0], a.at(-1)]) {
    for (const q of [b[0], b.at(-1)]) {
      const d = Math.hypot(p.x - q.x, p.y - q.y, (p.z ?? 0) - (q.z ?? 0));
      if (!best || d < best.d) best = { d, p, q };
    }
  }
  const ends = { x: (best.p.x + best.q.x) / 2, y: (best.p.y + best.q.y) / 2, z: ((best.p.z ?? 0) + (best.q.z ?? 0)) / 2, gap: best.d, onSegment: false };
  if (best.d <= MEET_TOLERANCE_M) return ends;

  // A T: an end of one element on a segment of the other (the through element)
  let proj = null;
  for (const [branch, through, throughId] of [[a, b, ids[1]], [b, a, ids[0]]]) {
    for (const p of [branch[0], branch.at(-1)]) {
      const hit = projectOnPolyline(p, through);
      if (hit && hit.d < best.d && (!proj || hit.d < proj.gap)) {
        proj = { x: hit.q.x, y: hit.q.y, z: hit.q.z, gap: hit.d, onSegment: true, throughId };
      }
    }
  }
  return proj ?? ends;
}

/** The survey's point for a section junction between the first two elements, or null. */
function sectionPoint(junction, survey) {
  const els = survey?.elements;
  if (!els) return null;
  const byId = els instanceof Map ? els : new Map(els.map((e) => [e.id, e]));
  const [a, b] = (junction.elements ?? []).map((id) => byId.get(id));
  const c = classifyPair(a, b, survey.profiles);
  return c && topologyPlane(c.topology) === 'section' ? { ...c.point } : null;
}

/**
 * At a T the branch's axis stops at the through wall's face, half its width
 * from the through wall's axis. Without `halfWidths` this generous half wall
 * thickness is allowed on top of MEET_TOLERANCE_M.
 */
export const T_HALF_WIDTH_M = 0.3;

/** Whether the inferred point counts as the elements meeting. */
function meets(met, halfWidths) {
  if (met.gap <= MEET_TOLERANCE_M) return true;
  if (!met.onSegment) return false;
  const hw = halfWidths?.get(met.throughId) ?? T_HALF_WIDTH_M;
  return met.gap <= MEET_TOLERANCE_M + hw;
}

/**
 * @param {object} junction
 * @param {{ model?: object, grids?: object[], elementPaths?: Map<string, Array<{x, y, z?}>>, followElements?: boolean, halfWidths?: Map<string, number>, survey?: { elements: object[]|Map<string, object>, profiles: object } }} ctx
 *   followElements: use the point where the elements meet, ahead of the grid location, when they do meet
 *   survey: elements and profiles as `classifyPair` takes them (see junctionSurvey.js), for section junctions
 *   halfWidths: element id -> half its profile width, for the T allowance (default T_HALF_WIDTH_M)
 * @returns {{ x: number, y: number, z: number }|null}
 */
export function junctionPoint(junction, ctx = {}) {
  const section = sectionPoint(junction, ctx.survey);
  // A section junction is often half a storey or more from any pair of path ends, so those are no guide to it
  if (section && !junction.location) return section;
  // After the walls have been edited the grid location can be out of date: where the elements still meet wins
  if (ctx.followElements) {
    const met = inferFromElements(junction, ctx.elementPaths);
    if (met && meets(met, ctx.halfWidths)) return { x: met.x, y: met.y, z: met.z };
  }
  if (junction.location && ctx.model && ctx.grids) {
    try { return resolveLocation(junction.location, ctx); } catch { /* fall back to the elements */ }
  }
  if (section) return section;
  const p = inferFromElements(junction, ctx.elementPaths);
  return p ? { x: p.x, y: p.y, z: p.z } : null;
}
