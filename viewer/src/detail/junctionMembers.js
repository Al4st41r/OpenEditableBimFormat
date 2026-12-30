/**
 * junctionMembers.js
 *
 * A junction's elements read as the members a Detail counts. A found wall-to-floor junction lists every layer slab
 * of the build-up (#345), while a detail usually draws the floor as one member (#379). Pure.
 */

import { elementKind } from './elementKind.js';
import { buildUps, slabBoundary } from './junctionSurvey.js';

/**
 * The ways to count the elements, each a list of parts `{ ids, kinds }` in the order of `ids`: every element on its
 * own, then, when slabs listed form a layered build-up, that build-up as one part. A build-up has the kinds of all
 * its layers (slab, roof or both), top layer first in `ids`; an element that is not found has no kinds.
 *
 * @param {string[]} ids
 * @param {Object<string, object>} elementsById slabs as the junction survey takes them (points, elevation_m, thickness_m)
 * @returns {Array<Array<{ ids: string[], kinds: string[] }>>}
 */
export function junctionReadings(ids, elementsById) {
  const single = (id) => ({ ids: [id], kinds: elementsById?.[id] ? [elementKind(elementsById[id])] : [] });
  const each = ids.map(single);
  const slabs = [...new Set(ids)].map((id) => elementsById?.[id]).filter((e) => e && slabBoundary(e));
  const stacks = slabs.length > 1 ? buildUps(slabs).filter((s) => s.layers.length > 1) : [];
  if (!stacks.length) return [each];

  const grouped = new Set();
  for (const id of ids) {
    const stack = stacks.find((s) => s.layers.some((l) => l.id === id));
    grouped.add(stack ?? id);
  }
  return [each, [...grouped].map((g) => (typeof g === 'string' ? single(g)
    : { ids: g.layers.map((l) => l.id), kinds: [...new Set(g.layers.map(elementKind))] }))];
}

/**
 * The part each wanted kind takes, or undefined: the first unused part of that kind, one of that kind alone ahead of
 * a build-up of slabs and roofs.
 * @param {string[]} wanted
 * @param {Array<{ ids: string[], kinds: string[] }>} parts
 */
export function matchKinds(wanted, parts) {
  const free = new Set(parts);
  return wanted.map((kind) => {
    const fits = [...free].filter((p) => p.kinds.includes(kind));
    const part = fits.find((p) => p.kinds.length === 1) ?? fits[0];
    free.delete(part);
    return part;
  });
}
