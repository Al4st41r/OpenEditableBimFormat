/**
 * wallTop.js — sloping wall tops (#187).
 *
 * An element's optional `top` (element schema) is one plane or a list of planes; the wall's top is the lowest of them
 * at each point in plan, and it sets the wall's height (it may rise above the profile's height_limit_m). Two forms:
 *
 *   { "type": "plane", "height_at_start_m": 2.4, "height_at_end_m": 5.1 }
 *     heights above the path's first and last points; the plane runs straight between them and is level at right
 *     angles to the line joining them in plan (the common case: the slope runs along the wall). On a path with no
 *     horizontal run (a post) it is a level plane at the start height (#288).
 *   { "type": "plane", "point": {x, y, z}, "normal": {x, y, z} }
 *     any plane, in model coordinates; the normal points up, out of the wall.
 *
 * Either form may carry a `boundary` (#222): a plan polygon [{x, y}, ...] in model coordinates, at least three points.
 * The plane then applies only inside it (an IfcPolygonalBoundedHalfSpace with a vertical prism). The top at a point
 * is the lowest of the planes that apply there. A bounded plane sets the top inside its boundary, raising the wall as
 * well as lowering it, as an unbounded one does (#253). Where no plane applies (outside every boundary, with no
 * unbounded plane) the wall keeps its profile height above the path.
 *
 * The sweep (sweep.js) makes the bands (or, in a profile of coursed regions only, the courses, #253) tall enough to
 * reach the highest point of the top, adds a path point where two planes cross (a ridge), and then brings every vertex
 * above the top down onto it (clampMeshToTop), and a vertex that no plane covers down to the profile height.
 */

import { convexParts } from './convexParts.js';

/** A plane's boundary as [[x, y], ...], or null for none (or one with fewer than three points). */
function readBoundary(t) {
  if (!Array.isArray(t.boundary)) return null;
  const pts = t.boundary.filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y)).map(p => [p.x, p.y]);
  return pts.length >= 3 ? pts : null;
}

/** Whether (x, y) lies inside a plan polygon [[x, y], ...] (even-odd; a point on an edge may fall either way). */
export function insidePolygon(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], [bx, by] = poly[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) hit = !hit;
  }
  return hit;
}

/** Metres within which a point on the edge of a boundary counts as inside it (mesh vertices are 32-bit floats). */
const ON_EDGE_M = 1e-5;

/** Whether (x, y) lies on an edge of a plan polygon, so that planes that share an edge leave no gap between them (#338). */
function onPolygonEdge(poly, x, y) {
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], dx = poly[i][0] - ax, dy = poly[i][1] - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    if (Math.hypot(ax + dx * t - x, ay + dy * t - y) < ON_EDGE_M) return true;
  }
  return false;
}

/** Whether a plane applies at (x, y): everywhere, or inside its boundary or on the edge of it. */
const applies = (p, x, y) => !p.boundary || insidePolygon(p.boundary, x, y) || onPolygonEdge(p.boundary, x, y);

/**
 * The element's top as world planes { point: [x,y,z], n: [a,b,c], boundary? } with c > 0 (the normal points up) and
 * `boundary` a plan polygon [[x, y], ...] for a bounded plane. Vertical planes are left out. A start/end form on a path
 * whose ends coincide in plan (a post) is a level plane at the start height (#288).
 * @param {object|object[]|undefined} top - element.top
 * @param {Array<{x,y,z}>} pathPoints - the element's path, before offsets
 * @returns {Array<{point:number[], n:number[]}>}
 */
export function topPlanes(top, pathPoints) {
  if (!top) return [];
  const list = Array.isArray(top) ? top : [top];
  const out = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    if (t.point && t.normal) {
      let n = [t.normal.x ?? 0, t.normal.y ?? 0, t.normal.z ?? 0];
      const l = Math.hypot(...n);
      if (!(l > 1e-12)) continue;
      n = n.map(v => v / l);
      if (n[2] < 0) n = n.map(v => -v);
      if (n[2] < 1e-6) continue;
      out.push(withBoundary({ point: [t.point.x ?? 0, t.point.y ?? 0, t.point.z ?? 0], n }, t));
      continue;
    }
    const h0 = t.height_at_start_m, h1 = t.height_at_end_m;
    if (typeof h0 !== 'number' || typeof h1 !== 'number' || !pathPoints?.length) continue;
    const a = pathPoints[0], b = pathPoints[pathPoints.length - 1];
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
    const z0 = (a.z ?? 0) + h0, z1 = (b.z ?? 0) + h1;
    if (!(L > 1e-9)) {
      // no horizontal run (a post): level at the start height; height_at_end_m is not used (#288)
      out.push(withBoundary({ point: [a.x, a.y, z0], n: [0, 0, 1] }, t));
      continue;
    }
    const slope = (z1 - z0) / L;
    const n = [-slope * dx / L, -slope * dy / L, 1];
    const l = Math.hypot(...n);
    out.push(withBoundary({ point: [a.x, a.y, z0], n: n.map(v => v / l) }, t));
  }
  return out;
}

function withBoundary(plane, t) {
  const boundary = readBoundary(t);
  return boundary ? { ...plane, boundary } : plane;
}

/** Height of a plane above (x, y). */
const planeZ = (p, x, y) => p.point[2] - (p.n[0] * (x - p.point[0]) + p.n[1] * (y - p.point[1])) / p.n[2];

/** The top at (x, y): the lowest of the planes that apply there, or Infinity when none does (the wall is not cut). */
export function topZ(planes, x, y) {
  let z = Infinity;
  for (const p of planes) if (applies(p, x, y)) z = Math.min(z, planeZ(p, x, y));
  return z;
}

/** Half the width of the step at a boundary edge, in metres: a path point goes this far either side of a crossing. */
export const BOUNDARY_STEP_M = 0.001;

/**
 * The path with a point added on each straight leg wherever the lowest plane changes along it (a ridge or a valley
 * between two planes), so the swept top can fold there, and a pair of points BOUNDARY_STEP_M either side of each place
 * the leg crosses the edge of a plane's boundary, so the top steps there nearly vertically (#222). Closed and open
 * paths alike; the input is not changed.
 */
export function insertTopBreaks(points, planes) {
  const bounded = planes.some(p => p.boundary);
  if ((planes.length < 2 && !bounded) || points.length < 2) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const ts = [];
    for (let j = 0; j < planes.length; j++) {
      for (let k = j + 1; k < planes.length; k++) {
        const fa = planeZ(planes[j], a.x, a.y) - planeZ(planes[k], a.x, a.y);
        const fb = planeZ(planes[j], b.x, b.y) - planeZ(planes[k], b.x, b.y);
        if (fa === fb || fa * fb >= 0) continue;
        const t = fa / (fa - fb);
        if (t <= 1e-6 || t >= 1 - 1e-6) continue;
        const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
        // a crossing only matters where both planes apply and these two are the lowest
        if (!applies(planes[j], x, y) || !applies(planes[k], x, y)) continue;
        if (Math.abs(topZ(planes, x, y) - planeZ(planes[j], x, y)) < 1e-9) ts.push(t);
      }
    }
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L > 1e-9) {
      const d = BOUNDARY_STEP_M / L;
      for (const p of planes) {
        if (!p.boundary) continue;
        for (const t of legCrossings(a, b, p.boundary)) {
          for (const u of [t - d, t + d]) if (u > 1e-6 && u < 1 - 1e-6) ts.push(u);
        }
      }
    }
    ts.sort((u, v) => u - v);
    for (let n = ts.length - 1; n > 0; n--) if (ts[n] - ts[n - 1] < 1e-9) ts.splice(n, 1);
    for (const t of ts) {
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: (a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * t });
    }
    out.push(b);
  }
  return out;
}

/** The parameters t in (0, 1) at which the plan segment a-b crosses the edges of a polygon. */
function legCrossings(a, b, poly) {
  return legEdgeCrossings(a, b, poly).map(c => c.t);
}

/** As legCrossings, each crossing with the polygon edge it crosses: {t, edge: [[x, y], [x, y]]}. */
function legEdgeCrossings(a, b, poly) {
  const out = [];
  const dx = b.x - a.x, dy = b.y - a.y;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [px, py] = poly[j], [qx, qy] = poly[i];
    const ex = qx - px, ey = qy - py;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-15) continue;   // parallel: the leg runs along the edge or beside it
    const t = ((px - a.x) * ey - (py - a.y) * ex) / den;
    const s = ((px - a.x) * dy - (py - a.y) * dx) / den;
    if (t > 0 && t < 1 && s >= 0 && s <= 1) out.push({ t, edge: [poly[j], poly[i]] });
  }
  return out;
}

/**
 * The plan points of a leg's strip (`reach` either side of a-b) where the lowest of several planes can peak away from
 * the path's points (#338): where the lines along which two planes meet cross each other or the strip's sides, for a
 * ridge beside the path or the top of a hip. As ifc-tools wall_top._peaks. Returns [{ s, x, y }], s metres along the leg.
 */
function stripPeaks(planes, a, b, reach) {
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  if (planes.length < 2 || !(L > 1e-12)) return [];
  const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
  const sides = [[0, 1, -reach], [0, 1, reach], [1, 0, 0], [1, 0, L]];   // c0 s + c1 o = c2, o metres to the left
  const heights = planes.map((p) => {
    const gx = -p.n[0] / p.n[2], gy = -p.n[1] / p.n[2];
    return [gx * ux + gy * uy, -gx * uy + gy * ux, planeZ(p, a.x, a.y)];
  });
  const meets = [];
  heights.forEach((p, i) => {
    for (const q of heights.slice(i + 1)) {
      const line = [p[0] - q[0], p[1] - q[1], q[2] - p[2]];
      const at = [0, L].flatMap(s => [-reach, reach].map(o => line[0] * s + line[1] * o - line[2]));
      if (Math.min(...at) <= 0 && Math.max(...at) >= 0 && Math.hypot(line[0], line[1]) > 1e-9) meets.push(line);
    }
  });
  const out = [];
  meets.forEach((m, i) => {
    for (const k of [...sides, ...meets.slice(0, i)]) {
      const det = m[0] * k[1] - m[1] * k[0];
      if (Math.abs(det) < 1e-12) continue;
      const s = (m[2] * k[1] - m[1] * k[2]) / det, o = (m[0] * k[2] - m[2] * k[0]) / det;
      if (s >= -1e-9 && s <= L + 1e-9 && Math.abs(o) <= reach + 1e-9) out.push({ s, x: a.x + ux * s - uy * o, y: a.y + uy * s + ux * o });
    }
  });
  return out;
}

/**
 * The highest the top rises above the path, in metres, over the path's points and `reach` either side of it in plan,
 * and where planes meet between them (stripPeaks):
 * how tall the bands must be swept so that the top, not the band, sets the height. Overshooting is harmless, as the
 * mesh is cut down to the top afterwards. Bounded planes count where they apply (#253): a point that no plane covers is
 * passed over. Returns -Infinity when no sample point is covered: the wall is then swept at its profile height.
 */
export function maxTopAbovePath(planes, points, reach) {
  if (!planes.length) return -Infinity;
  let h = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[Math.min(i + 1, points.length - 1)], o = points[Math.max(i - 1, 0)];
    const dx = q.x - o.x, dy = q.y - o.y, l = Math.hypot(dx, dy);
    const bx = l > 1e-12 ? dy / l : 0, by = l > 1e-12 ? -dx / l : 0;
    for (const s of [-reach, 0, reach]) {
      const z = topZ(planes, p.x + bx * s, p.y + by * s);
      if (Number.isFinite(z)) h = Math.max(h, z - (p.z ?? 0));
    }
    if (i === points.length - 1) break;
    for (const { s, x, y } of stripPeaks(planes, p, q, reach)) {
      const z = topZ(planes, x, y);
      if (Number.isFinite(z)) h = Math.max(h, z - (p.z ?? 0) - ((q.z ?? 0) - (p.z ?? 0)) * s / Math.hypot(q.x - p.x, q.y - p.y));
    }
  }
  return h;
}

/**
 * The height of a polyline at a plan point (x, y), plus `above`: the point is put on the nearest leg in plan and the
 * leg's z read there (#253). Used for the profile height of a raised wall where no top plane applies.
 * @returns {(x: number, y: number) => number}
 */
export function pathHeightAt(points, above = 0) {
  return (x, y) => {
    if (points.length < 2) return (points[0]?.z ?? 0) + above;
    let best = Infinity, z = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      const t = l2 > 1e-18 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
      const d = Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
      if (d < best - 1e-12) { best = d; z = (a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * t; }
    }
    return z + above;
  };
}

/** The part of a convex plan polygon [[x, y]] where f(x, y) >= 0, f linear (Sutherland-Hodgman). */
function clipHalf(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const fp = f(p[0], p[1]), fq = f(q[0], q[1]);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const u = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u]);
    }
  }
  return out;
}

const polyArea = (poly) => poly.reduce((s, p, i) => {
  const q = poly[(i + 1) % poly.length];
  return s + p[0] * q[1] - q[0] * p[1];
}, 0) / 2;

const CAP_AREA = 1e-9;   // m²: less than this is a shared edge, not an overlap

/** A convex polygon less a convex ccw one, as convex pieces (the part outside each edge in turn). */
function minusConvex(poly, bound) {
  const inside = (a, b) => (x, y) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  const edges = bound.map((a, i) => [a, bound[(i + 1) % bound.length]]);
  let common = poly;
  for (const [a, b] of edges) common = common.length >= 3 ? clipHalf(common, inside(a, b)) : [];
  if (common.length < 3 || Math.abs(polyArea(common)) < CAP_AREA) return [poly];
  const out = [];
  let rest = poly;
  for (const [a, b] of edges) {
    const f = inside(a, b);
    const piece = clipHalf(rest, (x, y) => -f(x, y));
    if (piece.length >= 3 && Math.abs(polyArea(piece)) >= CAP_AREA) out.push(piece);
    rest = clipHalf(rest, f);
    if (rest.length < 3) break;
  }
  return out;
}

/**
 * For an exporter (#253): where bounded planes raise a wall above its profile height and no unbounded plane covers the
 * rest, the parts of the wall outside every boundary must be held at the profile height. An IFC clip cannot take the
 * complement of a polygon, so this returns bounded planes { point, n, boundary } at the profile height above the path
 * over those parts, as ifc-tools wall_top.profile_height_caps. One per leg of the path (an arc's chord) and stretch of
 * it outside the boundaries (#257): its plane runs `profileHeight` above the leg, along the leg's slope (level on a
 * level leg), and its plan polygon is a strip `reach` either side of the leg, ending on the boundary edge's line where
 * the stretch meets a boundary (so the strip and the boundary meet without a gap across the wall; no further than ten
 * times `reach` along the leg), on the mitre line at a corner (so the strips of two legs meet without overlapping, at
 * a closed path's closing corner too; however sharp the turn, since the wall's plan ends on the mitre line there; only
 * an exact U-turn ends square) and running on `reach` past an open path's end. A boundary that still overlaps a strip
 * (one starting within `reach` of a corner, or crossing the strip's side) is taken out of it, which may split it in
 * several; a non-convex boundary is split into convex parts and each is taken out in turn; a self-crossing one cannot
 * be split and is not taken out. Returns []
 * when there is an unbounded plane or no bounded one.
 * @param {Array} planes - topPlanes
 * @param {Array<{x,y,z}>} points - the path
 * @param {number} profileHeight - metres above the path
 * @param {number} reach - half the strip's width, at least as far as the wall's faces reach from the path
 */
export function profileHeightCaps(planes, points, profileHeight, reach) {
  if (!planes.length || planes.some(p => !p.boundary) || points.length < 2) return [];
  const covered = (x, y) => planes.some(p => applies(p, x, y));
  const legs = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L > 1e-9) legs.push({ a, b, L, d: [(b.x - a.x) / L, (b.y - a.y) / L] });
  }
  if (!legs.length) return [];
  const closed = legs.length >= 3 && Math.hypot(legs[0].a.x - legs.at(-1).b.x, legs[0].a.y - legs.at(-1).b.y) < 1e-9;
  // every boundary as convex parts that tile it (ccw), so a non-convex one is cut out too; a self-crossing one is not
  const bounds = planes.flatMap(p => {
    const parts = convexParts(p.boundary.map(([x, y]) => ({ x, y })));
    return parts ? parts.map(part => part.map(q => [q.x, q.y])).map(part => (polyArea(part) >= 0 ? part : [...part].reverse())) : [];
  });
  // the mitre line { v, m } at the vertex between legs k0 and k1, with the strip scale 2 / |m|; null only for an exact U-turn
  const corner = (k0, k1) => {
    const l0 = legs[k0], l1 = legs[k1];
    const mx = -l0.d[1] - l1.d[1], my = l0.d[0] + l1.d[0];
    const ml = Math.hypot(mx, my);
    if (ml < 1e-9) return null;
    return { v: [l0.b.x, l0.b.y], m: [mx / ml, my / ml], scale: 2 / ml };
  };

  const caps = [];
  legs.forEach((leg, k) => {
    const { a, b, L } = leg, [ux, uy] = leg.d, [nx, ny] = [-uy, ux];
    const cuts = planes.flatMap(p => legEdgeCrossings(a, b, p.boundary)).sort((u, v) => u.t - v.t);
    const stops = [{ t: 0, edge: null }, ...cuts, { t: 1, edge: null }];
    const along = (x, y) => (x - a.x) * ux + (y - a.y) * uy;
    for (let i = 1; i < stops.length; i++) {
      const s0 = stops[i - 1], s1 = stops[i];
      if (s1.t - s0.t < 1e-9) continue;
      const tm = (s0.t + s1.t) / 2;
      const mid = [a.x + (b.x - a.x) * tm, a.y + (b.y - a.y) * tm];
      if (covered(mid[0], mid[1])) continue;
      // where the strip ends at a corner, far enough to reach the mitre line across its whole width
      const cornerLine = (stop, sign) => {
        if (stop.edge) return null;
        const other = k + sign;
        if (!((other >= 0 && other < legs.length) || closed)) return null;
        const o = (other + legs.length) % legs.length;
        return sign < 0 ? corner(o, k) : corner(k, o);
      };
      const reachAt = (line) => (line ? Math.max(10 * reach, reach * (line.scale + 1)) : 10 * reach);
      const lo = s0.t * L - reachAt(cornerLine(s0, -1)), hi = s1.t * L + reachAt(cornerLine(s1, 1));
      let poly = [[lo, -reach], [hi, -reach], [hi, reach], [lo, reach]].map(([s, o]) => [a.x + ux * s + nx * o, a.y + uy * s + ny * o]);
      const keep = (f) => (f(mid[0], mid[1]) >= 0 ? f : (x, y) => -f(x, y));   // the side of a line the stretch's middle is on
      for (const [stop, sign] of [[s0, -1], [s1, 1]]) {
        const s = stop.t * L;
        const square = (x, y) => sign * (s - along(x, y));
        if (stop.edge) {
          const [[px, py], [qx, qy]] = stop.edge;
          poly = Math.abs((qx - px) * nx + (qy - py) * ny) > 1e-12
            ? clipHalf(poly, keep((x, y) => (qx - px) * (y - py) - (qy - py) * (x - px)))
            : clipHalf(poly, square);
          continue;
        }
        const other = k + sign;
        if ((other >= 0 && other < legs.length) || closed) {
          const o = (other + legs.length) % legs.length;
          const line = sign < 0 ? corner(o, k) : corner(k, o);
          poly = line
            ? clipHalf(poly, keep((x, y) => line.m[0] * (y - line.v[1]) - line.m[1] * (x - line.v[0])))
            : clipHalf(poly, square);
        } else {
          poly = clipHalf(poly, (x, y) => sign * (s + sign * reach - along(x, y)));   // an open path's end: run on past it
        }
      }
      if (poly.length < 3) continue;
      let pieces = [poly];
      for (const bound of bounds) pieces = pieces.flatMap(piece => minusConvex(piece, bound));
      const g = ((b.z ?? 0) - (a.z ?? 0)) / L;
      const n = [-g * ux, -g * uy, 1], norm = Math.hypot(...n);
      for (const piece of pieces) caps.push({ point: [a.x, a.y, (a.z ?? 0) + profileHeight], n: n.map(v => v / norm + 0), boundary: piece });
    }
  });
  return caps;
}

/**
 * Bring every vertex of a mesh that is above the top down onto it, and recompute the normals of the faces that moved
 * (each vertex: the area-weighted mean of the triangles that use it, as the sweep makes them; vertices already split
 * per flat face stay split). Returns the mesh unchanged when nothing is above the top.
 * @param {{vertices: Float32Array, normals: Float32Array, indices: Uint32Array}} mesh
 * @param {Array} planes - topPlanes
 * @param {((x: number, y: number) => number)|null} [fallback] - the height a vertex that no plane covers is brought
 *   down to (#253: the profile height above the path, pathHeightAt, when bounded planes have raised the wall); none:
 *   such a vertex is not moved
 */
export function clampMeshToTop(mesh, planes, fallback = null) {
  if (!planes.length) return mesh;
  const v = mesh.vertices;
  let moved = false;
  const out = new Float32Array(v);
  for (let i = 0; i < v.length; i += 3) {
    let z = topZ(planes, v[i], v[i + 1]);
    if (z === Infinity && fallback) z = fallback(v[i], v[i + 1]);
    if (v[i + 2] > z + 1e-7) { out[i + 2] = z; moved = true; }
  }
  if (!moved) return mesh;
  const idx = mesh.indices;
  const sum = new Float64Array(v.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const u0 = out[b] - out[a], u1 = out[b + 1] - out[a + 1], u2 = out[b + 2] - out[a + 2];
    const w0 = out[c] - out[a], w1 = out[c + 1] - out[a + 1], w2 = out[c + 2] - out[a + 2];
    const nx = u1 * w2 - u2 * w1, ny = u2 * w0 - u0 * w2, nz = u0 * w1 - u1 * w0;
    for (const k of [a, b, c]) { sum[k] += nx; sum[k + 1] += ny; sum[k + 2] += nz; }
  }
  const normals = new Float32Array(mesh.normals);
  for (let i = 0; i < v.length; i += 3) {
    const l = Math.hypot(sum[i], sum[i + 1], sum[i + 2]);
    if (l > 1e-20) { normals[i] = sum[i] / l; normals[i + 1] = sum[i + 1] / l; normals[i + 2] = sum[i + 2] / l; }
  }
  return { ...mesh, vertices: out, normals };
}

// Top values read from an IFC keep 9 decimals (#253): enough to strip floating-point noise, while a normal rounded
// to 6 decimals moved a plane by up to 1e-5 m per metre and lost a shallow slope's precision over a long wall.
const r9 = (v) => Math.round(v * 1e9) / 1e9 + 0;

/**
 * The element's `top` for planes read from an IFC (as oebf.wall_top.to_json): the start/end form for a plane level
 * across a straight wall (its normal's plan part along the wall), else point and normal. One plane gives an object,
 * several a list. `first` and `last` are the path's end points as [x, y, z]. A plane's `boundary` ([[x, y], ...]) is
 * kept (#222).
 */
export function topToJson(planes, first, last, straight) {
  const dx = last[0] - first[0], dy = last[1] - first[1], L = Math.hypot(dx, dy);
  const out = planes.map((p) => {
    const boundary = p.boundary?.length >= 3 ? { boundary: p.boundary.map(([x, y]) => ({ x: r9(x), y: r9(y) })) } : {};
    if (straight && L > 1e-9 && Math.abs(p.n[0] * dy - p.n[1] * dx) / L < 1e-6) {
      return { type: 'plane', height_at_start_m: r9(planeZ(p, first[0], first[1]) - first[2]),
        height_at_end_m: r9(planeZ(p, last[0], last[1]) - last[2]), ...boundary };
    }
    return { type: 'plane', point: { x: r9(p.point[0]), y: r9(p.point[1]), z: r9(p.point[2]) },
      normal: { x: r9(p.n[0]), y: r9(p.n[1]), z: r9(p.n[2]) }, ...boundary };
  });
  return out.length === 1 ? out[0] : out;
}
