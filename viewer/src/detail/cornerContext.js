/**
 * cornerContext.js — what places a plan detail at a corner of two walls (#207): the walls as junctionBonds sees them,
 * and the profiles the detail's members use, for buildDetailFrame's ctx.corner. Shared by the model's loader
 * (loadDetails.js) and the workspace's wall tops (memberTops.js, #274), so both place the detail the same way.
 */

import { buildProfileShape } from '../loader/loadProfile.js';
import { sweepOptionsFromElement } from '../geometry/sweep.js';
import { junctionCorner } from '../geometry/junctionBonds.js';

/**
 * @param {object} detail
 * @param {object} junction
 * @param {{ elementOf: (id: string) => object, pointsOf: (id: string) => Array<{x, y, z}>,
 *   profileOf: (id: string) => object }} lookup - each returns the entity (or path points), or throws/returns nothing
 * @returns {{ walls: Array<object>, profiles: Map<string, object> }|null} null when the detail is not a plan detail at
 *   a butt or mitre of two walls, or any of it cannot be read (the frame then follows the primary member)
 */
export function cornerContext(detail, junction, { elementOf, pointsOf, profileOf }) {
  if ((detail.plane ?? 'section') !== 'plan' || (junction.rule !== 'butt' && junction.rule !== 'mitre')) return null;
  if (!Array.isArray(junction.elements) || junction.elements.length !== 2) return null;
  try {
    const items = junction.elements.map((id) => {
      const element = elementOf(id);
      const points = pointsOf(id);
      const profile = profileOf(element?.profile_id);
      if (!element || !points || !profile) throw new Error('missing');
      return { id, points, shapes: buildProfileShape(profile), options: sweepOptionsFromElement(element) };
    });
    const corner = junctionCorner(items[0], items[1], junction);
    if (!corner) return null;
    const profiles = new Map();
    for (const m of detail.members ?? []) {
      if (!m.profile_id) continue;
      const p = profileOf(m.profile_id);
      if (!p) return null;
      profiles.set(m.profile_id, p);
    }
    return { walls: corner.walls, profiles };
  } catch {
    return null;
  }
}
