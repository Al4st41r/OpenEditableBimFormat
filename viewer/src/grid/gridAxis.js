/**
 * gridAxis.js
 *
 * Single home for the grid axis direction convention (OEBF-GUIDE.md,
 * "Axis direction convention"; issue #102). `direction` names the way the axis
 * RUNS:
 *
 *   'y' - runs north-south, positioned at x = offset_m
 *   'x' - runs east-west,   positioned at y = offset_m
 *
 *   'radial' - a line from `origin` at `angle_deg` (anticlockwise from +X)
 *   'arc'    - a circle about `origin` of radius `radius_m`
 *
 * `origin` is (0, 0) when absent. Where two axes meet (intersectAxes): straight
 * axes meet as endless lines, a radial axis included, so that an x/y grid turned
 * by an IFC merge keeps its grid points on both sides of each origin. Against an
 * arc a radial axis is a ray. Two axes that meet twice do not name one point.
 *
 * Used by loadGrid.js (viewer), gridOverlayManager.js (editor) and the junction
 * detail resolver, so all three agree. Python twin: ifc-tools/src/oebf/grid_axis.py.
 */

import * as THREE from 'three';

const PARALLEL = 1e-6;       // sine of the angle between two axes
const SAME_POINT_M = 1e-6;
const GRAZING = Math.sin((10 * Math.PI) / 180);   // axes nearer parallel than this do not set each other's drawn length
const ARC_STEP = (5 * Math.PI) / 180;
const TURN = 2 * Math.PI;
const tidy = (x) => Math.round(x * 1e9) / 1e9 + 0;

export const isOrthogonal = (axis) => axis?.direction === 'x' || axis?.direction === 'y';
/** Can the axis be drawn and used: a known direction with the numbers it needs. */
export const isDrawable = (axis) => (isOrthogonal(axis) ? Number.isFinite(axis.offset_m)
  : axis?.direction === 'radial' ? Number.isFinite(axis.angle_deg) && hasOrigin(axis)
    : axis?.direction === 'arc' && Number.isFinite(axis.radius_m) && axis.radius_m > 0 && hasOrigin(axis));

export const axisOrigin = (axis) => ({ x: axis.origin?.x ?? 0, y: axis.origin?.y ?? 0 });
const hasOrigin = (axis) => { const o = axisOrigin(axis); return Number.isFinite(o.x) && Number.isFinite(o.y); };

function assertDirection(direction) {
  if (direction !== 'x' && direction !== 'y') {
    throw new Error(`Unsupported grid axis direction "${direction}" (expected 'x' or 'y')`);
  }
}

/**
 * Plan-view end points of an axis.
 *
 * @param {'x'|'y'} direction
 * @param {number} offset - metres
 * @param {number} min - start of the run along the axis (metres)
 * @param {number} max - end of the run along the axis (metres)
 */
export function axisEndpoints(direction, offset, min, max) {
  assertDirection(direction);
  return direction === 'y'
    ? { a: { x: offset, y: min }, b: { x: offset, y: max } }
    : { a: { x: min, y: offset }, b: { x: max, y: offset } };
}

/**
 * A vertical plane for the axis, standing on z = 0, already positioned in
 * world space (no mesh rotation needed, so no Euler ordering issues; see #59).
 *
 * @param {'x'|'y'} direction
 * @param {number} offset - metres
 * @param {number} length - extent along the axis, centred on 0
 * @param {number} height - metres
 * @returns {THREE.BufferGeometry}
 */
export function axisPlaneGeometry(direction, offset, length, height) {
  assertDirection(direction);
  const g = new THREE.PlaneGeometry(length, height); // local: x = length, y = height
  g.rotateX(Math.PI / 2);                            // now spans x and z (y = 0)
  g.translate(0, 0, height / 2);                     // stand on z = 0
  if (direction === 'y') g.rotateZ(Math.PI / 2);     // run along y instead of x
  g.translate(direction === 'y' ? offset : 0, direction === 'x' ? offset : 0, 0);
  return g;
}

/**
 * How far a vertical grid plane should run: across the axes that cross it, plus a margin, so the planes
 * outline the grid instead of filling the scene.
 *
 * @param {'x'|'y'} direction - the axis being drawn
 * @param {Array<{direction: 'x'|'y', offset_m: number}>} axes - every axis of every grid
 * @returns {{min: number, max: number}} along the axis, in metres
 */
export function axisPlaneExtent(direction, axes, margin = 1.5, fallback = 10) {
  assertDirection(direction);
  const crossing = axes.filter((a) => a.direction !== direction && isOrthogonal(a)).map((a) => a.offset_m);
  if (!crossing.length) return { min: -fallback, max: fallback };
  return { min: Math.min(...crossing) - margin, max: Math.max(...crossing) + margin };
}

/** Which coordinate an axis fixes, for list labels: { coord: 'X'|'Y', value }. */
export function axisLabel(direction, offset) {
  assertDirection(direction);
  return { coord: direction === 'y' ? 'X' : 'Y', value: offset };
}

/** A straight axis as a point and a unit direction in plan; null for an arc. */
export function axisLine(axis) {
  if (axis.direction === 'y') return { p: { x: axis.offset_m, y: 0 }, d: { x: 0, y: 1 } };
  if (axis.direction === 'x') return { p: { x: 0, y: axis.offset_m }, d: { x: 1, y: 0 } };
  if (axis.direction !== 'radial') return null;
  const t = (axis.angle_deg * Math.PI) / 180;
  return { p: axisOrigin(axis), d: { x: Math.cos(t), y: Math.sin(t) } };
}

const cross = (a, b) => a.x * b.y - a.y * b.x;
const along = ({ p, d }, t) => ({ x: p.x + t * d.x, y: p.y + t * d.y });

/** Distance along l1 to its crossing with l2; null when they are parallel. */
function lineCrossing(l1, l2) {
  const c = cross(l1.d, l2.d);
  return Math.abs(c) < PARALLEL ? null : cross({ x: l2.p.x - l1.p.x, y: l2.p.y - l1.p.y }, l2.d) / c;
}

/** Distances along a straight axis at which it meets an arc: none, one or two. A radial axis is a ray here. */
function arcCrossings(axis, arc) {
  const { p, d } = axisLine(axis), o = axisOrigin(arc);
  const w = { x: p.x - o.x, y: p.y - o.y };
  const mid = -(w.x * d.x + w.y * d.y);
  const off = cross(d, w);                       // signed distance of the arc's centre from the line
  const gap = arc.radius_m - Math.abs(off);
  if (gap < -SAME_POINT_M) return [];
  const half = Math.sqrt(Math.max(0, arc.radius_m ** 2 - off ** 2));
  const ts = gap <= SAME_POINT_M ? [mid] : [mid - half, mid + half];
  return axis.direction === 'radial' ? ts.filter((t) => t >= -SAME_POINT_M) : ts;
}

/**
 * The plan point where two axes of a grid meet.
 * @throws {Error} when they do not meet, or meet at more than one point
 */
export function intersectAxes(a, b) {
  for (const axis of [a, b]) if (!isDrawable(axis)) throw new Error(`Axis "${axis?.id}" (${axis?.direction}) is not a usable grid axis`);
  const names = `Axes "${a.id}" and "${b.id}"`;
  if (a.direction === 'arc' && b.direction === 'arc') throw new Error(`${names} are both arcs; a point needs a straight or radial axis`);
  const [line, other] = a.direction === 'arc' ? [b, a] : [a, b];
  let ts;
  if (other.direction === 'arc') ts = arcCrossings(line, other);
  else {
    const t = lineCrossing(axisLine(line), axisLine(other));
    if (t === null) throw new Error(`${names} are parallel and do not intersect`);
    ts = [t];
  }
  if (!ts.length) throw new Error(`${names} do not intersect`);
  if (ts.length > 1) throw new Error(`${names} meet at two points, so they do not name one place`);
  const q = along(axisLine(line), ts[0]);
  return { x: tidy(q.x), y: tidy(q.y) };
}

/** Why two axes do not name one place, or null when they do. */
export function axesProblem(a, b) {
  try { intersectAxes(a, b); return null; } catch (err) { return err.message; }
}

const samePoint = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) <= SAME_POINT_M;

/** How far a straight axis runs to reach every axis that crosses it, or null when none does. */
function lineExtent(axis, axes) {
  const line = axisLine(axis), ts = [];
  let centred = false;                           // a radial axis of a fan: it starts at the centre
  for (const o of axes) {
    if (o === axis || !isDrawable(o)) continue;
    const shares = axis.direction === 'radial' && !isOrthogonal(o) && samePoint(axisOrigin(o), line.p);
    if (o.direction === 'arc') {
      ts.push(...arcCrossings(axis, o));
      if (shares) centred = true;
    } else if (Math.abs(cross(line.d, axisLine(o).d)) >= GRAZING) {
      ts.push(lineCrossing(line, axisLine(o)));
      if (shares) centred = true;
    } else if (shares && Math.abs(cross(line.d, axisLine(o).d)) >= PARALLEL) centred = true;
  }
  if (centred) ts.push(0);
  return ts.length ? { min: Math.min(...ts), max: Math.max(...ts), centred } : null;
}

/** The part of an arc its grid's radial axes span: the whole circle unless they leave half of it or more empty. */
function arcSpan(axis, axes) {
  const whole = { start: 0, sweep: TURN };
  const o = axisOrigin(axis);
  const angles = axes.filter((a) => a.direction === 'radial' && isDrawable(a) && samePoint(axisOrigin(a), o))
    .map((a) => ((((a.angle_deg * Math.PI) / 180) % TURN) + TURN) % TURN).sort((p, q) => p - q);
  if (angles.length < 2) return whole;
  const gaps = angles.map((t, i) => ({ after: t, size: i + 1 < angles.length ? angles[i + 1] - t : angles[0] + TURN - t }));
  const widest = gaps.reduce((m, g) => (g.size > m.size ? g : m));
  const sweep = TURN - widest.size;
  if (widest.size < Math.PI - 1e-6 || sweep < 1e-6 || (angles.length === 2 && sweep > Math.PI - 1e-6)) return whole;
  return { start: widest.after + widest.size, sweep };
}

/**
 * The plan line to draw for an axis: two points, or a run of points for an arc.
 *
 * @param {object} axis
 * @param {object[]} axes - the axes of the same grid; those that cross it set its length
 * @param {{ margin?: number, fallback?: number }} [opts] - metres past the last crossing; length of a radial axis nothing crosses
 * @returns {Array<{x: number, y: number}>}
 */
export function axisPolyline(axis, axes, { margin = 0, fallback = 10 } = {}) {
  if (axis.direction === 'arc') {
    const o = axisOrigin(axis), r = axis.radius_m;
    let { start, sweep } = arcSpan(axis, axes);
    if (sweep < TURN) {
      const extra = Math.min(margin / r, (TURN - sweep) / 4);
      start -= extra; sweep += 2 * extra;
    }
    const n = Math.max(2, Math.ceil(sweep / ARC_STEP - 1e-9));
    return Array.from({ length: n + 1 }, (_, i) => {
      const t = start + (sweep * i) / n;
      return { x: o.x + r * Math.cos(t), y: o.y + r * Math.sin(t) };
    });
  }
  const line = axisLine(axis);
  const e = lineExtent(axis, axes) ?? { min: 0, max: 0, centred: axis.direction === 'radial' };
  if (axis.direction === 'radial' && e.max - e.min < SAME_POINT_M) e.max = e.min + fallback;
  const atCentre = e.centred && Math.abs(e.min) < SAME_POINT_M;
  return [along(line, atCentre ? e.min : e.min - margin), along(line, e.max + margin)];
}

/** A vertical sheet standing on z = 0 along a plan line (for the 3D planes of radial and arc axes). */
export function sheetGeometry(points, height) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap((p) => [p.x, p.y, 0, p.x, p.y, height]), 3));
  g.setIndex(points.slice(1).flatMap((_, i) => { const k = 2 * i; return [k, k + 2, k + 1, k + 1, k + 2, k + 3]; }));
  g.computeVertexNormals();
  return g;
}

/**
 * What places an axis, for lists and pickers, eg "x = 5400 mm", "30°", "r = 6000 mm".
 * @param {(metres: number) => string} length - formats a length with its unit
 */
export function describeAxis(axis, length) {
  if (axis.direction === 'radial') return `${tidy(axis.angle_deg)}°`;
  if (axis.direction === 'arc') return `r = ${length(axis.radius_m)}`;
  return `${axis.direction === 'y' ? 'x' : 'y'} = ${length(axis.offset_m)}`;
}
