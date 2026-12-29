/**
 * solidCsg.js — subtract, intersect and unite closed solids given as triangles or convex polygons (#372).
 *
 * A small BSP boolean in double precision for reading IFC bodies cut by booleans. (three-bvh-csg, which the viewer
 * uses for display, works on 32-bit GPU buffers and does not load in plain Node.) Each solid's faces are cut by the
 * tree of the other's planes and the parts inside or outside it kept; faces the solids share are kept once. The work is
 * done about a local origin, so large coordinates (a national grid) keep their precision, and with loops, not
 * recursion: the tree of a curved body is as deep as it has faces. Pure: no DOM.
 */

/** Within this (metres) a point is on a plane. */
const EPS = 1e-6;
/** Corners of the result this near each other are made one. */
const WELD = 1e-5;
/** The most polygon-plane tests one operation may take; above it a RangeError is thrown. */
const MAX_WORK = 5e6;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The shortest height of a triangle: zero when its corners are in a line. */
export function triangleHeight([a, b, c]) {
  const [u, v, w] = [sub(b, a), sub(c, a), sub(c, b)];
  const longest = Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(...w));
  return longest > 0 ? Math.hypot(...cross(u, v)) / longest : 0;
}

/** The volume closed by polygons (triangles, convex or planar loops): negative when they are wound inwards. */
export function signedVolume(polygons) {
  const o = polygons[0]?.[0];
  let six = 0;
  for (const p of polygons) {
    for (let i = 1; i + 1 < p.length; i++) six += dot(sub(p[0], o), cross(sub(p[i], o), sub(p[i + 1], o)));
  }
  return six / 6;
}

/** {lo, hi} of the points of polygons. */
function bounds(polygons) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const poly of polygons) for (const p of poly) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  return { lo, hi };
}

const apart = (a, b) => [0, 1, 2].some(k => a.lo[k] > b.hi[k] + EPS || b.lo[k] > a.hi[k] + EPS);

/** The polygons as [{v, n, w}] (corners about `origin`, plane n.p = w), wound outwards, the largest first. */
function facesOf(polygons, origin) {
  const inward = signedVolume(polygons) < 0;
  const out = [];
  for (const poly of polygons) {
    const v = poly.map(p => sub(p, origin));
    if (inward) v.reverse();
    let n = [0, 0, 0], reach = 0;
    for (let i = 1; i + 1 < v.length; i++) {
      const c = cross(sub(v[i], v[0]), sub(v[i + 1], v[0]));
      n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]];
    }
    for (let i = 0; i < v.length; i++) reach = Math.max(reach, Math.hypot(...sub(v[i], v[(i + 1) % v.length])));
    const size = Math.hypot(...n);
    if (!(size > EPS * reach)) continue;   // a sliver has no sure plane, and its neighbours close the gap
    n = [n[0] / size, n[1] / size, n[2] / size];
    out.push({ v, n, w: dot(n, v[0]), size });
  }
  return out.sort((a, b) => b.size - a.size);
}

const flip = ({ v, n, w }) => ({ v: [...v].reverse(), n: [-n[0], -n[1], -n[2]], w: -w });

/** [front part, back part] of a face cut by a node's plane, null for an absent one; both null when it lies on it. */
function split(face, { n, w }, work) {
  if (--work.left < 0) throw new RangeError('solidCsg: too many faces');
  let front = false, back = false;
  for (const p of face.v) {
    const x = n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - w;
    if (x > EPS) front = true; else if (x < -EPS) back = true;
  }
  if (!front || !back) return [front ? face : null, back ? face : null];
  const d = face.v.map(p => dot(n, p) - w);
  const f = [], b = [];
  face.v.forEach((p, i) => {
    const j = (i + 1) % d.length, q = face.v[j];
    if (d[i] >= -EPS) f.push(p);
    if (d[i] <= EPS) b.push(p);
    if ((d[i] > EPS && d[j] < -EPS) || (d[i] < -EPS && d[j] > EPS)) {
      const t = d[i] / (d[i] - d[j]);
      const at = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
      f.push(at);
      b.push(at);
    }
  });
  return [{ ...face, v: f }, { ...face, v: b }];
}

/** The tree of a solid's planes: past a node with no `front` is outside the solid, with no `back` inside it. */
function treeOf(faces, work) {
  const top = {};
  const todo = [[faces, top, 'root']];
  while (todo.length) {
    const [list, parent, side] = todo.pop();
    const node = parent[side] = { n: list[0].n, w: list[0].w, front: null, back: null };
    const front = [], back = [];
    for (let i = 1; i < list.length; i++) {
      const [f, b] = split(list[i], node, work);
      if (f) front.push(f);
      if (b) back.push(b);
    }
    if (front.length) todo.push([front, node, 'front']);
    if (back.length) todo.push([back, node, 'back']);
  }
  return top.root;
}

/**
 * The parts of `faces` inside (`keepIn`) or outside the solid {tree, box}. A part on the solid's surface and facing the
 * same way counts as outside when `sameOut`, else inside; one facing the other way the opposite. A face of which
 * nothing is lost is kept whole.
 */
function clip(faces, { tree, box }, keepIn, sameOut, work) {
  const out = [];
  for (const face of faces) {
    if (apart(bounds([face.v]), box)) { if (!keepIn) out.push(face); continue; }
    const kept = [], todo = [[face, tree]];
    let lost = false;
    while (todo.length) {
      const [part, node] = todo.pop();
      let [f, b] = split(part, node, work);
      if (!f && !b) { if ((dot(part.n, node.n) > 0) === sameOut) f = part; else b = part; }
      for (const [piece, next, inside] of [[f, node.front, false], [b, node.back, true]]) {
        if (!piece) continue;
        if (next) todo.push([piece, next]);
        else if (inside === keepIn) kept.push(piece);
        else lost = true;
      }
    }
    if (lost) out.push(...kept); else out.push(face);
  }
  return out;
}

/** Faces as triangles moved back by `origin`: near corners made one, and triangles with no area dropped. */
function trianglesOf(faces, origin) {
  const cells = new Map();
  const cell = (x) => Math.floor(x / (4 * WELD));
  const weld = (p) => {
    for (let i = cell(p[0] - WELD); i <= cell(p[0] + WELD); i++) {
      for (let j = cell(p[1] - WELD); j <= cell(p[1] + WELD); j++) {
        for (let k = cell(p[2] - WELD); k <= cell(p[2] + WELD); k++) {
          const near = cells.get(`${i},${j},${k}`)?.find(c => Math.hypot(...sub(c.p, p)) <= WELD);
          if (near) return near.at;
        }
      }
    }
    const key = p.map(cell).join(',');
    const at = [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]];
    cells.set(key, [...(cells.get(key) ?? []), { p, at }]);
    return at;
  };
  const out = [];
  for (const { v } of faces) {
    const p = v.map(weld);
    for (let i = 1; i + 1 < p.length; i++) {
      const t = [p[0], p[i], p[i + 1]];
      if (triangleHeight(t) > EPS) out.push(t);
    }
  }
  return out;
}

function combine(a, b, op) {
  const boxA = bounds(a);
  const origin = a.length ? boxA.lo.map((v, k) => (v + boxA.hi[k]) / 2) : b[0]?.[0] ?? [0, 0, 0];
  const A = facesOf(a, origin), B = facesOf(b, origin);
  const solid = (faces, work) => ({ box: bounds(faces.map(f => f.v)), tree: treeOf(faces, work) });
  if (!A.length || !B.length || apart(boxA, bounds(b))) {
    return trianglesOf(op === 'union' ? [...A, ...B] : op === 'subtract' ? A : [], origin);
  }
  const work = { left: MAX_WORK };
  const [inA, inB] = [solid(A, work), solid(B, work)];
  const keepA = clip(A, inB, op === 'intersect', op === 'union', work);
  // a face both solids share is A's to keep or drop: B's part on A's surface goes, whichever way it faces
  const keepIn = op !== 'union';
  const keepB = clip(clip(B, inA, keepIn, true, work), inA, keepIn, false, work);
  return trianglesOf([...keepA, ...(op === 'subtract' ? keepB.map(flip) : keepB)], origin);
}

/**
 * The solid a less the solid b, as triangles [[p, p, p]] wound outwards. Each solid is a closed set of triangles or
 * convex polygons ([[x, y, z]] each), wound either way. An empty result is []. Throws a RangeError when the solids
 * have too many faces (as do intersect and union).
 */
export const subtract = (a, b) => combine(a, b, 'subtract');
/** The part common to the solids a and b (as subtract). */
export const intersect = (a, b) => combine(a, b, 'intersect');
/** The solids a and b as one (as subtract). */
export const union = (a, b) => combine(a, b, 'union');
