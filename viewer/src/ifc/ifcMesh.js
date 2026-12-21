/**
 * ifcMesh.js — faceted IFC bodies kept as triangle meshes (#328), for the browser importer.
 *
 * A body that is not a sweep (IfcFacetedBrep in IFC2X3, IfcTriangulatedFaceSet or IfcPolygonalFaceSet in IFC4) used
 * to be approximated: read from the outline of its base, or as its plan bounding box. The importer now keeps the
 * approximation only when it is exact, and otherwise keeps the body as a mesh Symbol of a free-standing Object. This
 * module reads the body's world triangles (through mapped items and placements, as bodyItems gives them), tests
 * whether an approximation is exact, and builds the symbol's mesh in the object's turned plan frame. Pure: no DOM.
 *
 * Mirrors ifc-tools (the Python importer's mesh rules): 4 dp, welded vertices, no degenerate triangles, the old
 * approximation above MAX_MESH_TRIANGLES.
 */

import { apply, baseRing, boxAxis } from './ifcShapes.js';
import { polygonTriangles3d } from '../geometry/polygonTriangles.js';

/** The body items read as a mesh. */
export const MESH_ITEMS = new Set(['IFCFACETEDBREP', 'IFCFACETEDBREPWITHVOIDS', 'IFCTRIANGULATEDFACESET', 'IFCPOLYGONALFACESET']);
/** Above this many triangles the body keeps the old approximation. */
export const MAX_MESH_TRIANGLES = 100000;
/** Within this (metres) two levels or two plan points are the same, for the exactness tests. */
export const EXACT = 1e-4;

const r4 = (n) => Math.round(n * 1e4) / 1e4 + 0;
const isFalse = (v) => v === false || v?.value === 'F';

function cartesian(reader, ref) {
  const p = reader.get(ref);
  return p?.type === 'IFCCARTESIANPOINT' && Array.isArray(p.attrs[0]) ? p.attrs[0] : null;
}

/** Push the triangles of a planar polygon (world [[x, y, z]], convex or not) onto `out`, wound as the polygon. */
function pushPolygon(poly, out, holes = []) {
  const clean = (loop) => loop.filter((p, i) => {
    const q = loop[(i + loop.length - 1) % loop.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 1e-9;
  });
  const pts = clean(poly);
  if (pts.length < 3) return;
  const inner = holes.map(clean).filter(h => h.length >= 3);
  const all = [...pts, ...inner.flat()];
  for (const [a, b, c] of polygonTriangles3d(pts, inner)) out.push([all[a], all[b], all[c]]);
}

/**
 * {triangles: [[p, p, p]] (world metres), itemType} of a body made only of faceted items (MESH_ITEMS); null when it
 * has none, any other item, or a boolean cut (the mesh would leave the cut out). An IfcFacetedBrep(WithVoids) gives its
 * outer shell, each face's outer bound (a polyloop) ear-clipped with its inner bounds as holes; a triangulated face set its CoordIndex (1-based,
 * through PnIndex when present); a polygonal face set each face's outer CoordIndex (its voids are left out).
 */
export function meshTriangles(reader, items) {
  if (!items?.length || items.some(i => !MESH_ITEMS.has(i.item.type) || i.cuts?.length)) return null;
  const tris = [];
  const world = (m, p) => apply(m, [p[0] * reader.scale, p[1] * reader.scale, (p[2] ?? 0) * reader.scale]);
  for (const { item, m } of items) {
    if (item.type === 'IFCFACETEDBREP' || item.type === 'IFCFACETEDBREPWITHVOIDS') {
      for (const fref of reader.get(item.attrs[0])?.attrs[0] ?? []) {
        const bounds = (reader.get(fref)?.attrs[0] ?? []).map(r => reader.get(r)).filter(Boolean);
        const outer = bounds.find(b => b.type === 'IFCFACEOUTERBOUND')
          ?? (bounds.length === 1 && bounds[0].type === 'IFCFACEBOUND' ? bounds[0] : null);
        const loop = outer && reader.get(outer.attrs[0]);
        if (loop?.type !== 'IFCPOLYLOOP') continue;
        const pts = (loop.attrs[0] ?? []).map(r => cartesian(reader, r)).filter(Boolean).map(p => world(m, p));
        if (isFalse(outer.attrs[1])) pts.reverse();
        // the inner bounds are holes in the face (a ring footing's base, say), as the geometry engine cuts them
        const holes = bounds.filter(b => b !== outer && b.type === 'IFCFACEBOUND').map(b => reader.get(b.attrs[0]))
          .filter(l => l?.type === 'IFCPOLYLOOP')
          .map(l => (l.attrs[0] ?? []).map(r => cartesian(reader, r)).filter(Boolean).map(p => world(m, p)));
        pushPolygon(pts, tris, holes);
      }
      continue;
    }
    const pts = (reader.get(item.attrs[0])?.attrs[0] ?? []).map(p => world(m, p));
    const triangulated = item.type === 'IFCTRIANGULATEDFACESET';
    const pn = triangulated ? item.attrs[4] : item.attrs[3];
    const at = (i) => pts[(Array.isArray(pn) ? pn[i - 1] : i) - 1];
    const faces = triangulated ? item.attrs[3] ?? [] : (item.attrs[2] ?? []).map(r => reader.get(r)?.attrs[0] ?? []);
    for (const f of faces) {
      if (!Array.isArray(f) || f.length < 3) continue;
      const poly = f.map(at);
      if (poly.every(Boolean)) pushPolygon(poly, tris);
    }
  }
  return tris.length ? { triangles: tris, itemType: items[0].item.type } : null;
}

/** meshTriangles, but null too when the body has more than MAX_MESH_TRIANGLES triangles (it keeps the approximation). */
export function meshBody(reader, items) {
  const body = meshTriangles(reader, items);
  return body && body.triangles.length <= MAX_MESH_TRIANGLES ? body : null;
}

const planKey = (p) => `${Math.round(p[0] / EXACT)},${Math.round(p[1] / EXACT)}`;

/**
 * {z0, z1, plan: [[x, y]]} when the triangles are an upright prism: every vertex at the lowest or the highest level
 * (within EXACT) and the plan points at the top the same as those at the bottom; else null. Its base outline swept up
 * is then the body exactly.
 */
export function uprightPrism(triangles) {
  const pts = triangles.flat();
  if (!pts.length) return null;
  let z0 = Infinity, z1 = -Infinity;
  for (const p of pts) { z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
  if (z1 - z0 < EXACT) return null;
  const bottom = new Map(), top = new Map();
  for (const p of pts) {
    if (Math.abs(p[2] - z0) <= EXACT) bottom.set(planKey(p), [p[0], p[1]]);
    else if (Math.abs(p[2] - z1) <= EXACT) top.set(planKey(p), [p[0], p[1]]);
    else return null;
  }
  if (bottom.size !== top.size || [...bottom.keys()].some(k => !top.has(k))) return null;
  return { z0, z1, plan: [...bottom.values()] };
}

/** True when plan points `plan` are exactly the four `corners` (each point a corner, each corner a point). */
function exactlyCorners(plan, corners) {
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= EXACT;
  return plan.length === 4 && plan.every(p => corners.some(c => near(p, c))) && corners.every(c => plan.some(p => near(p, c)));
}

/**
 * True when the triangles are exactly the box boxAxis reads round them: an upright prism whose plan points are the
 * four corners of the smallest plan rectangle.
 */
export function isExactBox(triangles) {
  const prism = uprightPrism(triangles);
  if (!prism) return false;
  const box = boxAxis(triangles.flat());
  if (!box) return false;
  const [dx, dy] = [box.end[0] - box.start[0], box.end[1] - box.start[1]];
  const n = Math.hypot(dx, dy) || 1, h = box.thickness / 2;
  const [nx, ny] = [-dy / n * h, dx / n * h];
  const corners = [box.start, box.end].flatMap(p => [[p[0] + nx, p[1] + ny], [p[0] - nx, p[1] - ny]]);
  return exactlyCorners(prism.plan, corners);
}

/** True when the triangles are exactly their bounding box in the plan frame turned by `turnDeg` (a free-standing box). */
export function isExactTurnedBox(triangles, turnDeg) {
  const prism = uprightPrism(triangles);
  if (!prism) return false;
  const r = turnDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const uv = prism.plan.map(([x, y]) => [x * c + y * s, -x * s + y * c]);
  const us = uv.map(p => p[0]), vs = uv.map(p => p[1]);
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  return exactlyCorners(uv, [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
}

/**
 * {points: [[x, y]], thickness, elevation} of a faceted slab that is a horizontal upright prism with one outline loop:
 * the loop anticlockwise, the thickness z1 - z0, the elevation its top face z1 (as slab.schema elevation_m); else null.
 */
export function prismSlab(triangles) {
  const prism = uprightPrism(triangles);
  if (!prism) return null;
  const ring = baseRing(triangles, prism.z0, EXACT);
  if (!ring || ring.length < 3) return null;
  return { points: ring, thickness: prism.z1 - prism.z0, elevation: prism.z1 };
}

/**
 * {position {x, y, z}, width, depth, height} of the box that holds world `points` in a plan frame turned by `turnDeg`
 * (as ifc_importer.free_box): width along the turned X, depth along the turned Y, position the centre of its bottom face.
 */
export function freeBox(points, turnDeg) {
  const r = turnDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  let [u0, u1, v0, v1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y, z] of points) {
    const u = x * c + y * s, v = -x * s + y * c;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
  return { position: { x: r4(uc * c - vc * s), y: r4(uc * s + vc * c), z: r4(z0) }, width: u1 - u0, depth: v1 - v0, height: z1 - z0 };
}

/**
 * The mesh of a symbol from world triangles, for an object at the bottom centre of their box in the plan frame turned
 * by `turnDeg`: {position, width, depth, height, mesh: {vertices, triangles}}. Vertices are relative to the position in
 * that frame, rounded to 4 dp and welded; triangles that lose an edge in the rounding are dropped. null when none is
 * left.
 */
export function meshSymbolGeometry(worldTriangles, turnDeg) {
  const box = freeBox(worldTriangles.flat(), turnDeg);
  const { x: px, y: py, z: pz } = box.position;
  const r = turnDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const vertices = [], index = new Map();
  const vertex = (p) => {
    const dx = p[0] - px, dy = p[1] - py;
    const v = [r4(dx * c + dy * s), r4(-dx * s + dy * c), r4(p[2] - pz)];
    const k = v.join(',');
    if (!index.has(k)) { index.set(k, vertices.length); vertices.push(v); }
    return index.get(k);
  };
  const triangles = [];
  for (const t of worldTriangles) {
    const [a, b, k] = t.map(vertex);
    if (a === b || b === k || a === k) continue;
    const [A, B, C] = [vertices[a], vertices[b], vertices[k]];
    const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const cr = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (Math.hypot(...cr) < 1e-12) continue;
    triangles.push([a, b, k]);
  }
  if (!triangles.length) return null;
  // the welded vertices a dropped triangle alone used are dropped too, and the rest renumbered
  const used = [...new Set(triangles.flat())].sort((m, n) => m - n);
  const renumber = new Map(used.map((old, i) => [old, i]));
  return {
    position: box.position, width: box.width, depth: box.depth, height: box.height,
    mesh: { vertices: used.map(i => vertices[i]), triangles: triangles.map(t => t.map(i => renumber.get(i))) },
  };
}
