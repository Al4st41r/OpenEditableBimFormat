/**
 * spaceBoundary.js
 *
 * Derives a space's boundary from the walls on its storey and its seed point (#302). Nothing here is stored: the
 * boundary, areas and perimeter are worked out each time. The algorithm is the one in docs/plans/2026-12-15-spaces.md
 * and is implemented identically in Python (ifc-tools); both are checked against
 * fixtures/spaces/space-boundary-cases.json.
 *
 * A wall is { segments, closed, left_m, right_m }: a plan path (segments as in a Path entity) and the distances from
 * the path to its left face and right face (left is the left side looking along the path). z is ignored.
 *
 * Net is bounded by the wall faces, gross by the wall paths.
 */

import { sampleBezier, sampleSpline } from '../loader/loadPath.js';

const ARC_MAX_STEP = (5 * Math.PI) / 180;   // arcs: at most 5 degrees per chord
const EPS = 1e-9;

// ── Paths in plan ──────────────────────────────────────────────────────────

/** An arc through start, mid and end as plan points, at most 5 degrees per chord (straight when collinear or no mid). */
function arcPoints(seg) {
  const s = seg.start, e = seg.end, m = seg.mid;
  if (!m) return [{ x: s.x, y: s.y }, { x: e.x, y: e.y }];
  const D = 2 * (s.x * (m.y - e.y) + m.x * (e.y - s.y) + e.x * (s.y - m.y));
  if (Math.abs(D) < 1e-12) return [{ x: s.x, y: s.y }, { x: e.x, y: e.y }];
  const s2 = s.x * s.x + s.y * s.y, m2 = m.x * m.x + m.y * m.y, e2 = e.x * e.x + e.y * e.y;
  const ux = (s2 * (m.y - e.y) + m2 * (e.y - s.y) + e2 * (s.y - m.y)) / D;
  const uy = (s2 * (e.x - m.x) + m2 * (s.x - e.x) + e2 * (m.x - s.x)) / D;
  const r = Math.hypot(s.x - ux, s.y - uy);
  const a0 = Math.atan2(s.y - uy, s.x - ux);
  const TAU = 2 * Math.PI;
  const norm = (a) => ((a % TAU) + TAU) % TAU;
  const toEnd = norm(Math.atan2(e.y - uy, e.x - ux) - a0);
  const toMid = norm(Math.atan2(m.y - uy, m.x - ux) - a0);
  // anticlockwise from start reaches mid before end, else the arc runs clockwise
  const delta = toMid <= toEnd ? toEnd : toEnd - TAU;
  const n = Math.max(1, Math.ceil(Math.abs(delta) / ARC_MAX_STEP - 1e-9));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (delta * i) / n;
    pts.push({ x: ux + r * Math.cos(a), y: uy + r * Math.sin(a) });
  }
  pts[0] = { x: s.x, y: s.y };
  pts[n] = { x: e.x, y: e.y };
  return pts;
}

/**
 * A path's segments as a plan polyline [{x,y}...], consecutive repeats removed. A closed path ends on its first point.
 *
 * @param {Array<object>} segments - Path segments (line, arc, bezier, spline)
 * @param {boolean} [closed]
 * @returns {Array<{x:number,y:number}>}
 */
export function planPolyline(segments, closed = false) {
  const out = [];
  const push = (p) => {
    const q = { x: p.x ?? p[0], y: p.y ?? p[1] };
    const last = out[out.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) > EPS) out.push(q);
  };
  for (const seg of segments ?? []) {
    let pts;
    if (seg.type === 'line') pts = [seg.start, seg.end];
    else if (seg.type === 'arc') pts = arcPoints(seg);
    else if (seg.type === 'bezier') pts = sampleBezier(seg);
    else if (seg.type === 'spline') pts = sampleSpline(seg.points);
    else continue;
    for (const p of pts) push(p);
  }
  if (closed && out.length >= 3) {
    const a = out[0], b = out[out.length - 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) > EPS) out.push({ ...a });
    else out[out.length - 1] = { ...a };
  }
  return out;
}

const isClosedPolyline = (pts) => pts.length >= 4
  && Math.hypot(pts[0].x - pts.at(-1).x, pts[0].y - pts.at(-1).y) <= EPS;

/** The polyline offset by `d` to its left (negative: to its right), mitred at its vertices (and at the closing vertex). */
function offsetPolyline(pts, d, closed) {
  if (d === 0) return pts.map((p) => ({ ...p }));
  const base = closed ? pts.slice(0, -1) : pts;
  const n = base.length;
  const segCount = closed ? n : n - 1;
  const normals = [];
  for (let i = 0; i < segCount; i++) {
    const a = base[i], b = base[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    normals.push({ x: -(b.y - a.y) / len, y: (b.x - a.x) / len, dx: (b.x - a.x) / len, dy: (b.y - a.y) / len });
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const v = base[i];
    const prev = closed ? normals[(i - 1 + segCount) % segCount] : normals[i - 1];
    const next = closed ? normals[i % segCount] : normals[i];
    if (!prev || !next) {
      const nn = prev ?? next;
      out.push({ x: v.x + nn.x * d, y: v.y + nn.y * d });
      continue;
    }
    // the mitre point is where the two offset lines meet; nearly parallel lines just take the next normal
    const cross = prev.dx * next.dy - prev.dy * next.dx;
    if (Math.abs(cross) < 1e-9) {
      out.push({ x: v.x + next.x * d, y: v.y + next.y * d });
      continue;
    }
    const px = v.x + prev.x * d, py = v.y + prev.y * d;
    const qx = v.x + next.x * d, qy = v.y + next.y * d;
    const t = ((qx - px) * next.dy - (qy - py) * next.dx) / cross;
    out.push({ x: px + prev.dx * t, y: py + prev.dy * t });
  }
  if (closed) out.push({ ...out[0] });
  return out;
}

/** The open polyline lengthened at both ends by `e` along its end directions. */
function extendEnds(pts, e) {
  if (e <= 0 || pts.length < 2) return pts;
  const out = pts.map((p) => ({ ...p }));
  const a = out[0], b = out[1];
  const la = Math.hypot(a.x - b.x, a.y - b.y);
  out[0] = { x: a.x + ((a.x - b.x) / la) * e, y: a.y + ((a.y - b.y) / la) * e };
  const y = out[out.length - 1], z = out[out.length - 2];
  const ly = Math.hypot(y.x - z.x, y.y - z.y);
  out[out.length - 1] = { x: y.x + ((y.x - z.x) / ly) * e, y: y.y + ((y.y - z.y) / ly) * e };
  return out;
}

const polylineSegments = (pts) => pts.slice(1).map((b, i) => [pts[i], b]);

// ── Planar faces ───────────────────────────────────────────────────────────

/** Split points (as parameters) where two segments cross, touch or come within `tol` of an end. */
function splitPair(p, q, tp, tq, tol) {
  const [a, b] = p, [c, d] = q;
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
  const rr = rx * rx + ry * ry, ss = sx * sx + sy * sy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) > 1e-12 * Math.sqrt(rr * ss)) {
    const qpx = c.x - a.x, qpy = c.y - a.y;
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    if (t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS) {
      tp.push(Math.min(1, Math.max(0, t)));
      tq.push(Math.min(1, Math.max(0, u)));
    }
  }
  // an end of one lying on (or within tol of) the other splits the other there; this covers collinear overlaps
  const onto = (pt, s0, s1, len2, list) => {
    const t = ((pt.x - s0.x) * (s1.x - s0.x) + (pt.y - s0.y) * (s1.y - s0.y)) / len2;
    if (t <= 0 || t >= 1) return;
    const fx = s0.x + t * (s1.x - s0.x), fy = s0.y + t * (s1.y - s0.y);
    if (Math.hypot(pt.x - fx, pt.y - fy) < tol) list.push(t);
  };
  onto(c, a, b, rr, tp); onto(d, a, b, rr, tp);
  onto(a, c, d, ss, tq); onto(b, c, d, ss, tq);
}

/**
 * The bounded faces of the plan drawn by `segments`: every crossing splits, vertices closer than `tol` merge, dangling
 * edges are pruned, and faces are traced with half-edges. Returns the anticlockwise (positive area) faces.
 *
 * @param {Array<[{x,y},{x,y}]>} segments
 * @param {number} tol
 * @returns {Array<{ polygon: Array<{x,y}>, area: number }>}
 */
export function planarFaces(segments, tol) {
  const segs = segments.filter(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y) > EPS);
  const params = segs.map(() => [0, 1]);
  const boxes = segs.map(([a, b]) => [Math.min(a.x, b.x) - tol, Math.min(a.y, b.y) - tol, Math.max(a.x, b.x) + tol, Math.max(a.y, b.y) + tol]);
  for (let i = 0; i < segs.length; i++) {
    const bi = boxes[i];
    for (let j = i + 1; j < segs.length; j++) {
      const bj = boxes[j];
      if (bi[0] > bj[2] || bj[0] > bi[2] || bi[1] > bj[3] || bj[1] > bi[3]) continue;
      splitPair(segs[i], segs[j], params[i], params[j], tol);
    }
  }

  // vertices, merged within tol through a hash grid
  const verts = [];
  const grid = new Map();
  const cell = (v) => Math.floor(v / tol);
  const vertexAt = (x, y) => {
    const cx = cell(x), cy = cell(y);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const k of grid.get(`${gx},${gy}`) ?? []) {
          if (Math.hypot(verts[k].x - x, verts[k].y - y) < tol) return k;
        }
      }
    }
    const k = verts.length;
    verts.push({ x, y });
    const key = `${cx},${cy}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(k);
    return k;
  };

  const adj = new Map();   // vertex -> Set of neighbours
  const link = (u, v) => {
    if (u === v) return;
    if (!adj.has(u)) adj.set(u, new Set());
    if (!adj.has(v)) adj.set(v, new Set());
    adj.get(u).add(v); adj.get(v).add(u);
  };
  // crossing points are made first, so a segment end (often an extension by tol) merges into a crossing near it
  // rather than moving the crossing
  const ids = segs.map(([a, b], i) => {
    const ts = [...new Set(params[i])].sort((x, y) => x - y);
    return ts.map((t) => ({ t, k: (t > 0 && t < 1) ? vertexAt(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)) : null }));
  });
  segs.forEach(([a, b], i) => {
    for (const e of ids[i]) if (e.k === null) e.k = vertexAt(e.t === 0 ? a.x : b.x, e.t === 0 ? a.y : b.y);
  });
  for (const list of ids) {
    for (let j = 1; j < list.length; j++) link(list[j - 1].k, list[j].k);
  }

  // prune dangling edges repeatedly
  const stack = [...adj.keys()].filter((k) => adj.get(k).size <= 1);
  while (stack.length) {
    const k = stack.pop();
    const nb = adj.get(k);
    if (!nb) continue;
    for (const m of nb) {
      const mn = adj.get(m);
      mn.delete(k);
      if (mn.size <= 1) stack.push(m);
    }
    adj.delete(k);
  }

  // neighbours sorted anticlockwise by angle
  const sorted = new Map();
  for (const [k, nb] of adj) {
    const v = verts[k];
    sorted.set(k, [...nb].sort((p, q) => Math.atan2(verts[p].y - v.y, verts[p].x - v.x) - Math.atan2(verts[q].y - v.y, verts[q].x - v.x)));
  }

  const used = new Set();
  const faces = [];
  for (const [u0, nb] of sorted) {
    for (const v0 of nb) {
      if (used.has(`${u0},${v0}`)) continue;
      const loop = [];
      let u = u0, v = v0, guard = 0;
      while (!used.has(`${u},${v}`) && guard++ < 1e6) {
        used.add(`${u},${v}`);
        loop.push(u);
        // the next half-edge after u->v leaves v along the edge that follows v->u clockwise
        const around = sorted.get(v);
        const i = around.indexOf(u);
        const w = around[(i - 1 + around.length) % around.length];
        u = v; v = w;
      }
      const polygon = loop.map((k) => verts[k]);
      const area = signedArea(polygon);
      if (area > EPS) faces.push({ polygon, area });
    }
  }
  return faces;
}

// ── Polygons ───────────────────────────────────────────────────────────────

/** Signed area of a plan polygon (positive when anticlockwise). */
export function signedArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Perimeter of a closed plan polygon. */
export function polygonPerimeter(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    s += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return s;
}

/** Whether a plan point lies inside a polygon (even-odd rule). */
export function pointInPolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The polygon without vertices that lie on the straight line between their neighbours. */
function dropCollinear(poly) {
  let out = poly.slice();
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const a = out[(i - 1 + out.length) % out.length], b = out[i], c = out[(i + 1) % out.length];
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      const len = Math.hypot(c.x - a.x, c.y - a.y) || 1;
      if (Math.abs(cross) / len < 1e-7) { out.splice(i, 1); changed = true; i--; }
    }
  }
  return out.map((p) => ({ x: p.x, y: p.y }));
}

function smallestFaceAround(faces, seed) {
  let best = null;
  for (const f of faces) {
    if ((!best || f.area < best.area) && pointInPolygon(seed, f.polygon)) best = f;
  }
  return best;
}

// ── Derivation ─────────────────────────────────────────────────────────────

/** Whether the seed lies inside a wall's band (strictly between its faces, within a chord's length). */
function seedInWall(walls, seed) {
  for (const w of walls) {
    for (const [a, b] of polylineSegments(w.pts)) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const px = seed.x - a.x, py = seed.y - a.y;
      const along = (px * dx + py * dy) / len;
      const across = (dx * py - dy * px) / len;   // positive to the left
      if (along >= 0 && along <= len && across > -w.right && across < w.left) return true;
    }
  }
  return false;
}

/**
 * Derive a space's boundary from the walls on its storey.
 *
 * @param {Array<{ segments: Array<object>, closed?: boolean, left_m: number, right_m: number }>} walls
 * @param {{ x: number, y: number }} seed - a plan point inside the room
 * @param {{ tol?: number }} [options] - tolerance in metres (default 0.01)
 * @returns {{ status: 'ok', boundary: Array<{x,y}>, net_area_m2: number, net_perimeter_m: number,
 *             gross_boundary: Array<{x,y}> | null, gross_area_m2: number | null }
 *          | { status: 'not-enclosed' | 'seed-in-wall' }}
 */
export function deriveSpaceBoundary(walls, seed, { tol = 0.01 } = {}) {
  const prepared = [];
  for (const w of walls ?? []) {
    const pts = planPolyline(w.segments, !!w.closed);
    if (pts.length < 2) continue;
    prepared.push({ pts, closed: isClosedPolyline(pts), left: Math.max(0, w.left_m ?? 0), right: Math.max(0, w.right_m ?? 0) });
  }
  if (seedInWall(prepared, seed)) return { status: 'seed-in-wall' };

  const net = [], gross = [];
  const maxReach = prepared.reduce((m, w) => Math.max(m, w.left, w.right), 0);
  for (const w of prepared) {
    const left = offsetPolyline(w.pts, w.left, w.closed);
    const right = offsetPolyline(w.pts, -w.right, w.closed);
    if (w.closed) {
      net.push(...polylineSegments(left), ...polylineSegments(right));
      gross.push(...polylineSegments(w.pts));
    } else {
      net.push(...polylineSegments(extendEnds(left, tol)), ...polylineSegments(extendEnds(right, tol)));
      net.push([left[0], right[0]], [left.at(-1), right.at(-1)]);
      gross.push(...polylineSegments(extendEnds(w.pts, tol + maxReach)));
    }
  }

  const netFace = smallestFaceAround(planarFaces(net, tol), seed);
  if (!netFace) return { status: 'not-enclosed' };
  const grossFace = smallestFaceAround(planarFaces(gross, tol), seed);
  return {
    status: 'ok',
    boundary: dropCollinear(netFace.polygon),
    net_area_m2: netFace.area,
    net_perimeter_m: polygonPerimeter(netFace.polygon),
    gross_boundary: grossFace ? dropCollinear(grossFace.polygon) : null,
    gross_area_m2: grossFace ? grossFace.area : null,
  };
}
