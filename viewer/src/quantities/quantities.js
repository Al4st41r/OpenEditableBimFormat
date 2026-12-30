/**
 * quantities.js — Quantities and embodied carbon (A1-A3) of a bundle, by material (#117, #235).
 *
 * Pure: no DOM and no three.js. Volumes are measured on the geometry the 3D view draws:
 *   - an element: its layers swept as sweep.js sweeps them (offsets, angled ends, fixed and twisted modes, units in
 *     courses, a sloping top), joined at their corner junctions (junctionBonds.js: each layer to its own layer, coursed
 *     layers bonded), then trimmed by the junctions' trim planes, as junction-renderer.js trims them, so a corner is
 *     counted once. Each opening's box (openingCut.js) is taken out of its host's layers. Volumes come from the meshes
 *     (meshVolume.js). A coursed layer with a joint_material_id counts the mortar in its joints as that material.
 *   - a slab: its boundary's plan area times thickness_m, or its stacked profile's bands and regions. Each slab opening
 *     (#258) is taken out through the slab's whole depth: from each band (and a plain slab) the area of the opening's
 *     outline that lies inside the slab's outline times the band's depth, from each region piece (eg a joist) the part
 *     of its solid inside the opening's prism. An opening partly outside its slab takes out only what it overlaps; two
 *     openings that overlap each other are each taken out (the slab is never counted below zero). A slab with edge
 *     slopes (#338) has the same volume, as its thickness is measured vertically; its area is still the plan area.
 *   - an array: the instance count (arrayDistributor.js) times the volume of each part of its symbol.
 *   - an object: its symbol's parts times count_along x count_up.
 * Where two solids overlap, the overlap is counted once (#254); `overlaps` lists what was taken out of which:
 *   - walls that cross, or meet at a T, with no junction naming both: the wall that ends in the other gives way (at a
 *     cross, or where each ends in the other, the later one in model.json);
 *   - a CSG junction (trim_method csg): its walls not in `priority` give way to those in it, as junction-csg.js cuts them;
 *   - a wall that passes through a slab: the slab gives way, band by band through a stacked profile (its region
 *     pieces, eg joists, are counted whole).
 *   A wall that gives way is cut by the other wall's whole section, prism by prism along its path (wallPieces), up to
 *   the highest point of its layers over each piece. A slab gives way to the wall's layers as they are counted.
 *   A slab with edge slopes (#338) gives way face by face, between its two tilted planes.
 *   A slab gives no way to a wall where a slab opening has already taken the slab out.
 *
 * The units (bricks, blocks, studs) of coursed wall layers are counted too (#367), from the pieces sweep.js lays
 * (mesh.units): a unit is whole when it is laid and left at full size, cut when it is shortened by a corner, a T, a
 * cross, a path end, a sloping top or an opening, or is given way to a crossing wall. A unit of which next to nothing
 * is left (UNIT_TOL) is not counted. The counts are of pieces in the model, not of units to buy. A layer drawn whole
 * (a fixed or twisted sweep, a vertical path, too many units) has none, with a note. Each region piece of a slab
 * profile (eg a joist) is one unit too (#392): whole as laid across the outline, cut when slab openings take some of it
 * (split in two, it is still one), not counted when next to nothing is left (UNIT_TOL). A row's notByUnitM3 is the
 * volume of its material in parts that have no count (bands, mortar, slabs, symbol parts, layers drawn whole).
 *
 * `parts` splits the same figures by entity, layer and material (#340, for `oebf query`); their sums by material are
 * the rows.
 *
 * Carbon is A1-A3 (cradle to gate) in kgCO2e. Biogenic carbon is reported beside it, never netted off.
 */

import { parsePath } from '../loader/loadPath.js';
import { buildProfileShape, normaliseProfile } from '../loader/loadProfile.js';
import { symbolParts } from '../loader/symbolParts.js';
import { offsetPolyline, sweepProfile, sweepOptionsFromElement } from '../geometry/sweep.js';
import { junctionBonds } from '../geometry/junctionBonds.js';
import { oebfTrimPlanesToPlanes } from '../junction-trimmer.js';
import { meshVolume, openingBoxPlanes, openingVolume } from './meshVolume.js';
import { usesStackedProfile, stackedSlabLayers, slabRegionPieces, depthToZ } from '../geometry/slabProfile.js';
import { hasEdgeSlopes, roofFaces, faceGradient } from '../geometry/roofSlopes.js';
import { polygonTriangles } from '../geometry/polygonTriangles.js';
import { computePathLength } from '../path/pathSampler.js';
import { computeInstanceCount } from '../array/arrayDistributor.js';
import { isAir } from '../materialFill.js';
import { readJsonOr } from '../editor/storageAdapter.js';
import { isSlabOpening, slabOpeningPolygon } from '../loader/loadOpening.js';
import { deriveSpaces, SPACE_STATUS_TEXT } from '../spaces/bundleSpaces.js';
import { storeyGroupPaths } from '../detail/levelResolver.js';

const EPS = 1e-9;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const lookupMap = (m) => (m instanceof Map ? m : new Map((Array.isArray(m) ? m : Object.values(m ?? {})).filter((x) => x?.id).map((x) => [x.id, x])));
const lookup = (m, id) => (m instanceof Map ? m.get(id) : Array.isArray(m) ? m.find((x) => x?.id === id) : m?.[id]);

/** A factor in the given unit as per m3: per kg times the density, per m3 as it is, anything else (per m2) null. */
function perM3(factor, unit, density) {
  if (!isNum(factor)) return null;
  if (unit === 'kgCO2e/kg') return density === null ? null : factor * density;
  if (unit === 'kgCO2e/m3') return factor;
  return null;
}

/**
 * A material's factors per cubic metre.
 * Density: properties.density_kg_m3, else properties.carbon.density_kg_m3. Carbon (A1-A3, kgCO2e/m3): the hand-entered
 * properties.embodied_carbon_kgco2e_m3, else the CarbonBench snapshot (per kg times the density, per m3 as is, per m2
 * not convertible). Biogenic: carbon.biogenic_factor in carbon.biogenic_unit (carbon.unit when that is absent).
 * Air has no mass and no carbon.
 * @param {object|undefined} material
 * @returns {{ densityKgM3: number|null, carbonKgM3: number|null, biogenicKgM3: number|null }}
 */
export function materialFactors(material) {
  if (isAir(material)) return { densityKgM3: 0, carbonKgM3: 0, biogenicKgM3: 0 };
  const props = material?.properties ?? {};
  const c = props.carbon ?? {};
  const nonNeg = (v) => (isNum(v) && v >= 0 ? v : null);
  const densityKgM3 = nonNeg(props.density_kg_m3) ?? nonNeg(c.density_kg_m3);
  const carbonKgM3 = isNum(props.embodied_carbon_kgco2e_m3)
    ? props.embodied_carbon_kgco2e_m3
    : perM3(c.factor, c.unit, densityKgM3);
  const biogenicKgM3 = perM3(c.biogenic_factor, c.biogenic_unit ?? c.unit, densityKgM3);
  return { densityKgM3, carbonKgM3, biogenicKgM3 };
}

/**
 * The `assembly` index of each shape buildProfileShape gives: it leaves out a region with fewer than three vertices.
 */
function shapeLayerIndices(profile) {
  return normaliseProfile(profile).assembly.flatMap((l, i) => (l.type === 'region' && !(l.vertices?.length >= 3) ? [] : [i]));
}

/** Area of a polygon in its own plane (shoelace), always positive. */
export function polygonArea(points) {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/**
 * Total length of the units of one course along a run of length L, as sweep.js lays them (repeatRunSpans): units
 * `depth` long every `pitchRun`, the first at `shift`, cut at both ends.
 */
export function unitRunLength(rep, L, shift = 0) {
  if (!rep.alongRun) return L;
  let total = 0;
  const k0 = Math.floor((0 - shift - rep.depth) / rep.pitchRun) + 1;
  for (let k = k0; ; k++) {
    const u0 = shift + k * rep.pitchRun;
    if (u0 >= L - EPS) break;
    const a = Math.max(u0, 0), b = Math.min(u0 + rep.depth, L);
    if (b - a > EPS) total += b - a;
  }
  return total;
}

/**
 * A coursed layer's units grown to fill their joints: each unit a whole pitch along the run (repeat_x_m) and, with
 * rows, a whole pitch up (repeat_y_m), the bed joint under each course, the first included. The section is the unit's
 * bounding rectangle. Swept in place of the units, its volume less theirs is the mortar in the joints.
 */
export function jointCells(shape) {
  const rep = shape.repeat;
  const xs = shape.points.map((p) => p.x), ys = shape.points.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const bed = rep.up ? Math.max(0, rep.pitchUp - (y1 - y0)) : 0;
  let points = [{ x: x0, y: y0 - bed }, { x: x1, y: y0 - bed }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  let signed = 0;
  for (let i = 0; i < shape.points.length; i++) {
    const p = shape.points[i], q = shape.points[(i + 1) % shape.points.length];
    signed += p.x * q.y - q.x * p.y;
  }
  if (signed < 0) points = points.reverse();
  return { ...shape, materialId: shape.jointMaterialId, points, repeat: { ...rep, depth: rep.alongRun ? Math.max(rep.depth, rep.pitchRun) : rep.depth } };
}

/** Volume of one symbol part, m3, or null for a shape that is not a box or a cylinder. */
export function partVolume(part) {
  if (part.shape === 'box' && part.size_m) return Math.abs(part.size_m.x * part.size_m.y * part.size_m.z);
  if (part.shape === 'cylinder' && isNum(part.radius_m) && isNum(part.length_m)) return Math.PI * part.radius_m ** 2 * Math.abs(part.length_m);
  return null;
}

/** Overlaps smaller than this (m3, a 10 mm cube) are measuring noise where faces touch on the Float32 meshes, not reported. */
const OVERLAP_EPS = 1e-6;

/** The share of its own volume a unit (#367) must lose to count as cut; with no more than this left it is not counted. */
const UNIT_TOL = 0.002;
/** A unit this close to a plane (m) only touches it. */
const UNIT_TOUCH_M = 1e-5;

/** One piece of a mesh's units as a mesh of its own, over the run of vertices its triangles use, and its box. */
function unitMesh(mesh, { start, count }) {
  let lo = Infinity, hi = -Infinity;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = start; i < start + count; i++) {
    const n = mesh.indices[i];
    if (n < lo) lo = n;
    if (n > hi) hi = n;
    for (let k = 0; k < 3; k++) {
      const c = mesh.vertices[n * 3 + k];
      if (c < min[k]) min[k] = c;
      if (c > max[k]) max[k] = c;
    }
  }
  const indices = Uint32Array.from({ length: count }, (_, i) => mesh.indices[start + i] - lo);
  const corners = [];
  for (let c = 0; c < 8; c++) corners.push([(c & 1 ? max : min)[0], (c & 2 ? max : min)[1], (c & 4 ? max : min)[2]]);
  return { mesh: { vertices: mesh.vertices.subarray(lo * 3, (hi + 1) * 3), indices }, min, max, corners };
}

/** How far a point is on the kept side of a plane. */
const planeSide = ({ normal: n, origin: o }, p) => (p[0] - o[0]) * n[0] + (p[1] - o[1]) * n[1] + (p[2] - o[2]) * n[2];
/** Whether some of a unit's box may be on the cut-away side of a trim plane. */
const planeReaches = (plane, unit) => unit.corners.some((c) => planeSide(plane, c) < -UNIT_TOUCH_M);
/** Whether a unit's box may reach into an opening's box or a wall's prism: not when a face or a level separates them. */
const boxReaches = (box, unit) => unit.max[2] > box.z0 + UNIT_TOUCH_M && unit.min[2] < box.z1 - UNIT_TOUCH_M
  && !box.planes.some((p) => unit.corners.every((c) => planeSide(p, c) <= UNIT_TOUCH_M));

/** Axis-aligned bounds of a list of [x, y, z] points. */
function boundsOf(pts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; }
  return { min, max };
}

/** Bounds of the vertices of some meshes. */
function meshBounds(meshes) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    const v = m.vertices;
    for (let i = 0; i < v.length; i += 3) for (let k = 0; k < 3; k++) { if (v[i + k] < min[k]) min[k] = v[i + k]; if (v[i + k] > max[k]) max[k] = v[i + k]; }
  }
  return { min, max };
}

const boundsOverlap = (a, b, tol = 1e-6) => [0, 1, 2].every((k) => a.min[k] <= b.max[k] + tol && b.min[k] <= a.max[k] + tol);

/**
 * The vertical planes, facing in, of the prism on a convex plan polygon (either winding): the planes of an opening's
 * box (meshVolume.js openingBoxPlanes) for any convex outline.
 * @param {Array<{x:number,y:number}>} pts
 * @returns {Array<{ normal: number[], origin: number[] }>}
 */
export function prismPlanes(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a.x * b.y - b.x * a.y; }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (!(len > EPS)) continue;
    const n = s >= 0 ? [-dy / len, dx / len, 0] : [dy / len, -dx / len, 0];
    out.push({ normal: n, origin: [a.x, a.y, 0] });
  }
  return out;
}

/** Sutherland-Hodgman in plan: the part of a polygon inside a convex polygon (either winding). */
function clipToConvex(poly, convex) {
  let s = 0;
  for (let i = 0; i < convex.length; i++) { const a = convex[i], b = convex[(i + 1) % convex.length]; s += a.x * b.y - b.x * a.y; }
  const sign = s >= 0 ? 1 : -1;
  let out = poly;
  for (let i = 0; i < convex.length && out.length >= 3; i++) {
    const a = convex[i], b = convex[(i + 1) % convex.length];
    const side = (p) => sign * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    const next = [];
    for (let k = 0; k < out.length; k++) {
      const p = out[k], q = out[(k + 1) % out.length];
      const dp = side(p), dq = side(q);
      if (dp >= 0) next.push(p);
      if ((dp >= 0) !== (dq >= 0)) { const t = dp / (dp - dq); next.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }); }
    }
    out = next;
  }
  return out;
}

/**
 * The plan area two polygons share (either may be non-convex; neither may cross itself): each is cut into triangles,
 * and the triangles clipped against each other.
 * @param {Array<{x:number,y:number}>} a
 * @param {Array<{x:number,y:number}>} b
 */
export function overlapArea(a, b) {
  const ta = polygonTriangles(a).map((t) => t.map((k) => a[k]));
  const tb = polygonTriangles(b).map((t) => t.map((k) => b[k]));
  let area = 0;
  for (const p of ta) for (const q of tb) {
    const c = clipToConvex(p, q);
    if (c.length >= 3) area += polygonArea(c);
  }
  return area;
}

/**
 * A wall's solid as convex prisms, one per straight piece of its path: the whole thickness of the profile (every
 * layer) across, mitred where the path turns, as sweep.js frames a perpendicular sweep (profile x along the tangent
 * crossed with Z), and from the lowest to the highest point of the swept layers over that piece, so a sloping top
 * counts at its highest there. Angled ends and the corner patches past a path end are left out. A piece that runs
 * straight up (a column) has no plan, so none.
 *
 * @param {Array<{x:number,y:number,z:number}>} points - the path, trimmed by the start and end offsets
 * @param {Array<{points:Array<{x:number,y:number}>}>} shapes - the profile's layer shapes (buildProfileShape)
 * @param {Array<{vertices:ArrayLike<number>}>} meshes - the swept layers
 * @returns {Array<{ planes: Array<{ normal: number[], origin: number[] }>, z0: number, z1: number, quad: Array<{x:number,y:number}> }>}
 */
export function wallPieces(points, shapes, meshes) {
  const xs = shapes.flatMap((s) => s.points.map((p) => p.x));
  if (!xs.length) return [];
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const pts = [];
  for (const p of points) {
    const q = pts[pts.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-9) pts.push(p);
  }
  if (pts.length < 2) return [];
  const bin = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dy = pts[i + 1].y - pts[i].y, l = Math.hypot(dx, dy);
    bin.push({ x: dy / l, y: -dx / l });
  }
  const mitre = pts.map((_, i) => {
    if (i === 0) return bin[0];
    if (i === pts.length - 1) return bin[bin.length - 1];
    const a = bin[i - 1], b = bin[i];
    const mx = a.x + b.x, my = a.y + b.y, ml = Math.hypot(mx, my);
    if (!(ml > 1e-9)) return b;
    const c = (mx * b.x + my * b.y) / ml;     // cos of half the turn
    return c > 0.2 ? { x: mx / ml / c, y: my / ml / c } : b;
  });
  const at = (i, x) => ({ x: pts[i].x + mitre[i].x * x, y: pts[i].y + mitre[i].y * x });
  const all = meshBounds(meshes);
  const pieces = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const quad = [at(i, x0), at(i + 1, x0), at(i + 1, x1), at(i, x1)];
    const pb = boundsOf(quad.map((p) => [p.x, p.y, 0]));
    let z0 = Infinity, z1 = -Infinity;
    for (const m of meshes) {
      const v = m.vertices;
      for (let k = 0; k < v.length; k += 3) {
        if (v[k] < pb.min[0] - 1e-6 || v[k] > pb.max[0] + 1e-6 || v[k + 1] < pb.min[1] - 1e-6 || v[k + 1] > pb.max[1] + 1e-6) continue;
        if (v[k + 2] < z0) z0 = v[k + 2];
        if (v[k + 2] > z1) z1 = v[k + 2];
      }
    }
    if (!(z1 > z0)) { z0 = all.min[2]; z1 = all.max[2]; }
    if (!(z1 > z0)) continue;
    pieces.push({ planes: prismPlanes(quad), z0, z1, quad });
  }
  return pieces;
}

/**
 * A solid slid straight up or down so that a roof face (#338) lies level at z = 0: each point drops by the height of
 * the face's plane there, `at(x, y)`. Volumes and upright planes keep, and the layer between the face and a plane
 * parallel to it becomes the space between two levels, as openingVolume measures it.
 */
function levelMesh(mesh, at) {
  const vertices = Float64Array.from(mesh.vertices);
  for (let i = 0; i < vertices.length; i += 3) vertices[i + 2] -= at(vertices[i], vertices[i + 1]);
  return { vertices, indices: mesh.indices };
}

/** A plane slid as levelMesh slides a solid; an upright one stays as it is. */
function levelPlane({ normal: [a, b, c], origin: [x, y, z] }, { at, grad }) {
  const n = [a + c * grad.x, b + c * grad.y, c], l = Math.hypot(...n);
  return { normal: n.map((v) => v / l), origin: [x, y, z - at(x, y)] };
}

/** Whether a plan point is inside a convex quad (either winding), its edges included. */
function inConvex(p, quad) {
  let sign = 0;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i], b = quad[(i + 1) % quad.length];
    const c = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (Math.abs(c) < 1e-9) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
}

/** Whether either end of wall A's path (after its offsets) lies in wall B's plan. */
function endsInside(A, B) {
  const pts = offsetPolyline(A.points, A.options.startOffset, A.options.endOffset);
  return [pts[0], pts[pts.length - 1]].some((p) => B.pieces.some((piece) => inConvex(p, piece.quad)));
}

/**
 * The volume of a slab's region piece (slabRegionPieces) inside its slab's openings' prisms (#258): the piece swept as
 * buildStackedSlabMeshes sweeps it, measured inside each triangle of each opening's outline, through the piece's
 * whole height. Pieces whose plan bounds miss every opening are not swept.
 */
function regionPieceInHoles(piece, holes) {
  if (!holes.length) return 0;
  const reach = Math.max(...piece.section.map((p) => Math.abs(p.x)), 0) + 1e-6;
  const pb = { min: [Math.min(piece.start.x, piece.end.x) - reach, Math.min(piece.start.y, piece.end.y) - reach, 0], max: [Math.max(piece.start.x, piece.end.x) + reach, Math.max(piece.start.y, piece.end.y) + reach, 0] };
  const near = holes.filter((h) => boundsOverlap(h.plan, pb));
  if (!near.length) return 0;
  const [mesh] = sweepProfile([piece.start, piece.end], [{ materialId: piece.materialId, points: piece.section }]);
  if (!mesh) return 0;
  const mb = meshBounds([mesh]);
  const z0 = mb.min[2] - 1, z1 = mb.max[2] + 1;
  let v = 0;
  for (const h of near) for (const planes of h.prisms) v += openingVolume(mesh, [], { planes, z0, z1 });
  return v;
}

/**
 * Quantities of a bundle by material.
 *
 * @param {object} input
 * @param {object[]} [input.materials] - materials/library.json's `materials`
 * @param {object[]} [input.elements], [input.slabs], [input.arrays], [input.objects] - entity JSON
 * @param {object[]|Map<string,object>} [input.profiles], [input.paths], [input.symbols] - by id
 * @param {object[]} [input.junctions] - junction entities: corners and trim planes
 * @param {object[]} [input.openings] - opening entities, cut from their host elements (a wall opening) or slabs (a slab
 *   opening, #258)
 * @param {object[]} [input.details] - detail entities, for a corner whose layer ends come from its detail; the profiles
 *   their members use are looked up in `profiles`
 * @param {object[]} [input.spaces] - space entities (#302), for the room schedule; their boundaries are derived from
 *   the walls in `elements` on the storeys of `model` (and its storey `groups`)
 * @param {object} [input.model] - model.json, for the storeys of the spaces
 * @param {object[]} [input.groups] - storey group files the hierarchy does not describe
 * @param {Array<{id:string, reason:string}>} [input.skipped] - entities already left out (eg files not found)
 * @returns {{ rows: Array<{ materialId: string, name: string, volumeM3: number, areaM2: number|null, massKg: number|null,
 *   carbonKg: number|null, biogenicKg: number|null, wholeUnits: number|null, cutUnits: number|null,
 *   notByUnitM3: number|null }>, totals: { volumeM3: number, massKg: number, carbonKg: number,
 *   biogenicKg: number }, missing: { density: string[], carbon: string[], library: string[] },
 *   skipped: Array<{ id: string, reason: string }>, notes: string[], overlaps: Array<{ from: string, by: string,
 *   kind: 'crossing'|'csg'|'slab', volumeM3: number, junctionId?: string }>, rooms: ReturnType<typeof roomSchedule>,
 *   parts: Array<{ entityId: string, table: 'elements'|'slabs'|'arrays'|'objects', layer: number|null,
 *   layerIndex: number|null, joint: boolean, materialId: string, volumeM3: number, areaM2: number|null,
 *   wholeUnits: number|null, cutUnits: number|null }>,
 *   slabAreas: Record<string, { netAreaM2: number }> }} parts: layer is the layer's number, layerIndex its place in the
 *   profile's assembly (or in the symbol's parts), both null for a plain slab; joint marks the mortar of a coursed layer.
 *   wholeUnits and cutUnits: the units of coursed wall layers (#367) and the region pieces of slab profiles (#392), null
 *   where nothing is counted by unit; a row sums its parts that have them.
 *   notByUnitM3 (rows only, #392): the volume of the row's material in its parts with no count; null when the row has
 *   no count at all.
 *   slabAreas: each slab's plan area less its openings, clipped to its outline.
 */
export function computeQuantities({ materials = [], elements = [], profiles = [], paths = [], slabs = [], arrays = [], objects = [], symbols = [], junctions = [], openings = [], details = [], spaces = [], model = null, groups = [], skipped: given = [] } = {}) {
  const acc = new Map();        // materialId -> { volumeM3, areaM2, wholeUnits, cutUnits }
  const skipped = [...given];
  const notes = [];
  const partsBy = new Map();    // the same, by entity, layer and material
  const slabAreas = {};
  const tallyInto = (map, key, blank, volume, area, units) => {
    const a = map.get(key) ?? { ...blank, volumeM3: 0, areaM2: null, wholeUnits: null, cutUnits: null };
    a.volumeM3 += volume;
    if (area !== null) a.areaM2 = (a.areaM2 ?? 0) + area;
    if (units) {
      a.wholeUnits = (a.wholeUnits ?? 0) + units.whole;
      a.cutUnits = (a.cutUnits ?? 0) + units.cut;
    }
    map.set(key, a);
  };
  /** Count a volume of a material; `source` ({ entityId, table, layer, layerIndex, joint }) says what it is part of. */
  const add = (source, materialId, volume, area = null, units = null) => {
    const id = materialId ?? 'mat-unset';
    const { entityId, table, layer = null, layerIndex = null, joint = false } = source;
    tallyInto(acc, id, {}, volume, area, units);
    tallyInto(partsBy, JSON.stringify([table, entityId, layerIndex, joint, id]), { entityId, table, layer, layerIndex, joint, materialId: id }, volume, area, units);
  };
  const skip = (id, reason) => skipped.push({ id: id ?? '(no id)', reason });
  const pathPoints = (pathId) => {
    const p = lookup(paths, pathId);
    if (!p) return null;
    return parsePath(p);
  };

  // walls: swept as the 3D view sweeps them, joined at their junctions, then trimmed and cut by the openings
  const items = [];
  for (const element of elements ?? []) {
    const id = element?.id;
    try {
      const parsed = pathPoints(element.path_id);
      if (!parsed) { skip(id, `path ${element.path_id} not found`); continue; }
      const profile = lookup(profiles, element.profile_id);
      if (!profile) { skip(id, `profile ${element.profile_id} not found`); continue; }
      if (parsed.points.length < 2) { skip(id, 'path has fewer than two points'); continue; }
      const options = sweepOptionsFromElement(element);
      const L = computePathLength(offsetPolyline(parsed.points, options.startOffset, options.endOffset));
      if (!(L > EPS)) { skip(id, 'path has no length'); continue; }
      items.push({ id, element, points: parsed.points, shapes: buildProfileShape(profile), options, profile });
    } catch (err) {
      skip(id, err.message);
    }
  }

  const trims = new Map();       // element id -> trim planes, each with the end it trims
  for (const j of junctions ?? []) {
    if (!Array.isArray(j?.trim_planes)) continue;
    for (const elementId of new Set(j.trim_planes.map((tp) => tp?.element_id))) {
      try {
        const planes = oebfTrimPlanesToPlanes(j.trim_planes, elementId);
        trims.set(elementId, [...(trims.get(elementId) ?? []), ...planes]);
      } catch (err) {
        notes.push(`${j.id}: trim planes not read (${err.message}); its overlap is not deducted`);
      }
    }
  }

  const boxes = new Map();       // host element id -> the boxes its openings cut
  const slabHoles = new Map();   // host slab id -> its openings' plan outlines, each with its triangles' prism planes (#258)
  const slabIds = new Set((slabs ?? []).map((sl) => sl?.id));
  for (const opening of openings ?? []) {
    const id = opening?.id;
    try {
      if (isSlabOpening(opening)) {
        if (!slabIds.has(opening.host_element_id)) { skip(id, `host ${opening.host_element_id} is not a slab that is counted, so the opening is not deducted`); continue; }
        const pathData = lookup(paths, opening.boundary_path_id);
        if (!pathData) { skip(id, `boundary path ${opening.boundary_path_id} not found, so the opening is not deducted`); continue; }
        const poly = slabOpeningPolygon(pathData);
        if (poly.length < 3 || !(polygonArea(poly) > EPS)) { skip(id, 'boundary path encloses no area, so the opening is not deducted'); continue; }
        const prisms = polygonTriangles(poly).map((t) => prismPlanes(t.map((k) => poly[k])));
        const hole = { id, poly, prisms, plan: boundsOf(poly.map((p) => [p.x, p.y, 0])) };
        slabHoles.set(opening.host_element_id, [...(slabHoles.get(opening.host_element_id) ?? []), hole]);
        continue;
      }
      if (!items.some((i) => i.id === opening.host_element_id)) { skip(id, `host ${opening.host_element_id} is not a wall that is counted, so the opening is not deducted`); continue; }
      const pathData = lookup(paths, opening.path_id);
      if (!pathData) { skip(id, `path ${opening.path_id} not found, so the opening is not deducted`); continue; }
      if (!(isNum(opening.width_m) && opening.width_m > 0 && isNum(opening.height_m) && opening.height_m > 0 && isNum(opening.path_position))) { skip(id, 'no width, height or position, so the opening is not deducted'); continue; }
      const box = openingBoxPlanes(opening, pathData);
      if (!box) { skip(id, 'starts past the end of its path, so it cuts nothing'); continue; }
      boxes.set(opening.host_element_id, [...(boxes.get(opening.host_element_id) ?? []), box]);
    } catch (err) {
      skip(id, err.message);
    }
  }

  let bonds = new Map();
  try {
    bonds = junctionBonds(items, junctions ?? [], { details: details ?? [], profiles: lookupMap(profiles) });
  } catch (err) {
    notes.push(`junctions not read for the corners (${err.message}); layers meet as if unjoined`);
  }

  // each wall swept once: its layers, the joint cells of a coursed layer with a joint material, its plan pieces
  const swept = [];
  for (const item of items) {
    const { id, shapes } = item;
    try {
      // the joint mesh the 3D view draws (sweep.js jointShape) is not wanted: the joints are counted from the cells
      const options = { ...item.options, bonds: bonds.get(id), joints: false };
      const meshes = sweepProfile(item.points, shapes, { ...options, units: true });
      // a coursed layer with a joint material: the units swept again as cells a whole pitch each way, joints included
      const jointed = shapes.some((s) => s.repeat && s.jointMaterialId);
      const cells = jointed ? sweepProfile(item.points, shapes.map((s) => (s.repeat && s.jointMaterialId ? jointCells(s) : s)), options) : null;
      const bounds = meshBounds([...meshes, ...(cells ?? [])]);
      const pieces = wallPieces(offsetPolyline(item.points, item.options.startOffset, item.options.endOffset), shapes, meshes);
      swept.push({ ...item, meshes, cells, bounds, pieces });
    } catch (err) {
      skip(id, err.message);
    }
  }
  // the trim planes a layer is measured inside: the end a layer was bonded or cut at is left untrimmed there, as
  // junction-renderer.js leaves it
  const trimsFor = (id, mesh) => {
    const done = [...(mesh.bondedEnds ?? []), ...(mesh.cutEnds ?? [])];
    return (trims.get(id) ?? []).filter((p) => !done.includes(p.atEnd));
  };

  // walls that overlap: a CSG junction's subordinate walls give way to its priority walls; walls that cross or meet
  // without a junction, the one that ends in the other gives way (at a cross, the later one in model.json)
  const cutters = new Map();     // wall id -> [{ by, kind, boxes }]
  const shared = new Map();      // 'a|b' -> the junctions that name both walls
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (const j of junctions ?? []) {
    const ids = Array.isArray(j?.elements) ? [...new Set(j.elements)] : [];
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      const k = pairKey(ids[a], ids[b]);
      shared.set(k, [...(shared.get(k) ?? []), j]);
    }
  }
  const giveWay = (wall, other, kind, junctionId) => {
    if (!other.pieces.length) return;
    if ((other.options.sweepMode ?? 'perpendicular') !== 'perpendicular') {
      notes.push(`${wall.id}: cut by ${other.id} as if ${other.id} were swept perpendicular (it is ${other.options.sweepMode})`);
    }
    cutters.set(wall.id, [...(cutters.get(wall.id) ?? []), { by: other.id, kind, junctionId, boxes: other.pieces }]);
  };
  for (let a = 0; a < swept.length; a++) {
    for (let b = a + 1; b < swept.length; b++) {
      const A = swept[a], B = swept[b];
      if (!boundsOverlap(A.bounds, B.bounds)) continue;
      const js = shared.get(pairKey(A.id, B.id));
      if (js) {
        for (const j of js.filter((x) => x?.trim_method === 'csg')) {
          const priority = new Set(Array.isArray(j.priority) ? j.priority : []);
          if (priority.has(B.id) && !priority.has(A.id)) giveWay(A, B, 'csg', j.id);
          else if (priority.has(A.id) && !priority.has(B.id)) giveWay(B, A, 'csg', j.id);
        }
        continue;   // a corner or a trim-plane junction is measured by its bonds and planes
      }
      const aEnds = endsInside(A, B), bEnds = endsInside(B, A);
      if (aEnds && !bEnds) giveWay(A, B, 'crossing');
      else giveWay(B, A, 'crossing');
    }
  }

  const overlaps = [];           // what was taken out where two solids overlap
  const taken = new Map();       // 'wall|by|kind' -> m3
  for (const item of swept) {
    const { id, shapes, meshes, cells } = item;
    try {
      const own = boxes.get(id) ?? [];
      const cuts = cutters.get(id) ?? [];
      const layerIndices = shapeLayerIndices(item.profile);
      const perpendicular = (item.options.sweepMode ?? 'perpendicular') === 'perpendicular';
      // what is left of a solid inside its trim planes, less the openings' boxes and the walls it gives way to
      const measure = (mesh, planes, holes, givesTo, tally) => {
        let volume = meshVolume(mesh, planes);
        for (const box of holes) volume -= openingVolume(mesh, planes, box);
        for (const cut of givesTo) {
          let v = 0;
          for (const box of cut.boxes) v += openingVolume(mesh, planes, box);
          v = Math.min(v, Math.max(0, volume));
          volume -= v;
          if (tally) {
            const k = `${id}|${cut.by}|${cut.kind}|${cut.junctionId ?? ''}`;
            taken.set(k, (taken.get(k) ?? 0) + v);
          }
        }
        return Math.max(0, volume);
      };
      // the units of a coursed layer (#367): each as laid, unless something that cuts the layer reaches it
      const countUnits = (mesh, planes) => {
        const n = { whole: 0, cut: 0 };
        for (const piece of mesh.units) {
          let cut = piece.cut;
          if (planes.length || own.length || cuts.length) {
            const unit = unitMesh(mesh, piece);
            const near = planes.filter((p) => planeReaches(p, unit));
            const holes = own.filter((box) => boxReaches(box, unit));
            const givesTo = cuts.map((c) => ({ ...c, boxes: c.boxes.filter((box) => boxReaches(box, unit)) })).filter((c) => c.boxes.length);
            if (near.length || holes.length || givesTo.length) {
              const full = meshVolume(unit.mesh);
              const left = measure(unit.mesh, near, holes, givesTo, false);
              if (left <= UNIT_TOL * full) continue;
              if (full - left > UNIT_TOL * full) cut = true;
            }
          }
          n[cut ? 'cut' : 'whole'] += 1;
        }
        return n;
      };
      meshes.forEach((mesh, i) => {
        const shape = shapes[i];
        const planes = trimsFor(id, mesh);
        const volume = measure(mesh, planes, own, cuts, true);
        const source = { entityId: id, table: 'elements', layer: shape.layer, layerIndex: layerIndices[i] };
        add(source, shape.materialId, volume, shape.width > 0 ? volume / shape.width : null, mesh.units ? countUnits(mesh, planes) : null);
        if (!shape.repeat) return;
        if (shape.repeat.alongRun && !mesh.units && perpendicular) notes.push(`${id}: layer ${shape.layer} is drawn whole (a vertical path, or too many units), so its units are not counted`);
        if (cells && shape.jointMaterialId) add({ ...source, joint: true }, shape.jointMaterialId, Math.max(0, measure(cells[i], trimsFor(id, cells[i]), own, cuts, false) - volume));
        else if (shape.repeat.alongRun || shape.repeat.up) notes.push(`${item.profile.id ?? item.element.profile_id} layer ${shape.layer}: the joints between the units are not counted (no joint_material_id)`);
      });
      if (!perpendicular && shapes.some((s) => s.repeat)) {
        notes.push(`${id}: a ${item.options.sweepMode} sweep draws its coursed layers whole, so they are counted whole, with no units`);
      }
    } catch (err) {
      skip(id, err.message);
    }
  }
  for (const [k, v] of taken) {
    if (!(v > OVERLAP_EPS)) continue;
    const [from, by, kind, junctionId] = k.split('|');
    overlaps.push({ from, by, kind, volumeM3: v, ...(junctionId ? { junctionId } : {}) });
  }

  /**
   * The volume of the walls' layers (joints included) inside a convex prism, by wall: as counted, so less the part of
   * the prism that the wall's openings and the walls it gives way to take out of it. With `face` ({ at, grad }, #338)
   * the prism's z0 and z1 are measured from that roof face's plane.
   */
  const wallVolumeIn = (box, bounds, face = null) => {
    const by = new Map();
    for (const item of swept) {
      if (!boundsOverlap(item.bounds, bounds)) continue;
      const holes = [...(boxes.get(item.id) ?? []), ...(cutters.get(item.id) ?? []).flatMap((c) => c.boxes)];
      item.meshes.forEach((mesh, i) => {
        let solid = item.cells && item.shapes[i].jointMaterialId ? item.cells[i] : mesh;
        let planes = trimsFor(item.id, mesh);
        if (face) {
          solid = levelMesh(solid, face.at);
          planes = planes.map((p) => levelPlane(p, face));
        }
        let v = openingVolume(solid, planes, box);
        if (!(v > 0)) return;
        for (const h of holes) {
          if (face) {   // the hole's bottom and top are tilted against the face
            const levels = [{ normal: [0, 0, 1], origin: [0, 0, h.z0] }, { normal: [0, 0, -1], origin: [0, 0, h.z1] }];
            v -= openingVolume(solid, [...planes, ...h.planes, ...levels.map((p) => levelPlane(p, face))], box);
            continue;
          }
          const z0 = Math.max(box.z0, h.z0), z1 = Math.min(box.z1, h.z1);
          if (z1 > z0) v -= openingVolume(solid, [...planes, ...h.planes], { planes: box.planes, z0, z1 });
        }
        if (v > 0) by.set(item.id, (by.get(item.id) ?? 0) + v);
      });
    }
    return by;
  };

  for (const slab of slabs ?? []) {
    const id = slab?.id;
    try {
      const parsed = pathPoints(slab.boundary_path_id);
      if (!parsed) { skip(id, `boundary path ${slab.boundary_path_id} not found`); continue; }
      const pts = parsed.points.slice();
      if (pts.length > 1) {
        const a = pts[0], b = pts[pts.length - 1];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) pts.pop();
      }
      if (pts.length < 3) { skip(id, 'boundary has fewer than three points'); continue; }
      if (!(isNum(slab.thickness_m) && slab.thickness_m > 0)) { skip(id, 'no thickness_m'); continue; }
      const area = polygonArea(pts);
      if (!(area > EPS)) { skip(id, 'boundary encloses no area'); continue; }
      // the walls that pass through the slab keep their layers; the slab gives way, layer by layer through its depth
      let tris = polygonTriangles(pts).map((t) => ({ planes: prismPlanes(t.map((k) => pts[k])), face: null }));
      let rise = 0;
      if (hasEdgeSlopes(slab)) {
        const roof = roofFaces(slab, lookup(paths, slab.boundary_path_id));
        if (roof.error) notes.push(`${id}: edge slopes give no roof (${roof.error}); counted as a flat slab`);
        else {
          rise = roof.rise;
          tris = roof.faces.flatMap(({ poly }) => {
            const grad = faceGradient(poly), o = poly[0];
            const face = { grad, at: (x, y) => o.rise + grad.x * (x - o.x) + grad.y * (y - o.y) };
            return polygonTriangles(poly).map((t) => ({ planes: prismPlanes(t.map((k) => poly[k])), face }));
          });
        }
      }
      const plan = boundsOf(pts.map((p) => [p.x, p.y, 0]));
      // the slab's openings (#258): the plan area each takes out of the outline, and their triangles' prisms
      const holes = slabHoles.get(id) ?? [];
      const holeArea = Math.min(area, holes.reduce((sum, h) => sum + overlapArea(pts, h.poly), 0));
      const solidArea = area - holeArea;
      slabAreas[id] = { netAreaM2: solidArea };
      const holePrisms = holes.flatMap((h) => h.prisms);
      const takeOut = (source, materialId, z0, z1, upTo) => {
        if (!(z1 - z0 > EPS)) return;
        const by = new Map();
        const tally = (box, bounds, sign, face) => {
          for (const [wallId, v] of wallVolumeIn(box, bounds, face)) by.set(wallId, (by.get(wallId) ?? 0) + sign * v);
        };
        for (const { planes, face } of tris) {
          const bounds = { min: [plan.min[0], plan.min[1], z0], max: [plan.max[0], plan.max[1], z1 + rise] };
          tally({ planes, z0, z1 }, bounds, 1, face);
          // where an opening has taken the slab out, the wall has no slab to displace
          for (const hp of holePrisms) tally({ planes: [...planes, ...hp], z0, z1 }, bounds, -1, face);
        }
        let left = upTo;
        for (const [wallId, v] of by) {
          const t = Math.min(v, left);
          if (!(t > OVERLAP_EPS)) continue;
          left -= t;
          add(source, materialId, -t);
          overlaps.push({ from: id, by: wallId, kind: 'slab', volumeM3: t });
        }
        return upTo - left;
      };
      const slabProfile = slab.profile_id ? lookup(profiles, slab.profile_id) : null;
      if (slab.profile_id && !usesStackedProfile(slab, slabProfile)) notes.push(`${id}: profile ${slab.profile_id} is missing or not aligned to a face; counted as a plain slab`);
      if (usesStackedProfile(slab, slabProfile)) {
        // laid up from the profile: each band over the whole outline, each region piece as section area times length
        const layers = stackedSlabLayers(slab, slabProfile);
        const sourceOf = (i) => ({ entityId: id, table: 'slabs', layer: slabProfile.assembly[i].layer ?? i + 1, layerIndex: i });
        let passed = 0;
        for (const b of layers.bands) {
          add(sourceOf(b.layer), b.materialId ?? slab.material_id, solidArea * (b.d1 - b.d0), solidArea);
          const za = depthToZ(layers, b.d0), zb = depthToZ(layers, b.d1);
          passed += takeOut(sourceOf(b.layer), b.materialId ?? slab.material_id, Math.min(za, zb), Math.max(za, zb), solidArea * (b.d1 - b.d0)) ?? 0;
        }
        const { pieces, warnings } = slabRegionPieces(slab, pts, slabProfile);
        if (passed > 0 && pieces.length) notes.push(`${id}: walls pass through it; its bands give way to them, its region pieces (eg joists) are counted whole`);
        for (const w of warnings) notes.push(w);
        for (const piece of pieces) {
          const len = Math.hypot(piece.end.x - piece.start.x, piece.end.y - piece.start.y);
          const whole = polygonArea(piece.section) * len;
          const inHoles = regionPieceInHoles(piece, holes);
          // each piece is one unit (#392), however many parts an opening leaves it in
          const n = { whole: 0, cut: 0 };
          if (whole - inHoles > UNIT_TOL * whole) n[inHoles > UNIT_TOL * whole ? 'cut' : 'whole'] = 1;
          add(sourceOf(piece.layer), piece.materialId ?? slab.material_id, Math.max(0, whole - inHoles), null, n);
        }
        continue;
      }
      const source = { entityId: id, table: 'slabs' };
      add(source, slab.material_id, solidArea * slab.thickness_m, solidArea);
      const top = isNum(slab.elevation_m) ? slab.elevation_m : 0;
      takeOut(source, slab.material_id, top - slab.thickness_m, top, solidArea * slab.thickness_m);
    } catch (err) {
      skip(id, err.message);
    }
  }

  const addParts = (id, table, symbol, overrides, count) => {
    for (const [i, part] of symbolParts(symbol, overrides ?? {}).entries()) {
      const v = partVolume(part);
      const name = part.name ? `part "${part.name}"` : 'a part';
      if (v === null) { skip(id, `${name} is a ${part.shape}, which is not counted`); continue; }
      if (!part.material_id) { skip(id, `${name} has no material`); continue; }
      add({ entityId: id, table, layer: i + 1, layerIndex: i }, part.material_id, v * count);
    }
  };

  for (const arrayDef of arrays ?? []) {
    const id = arrayDef?.id;
    try {
      const symbol = lookup(symbols, arrayDef.source_id);
      if (!symbol) { skip(id, `source ${arrayDef.source_id} is not a symbol in the bundle`); continue; }
      const parsed = pathPoints(arrayDef.path_id);
      if (!parsed) { skip(id, `path ${arrayDef.path_id} not found`); continue; }
      const length = parsed.points.length ? computePathLength(parsed.points) : 0;
      const count = computeInstanceCount(arrayDef, length);
      if (!(count > 0)) continue;
      addParts(id, 'arrays', symbol, {}, count);
    } catch (err) {
      skip(id, err.message);
    }
  }

  for (const object of objects ?? []) {
    const id = object?.id;
    try {
      const symbol = lookup(symbols, object.symbol_id);
      if (!symbol) { skip(id, `symbol ${object.symbol_id} not found`); continue; }
      const n = (v) => (Number.isInteger(v) && v > 0 ? v : 1);
      addParts(id, 'objects', symbol, object.parameter_overrides, n(object.array?.count_along) * n(object.array?.count_up));
    } catch (err) {
      skip(id, err.message);
    }
  }

  // by material, the volume in parts with no count (#392)
  const uncounted = new Map();
  for (const p of partsBy.values()) if (p.wholeUnits === null) uncounted.set(p.materialId, (uncounted.get(p.materialId) ?? 0) + p.volumeM3);

  const rows = [];
  const missing = { density: [], carbon: [], library: [] };
  const totals = { volumeM3: 0, massKg: 0, carbonKg: 0, biogenicKg: 0 };
  for (const [materialId, { volumeM3, areaM2, wholeUnits, cutUnits }] of acc) {
    const material = lookup(materials, materialId);
    if (!material) missing.library.push(materialId);
    const f = materialFactors(material);
    const times = (factor) => (factor === null ? null : factor * volumeM3);
    const row = {
      materialId,
      name: material?.name ?? materialId,
      volumeM3,
      areaM2,
      massKg: times(f.densityKgM3),
      carbonKg: times(f.carbonKgM3),
      biogenicKg: times(f.biogenicKgM3),
      wholeUnits,
      cutUnits,
      notByUnitM3: wholeUnits === null ? null : (uncounted.get(materialId) >= 1e-9 ? uncounted.get(materialId) : 0),
    };
    if (row.massKg === null) missing.density.push(materialId);
    if (row.carbonKg === null) missing.carbon.push(materialId);
    totals.volumeM3 += volumeM3;
    totals.massKg += row.massKg ?? 0;
    totals.carbonKg += row.carbonKg ?? 0;
    totals.biogenicKg += row.biogenicKg ?? 0;
    rows.push(row);
  }
  rows.sort((a, b) => (b.carbonKg ?? -Infinity) - (a.carbonKg ?? -Infinity) || b.volumeM3 - a.volumeM3);
  const rooms = roomSchedule(spaces?.length ? deriveSpaces({ model: model ?? {}, spaces, elements, paths, profiles, groups }) : []);
  return { rows, totals, missing, skipped, notes: [...new Set(notes)], overlaps, rooms, parts: [...partsBy.values()], slabAreas };
}

/** What the room schedule shows for a space whose boundary could not be derived. */
export const ROOM_STATUS_TEXT = SPACE_STATUS_TEXT;

/**
 * The room schedule (#302): one row per space, in storey order (lowest first) then by number and name, and the total
 * net area of the spaces that are enclosed.
 *
 * @param {Array<object>} derived - deriveSpaces() (spaces/bundleSpaces.js)
 * @returns {{ rows: Array<{ id: string, name: string, number: string|null, storey: string, storeyId: string,
 *   status: string, netAreaM2: number|null, grossAreaM2: number|null, perimeterM: number|null }>,
 *   totalNetAreaM2: number }}
 */
export function roomSchedule(derived = []) {
  const rows = derived.map((d, i) => ({
    id: d.space?.id,
    name: d.space?.name ?? d.space?.id,
    number: d.space?.properties?.number !== undefined && d.space.properties.number !== null ? String(d.space.properties.number) : null,
    storey: d.storey_name ?? d.storey_id ?? '',
    storeyId: d.storey_id,
    status: d.status,
    netAreaM2: d.net_area_m2,
    grossAreaM2: d.gross_area_m2,
    perimeterM: d.net_perimeter_m,
    _order: [d.elevation_m ?? Infinity, i],
  }));
  rows.sort((a, b) => a._order[0] - b._order[0]
    || String(a.number ?? '').localeCompare(String(b.number ?? ''), 'en-GB', { numeric: true })
    || String(a.name).localeCompare(String(b.name), 'en-GB')
    || a._order[1] - b._order[1]);
  for (const r of rows) delete r._order;
  const totalNetAreaM2 = rows.reduce((s, r) => s + (r.status === 'ok' && isNum(r.netAreaM2) ? r.netAreaM2 : 0), 0);
  return { rows, totalNetAreaM2 };
}

/**
 * Read what computeQuantities needs through a storage adapter (or the editor's bundle store, so unsaved edits count):
 * model.json's elements, slabs, arrays, objects, junctions, openings and details, the paths, profiles and symbols they
 * name, and the material
 * library. A file that is not there is left out (the entity is listed as skipped); a file that cannot be read is too.
 * @param {{ readJson: (path: string) => Promise<object> }} adapter
 */
export async function readQuantityInputs(adapter) {
  const skipped = [];
  const read = async (path, id) => {
    try {
      const data = await readJsonOr(adapter, path, null);
      if (data === null && id) skipped.push({ id, reason: `${path} not found` });
      return data;
    } catch (err) {
      if (id) skipped.push({ id, reason: `${path} could not be read: ${err.message}` });
      return null;
    }
  };
  const model = (await read('model.json')) ?? {};
  const library = (await read('materials/library.json')) ?? {};
  const list = async (key, dir) => {
    const out = [];
    for (const id of Array.isArray(model[key]) ? model[key] : []) {
      if (typeof id !== 'string') continue;
      const data = await read(`${dir}/${id}.json`, id);
      if (data) out.push({ ...data, id: data.id ?? id });
    }
    return out;
  };
  const elements = await list('elements', 'elements');
  const slabs = await list('slabs', 'slabs');
  const arrays = await list('arrays', 'arrays');
  const objects = await list('objects', 'objects');
  const junctions = await list('junctions', 'junctions');
  const openings = await list('openings', 'openings');
  const details = (await Promise.all((Array.isArray(model.details) ? model.details : []).filter((id) => typeof id === 'string')
    .map(async (id) => { const d = await read(`details/${id}.json`); return d ? { ...d, id: d.id ?? id } : null; }))).filter(Boolean);

  const byId = async (ids, dir) => {
    const map = new Map();
    for (const id of new Set(ids.filter((x) => typeof x === 'string'))) {
      const data = await read(`${dir}/${id}.json`);
      if (data) map.set(id, data);
    }
    return map;
  };
  const paths = await byId([...elements.map((e) => e.path_id), ...slabs.map((s) => s.boundary_path_id), ...arrays.map((a) => a.path_id), ...openings.map((o) => (isSlabOpening(o) ? o.boundary_path_id : o.path_id))], 'paths');
  const memberProfiles = details.flatMap((d) => (Array.isArray(d.members) ? d.members : []).map((m) => m?.profile_id));
  const profiles = await byId([...elements.map((e) => e.profile_id), ...slabs.map((sl) => sl.profile_id), ...memberProfiles], 'profiles');
  const symbols = await byId([...arrays.map((a) => a.source_id), ...objects.map((o) => o.symbol_id)], 'symbols');
  // spaces (#302) for the room schedule, and the storey groups their storeys may be
  const spaces = await list('spaces', 'spaces');
  const groups = [];
  if (spaces.length) {
    for (const p of storeyGroupPaths(model)) {
      const g = await read(p);
      if (g) groups.push(g);
    }
  }
  return { materials: library.materials ?? [], elements, slabs, arrays, objects, junctions, openings, details, paths, profiles, symbols, spaces, model, groups, skipped };
}
