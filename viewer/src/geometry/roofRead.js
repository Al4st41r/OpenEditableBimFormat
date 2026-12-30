/**
 * roofRead.js — tilted solids read back as a roof slab with edge slopes (#371), the reverse of roofSlopes.js.
 *
 * The exporters write a pitched slab as one solid per roof face (and per band of a stacked profile), drawn in the tilted
 * plane of the face and extruded straight down. The answer is exact or there is none: the roof worked out from the
 * result by roofFaces must reproduce the solids. A body with level parts too is read as several slabs (readRoofParts),
 * and a panel extruded square to its slope as the slab with the same top (readSquareRoof, #395). Pure: world metres in,
 * no IFC.
 *
 * ifc-tools/src/oebf/roof_read.py does the same, with the same tolerances.
 */

import { roofFaces, faceGradient } from './roofSlopes.js';

const SNAP = 1e-3;     // metres: within this two points (or levels) are one
const FIT = 5e-3;      // metres: how near the recomputed roof must be to the solids
const UP = 1e-6;       // a run within this of vertical, and a normal within it of level
const EDGE_ON = 1e-3;  // a normal nearer level than this is a vertical face
const STEEPEST = 60;   // degrees: a panel extruded square to its plane is read as a slab up to this pitch

const r4 = (v) => Math.round(v * 1e4) / 1e4 + 0;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const area2 = (pts) => pts.reduce((s, p, i) => {
  const q = pts[(i + 1) % pts.length];
  return s + (p[0] - pts[0][0]) * (q[1] - pts[0][1]) - (p[1] - pts[0][1]) * (q[0] - pts[0][0]);
}, 0);

/** Newell's normal of a 3D polygon. */
function newell(pts) {
  const n = [0, 0, 0], o = pts[0];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    for (let k = 0; k < 3; k++) {
      const u = (k + 1) % 3, v = (k + 2) % 3;
      n[k] += (p[u] - q[u]) * (p[v] + q[v] - 2 * o[v]);
    }
  });
  return n;
}

/** Whether a solid's extrusion runs straight up or down. */
export const runsVertically = (run) => Math.abs(run[2]) > UP && Math.hypot(run[0], run[1]) <= UP * Math.abs(run[2]);

/** Whether a plane of this normal is tilted: neither level nor vertical. */
export function isTilted(normal) {
  const z = Math.abs(normal[2]) / (Math.hypot(...normal) || 1);
  return z > EDGE_ON && z < 1 - UP;
}

/** Whether a plane of this normal is level. */
const isLevel = (normal) => Math.abs(normal[2]) >= (1 - UP) * Math.hypot(...normal) && normal[2] !== 0;

const moved = (pts, run) => pts.map(p => [p[0] + run[0], p[1] + run[1], p[2] + run[2]]);

/** {top (anticlockwise in plan), thickness} of a solid extruded vertically from a plane `lies` accepts, else null. */
function faceOf({ base, run }, lies = isTilted) {
  if (!base || base.length < 3 || !runsVertically(run)) return null;
  let top = run[2] < 0 ? base : moved(base, run);
  top = top.filter((p, i) => dist(p, top[(i + top.length - 1) % top.length]) > SNAP);
  if (top.length < 3 || !lies(newell(top))) return null;
  const twice = area2(top);
  if (Math.abs(twice) < SNAP * SNAP) return null;
  return { top: twice < 0 ? [...top].reverse() : top, thickness: Math.abs(run[2]) };
}

/** The height of `face` above each vertex of `like` when the two have one plan polygon, else null. */
function heightsOn(like, face) {
  if (like.top.length !== face.top.length) return null;
  const match = like.top.map(p => face.top.find(q => dist(p, q) <= SNAP));
  if (match.some(q => !q) || face.top.some(q => !like.top.some(p => dist(p, q) <= SNAP))) return null;
  return match.map(q => q[2]);
}

/** Faces of one plan polygon together: [[{face, z (its heights in the first one's vertex order), index}]]. */
function samePlan(faces) {
  const groups = [];
  for (const [index, face] of faces.entries()) {
    let z = null;
    const group = groups.find(g => (z = heightsOn(g[0].face, face)));
    if (group) group.push({ face, z, index });
    else groups.push([{ face, z: face.top.map(p => p[2]), index }]);
  }
  return groups;
}

/**
 * The bands of each face made one solid {top, thickness, solids (indices into `faces`)}: same plan polygon, each standing
 * on the next. Bands that do not meet are solids of their own with `apart`, else the answer is null.
 */
function mergeBands(faces, apart = false) {
  const out = [];
  for (const group of samePlan(faces)) {
    group.sort((a, b) => b.z.reduce((s, v) => s + v, 0) - a.z.reduce((s, v) => s + v, 0));
    const stacks = [[group[0]]];
    for (let i = 1; i < group.length; i++) {
      const up = group[i - 1];
      if (!up.z.some((v, k) => Math.abs(v - up.face.thickness - group[i].z[k]) > SNAP)) stacks.at(-1).push(group[i]);
      else if (apart) stacks.push([group[i]]);
      else return null;
    }
    for (const stack of stacks) {
      // `z` is in the vertex order of the first face found; the top face's own order may differ
      const { face: first } = stack[0], { face: last } = stack.at(-1);
      const under = heightsOn(first, last);
      out.push({ top: first.top, thickness: first.top[0][2] - (under[0] - last.thickness), solids: stack.map(b => b.index) });
    }
  }
  return out;
}

/** A face's plane: its gradient, and its height at a plan point. */
function plane(top) {
  const g = faceGradient(top.map(p => ({ x: p[0], y: p[1], rise: p[2] })));
  const o = top[0];
  return { g, at: (p) => o[2] + g.x * (p[0] - o[0]) + g.y * (p[1] - o[1]) };
}

/** The faces' union as one loop: {points [[x, y]], faces (the face index of each edge)}, or null. */
function outlineOf(faces) {
  const points = [];
  const snap = (p) => {
    const i = points.findIndex(q => dist(p, q) <= SNAP);
    if (i >= 0) return i;
    points.push([p[0], p[1]]);
    return points.length - 1;
  };
  const rings = faces.map(f => f.top.map(snap).filter((v, i, all) => v !== all[(i + all.length - 1) % all.length]));
  const edges = new Map();   // "a,b" -> [a, b, face]
  for (const [face, ring] of rings.entries()) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const p = points[a], q = points[b], len = dist(p, q);
      const ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len;
      // split at the other faces' corners lying on it (a T-junction)
      const inner = points.map((r, v) => ({ v, t: (r[0] - p[0]) * ux + (r[1] - p[1]) * uy, off: Math.abs((r[1] - p[1]) * ux - (r[0] - p[0]) * uy) }))
        .filter(s => s.v !== a && s.v !== b && s.off <= SNAP && s.t > 0 && s.t < len)
        .sort((m, n) => m.t - n.t);
      const stops = [a, ...inner.map(s => s.v), b];
      for (let k = 0; k + 1 < stops.length; k++) {
        const key = `${stops[k]},${stops[k + 1]}`, back = `${stops[k + 1]},${stops[k]}`;
        if (edges.has(back)) edges.delete(back);
        else if (edges.has(key)) return null;
        else edges.set(key, [stops[k], stops[k + 1], face]);
      }
    }
  }
  const next = new Map();
  for (const [a, b, face] of edges.values()) {
    if (next.has(a)) return null;
    next.set(a, [b, face]);
  }
  if (next.size < 3) return null;
  const start = next.keys().next().value;
  const loop = [], of = [];
  let v = start;
  do {
    const step = next.get(v);
    if (!step || loop.length >= next.size) return null;
    loop.push(points[v]);
    of.push(step[1]);
    v = step[0];
  } while (v !== start);
  return loop.length === next.size ? { points: loop, faces: of } : null;
}

/** Whether plan point `p` is within `tol` of an edge of the polygon [[x, y, ...]]. */
const onEdge = (poly, p, tol) => poly.some((a, i) => {
  const b = poly[(i + 1) % poly.length];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) <= tol;
});

/** Whether plan point `p` is inside the polygon [[x, y, ...]] or within `tol` of its edge. */
function holds(poly, p, tol) {
  if (onEdge(poly, p, tol)) return true;
  let inside = false;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) * dx / dy) inside = !inside;
  }
  return inside;
}

const samples = (top) => top.flatMap((p, i) => [p, p.map((v, k) => (v + top[(i + 1) % top.length][k]) / 2)]);

/** Whether the roof of `slab` on `outline` has the same top as the read faces. */
function reproduces(slab, outline, faces) {
  const roof = roofFaces(slab, {
    segments: outline.map(([x, y], i) => {
      const [qx, qy] = outline[(i + 1) % outline.length];
      return { type: 'line', start: { x, y, z: 0 }, end: { x: qx, y: qy, z: 0 } };
    }),
  });
  if (roof.error) return false;
  const made = roof.faces.map(f => f.poly.map(p => [p.x, p.y, slab.elevation_m + p.rise]));
  const on = (from, to) => {
    const planes = to.map(top => ({ top, at: plane(top).at }));
    return from.every(top => samples(top).every(p => planes.some(f => holds(f.top, p, FIT) && Math.abs(f.at(p) - p[2]) <= FIT)));
  };
  const read = faces.map(f => f.top);
  return on(read, made) && on(made, read);
}

/** Neighbouring edges in one straight line made one, when both are gables or both eaves of one slope. */
function mergeInLine(points, slopes) {
  for (let i = 0; i < points.length && points.length > 3;) {
    const n = points.length;
    const a = points[(i + n - 1) % n], p = points[i], b = points[(i + 1) % n];
    const before = slopes[(i + n - 1) % n], after = slopes[i];
    const same = before === null ? after === null : after !== null && Math.abs(before - after) <= 1e-3;
    const len = dist(a, b);
    const straight = len > SNAP && Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / len <= SNAP
      && (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]) > 0;
    if (same && straight) { points.splice(i, 1); slopes.splice(i, 1); i = 0; } else i++;
  }
}

/**
 * The roof slab whose body is `solids`: [{base: [[x, y, z]] (the drawn polygon, world metres), run: [x, y, z] (the whole
 * extrusion)}]. Returns {outline: [[x, y]], edge_slopes_deg, thickness, elevation} (elevation: the top at the eaves), or
 * null when a roof with edge slopes does not reproduce them exactly.
 */
export function readRoof(solids) {
  const each = solids.map(s => faceOf(s));
  if (!each.length || each.some(f => !f)) return null;
  const faces = mergeBands(each);
  if (!faces || faces.some(f => Math.abs(f.thickness - faces[0].thickness) > SNAP)) return null;
  const outline = outlineOf(faces);
  if (!outline) return null;
  const planes = faces.map(f => plane(f.top));
  const eaves = Math.min(...faces.flatMap(f => f.top.map(p => p[2])));
  const points = outline.points;
  const slopes = points.map((a, i) => {
    const b = points[(i + 1) % points.length], { g, at } = planes[outline.faces[i]];
    if (Math.abs(at(a) - eaves) > FIT || Math.abs(at(b) - eaves) > FIT) return null;
    const len = dist(a, b), dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len, steep = Math.hypot(g.x, g.y);
    // rising inwards (to the left of an anticlockwise edge), square to it
    if (!(g.y * dx - g.x * dy > 0) || Math.abs(g.x * dx + g.y * dy) > 1e-3 * steep) return null;
    const deg = Math.atan(steep) * 180 / Math.PI, near = Math.round(deg * 1e3) / 1e3;
    return Math.abs(deg - near) <= 5e-5 ? near : r4(deg);
  });
  if (slopes.every(s => s === null)) return null;
  mergeInLine(points, slopes);
  const result = {
    outline: points.map(p => [r4(p[0]), r4(p[1])]), edge_slopes_deg: slopes, thickness: r4(faces[0].thickness), elevation: r4(eaves),
  };
  const slab = { edge_slopes_deg: slopes, thickness_m: result.thickness, elevation_m: result.elevation };
  return reproduces(slab, result.outline, faces) ? result : null;
}

/** Whether an edge of each of two faces lies on one plan line, the two overlapping by more than SNAP. */
function joined(a, b) {
  return a.top.some((p, i) => {
    const q = a.top[(i + 1) % a.top.length], len = dist(p, q);
    const ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len;
    const along = (r) => (r[0] - p[0]) * ux + (r[1] - p[1]) * uy;
    const off = (r) => Math.abs((r[1] - p[1]) * ux - (r[0] - p[0]) * uy);
    return b.top.some((r, k) => {
      const s = b.top[(k + 1) % b.top.length];
      if (off(r) > SNAP || off(s) > SNAP) return false;
      const t = [along(r), along(s)];
      return Math.min(len, Math.max(...t)) - Math.max(0, Math.min(...t)) > SNAP;
    });
  });
}

/** The faces' indices in connected groups (`joined`), each ascending. */
function components(faces) {
  const left = new Set(faces.keys()), out = [];
  for (const start of faces.keys()) {
    if (!left.delete(start)) continue;
    const group = [start];
    for (const i of group) for (const j of [...left]) if (joined(faces[i], faces[j])) { left.delete(j); group.push(j); }
    out.push(group.sort((m, n) => m - n));
  }
  return out;
}

/** readRoof of the solids at `indices`, with `solids`: those indices; else null. */
function roofOf(solids, indices) {
  const roof = readRoof(indices.map(i => solids[i]));
  return roof && { ...roof, solids: indices };
}

/**
 * The slabs of a body with both level and tilted solids (as readRoof's, #395): [{outline, edge_slopes_deg (null when
 * level), thickness, elevation (its top; at the eaves of a roof), solids (indices, ascending)}], the largest in plan
 * first. The level solids of one plan polygon standing on each other are one slab. The tilted ones are one roof, else a
 * roof for each connected group of faces, else for each face. null when any solid is left over, or none is level or none
 * tilted.
 */
export function readRoofParts(solids) {
  const level = [], tilted = [];   // [{...face, index}]
  for (const [index, solid] of solids.entries()) {
    const flat = faceOf(solid, isLevel), face = flat ?? faceOf(solid);
    if (!face) return null;
    (flat ? level : tilted).push({ ...face, index });
  }
  if (!level.length || !tilted.length) return null;
  const indices = (faces, at) => at.map(i => faces[i].index).sort((m, n) => m - n);
  const parts = mergeBands(level, true).map(({ top, thickness, solids: at }) => {
    const points = top.map(p => [p[0], p[1]]);
    mergeInLine(points, points.map(() => null));
    return {
      outline: points.map(p => [r4(p[0]), r4(p[1])]), edge_slopes_deg: null, thickness: r4(thickness),
      elevation: r4(Math.max(...top.map(p => p[2]))), solids: indices(level, at),
    };
  });
  const whole = roofOf(solids, tilted.map(f => f.index));
  if (whole) parts.push(whole);
  else {
    for (const group of components(tilted)) {
      const faces = group.map(i => tilted[i]);
      const roof = roofOf(solids, faces.map(f => f.index));
      const roofs = roof ? [roof] : samePlan(faces).map(g => roofOf(solids, indices(faces, g.map(b => b.index))));
      if (roofs.some(r => !r)) return null;
      parts.push(...roofs);
    }
  }
  const size = (part) => Math.round(Math.abs(area2(part.outline)) / 2 * 1e3);
  return parts.sort((a, b) => size(b) - size(a) || a.solids[0] - b.solids[0]);
}

/** Whether a solid is a panel: drawn in a tilted plane and extruded square to it by less than its least width (#395). */
function isSquarePanel({ base, run }) {
  if (!base || base.length < 3) return false;
  const n = newell(base), size = Math.hypot(...n), length = Math.hypot(...run);
  if (!(size > SNAP * SNAP) || !(length > 0) || !isTilted(n)) return false;
  const [x, y, z] = n.map(v => v / size);
  const across = Math.hypot(run[1] * z - run[2] * y, run[2] * x - run[0] * z, run[0] * y - run[1] * x);
  if (across > UP * length) return false;
  const widths = base.flatMap((p, i) => {
    const q = base[(i + 1) % base.length], e = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], len = Math.hypot(...e);
    if (len <= SNAP) return [];
    const u = [(y * e[2] - z * e[1]) / len, (z * e[0] - x * e[2]) / len, (x * e[1] - y * e[0]) / len];
    const t = base.map(r => (r[0] - p[0]) * u[0] + (r[1] - p[1]) * u[1] + (r[2] - p[2]) * u[2]);
    return [Math.max(...t) - Math.min(...t)];
  });
  return length < Math.min(...widths);
}

/** Whether a body holds a level solid run vertically and a tilted panel run square to its plane: no one slab is that (#395). */
export const panelOnSlab = (solids) => solids.some(s => faceOf(s, isLevel)) && solids.some(isSquarePanel);

/**
 * The roof slab with the top face and the volume of one panel extruded square to its slope, its edges plumb instead of
 * square (#395): readRoof's answer with `solids` [0]; null when the solid is no such panel (isSquarePanel), is steeper
 * than STEEPEST or has no edge along its eaves.
 */
export function readSquareRoof(solid) {
  if (!isSquarePanel(solid)) return null;
  const { base, run } = solid, n = newell(base);
  const cos = Math.abs(n[2]) / Math.hypot(...n);
  if (cos < Math.cos(STEEPEST * Math.PI / 180) - 1e-9) return null;
  const top = run[2] < 0 ? base : moved(base, run);
  return roofOf([{ base: top, run: [0, 0, -Math.hypot(...run) / cos] }], [0]);
}

/** Whether two plan polygons [[x, y]] share some area; touching along an edge or at a corner is none (#395). */
export function ringsOverlap(a, b) {
  // the middles of the pieces the edges of `ring` are cut into by the corners and edges of `other`
  const middles = (ring, other) => ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length], dx = q[0] - p[0], dy = q[1] - p[1], len2 = dx * dx + dy * dy;
    if (!(len2 > 0)) return [];
    const stops = [0, 1];
    other.forEach((r, k) => {
      const s = other[(k + 1) % other.length], ex = s[0] - r[0], ey = s[1] - r[1], d = dx * ey - dy * ex;
      stops.push(((r[0] - p[0]) * dx + (r[1] - p[1]) * dy) / len2);
      if (d) stops.push(((r[0] - p[0]) * ey - (r[1] - p[1]) * ex) / d);
    });
    const t = stops.filter(v => v >= 0 && v <= 1).sort((m, n) => m - n);
    return t.slice(1).map((v, k) => (v + t[k]) / 2).map(v => [p[0] + dx * v, p[1] + dy * v]);
  });
  const enters = (points, poly) => points.some(p => holds(poly, p, 0) && !onEdge(poly, p, SNAP));
  const ofA = middles(a, b);
  // neither outline enters the other: they share area only when they are the same
  return enters(ofA, b) || enters(middles(b, a), a) || (ofA.length > 0 && ofA.every(p => onEdge(b, p, SNAP)));
}
