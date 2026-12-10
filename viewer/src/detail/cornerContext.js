/**
 * cornerContext.js — what places a plan detail at a corner of two walls (#207): the walls as junctionBonds sees them,
 * and the profiles the detail's members use, for buildDetailFrame's ctx.corner. Shared by the model's loader
 * (loadDetails.js) and the workspace's wall tops (memberTops.js, #274), so both place the detail the same way.
 */

import { buildProfileShape } from '../loader/loadProfile.js';
import { sweepOptionsFromElement } from '../geometry/sweep.js';
import { junctionCorner } from '../geometry/junctionBonds.js';
import { cornerFrame } from './detailFrame.js';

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

const get = (src, id) => (src instanceof Map ? src.get(id) : src?.[id]);

/**
 * True when the detail is placed at this junction by the corner's walls (#207): a plan detail whose members fit the
 * two walls. There detail_mirrored does not change the placement (#276), so the editors disable the Mirrored checkbox.
 * @param {object} detail
 * @param {object} junction
 * @param {{ elements: Map|object, elementPaths: Map|object, profiles: Map|object }} ctx
 * @returns {boolean}
 */
export function fitsCorner(detail, junction, ctx) {
  if (!detail || !junction) return false;
  const corner = cornerContext(detail, junction, {
    elementOf: (id) => get(ctx?.elements, id),
    pointsOf: (id) => get(ctx?.elementPaths, id),
    profileOf: (id) => get(ctx?.profiles, id),
  });
  return !!corner && cornerFrame(detail, corner) !== null;
}
