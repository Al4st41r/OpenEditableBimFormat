/**
 * bodyTriangles.js — the triangles of an IFC body with its boolean cuts made (#372), for the browser importer.
 *
 * The browser's stand-in for the mesh IfcOpenShell builds, used for the footprint of an IfcSpace, for the approximation
 * of an irregular body (spaceSeed, meshAxis, meshPoints and allBodyPoints in ifcMesh.js, #377) and for the mesh of a slab
 * of tilted solids that give no roof (#395). It reads
 * faceted bodies, shell-based and face-based surface models, advanced BREPs of flat faces, solids extruded in any
 * direction and solids revolved about an axis, and cuts them by half-spaces and by each other (solidCsg.js). Curves are
 * chords, ARC_STEPS to a full turn. Everything is in world metres. Pure: no DOM.
 */

import {
  add, advancedFaces, apply, ARC_STEPS, area, axis2Matrix, coords, cross, curveSegments, dot, isTrue, matMul, mul, place2,
  polygonOf, profileOutlines, solidFrame, sub, unit,
} from './ifcShapes.js';
import { intersect, signedVolume, subtract, triangleHeight, union } from './solidCsg.js';
import { polygonTriangles, polygonTriangles3d } from '../geometry/polygonTriangles.js';

/** The body items read as a mesh. */
export const MESH_ITEMS = new Set(['IFCFACETEDBREP', 'IFCFACETEDBREPWITHVOIDS', 'IFCTRIANGULATEDFACESET', 'IFCPOLYGONALFACESET']);
/** Above this many triangles the body is not kept as a mesh, nor read as a space's footprint. */
export const MAX_MESH_TRIANGLES = 100000;

const BOOLEANS = { DIFFERENCE: subtract, INTERSECTION: intersect, UNION: union };
/** A triangle of a cut body lower than this (metres) is dropped: baseRing takes its corners to be in a line. */
const SLIVER = 1e-4;

/** Above this many sloping and level triangles cornerLevels does not look for the real corners. */
const MAX_LEVEL_TRIANGLES = 2000;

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

const worldPoint = (reader, m) => (p) => apply(m, [p[0] * reader.scale, p[1] * reader.scale, (p[2] ?? 0) * reader.scale]);

/** The world triangles of the IfcFaces `faceRefs` (CfsFaces of a shell or face set), those bounded by polyloops. */
function faceTriangles(reader, faceRefs, m) {
  const tris = [];
  const world = worldPoint(reader, m);
  const polyloop = (loop) => (loop.attrs[0] ?? []).map(r => cartesian(reader, r)).filter(Boolean).map(world);
  for (const fref of faceRefs ?? []) {
    const bounds = (reader.get(fref)?.attrs[0] ?? []).map(r => reader.get(r)).filter(Boolean);
    const outer = bounds.find(b => b.type === 'IFCFACEOUTERBOUND')
      ?? (bounds.length === 1 && bounds[0].type === 'IFCFACEBOUND' ? bounds[0] : null);
    const loop = outer && reader.get(outer.attrs[0]);
    if (loop?.type !== 'IFCPOLYLOOP') continue;
    const pts = polyloop(loop);
    if (isFalse(outer.attrs[1])) pts.reverse();
    // the inner bounds are holes in the face (a ring footing's base, say), as the geometry engine cuts them
    const holes = bounds.filter(b => b !== outer && b.type === 'IFCFACEBOUND').map(b => reader.get(b.attrs[0]))
      .filter(l => l?.type === 'IFCPOLYLOOP').map(polyloop);
    pushPolygon(pts, tris, holes);
  }
  return tris;
}

/** The world triangles of a faceted item (MESH_ITEMS), its cuts not made; see meshTriangles in ifcMesh.js. */
export function facetedTriangles(reader, item, m) {
  if (item.type === 'IFCFACETEDBREP' || item.type === 'IFCFACETEDBREPWITHVOIDS') {
    return faceTriangles(reader, reader.get(item.attrs[0])?.attrs[0], m);
  }
  const tris = [];
  const world = worldPoint(reader, m);
  const pts = (reader.get(item.attrs[0])?.attrs[0] ?? []).map(world);
  const triangulated = item.type === 'IFCTRIANGULATEDFACESET';
  const pn = triangulated ? item.attrs[4] : item.attrs[3];
  const at = (i) => pts[(Array.isArray(pn) ? pn[i - 1] : i) - 1];
  const faces = triangulated ? item.attrs[3] ?? [] : (item.attrs[2] ?? []).map(r => reader.get(r)?.attrs[0] ?? []);
  for (const f of faces) {
    if (!Array.isArray(f) || f.length < 3) continue;
    const poly = f.map(at);
    if (poly.every(Boolean)) pushPolygon(poly, tris);
  }
  return tris;
}

/**
 * [[outline, ...voids]] of a profile in the plane of its solid, metres, outlines anticlockwise and voids clockwise. A
 * drawn outline is one piece; a section in several convex pieces (an I, a hollow one) is a piece each. null when it
 * cannot be read.
 */
function profileLoops(reader, profile) {
  const wound = (loop, sign) => (area(loop) * sign < 0 ? [...loop].reverse() : loop);
  if (/^IFCARBITRARY(CLOSEDPROFILEDEF|PROFILEDEFWITHVOIDS)$/.test(profile?.type ?? '')) {
    const [outer, ...voids] = [profile.attrs[2], ...(profile.type.endsWith('VOIDS') ? profile.attrs[3] ?? [] : [])]
      .map(ref => polygonOf(curveSegments(reader, reader.get(ref)) ?? []).map(p => [p[0], p[1]]));
    return outer.length >= 3 ? [[wound(outer, 1), ...voids.filter(v => v.length >= 3).map(v => wound(v, -1))]] : null;
  }
  const got = profileOutlines(reader, profile);
  return got && place2(reader, profile, got.polys).map(poly => [wound(poly, 1)]);
}

/**
 * The closed triangles swept by profile loops through `stations` ([x, y] to world), joined end to start when `closed`;
 * wound outwards, whichever way the sweep runs from the profile.
 */
function sweep(pieces, stations, closed = false) {
  const out = [];
  const push = (...t) => { if (triangleHeight(t) > 1e-9) out.push(t); };   // an edge on the axis of a turn sweeps no area
  for (const loops of pieces) {
    const rings = stations.map(at => loops.map(loop => loop.map(at)));
    if (!closed) {
      const [first, last] = [rings[0].flat(), rings.at(-1).flat()];
      const xy = (loop) => loop.map(([x, y]) => ({ x, y }));
      for (const [a, b, c] of polygonTriangles(xy(loops[0]), loops.slice(1).map(xy))) {
        push(first[a], first[c], first[b]);
        push(last[a], last[b], last[c]);
      }
    }
    for (let s = closed ? 0 : 1; s < rings.length; s++) {
      rings[s].forEach((high, l) => {
        const low = rings.at(s - 1)[l];
        high.forEach((p, i) => {
          const j = (i + 1) % high.length;
          push(low[i], low[j], high[j]);
          push(low[i], high[j], p);
        });
      });
    }
  }
  return out.length && signedVolume(out) < 0 ? out.map(t => t.reverse()) : out;
}

function extrudedTriangles(reader, item, m) {
  const pieces = profileLoops(reader, reader.get(item.attrs[0]));
  if (!pieces) return null;
  const { solid, d, depth } = solidFrame(reader, item, m);
  const run = mul(d, depth);
  return sweep(pieces, [([x, y]) => apply(solid, [x, y, 0]), ([x, y]) => add(apply(solid, [x, y, 0]), run)]);
}

/** An IfcRevolvedAreaSolid: its profile turned by Angle about Axis (an IfcAxis1Placement in the solid's own frame). */
function revolvedTriangles(reader, item, m) {
  const pieces = profileLoops(reader, reader.get(item.attrs[0]));
  const axis = reader.get(item.attrs[2]);
  const at = coords(reader, axis?.attrs[0]);
  const turn = item.attrs[3] * reader.angle;
  if (!pieces || !at || !(Math.abs(turn) > 1e-9)) return null;
  const solid = matMul(m, axis2Matrix(reader, item.attrs[1]));
  const o = [0, 1, 2].map(k => (at[k] ?? 0) * reader.scale);
  const k = unit([0, 1, 2].map(i => (coords(reader, axis.attrs[1]) ?? [0, 0, 1])[i] ?? 0));
  const closed = Math.abs(turn) > 2 * Math.PI - 1e-6;
  const angle = closed ? 2 * Math.PI : turn;
  const steps = Math.max(2, Math.ceil(Math.abs(angle) / (2 * Math.PI) * ARC_STEPS - 1e-9));
  const stations = Array.from({ length: closed ? steps : steps + 1 }, (_, s) => {
    const [c, sin] = [Math.cos(angle * s / steps), Math.sin(angle * s / steps)];
    return ([x, y]) => {
      const p = sub([x, y, 0], o);
      return apply(solid, add(o, add(add(mul(p, c), mul(cross(k, p), sin)), mul(k, dot(k, p) * (1 - c)))));
    };
  });
  return sweep(pieces, stations, closed);
}

/** The [least, greatest] distance of points from `o` along the unit vector `n`, widened to clear them well. */
function reach(points, o, n) {
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { const t = dot(sub(p, o), n); lo = Math.min(lo, t); hi = Math.max(hi, t); }
  return [lo - 1 - (hi - lo) / 10, hi + 1 + (hi - lo) / 10];
}

/**
 * A half-space as a closed solid that takes in all of it that a body of these `points` can meet; a polygonal-bounded one
 * is the part in the prism of its boundary (a boxed one is read as unbounded, its box being only a hint). null when its
 * surface is not a plane or its boundary cannot be read.
 */
function halfSpaceTriangles(reader, half, m, points) {
  const surface = reader.get(half.attrs[0]);
  if (surface?.type !== 'IFCPLANE' || !points.length) return null;
  const column = (place, k) => [place[0][k], place[1][k], place[2][k]];
  let prism = null;
  if (half.type === 'IFCPOLYGONALBOUNDEDHALFSPACE') {
    const place = matMul(m, axis2Matrix(reader, half.attrs[2]));
    const poly = polygonOf(curveSegments(reader, reader.get(half.attrs[3])) ?? []);
    if (poly.length < 3) return null;
    const z = unit(column(place, 2));
    const loop = area(poly) < 0 ? [...poly].reverse() : poly;
    prism = sweep([[loop]], reach(points, column(place, 3), z).map(t => ([x, y]) => add(apply(place, [x, y, 0]), mul(z, t))));
    points = prism.flat();
  }
  const place = matMul(m, axis2Matrix(reader, surface.attrs[0]));
  const o = column(place, 3), u = unit(column(place, 0));
  const n = mul(unit(column(place, 2)), isTrue(half.attrs[1]) ? -1 : 1);   // towards the material (see clipPath)
  const v = cross(n, u);
  const [[u0, u1], [v0, v1], [, n1]] = [reach(points, o, u), reach(points, o, v), reach(points, o, n)];
  const box = sweep([[[[u0, v0], [u1, v0], [u1, v1], [u0, v1]]]],
    [0, Math.max(n1, 1)].map(t => ([x, y]) => add(add(add(o, mul(u, x)), mul(v, y)), mul(n, t))));
  return prism ? intersect(prism, box) : box;
}

/**
 * The world triangles of a solid; a half-space is taken as far as `points` reach. null when it cannot be read. The
 * operands of the cuts in it that could not be made go into the Set `uncut`.
 */
function solidTriangles(reader, item, m, uncut, points = [], depth = 0) {
  if (!item || depth > 20) return null;
  if (MESH_ITEMS.has(item.type)) return facetedTriangles(reader, item, m);
  switch (item.type) {
    // surfaces, not solids: read as the geometry engine shows them, but never kept as a mesh (not MESH_ITEMS)
    case 'IFCSHELLBASEDSURFACEMODEL':
    case 'IFCFACEBASEDSURFACEMODEL':
      return (item.attrs[0] ?? []).flatMap(ref => faceTriangles(reader, reader.get(ref)?.attrs[0], m));
    case 'IFCADVANCEDBREP':
    case 'IFCADVANCEDBREPWITHVOIDS': {
      const out = [];
      for (const { outer, holes, turned } of advancedFaces(reader, item, m) ?? []) pushPolygon(turned ? [...outer].reverse() : outer, out, holes);
      return out;
    }
    case 'IFCEXTRUDEDAREASOLID': return extrudedTriangles(reader, item, m);
    case 'IFCREVOLVEDAREASOLID': return revolvedTriangles(reader, item, m);
    case 'IFCHALFSPACESOLID':
    case 'IFCBOXEDHALFSPACE':
    case 'IFCPOLYGONALBOUNDEDHALFSPACE': return halfSpaceTriangles(reader, item, m, points);
    case 'IFCBOOLEANRESULT':
    case 'IFCBOOLEANCLIPPINGRESULT': {
      const first = solidTriangles(reader, reader.get(item.attrs[1]), m, uncut, points, depth + 1);
      const cut = { operator: item.attrs[0]?.value, operand: reader.get(item.attrs[2]), m };
      return first && cutTriangles(reader, first, cut, uncut, [...first.flat(), ...points], depth + 1);
    }
    default: return null;
  }
}

/**
 * The triangles after one boolean ({operator, operand, m}); as they were, the operand going into `uncut`, when it cannot
 * be read or made.
 */
function cutTriangles(reader, triangles, cut, uncut, points, depth = 0) {
  const { operator, operand, m } = cut;
  try {
    const other = solidTriangles(reader, operand, m, uncut, points, depth);
    if (other?.length && BOOLEANS[operator]) return BOOLEANS[operator](triangles, other);
    // a bounded half-space, or a boolean, with nothing left of it takes nothing away
    if (other && operator !== 'INTERSECTION' && BOOLEANS[operator] && /HALFSPACE|BOOLEAN/.test(operand.type)) return triangles;
  } catch { /* too many faces, or a malformed operand */ }
  uncut.add(operand ?? cut);
  return triangles;
}

/** Item types that are no part of a body (curves and boxes), so are not reported as unread. */
const NOT_SOLID = /^IFC(BOUNDINGBOX|POLYLINE|TRIMMEDCURVE|COMPOSITECURVE|INDEXEDPOLYCURVE|CIRCLE|LINE|GEOMETRICSET|GEOMETRICCURVESET)$/;

/**
 * {triangles: [[p, p, p]], unread: [type], uncut} (world metres) of the body `items` (bodyItems), with their boolean cuts
 * made; null when none can be read or there are more than `cap` triangles. An item, or a cut, that cannot be read is left
 * out; `unread` names the types of the items left out, `uncut` counts the cuts (a cutter of several items once, #395).
 */
export function bodyTriangles(reader, items, { cap = MAX_MESH_TRIANGLES } = {}) {
  const triangles = [];
  const unread = new Set(), uncut = new Set();
  for (const { item, m, cuts } of items ?? []) {
    let got = null;
    try { got = solidTriangles(reader, item, m, uncut); } catch { /* malformed: left out */ }
    if (!got?.length) {
      if (item && !NOT_SOLID.test(item.type)) unread.add(item.type);
      continue;
    }
    if (cuts?.length) {
      // the outermost boolean is listed first, so the last is made first
      for (const cut of [...cuts].reverse()) got = cutTriangles(reader, got, cut, uncut, got.flat());
      got = got.filter(t => triangleHeight(t) > SLIVER);
    }
    for (const t of got) triangles.push(t);
    if (triangles.length > cap) return null;
  }
  return triangles.length ? { triangles, unread: [...unread], uncut: uncut.size } : null;
}

/**
 * The distinct y of the real corners of a cut body's sloping and level faces, for seedInTriangles. Cutting a triangulated
 * face leaves points inside it and along its edges that are no corner of the solid; there the angles of the triangles in
 * the face add up to a half or a whole turn. null when there are too many triangles to look.
 */
export function cornerLevels(triangles) {
  const faces = [];
  for (const t of triangles) {
    let n = unit(cross(sub(t[1], t[0]), sub(t[2], t[0])));
    if (n[2] < 0) n = mul(n, -1);
    if (n[2] > 1e-6) faces.push({ t, n });
  }
  if (faces.length > MAX_LEVEL_TRIANGLES) return null;
  const points = new Map(faces.flatMap(f => f.t).map(p => [p.map(v => v.toFixed(6)).join(','), p]));
  const levels = new Set();
  for (const p of points.values()) {
    const around = [];   // {n, angle}: the angle at p of the faces in one plane
    for (const { t, n } of faces) {
      if (Math.abs(dot(sub(p, t[0]), n)) > SLIVER) continue;
      const arms = t.map(q => sub(q, p)).filter(d => Math.hypot(...d) > SLIVER);
      if (arms.length < 2) continue;
      const turn = (a, b) => Math.atan2(dot(cross(a, b), n), dot(a, b));
      // the angle the triangle fills at p: at a corner of it; on an edge, half a turn; inside it a whole turn, outside none
      const angle = arms.length < 3 ? Math.abs(turn(arms[0], arms[1]))
        : arms.some((a, i) => dot(a, arms[(i + 1) % 3]) < 0 && triangleHeight([[0, 0, 0], a, arms[(i + 1) % 3]]) <= SLIVER) ? Math.PI
          : Math.abs(turn(arms[0], arms[1]) + turn(arms[1], arms[2]) + turn(arms[2], arms[0])) > Math.PI ? 2 * Math.PI : 0;
      if (!angle) continue;
      const same = around.find(g => dot(g.n, n) > 1 - 1e-9);
      if (same) same.angle += angle; else around.push({ n, angle });
    }
    if (around.some(({ angle }) => Math.abs(angle / Math.PI - Math.round(angle / Math.PI)) > 1e-3)) levels.add(Math.round(p[1] * 1e6) / 1e6);
  }
  return levels.size > 1 ? [...levels] : null;
}
