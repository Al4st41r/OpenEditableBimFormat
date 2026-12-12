/**
 * junctionSurveyView.js (#129)
 *
 * The non-DOM parts of the editor's junction survey dialog and the element
 * panel's Junctions fold: summary text, levels of a group, which junctions an
 * element is in (nearest to a clicked point first), and cycling through a
 * group's junctions with repeated clicks on Show.
 */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * "4 junctions in the bundle, 8 more found where walls meet, in 3 distinct types"
 * @param {{ existing: number, found: number, types: number }} counts
 */
export function surveySummary({ existing, found, types }) {
  const more = found === 0 ? 'no more found where walls meet' : `${found} more found where walls meet`;
  return `${plural(existing, 'junction')} in the bundle, ${more}, in ${plural(types, 'distinct type')}`;
}

/** Label for the add button, or null when there is nothing to add. */
export function addFoundLabel(found) {
  return found > 0 ? `Add the ${plural(found, 'found junction')}` : null;
}

/**
 * The distinct levels (z, metres, to the millimetre) of the given junction points, lowest first.
 * @param {Array<{z: number}|null>} points
 * @returns {number[]}
 */
export function distinctLevels(points) {
  const zs = new Set();
  for (const p of points) if (p && Number.isFinite(p.z)) zs.add(Math.round(p.z * 1000) / 1000 + 0);
  return [...zs].sort((a, b) => a - b);
}

/**
 * The junctions that include an element, nearest to `click` first (those without a
 * point last, then by id). Without a click they are in id order.
 * @param {object[]} junctions
 * @param {string} elementId
 * @param {(j: object) => ({x, y, z}|null)} pointOf
 * @param {{x, y, z}|null} click
 * @returns {Array<{ junction: object, point: object|null, distance: number|null }>}
 */
export function junctionsOfElement(junctions, elementId, pointOf, click = null) {
  const rows = (junctions ?? [])
    .filter((j) => Array.isArray(j.elements) && j.elements.includes(elementId))
    .map((junction) => {
      const point = pointOf(junction) ?? null;
      const distance = click && point ? Math.hypot(point.x - click.x, point.y - click.y, (point.z ?? 0) - (click.z ?? 0)) : null;
      return { junction, point, distance };
    });
  const byId = (a, b) => (a.junction.id < b.junction.id ? -1 : a.junction.id > b.junction.id ? 1 : 0);
  return rows.sort((a, b) => {
    if (a.distance == null && b.distance == null) return byId(a, b);
    if (a.distance == null) return 1;
    if (b.distance == null) return -1;
    return a.distance - b.distance || byId(a, b);
  });
}

/** "1.25 m" style distance for the nearest junction row. */
export function formatDistance(metres, toDisplay = (m) => m.toFixed(2), unit = 'm') {
  return `${toDisplay(metres)} ${unit} from the click`;
}

/**
 * Remembers where each group's Show button got to, so repeated clicks step through its junctions.
 * @returns {{ next(key: string, ids: string[]): string|null }}
 */
export function createCycler() {
  const at = new Map();
  return {
    next(key, ids) {
      if (!ids?.length) return null;
      const i = ((at.get(key) ?? -1) + 1) % ids.length;
      at.set(key, i);
      return ids[i];
    },
  };
}
