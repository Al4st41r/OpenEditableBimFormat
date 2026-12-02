/**
 * wallTop.js — sloping wall tops (#187).
 *
 * An element's optional `top` (element schema) is one plane or a list of planes; the wall's top is the lowest of them
 * at each point in plan, and it sets the wall's height (it may rise above the profile's height_limit_m). Two forms:
 *
 *   { "type": "plane", "height_at_start_m": 2.4, "height_at_end_m": 5.1 }
 *     heights above the path's first and last points; the plane runs straight between them and is level at right
 *     angles to the line joining them in plan (the common case: the slope runs along the wall).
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

/** Whether a plane applies at (x, y): everywhere, or inside its boundary. */
const applies = (p, x, y) => !p.boundary || insidePolygon(p.boundary, x, y);

/**
 * The element's top as world planes { point: [x,y,z], n: [a,b,c], boundary? } with c > 0 (the normal points up) and
 * `boundary` a plan polygon [[x, y], ...] for a bounded plane. Planes that are vertical, or a start/end form on a path
 * whose ends coincide in plan, are left out.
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
      if (Math.abs(z0 - z1) < 1e-9) out.push(withBoundary({ point: [a.x, a.y, z0], n: [0, 0, 1] }, t));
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
 * The highest the top rises above the path, in metres, over the path's points and `reach` either side of it in plan:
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

/**
 * For an exporter (#253): where bounded planes raise a wall above its profile height and no unbounded plane covers the
 * rest, the parts of the wall outside every boundary must be held at the profile height. An IFC clip cannot take the
 * complement of a polygon, so this returns level bounded planes { point, n: [0, 0, 1], boundary } at the profile height
 * over those parts: one per run of the path outside every boundary, its plan polygon a strip `reach` either side of the
 * path, ending on the boundary edge where the run meets one (so the strip and the boundary meet without a gap or an
 * overlap across the wall) and running on `reach` past a path end. Corners are mitred (no mitre longer than ten times
 * `reach`). The strip is level at the profile height above the lowest point of the run. Returns [] when there is an
 * unbounded plane or no bounded one.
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
  // runs of the path outside every boundary: [{ from: {leg, t, edge}, to: {leg, t, edge} }]
  const runs = [];
  let open = null;
  legs.forEach((leg, k) => {
    const cuts = planes.flatMap(p => legEdgeCrossings(leg.a, leg.b, p.boundary)).sort((u, v) => u.t - v.t);
    const stops = [{ t: 0, edge: null }, ...cuts, { t: 1, edge: null }];
    for (let i = 1; i < stops.length; i++) {
      const s0 = stops[i - 1], s1 = stops[i];
      if (s1.t - s0.t < 1e-9) continue;
      const tm = (s0.t + s1.t) / 2;
      const out = !covered(leg.a.x + (leg.b.x - leg.a.x) * tm, leg.a.y + (leg.b.y - leg.a.y) * tm);
      if (out && !open) open = { from: { leg: k, ...s0 } };
      if (!out && open) { runs.push({ ...open, to: { leg: k, ...s0 } }); open = null; }
    }
  });
  if (open) runs.push({ ...open, to: { leg: legs.length - 1, t: 1, edge: null } });

  const at = (leg, t) => [leg.a.x + (leg.b.x - leg.a.x) * t, leg.a.y + (leg.b.y - leg.a.y) * t];
  const zAt = (leg, t) => (leg.a.z ?? 0) + ((leg.b.z ?? 0) - (leg.a.z ?? 0)) * t;
  // the strip's corner on side `o` (+reach left of travel, -reach right) at a run's end
  const endPoint = (stop, o, sign) => {
    const leg = legs[stop.leg], [nx, ny] = [-leg.d[1], leg.d[0]];
    const [cx, cy] = at(leg, stop.t);
    if (stop.edge) {
      // where the boundary edge's line meets the strip's side line; square across when the edge runs nearly along the leg
      const [[px, py], [qx, qy]] = stop.edge;
      const den = (qx - px) * nx + (qy - py) * ny;
      if (Math.abs(den) > 1e-12) {
        const u = (o - ((px - leg.a.x) * nx + (py - leg.a.y) * ny)) / den;
        const x = px + (qx - px) * u, y = py + (qy - py) * u;
        if (Math.abs((x - cx) * leg.d[0] + (y - cy) * leg.d[1]) <= 10 * reach) return [x, y];
      }
      return [cx + nx * o, cy + ny * o];
    }
    // a path end or a vertex where the run starts or stops: run on past it
    return [cx + nx * o + leg.d[0] * reach * sign, cy + ny * o + leg.d[1] * reach * sign];
  };
  const mitre = (k, o) => {   // side `o` at the vertex between legs k - 1 and k
    const l0 = legs[k - 1], l1 = legs[k];
    const n0 = [-l0.d[1], l0.d[0]], n1 = [-l1.d[1], l1.d[0]];
    let mx = n0[0] + n1[0], my = n0[1] + n1[1];
    const ml = Math.hypot(mx, my);
    const cos = ml / 2;
    if (ml < 1e-9 || 1 / cos > 10) {
      return [[l1.a.x + n0[0] * o, l1.a.y + n0[1] * o], [l1.a.x + n1[0] * o, l1.a.y + n1[1] * o]];
    }
    mx /= ml; my /= ml;
    return [[l1.a.x + mx * o / cos, l1.a.y + my * o / cos]];
  };
  return runs.map(({ from, to }) => {
    const side = (o) => {
      const pts = [endPoint(from, o, -1)];
      for (let k = from.leg + 1; k <= to.leg; k++) pts.push(...mitre(k, o));
      pts.push(endPoint(to, o, 1));
      return pts;
    };
    let z = Math.min(zAt(legs[from.leg], from.t), zAt(legs[to.leg], to.t));
    for (let k = from.leg + 1; k <= to.leg; k++) z = Math.min(z, legs[k].a.z ?? 0);
    const [sx, sy] = at(legs[from.leg], from.t);
    return { point: [sx, sy, z + profileHeight], n: [0, 0, 1], boundary: [...side(reach), ...side(-reach).reverse()] };
  });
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
