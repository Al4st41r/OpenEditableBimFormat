/**
 * pickStack.js — Picking down through what lies under the pointer in plan view (#339): a click selects the topmost
 * thing, a further click at the same place the next one below. Pure: the editor supplies the hits and the view.
 */

/** How far, in pixels, a further click may be from the first and still count as the same place. */
export const SAME_PLACE_PX = 4;

export const pickKey = (kind, id) => `${kind}:${id}`;

/** Whether an object and all its parents are visible (raycasting ignores `visible`). */
export function isShown(object) {
  for (let o = object; o; o = o.parent) if (o.visible === false) return false;
  return true;
}

/**
 * The distinct selectable things of a list of ray hits, nearest first, each with its nearest hit point.
 * A free-standing object's meshes carry `freeObjectId` (#350).
 * @param {Array<{ object: { userData: object }, point: object }>} hits - nearest first
 * @param {(elementId: string) => boolean} hasElement - whether an elementId can be selected
 * @returns {Array<{ key: string, kind: 'space'|'object'|'element', id: string, point: object }>}
 */
export function pickStack(hits, hasElement) {
  const seen = new Set();
  const out = [];
  for (const { object, point } of hits) {
    const { spaceId, freeObjectId, elementId } = object.userData;
    if (!spaceId && !freeObjectId && !hasElement(elementId)) continue;
    const kind = spaceId ? 'space' : freeObjectId ? 'object' : 'element';
    const id = spaceId || freeObjectId || elementId;
    const key = pickKey(kind, id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, kind, id, point });
  }
  return out;
}

/**
 * Which of the stack a click selects. It goes one below the last pick when the click is at the same place, the view
 * has not changed and that pick is still the selection; otherwise it is the topmost.
 * @param {{ x: number, y: number, view: string, key: string }|null} last - the state the previous call returned
 * @param {Array<{ key: string }>} stack - from pickStack, not empty
 * @param {{ x: number, y: number, view: string, selected: string|null }} click
 * @returns {{ index: number, state: { x: number, y: number, view: string, key: string } }}
 */
export function nextPick(last, stack, { x, y, view, selected }) {
  const again = !!last && last.view === view && last.key === selected && Math.hypot(x - last.x, y - last.y) <= SAME_PLACE_PX;
  const index = again ? (stack.findIndex((s) => s.key === last.key) + 1) % stack.length : 0;
  // the first click's place is kept, so small movements do not add up
  return { index, state: { x: again ? last.x : x, y: again ? last.y : y, view, key: stack[index].key } };
}
