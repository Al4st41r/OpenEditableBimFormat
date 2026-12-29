/**
 * roofRead.js — tilted solids read back as a roof slab with edge slopes (#371), the reverse of roofSlopes.js.
 *
 * The exporters write a pitched slab as one solid per roof face (and per band of a stacked profile), drawn in the tilted
 * plane of the face and extruded straight down. The answer is exact or there is none: the roof worked out from the
 * result by roofFaces must reproduce the solids. Pure: world metres in, no IFC.
 *
 * ifc-tools/src/oebf/roof_read.py does the same, with the same tolerances.
 */

import { roofFaces, faceGradient } from './roofSlopes.js';

const SNAP = 1e-3;     // metres: within this two points (or levels) are one
const FIT = 5e-3;      // metres: how near the recomputed roof must be to the solids
const UP = 1e-6;       // a run within this of vertical, and a normal within it of level
const EDGE_ON = 1e-3;  // a normal nearer level than this is a vertical face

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

/** {top (anticlockwise in plan), thickness} of a solid drawn in a tilted plane and extruded vertically, else null. */
function faceOf({ base, run }) {
  if (!base || base.length < 3 || !runsVertically(run)) return null;
  let top = run[2] < 0 ? base : base.map(p => [p[0] + run[0], p[1] + run[1], p[2] + run[2]]);
  top = top.filter((p, i) => dist(p, top[(i + top.length - 1) % top.length]) > SNAP);
  if (top.length < 3 || !isTilted(newell(top))) return null;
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

/** The bands of each roof face made one solid: same plan polygon, each standing on the next; null when there is a gap. */
function mergeBands(faces) {
  const groups = [];
  for (const face of faces) {
    let z = null;
    const group = groups.find(g => (z = heightsOn(g[0].face, face)));
    if (group) group.push({ face, z });
    else groups.push([{ face, z: face.top.map(p => p[2]) }]);
  }
  const out = [];
  for (const group of groups) {
    group.sort((a, b) => b.z.reduce((s, v) => s + v, 0) - a.z.reduce((s, v) => s + v, 0));
    for (let i = 1; i < group.length; i++) {
      const up = group[i - 1];
      if (up.z.some((v, k) => Math.abs(v - up.face.thickness - group[i].z[k]) > SNAP)) return null;
    }
    // `z` is in the vertex order of the first face found; the top face's own order may differ
    const first = group[0].face, last = group[group.length - 1].face;
    const under = heightsOn(first, last);
    out.push({ top: first.top, thickness: first.top[0][2] - (under[0] - last.thickness) });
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

/** Whether plan point `p` is inside the polygon [[x, y, ...]] or within `tol` of its edge. */
function holds(poly, p, tol) {
  let inside = false;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) <= tol) return true;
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
  const each = solids.map(faceOf);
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
