/**
 * ifcMesh.js — faceted IFC bodies kept as triangle meshes (#328), for the browser importer.
 *
 * A body that is not a sweep (IfcFacetedBrep in IFC2X3, IfcTriangulatedFaceSet or IfcPolygonalFaceSet in IFC4) used
 * to be approximated: read from the outline of its base, or as its plan bounding box. The importer now keeps the
 * approximation only when it is exact, and otherwise keeps the body as a mesh Symbol of a free-standing Object. This
 * module reads the body's world triangles (through mapped items and placements, as bodyItems gives them), tests
 * whether an approximation is exact, and builds the symbol's mesh in the object's turned plan frame. It also reads the
 * approximation itself and the points of a body (meshAxis, meshPoints, bodyPoints, allBodyPoints, openingRing) from
 * every item bodyTriangles can read, as the Python importer reads the whole body (#377). Pure: no DOM.
 *
 * Mirrors ifc-tools (the Python importer's mesh rules): 4 dp, welded vertices, no degenerate triangles, the old
 * approximation above MAX_MESH_TRIANGLES.
 */

import { baseRing, boxAxis, area, bodyItems, centreline, extrusionPoints, firstUprightRing, hullRing } from './ifcShapes.js';
import { bodyTriangles, cornerLevels, facetedTriangles, MESH_ITEMS, MAX_MESH_TRIANGLES } from './bodyTriangles.js';
import { seedInside, pointInRing, seedInTriangles, inTriangles } from './seedInside.js';
import { triangleHeight } from './solidCsg.js';
import { polygonTriangles3d } from '../geometry/polygonTriangles.js';

export { MESH_ITEMS, MAX_MESH_TRIANGLES };

/** Within this (metres) two levels or two plan points are the same, for the exactness tests. */
export const EXACT = 1e-4;

const r4 = (n) => Math.round(n * 1e4) / 1e4 + 0;

/**
 * {triangles: [[p, p, p]] (world metres), itemType} of a body made only of faceted items (MESH_ITEMS); null when it
 * has none, any other item, or a boolean cut (the mesh would leave the cut out). An IfcFacetedBrep(WithVoids) gives its
 * outer shell, each face's outer bound (a polyloop) ear-clipped with its inner bounds as holes; a triangulated face set its CoordIndex (1-based,
 * through PnIndex when present); a polygonal face set each face's outer CoordIndex (its voids are left out).
 */
export function meshTriangles(reader, items) {
  if (!items?.length || items.some(i => !MESH_ITEMS.has(i.item.type) || i.cuts?.length)) return null;
  const tris = items.flatMap(({ item, m }) => facetedTriangles(reader, item, m));
  return tris.length ? { triangles: tris, itemType: items[0].item.type } : null;
}

/** meshTriangles, but null too when the body has more than MAX_MESH_TRIANGLES triangles (it keeps the approximation). */
export function meshBody(reader, items) {
  const body = meshTriangles(reader, items);
  return body && body.triangles.length <= MAX_MESH_TRIANGLES ? body : null;
}

/**
 * {triangles, itemType} of extruded solids ([{base, run}], extrudedSolids) as closed triangulated prisms with outward
 * normals (#371); null when an outline cannot be read or there are more than MAX_MESH_TRIANGLES triangles.
 */
export function prismMesh(solids) {
  const triangles = [];
  for (const { base, run } of solids) {
    if (!base || base.length < 3) return null;
    // Newell's normal of the outline, turned to point against the run
    const n = [0, 0, 0];
    base.forEach((p, i) => {
      const q = base[(i + 1) % base.length];
      for (let k = 0; k < 3; k++) {
        const u = (k + 1) % 3, v = (k + 2) % 3;
        n[k] += (p[u] - q[u]) * (p[v] + q[v]);
      }
    });
    const low = n[0] * run[0] + n[1] * run[1] + n[2] * run[2] > 0 ? [...base].reverse() : base;
    const high = low.map(p => [p[0] + run[0], p[1] + run[1], p[2] + run[2]]);
    for (const [a, b, c] of polygonTriangles3d(low)) triangles.push([low[a], low[b], low[c]], [high[a], high[c], high[b]]);
    low.forEach((a, i) => {
      const j = (i + 1) % low.length;
      triangles.push([a, high[i], high[j]], [a, high[j], low[j]]);
    });
  }
  return triangles.length && triangles.length <= MAX_MESH_TRIANGLES ? { triangles, itemType: 'IFCEXTRUDEDAREASOLID' } : null;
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
 * The outline of a body's triangles at level `z0` (baseRing), edges split at T-junctions. Triangles with no height (an
 * ear cut from corners in a line) are left out, as the geometry engine leaves them out: split, their edges would count
 * twice (#377).
 */
const triangleRing = (triangles, z0, tol) => baseRing(triangles.filter(t => triangleHeight(t) > tol), z0, tol, true);

/**
 * {points: [[x, y]], thickness, elevation} of a faceted slab that is a horizontal upright prism with one outline loop:
 * the loop anticlockwise, the thickness z1 - z0, the elevation its top face z1 (as slab.schema elevation_m); else null.
 */
export function prismSlab(triangles) {
  const prism = uprightPrism(triangles);
  if (!prism) return null;
  // corners in a line are dropped, as ifc_importer._faceted_slab
  const ring = dropCollinear(triangleRing(triangles, prism.z0, EXACT));
  if (!ring) return null;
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

const shapes = new WeakMap();   // bodyItems result -> its triangles, read once

/**
 * {triangles, unread} of the whole body `items`, uncapped and with boolean cuts made (bodyTriangles), for the
 * approximations; null when no item can be read.
 */
export function bodyShape(reader, items) {
  if (!shapes.has(items)) shapes.set(items, bodyTriangles(reader, items, { cap: Infinity }));
  return shapes.get(items);
}

/** World points (n x 3) of the body as triangles (as ifc_shapes.mesh_points, openings not subtracted), else null. */
export function meshPoints(reader, items) {
  const pts = bodyShape(reader, items)?.triangles.flat() ?? [];
  return pts.length >= 4 ? pts : null;
}

/**
 * {segments, thickness, height} of a body that is a wall standing on a flat base: the outline of its faces at the
 * lowest level, read as two parallel runs joined by straight ends (as ifc_shapes.mesh_axis). null otherwise. The
 * outline is taken from its corner of least x, then least y (within EXACT), so that of two equal pairs of runs (a
 * square) both importers take the same one (#377).
 */
export function meshAxis(reader, items) {
  const triangles = bodyShape(reader, items)?.triangles;
  if (!triangles) return null;
  let z0 = Infinity, z1 = -Infinity;
  for (const t of triangles) for (const p of t) { z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
  if (z1 - z0 < 1e-6) return null;
  let ring = triangleRing(triangles, z0, 1e-6);
  if (!ring || ring.length < 4) return null;
  const x0 = ring.reduce((x, p) => Math.min(x, p[0]), Infinity);
  const first = ring.map((p, i) => i).filter(i => ring[i][0] <= x0 + EXACT)
    .reduce((a, b) => (ring[b][1] < ring[a][1] ? b : a));
  ring = [...ring.slice(first), ...ring.slice(0, first)];
  const got = centreline(ring.map((p, i) => ({ type: 'line', start: p, end: ring[(i + 1) % ring.length] })));
  if (!got) return null;
  const at = (p) => [p[0], p[1], z0];
  return {
    segments: got.centre.map(s => ({ type: 'line', start: at(s.start), end: at(s.end) })),
    thickness: Math.round(got.thickness * 1e6) / 1e6, height: z1 - z0,
  };
}

/** World points of a product's body for placing it: its first extruded solid, else its triangles; else null. */
export function bodyPoints(reader, product) {
  const items = bodyItems(reader, product);
  for (const { item, m } of items) {
    const pts = extrusionPoints(reader, item, m);
    if (pts) return pts;
  }
  return meshPoints(reader, items);
}

/**
 * World points of the whole body, for the box of a free-standing object (#316, #317): a stair flight or a table is often
 * several solids. Its triangles' points, else the corners of its extruded solids (as ifc_shapes.mesh_points, falling
 * back to rebuild.solid_points). null when none.
 */
export function allBodyPoints(reader, items) {
  const pts = bodyShape(reader, items)?.triangles.flat()
    ?? items.flatMap(({ item, m }) => extrusionPoints(reader, item, m) ?? []);
  return pts.length >= 2 ? pts : null;
}

/**
 * The plan outline (world metres) of an opening element cutting a slab (#258, as ifc_importer._opening_ring): its first
 * upright extruded solid, else the convex hull in plan of its body's points; null when neither can be read.
 */
export function openingRing(reader, product) {
  const upright = firstUprightRing(reader, bodyItems(reader, product));
  if (upright) return upright;
  const pts = bodyPoints(reader, product);
  return pts ? hullRing(pts) : null;
}

/** The ring without corners that lie on the line between their neighbours, null under three (as ifc_importer._drop_collinear). */
function dropCollinear(ring) {
  if (!ring) return null;
  const out = [...ring];
  for (let changed = true; changed && out.length > 3;) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out.at(i - 1), b = out[i], c = out[(i + 1) % out.length];
      if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-8) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return out.length >= 3 ? out : null;
}

/**
 * The hull in plan of a space's body, as ifc_importer._opening_ring takes it: of its first solid extruded from a
 * rectangle or a polyline, uncut, else of the finished body's triangles.
 */
function spaceHull(reader, product, items, body) {
  if (!body || items.every(i => MESH_ITEMS.has(i.item.type) && !i.cuts?.length)) return openingRing(reader, product);
  for (const { item, m } of items) {
    if (item.type !== 'IFCEXTRUDEDAREASOLID') continue;
    const profile = reader.get(item.attrs[0]);
    const drawn = /^IFCARBITRARY/.test(profile?.type ?? '') ? reader.get(profile.attrs[2])?.type === 'IFCPOLYLINE'
      : /^IFC(ROUNDED)?RECTANGLE/.test(profile?.type ?? '');
    const pts = drawn ? extrusionPoints(reader, item, m) : null;
    if (pts) return hullRing(pts);
  }
  return hullRing(body.triangles.flat());
}

/**
 * {seed: [x, y], inside: (point) => boolean} for an IfcSpace (#339, as ifc_importer._space_seed), or null when its
 * footprint cannot be read. The footprint is, in order: the ring of its first upright extruded solid; the one outline
 * of the base of its body (a level floor under any top), read as triangles with its boolean cuts made (bodyTriangles,
 * #372); else (a floor in pieces, a room round a courtyard) the plan projection of the body's sloping and level faces,
 * seeded as its hull when that is inside, else on its widest chord. A body that is not read as triangles keeps the hull.
 */
export function spaceSeed(reader, product) {
  const items = bodyItems(reader, product);
  let ring = firstUprightRing(reader, items);
  const body = ring ? null : bodyTriangles(reader, items);
  if (body) {
    const z0 = body.triangles.reduce((z, t) => Math.min(z, t[0][2], t[1][2], t[2][2]), Infinity);
    const loop = triangleRing(body.triangles, z0, EXACT);
    // rounded to 0.1 mm with repeats dropped, as ifc_importer._clean_ring
    const clean = (loop ?? []).map(p => [r4(p[0]), r4(p[1])])
      .filter((p, i, all) => { const q = all.at(i - 1); return all.length < 2 || p[0] !== q[0] || p[1] !== q[1]; });
    ring = clean.length >= 3 && Math.abs(area(clean)) > 1e-8 ? dropCollinear(clean) : null;
  }
  if (!ring) {
    const hull = spaceHull(reader, product, items, body);
    let seed = hull ? seedInside(hull) : null;
    if (body) {
      const plan = body.triangles.map(t => t.map(p => [p[0], p[1]])).filter(t => Math.abs(area(t)) > 1e-6);
      const inside = (p) => inTriangles(p, plan);
      if (!seed || !inside(seed)) seed = seedInTriangles(plan, items.some(i => i.cuts?.length) ? cornerLevels(body.triangles) : null);
      return seed ? { seed, inside } : null;
    }
    ring = hull;
  }
  const seed = ring ? seedInside(ring) : null;
  return seed ? { seed, inside: (p) => pointInRing(p, ring) } : null;
}
