/**
 * detailUsage.js
 *
 * Which junctions use a Detail, and which junctions could (advisory only).
 */

import { junctionReadings, matchKinds } from './junctionMembers.js';

export { elementKind } from './elementKind.js';

/** Junctions that reference the detail. */
export function findUsages(detailId, junctions) {
  return (junctions ?? []).filter((j) => j.detail_id === detailId);
}

/**
 * Unassigned junctions that match the detail's advisory `condition`.
 * Only the keys present in the condition constrain the match. A detail with no
 * condition has no candidates. Member count and kinds must both hold for one
 * reading of the elements: each on its own, or a slab build-up as one member.
 *
 * @param {object} detail
 * @param {object[]} junctions
 * @param {Object<string, object>} elementsById
 */
export function findCandidates(detail, junctions, elementsById) {
  const c = detail?.condition;
  if (!c) return [];

  return (junctions ?? []).filter((j) => {
    if (j.detail_id) return false;
    if (c.rule !== undefined && j.rule !== c.rule) return false;
    if (c.member_count === undefined && c.member_kinds === undefined) return true;
    return junctionReadings(j.elements, elementsById).some((reading) => {
      if (c.member_count !== undefined && reading.length !== c.member_count) return false;
      if (c.member_kinds === undefined) return true;
      return reading.length === c.member_kinds.length && matchKinds(c.member_kinds, reading).every(Boolean);
    });
  });
}
