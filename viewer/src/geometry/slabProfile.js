/**
 * slabProfile.js — a Slab laid up from a slab profile aligned to a face (#195, #221). Pure: no Three.js.
 *
 * A Slab may name a `profile_id`: a slab profile with `alignment` `top-face` or `bottom-face` (isStackedSlab). Its
 * layers are then laid across the whole slab outline:
 *
 *   depth   Profile y runs from the origin face into the slab. On a top-face profile the origin face is the slab's top
 *           (elevation_m) and y runs down; on a bottom-face profile it is the slab's bottom (elevation_m - thickness_m)
 *           and y runs up. Band layers stack from that face by their thickness.
 *   x       Profile x runs along the slab's `profile_x_axis` (a plan direction; world +x when absent). x = 0 is the
 *           edge of the outline furthest back along that axis (the least projection of any outline vertex), so x is
 *           measured from the left edge of the plan as it is in the profile editor.
 *   width   The profile's `width` is one typical strip of the slab. The strip repeats across the plan at that pitch,
 *           starting at x = 0, so a joist region drawn at x 0.2-0.245 in a 0.6 m wide profile is a joist at
 *           0.6 m centres across the slab.
 *   span    Each region is extruded along the span direction (the x axis turned 90 degrees anticlockwise) across the
 *           outline: where the line through the middle of the region's x range crosses the outline, the region runs
 *           between the crossings, cut square. A strip whose middle line misses the outline gives nothing.
 *
 * A region's repeat fields (repeat_x_m and so on) are not applied on a slab: each region is one continuous piece per
 * strip. Bands fill the whole outline; regions are laid in addition to the bands, as on a wall profile.
 *
 * On a slab with edge slopes (#338) each band slopes with the roof, its depth measured vertically; regions cannot be
 * laid on a slope and are left out with a warning.
 */

import { isStackedSlab } from '../detail-editor/memberShapes.js';
import { buildSlabMeshData } from '../loader/loadSlab.js';
import { hasEdgeSlopes } from './roofSlopes.js';
import { sweepProfile } from './sweep.js';

/** No more than this many region pieces are laid on one slab; the rest are left out with a warning. */
export const MAX_SLAB_REGION_PIECES = 4000;

const EPS = 1e-9;

/** The slab's polygon in plan (unique vertices, as loadSlab reads it). */
export function slabPolygon(pathData) {
  const pts = [];
  for (const seg of pathData?.segments ?? []) {
    if (seg.type !== 'line') continue;
    pts.push({ x: seg.start.x, y: seg.start.y });
  }
  return pts;
}

/** The unit plan direction of profile x on this slab: `profile_x_axis`, else world +x. */
export function slabProfileAxis(slab) {
  const a = slab?.profile_x_axis;
  const len = a ? Math.hypot(a.x ?? 0, a.y ?? 0) : 0;
  return len > EPS ? { x: a.x / len, y: a.y / len } : { x: 1, y: 0 };
}

/**
 * The profile's layers by depth from the origin face.
 * @returns {{ down: number, originZ: number, bands: Array<{ layer, materialId, function, d0, d1 }>,
 *   regions: Array<{ layer, materialId, function, vertices }>, total: number }}
 *   down: -1 on a top-face profile (depth runs down), +1 on a bottom-face one; originZ: the origin face's z.
 *   layer is the layer's index in the profile's assembly.
 */
export function stackedSlabLayers(slab, profile) {
  const top = slab.elevation_m ?? 0;
  const down = profile.alignment === 'top-face' ? -1 : 1;
  const originZ = down < 0 ? top : top - slab.thickness_m;
  const bands = [];
  const regions = [];
  let cursor = 0;
  profile.assembly.forEach((layer, i) => {
    if (layer.type === 'region') {
      if (Array.isArray(layer.vertices) && layer.vertices.length >= 3) {
        regions.push({ layer: i, materialId: layer.material_id, function: layer.function, vertices: layer.vertices.map((v) => ({ x: v.x, y: v.y })) });
      }
      return;
    }
    const t = layer.thickness ?? 0;
    if (!(t > 0)) return;
    bands.push({ layer: i, materialId: layer.material_id, function: layer.function, d0: cursor, d1: cursor + t });
    cursor += t;
  });
  return { down, originZ, bands, regions, total: cursor };
}

/** The z of a depth into the slab from its origin face. */
export const depthToZ = (layers, d) => layers.originZ + layers.down * d;

/**
 * The parameter intervals [s0, s1] where the line P(s) = point + s * dir lies inside the polygon (even-odd rule).
 * @returns {Array<[number, number]>}
 */
export function lineIntervals(polygon, point, dir) {
  // signed distance of each vertex from the line, along the line's normal
  const nx = -dir.y, ny = dir.x;
  const hits = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const da = (a.x - point.x) * nx + (a.y - point.y) * ny;
    const db = (b.x - point.x) * nx + (b.y - point.y) * ny;
    // half-open: a vertex on the line counts for one of its two edges only
    if ((da > 0) === (db > 0)) continue;
    const t = da / (da - db);
    const px = a.x + t * (b.x - a.x), py = a.y + t * (b.y - a.y);
    hits.push((px - point.x) * dir.x + (py - point.y) * dir.y);
  }
  hits.sort((p, q) => p - q);
  const out = [];
  for (let k = 0; k + 1 < hits.length; k += 2) if (hits[k + 1] - hits[k] > 1e-6) out.push([hits[k], hits[k + 1]]);
  return out;
}

/**
 * Where each region of a stacked slab profile is laid on the slab (see the file header).
 *
 * @param {object} slab     - Slab entity (elevation_m, thickness_m, profile_x_axis)
 * @param {Array<{x,y}>} polygon - the slab outline in plan
 * @param {object} profile  - the stacked slab profile
 * @returns {{ axis: {x,y}, span: {x,y}, xMin: number, pieces: Array<{ layer, materialId, function, strip: number,
 *   start: {x,y,z}, end: {x,y,z}, section: Array<{x,y}> }>, warnings: string[] }}
 *   Each piece is the region's section swept straight from `start` to `end` (plan points on the region's strip edge,
 *   at the origin face's z). section x is profile x (along `axis` from `start`), section y the height above the origin
 *   face (down * depth), so the solid is { start + s*span + x*axis + y*up }.
 */
export function slabRegionPieces(slab, polygon, profile) {
  const layers = stackedSlabLayers(slab, profile);
  const axis = slabProfileAxis(slab);
  const span = { x: -axis.y, y: axis.x };
  const warnings = [];
  const pieces = [];
  if (!layers.regions.length || polygon.length < 3) return { axis, span, xMin: 0, pieces, warnings };
  if (hasEdgeSlopes(slab)) {
    warnings.push(`Slab "${slab.id}": the region layers of profile "${profile.id}" cannot be laid on a slab with edge slopes; they are left out`);
    return { axis, span, xMin: 0, pieces, warnings };
  }
  const proj = polygon.map((p) => p.x * axis.x + p.y * axis.y);
  const xMin = Math.min(...proj), xMax = Math.max(...proj);
  const width = profile.width > 0 ? profile.width : 1;
  let truncated = false;
  for (const r of layers.regions) {
    const xs = r.vertices.map((v) => v.x);
    const rx0 = Math.min(...xs), rx1 = Math.max(...xs);
    const mid = (rx0 + rx1) / 2;
    const section = r.vertices.map((v) => ({ x: v.x, y: layers.down * v.y }));
    for (let k = 0; xMin + k * width + rx0 < xMax - EPS; k++) {
      if (k > 0 && !(profile.width > 0)) break;
      const stripX = xMin + k * width;
      const along = stripX + mid;
      // a point on the region's middle line, then the outline's crossings along the span
      const pt = { x: along * axis.x, y: along * axis.y };
      for (const [s0, s1] of lineIntervals(polygon, pt, span)) {
        if (pieces.length >= MAX_SLAB_REGION_PIECES) { truncated = true; break; }
        const base = (s) => ({ x: stripX * axis.x + s * span.x, y: stripX * axis.y + s * span.y, z: layers.originZ });
        pieces.push({ layer: r.layer, materialId: r.materialId, function: r.function, strip: k, start: base(s0), end: base(s1), section });
      }
      if (truncated) break;
    }
    if (truncated) break;
  }
  if (truncated) warnings.push(`Slab "${slab.id}": more than ${MAX_SLAB_REGION_PIECES} region pieces; the rest are left out`);
  return { axis, span, xMin, pieces, warnings };
}

/** Whether a slab is laid up from its profile: it names one, and the profile is a slab profile aligned to a face. */
export function usesStackedProfile(slab, profile) {
  return !!slab?.profile_id && isStackedSlab(profile);
}

/**
 * The 3D mesh data of a slab laid up from a stacked slab profile: one solid per band (the outline between the band's
 * faces) and one per region piece. Each entry has the shape buildSlabMeshData returns, plus `layer`.
 *
 * @returns {Array<{ vertices, normals, indices, materialId, elementId, description, function?, layer }>}
 */
export function buildStackedSlabMeshes(slab, pathData, profile) {
  const layers = stackedSlabLayers(slab, profile);
  const out = [];
  for (const b of layers.bands) {
    const za = depthToZ(layers, b.d0), zb = depthToZ(layers, b.d1);
    const band = { ...slab, elevation_m: Math.max(za, zb), thickness_m: Math.abs(zb - za), material_id: b.materialId, function: b.function };
    if (!b.function) delete band.function;
    out.push({ ...buildSlabMeshData(band, pathData), layer: b.layer });
  }
  const polygon = slabPolygon(pathData);
  const { pieces, warnings } = slabRegionPieces(slab, polygon, profile);
  for (const w of warnings) console.warn(`[OEBF] ${w}`);
  for (const p of pieces) {
    // sweepProfile lays profile x along the binormal, which is the path direction turned 90 degrees clockwise: the
    // span turned clockwise is the axis, so the section's x runs along the axis as wanted.
    const [mesh] = sweepProfile([p.start, p.end], [{ materialId: p.materialId, function: p.function, points: p.section }]);
    if (!mesh) continue;
    out.push({
      ...mesh, materialId: p.materialId, elementId: slab.id, description: slab.description ?? '', layer: p.layer,
      ...(p.function ? { function: p.function } : {}),
    });
  }
  return out;
}
