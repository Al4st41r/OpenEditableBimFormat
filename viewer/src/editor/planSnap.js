/**
 * planSnap.js — Pure helpers connecting the 3D editor's data to the shared snap
 * engine (issue #105): build a plan-view snap scene from paths and grid axes,
 * and change a path segment's length while attached paths follow the moved end.
 */

import { setSegmentLength, findConnectedEnds } from '../snap/lineEdit.js';
import { setPathNodeAxis } from './entityFields.js';
import { axisLine, axisOrigin, isOrthogonal } from '../grid/gridAxis.js';

const flat = (p) => ({ x: p.x, y: p.y });

function snapAxis(a) {
  if (isOrthogonal(a)) return { orientation: a.direction === 'y' ? 'vertical' : 'horizontal', offset: a.offset_m, label: a.label };
  if (a.direction === 'arc') return { centre: axisOrigin(a), radius: a.radius_m, label: a.label };
  return { line: axisLine(a), label: a.label };
}

/**
 * @param {object} input
 * @param {Array<{id: string, segments: object[]}>} [input.paths]
 * @param {Array<{label?: string, direction: string, offset_m?: number, visible?: boolean}>} [input.axes]
 *        grid axes (grid/gridAxis.js): x, y, radial or arc
 * @param {Array<{segments?: object[], visible?: boolean, isZGuide?: boolean}>} [input.guides] reference lines (plan view)
 * @param {string} [input.excludePathId] a path being edited (left out)
 * @param {{x, y}|null} [input.lastPoint]
 * @param {number} [input.step] ruler step in metres
 */
export function buildPlanSnapScene({ paths = [], axes = [], guides = [], excludePathId, lastPoint = null, step = 0 } = {}) {
  const points = [];
  const segments = [];
  for (const path of paths) {
    if (path.id === excludePathId) continue;
    for (const seg of path.segments ?? []) {
      if (seg.start) points.push(flat(seg.start));
      if (seg.end) points.push(flat(seg.end));
      if (seg.type === 'line' && seg.start && seg.end) segments.push({ a: flat(seg.start), b: flat(seg.end) });
    }
  }
  for (const g of guides) {
    if (g.visible === false || g.isZGuide) continue;
    for (const seg of g.segments ?? []) {
      if (seg.type !== 'line' || !seg.start || !seg.end) continue;
      points.push(flat(seg.start), flat(seg.end));
      segments.push({ a: flat(seg.start), b: flat(seg.end) });
    }
  }
  const scene = {
    points,
    segments,
    axes: axes.filter((a) => a.visible !== false).map(snapAxis),
    lastPoint: lastPoint ? flat(lastPoint) : null,
    step,
  };
  return scene;
}

/**
 * Set the length of one straight path segment. The neighbouring segments of the
 * same path stay joined, and the ends of other paths that shared a moved end
 * (within 1 mm) move with it. Mutates `paths`; throws before changing anything.
 *
 * @returns {{ changedPathIds: string[] }}
 */
export function setPathSegmentLength(paths, pathId, segIndex, length, anchor = 'start') {
  const path = paths.find((p) => p.id === pathId);
  if (!path) throw new Error(`Unknown path "${pathId}"`);
  const seg = path.segments?.[segIndex];
  if (!seg) throw new Error(`Path "${pathId}" has no segment ${segIndex}`);
  if (seg.type !== 'line') throw new Error('Only a straight segment has an editable length');

  const oldStart = { ...seg.start }, oldEnd = { ...seg.end };
  const moved = setSegmentLength(seg.start, seg.end, length, anchor);   // throws on bad input
  const changed = new Set([pathId]);
  const shifts = [];   // [from, to]
  if (Math.hypot(moved.a.x - oldStart.x, moved.a.y - oldStart.y) > 1e-12) shifts.push([oldStart, moved.a]);
  if (Math.hypot(moved.b.x - oldEnd.x, moved.b.y - oldEnd.y) > 1e-12) shifts.push([oldEnd, moved.b]);

  // find followers before any mutation so a moved end cannot attract the wrong paths
  const followers = shifts.map(([from, to]) => ({ to, hits: findConnectedEnds(paths, from, 0.001).filter((h) => !(h.pathId === pathId && h.segIndex === segIndex)) }));

  seg.start = moved.a;
  seg.end = moved.b;
  const ownPrev = path.segments[segIndex - 1];
  const ownNext = path.segments[segIndex + 1];
  if (ownPrev && shifts.some(([from]) => from === oldStart)) ownPrev.end = { ...moved.a };
  if (ownNext && shifts.some(([from]) => from === oldEnd)) ownNext.start = { ...moved.b };

  for (const { to, hits } of followers) {
    for (const h of hits) {
      const target = paths.find((p) => p.id === h.pathId).segments[h.segIndex][h.role];
      target.x = to.x; target.y = to.y;
      changed.add(h.pathId);
    }
  }
  return { changedPathIds: [...changed] };
}

/**
 * Set one coordinate of a path node. The neighbouring segment of the same path stays joined, and so do the
 * ends of other paths that met it (within 1 mm in plan, and at the same height: a wall on the floor above
 * is a different wall). Changing a height moves only the node itself. Mutates `paths`.
 *
 * @param {{segIdx: number, role: 'start'|'end'}} node - as listed by pathSummary
 * @returns {{ changedPathIds: string[] }}
 */
export function setPathNodeWithFollowers(paths, pathId, node, axis, metres) {
  const path = paths.find((p) => p.id === pathId);
  const end = path?.segments?.[node.segIdx]?.[node.role];
  if (!end) throw new Error(`Path "${pathId}" has no ${node.role} of segment ${node.segIdx}`);
  const z = end.z ?? 0;
  const followers = axis === 'z' ? [] : findConnectedEnds(paths, end, 0.001, pathId)
    .filter((h) => Math.abs((paths.find((p) => p.id === h.pathId).segments[h.segIndex][h.role].z ?? 0) - z) <= 0.001);   // found before any change

  setPathNodeAxis(path, node, axis, metres);
  const changed = new Set([pathId]);
  for (const h of followers) {
    setPathNodeAxis(paths.find((p) => p.id === h.pathId), { segIdx: h.segIndex, role: h.role }, axis, metres);
    changed.add(h.pathId);
  }
  return { changedPathIds: [...changed] };
}

/**
 * Metres covered by one screen pixel, so snap reach feels the same at any zoom.
 *
 * @param {object} camera - a Three.js camera (only isOrthographicCamera, top, bottom, zoom, fov are read)
 * @param {number} heightPx - canvas height in pixels
 * @param {number} distance - camera distance to the point (ignored for orthographic cameras)
 */
export function metresPerPixel(camera, heightPx, distance) {
  const h = heightPx || 1;
  if (camera.isOrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / h;
  return (2 * distance * Math.tan((camera.fov * Math.PI) / 360)) / h;
}

/** The point a dragged node is measured from (angle, perpendicular and parallel snaps): the other end of its segment. */
export function snapReference(segments, segIdx, role) {
  const seg = segments?.[segIdx];
  if (!seg) return null;
  return flat(role === 'start' ? seg.end : seg.start);
}
