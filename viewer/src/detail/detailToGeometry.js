/**
 * detailToGeometry.js
 *
 * Build junction-geometry (the format rule:'custom' junctions already use)
 * from a Detail placed at a junction: each region is resolved against the
 * junction's parameter overrides, mapped through the detail frame and extruded
 * into a closed prism with outward-facing winding.
 *
 * Wall tops (#253): with ctx.elements, a region is matched to the junction element whose path runs nearest it in plan,
 * and that element's `top` (geometry/wallTop.js) is applied. In a plan detail (w up) the region's top face is set to
 * the top, raising or lowering it in place of extrusion_m; a region whose top there is at or below its base is left
 * out with a warning. In a section detail (v up) any vertex above the top is brought down onto it, as the sweep does
 * for a wall (clampMeshToTop). With no top, or a frame that is not upright, the regions are extruded as before.
 */

import { applyOverrides } from './detailParams.js';
import { buildDetailFrame } from './detailFrame.js';
import { signedArea, isSelfIntersecting, triangulate } from './regionGeometry.js';
import { checkRepeat, expandUnit } from './regionRepeat.js';
import { topPlanes, topZ } from '../geometry/wallTop.js';

const get = (src, id) => (src instanceof Map ? src.get(id) : src?.[id]);
const UPRIGHT = 1 - 1e-6;

/** Plan distance from (x, y) to a polyline. */
function distanceToPath(points, x, y) {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[Math.min(i + 1, points.length - 1)];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(a.x + t * dx - x, a.y + t * dy - y));
  }
  return best;
}

function evalCoordinate(c, values, where) {
  if (typeof c === 'number') return c;
  if (c && typeof c === 'object' && 'param' in c) {
    if (!(c.param in values)) throw new Error(`${where}: unknown parameter "${c.param}"`);
    return (c.offset ?? 0) + (c.scale ?? 1) * values[c.param];
  }
  throw new Error(`${where}: coordinate must be a number or a parameter expression`);
}

/**
 * @param {object} detail - Detail entity
 * @param {object} junction - Junction entity (needs location; detail_overrides optional)
 * @param {{ model, grids, elementPaths, elements? }} ctx
 *   elements: id -> element JSON (Map or object); with it, and the paths of the junction's elements in elementPaths,
 *   the regions follow the walls' tops (see above)
 * @returns {{ geometry: object|null, warnings: string[] }}
 */
export function detailToGeometry(detail, junction, ctx) {
  const regions = detail.geometry?.regions ?? [];
  if (regions.length === 0) return { geometry: null, warnings: [] };

  const extrusion = detail.geometry.extrusion_m;
  if (!(extrusion > 0)) throw new Error(`Detail "${detail.id}": extrusion_m must be positive`);

  const { values, warnings } = applyOverrides(detail, junction.detail_overrides);
  const frame = buildDetailFrame(detail, junction, ctx);
  const { origin, u, v, w } = frame;
  const [w0, w1] = (detail.plane ?? 'section') === 'plan' ? [0, extrusion] : [-extrusion / 2, extrusion / 2];

  const place = (p, wv) => ({
    x: origin.x + u.x * p.x + v.x * p.y + w.x * wv,
    y: origin.y + u.y * p.x + v.y * p.y + w.y * wv,
    z: origin.z + u.z * p.x + v.z * p.y + w.z * wv,
  });

  const vertices = [];
  const faces = [];

  // The junction elements with a top, and their paths, when the frame is upright for this kind of detail
  const plan = (detail.plane ?? 'section') === 'plan';
  const upright = plan ? w.z > UPRIGHT : v.z > UPRIGHT;
  const topped = !upright || !ctx?.elements ? [] : (junction.elements ?? []).flatMap((id) => {
    const points = get(ctx.elementPaths, id);
    if (!points?.length) return [];
    const planes = topPlanes(get(ctx.elements, id)?.top, points);
    return [{ id, points, planes }];
  });
  const anyTop = topped.some((t) => t.planes.length);
  /** The top planes of the element nearest a placed point in plan (none when that element has no top). */
  const planesNear = (p) => {
    let best = null, d = Infinity;
    for (const t of topped) {
      const dt = distanceToPath(t.points, p.x, p.y);
      if (dt < d) { d = dt; best = t; }
    }
    return best?.planes ?? [];
  };

  regions.forEach((region, r) => {
    const where = `Detail "${detail.id}" region ${r}`;
    if (!Array.isArray(region.vertices) || region.vertices.length < 3) {
      throw new Error(`${where}: needs at least three vertices`);
    }
    let pts = region.vertices.map((vt) => ({
      x: evalCoordinate(vt.x, values, where),
      y: evalCoordinate(vt.y, values, where),
    }));

    // Intersection first: a bow-tie has zero net area but is the more useful message.
    if (isSelfIntersecting(pts)) throw new Error(`${where}: region is self-intersecting`);
    const area = signedArea(pts);
    if (Math.abs(area) < 1e-12) throw new Error(`${where}: region has zero area`);
    if (area < 0) pts = pts.reverse();

    const repeat = checkRepeat(region, pts);
    if (repeat.length) throw new Error(`${where}: ${repeat[0].message}`);

    // The wall top the region meets: that of the element nearest its centroid, placed at w0
    let planes = [];
    if (anyTop) {
      const c = pts.reduce((s, p) => ({ x: s.x + p.x / pts.length, y: s.y + p.y / pts.length }), { x: 0, y: 0 });
      planes = planesNear(place(c, w0));
    }
    const units = expandUnit(pts, region);
    const placedUnits = units.map((unit) => {
      const bottom = unit.points.map((p) => place(p, w0));
      const top = unit.points.map((p) => place(p, w1));
      if (!planes.length) return { unit, bottom, top };
      if (plan) {
        // the top face follows the wall's top; a point no plane covers keeps extrusion_m
        for (let k = 0; k < top.length; k++) {
          const z = topZ(planes, top[k].x, top[k].y);
          if (Number.isFinite(z)) top[k] = { ...top[k], z };
        }
        if (top.some((q, k) => q.z <= bottom[k].z + 1e-9)) return null;
        return { unit, bottom, top };
      }
      // section: cut down to the top, never raised
      const all = [...bottom, ...top];
      const above = all.filter((q) => q.z >= topZ(planes, q.x, q.y) - 1e-9);
      if (above.length === all.length) return null;
      const clamp = (q) => { const z = topZ(planes, q.x, q.y); return q.z > z ? { ...q, z } : q; };
      return { unit, bottom: bottom.map(clamp), top: top.map(clamp) };
    });
    if (placedUnits.some((u) => u === null)) {
      warnings.push(`${where}: the wall's top is at or below the region here, so it is left out`);
      return;
    }

    const material_id = region.material_id;
    // One solid per unit. A region with no repeat has one unit.
    for (const { unit, bottom, top } of placedUnits) {
      const upts = unit.points;
      const count = upts.length;
      const base = vertices.length;
      vertices.push(...bottom, ...top);
      for (const [a, b, c] of triangulate(upts)) {
        faces.push({ indices: [base + a, base + c, base + b], material_id });                 // bottom, faces -w
        faces.push({ indices: [base + count + a, base + count + b, base + count + c], material_id }); // top, faces +w
      }
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        faces.push({ indices: [base + i, base + j, base + count + j, base + count + i], material_id });
      }
    }
  });

  if (!vertices.length) return { geometry: null, warnings };   // every region was above the walls' tops

  // A mirrored frame is left-handed: reverse every face so normals still point outward.
  if (frame.mirrored) for (const f of faces) f.indices.reverse();

  return {
    geometry: {
      $schema: 'oebf://schema/0.1/junction-geometry',
      id: `${junction.id}-geometry`,
      type: 'JunctionGeometry',
      description: `${detail.description} (detail ${detail.id} at ${junction.id})`,
      junction_id: junction.id,
      vertices,
      faces,
    },
    warnings,
  };
}
