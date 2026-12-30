/**
 * detailToGeometry.js
 *
 * Build junction-geometry (the format rule:'custom' junctions already use)
 * from a Detail placed at a junction: each region is resolved against the
 * junction's parameter overrides, mapped through the detail frame and extruded
 * into a closed prism with outward-facing winding.
 *
 * Wall tops (#253): with ctx.elements, each region is given the `top` (geometry/wallTop.js) of a junction element.
 * In a plan detail (w up) at a junction of two or more walls, a region, or each unit of a repeating region, is split on
 * the mitres between the walls (#268): about the junction point each wall's arm (the way its path leaves the junction;
 * a wall that runs through has two) owns the sector between the bisectors with its neighbouring arms, and each part of
 * the region takes the top of the wall whose sector it lies in. For two walls at an L the split is the line through
 * the junction along the mitre, where the walls' own sweeps and the IFC export's clips meet; a mitre needs no priority
 * and no wall thickness (geometry/mitreSectors.js, shared with the workspace's detail 3D, #274). A unit that lies in one
 * wall's sectors only is not split. In a section detail (v up), and in
 * a plan detail at a single wall, a region is matched to the element whose path runs nearest its centroid at the junction (w = 0; a repeating
 * region unit by unit, each by its own centroid, #257; nearestWall in regionWalls.js, shared with the detail 3D, #278),
 * as is a plan detail at two or more walls where no mitre split can be made (one wall has no horizontal run); a section is not split, as its extrusion runs horizontally
 * and a split in plan would not give upright prisms.
 *
 * In a plan detail the region's top is set to the wall's top, raising or lowering it in place of extrusion_m: the
 * region is split exactly where a different plane is the lowest (a ridge) and along a bounded plane's boundary
 * (topPieces in detail-axo/detailAxo.js, as the plan detail's 3D view does, #257), so each piece is a prism with a
 * planar top and upright planar sides; where no plane applies it stands at the wall's profile height_limit_m, as the wall
 * does, else at extrusion_m (wallStanding in regionWalls.js, #278; ctx.profiles gives the walls' profiles). The part of a piece where its top
 * is at or below the region's base is left out, with a warning. In a section detail any vertex above the top is
 * brought down onto it, as the sweep does for a wall (clampMeshToTop); there only an element's own `top` cuts, never
 * its profile's height_limit_m (loadDetails.js, #370). With no top, or a frame that is not upright,
 * the regions are extruded as before.
 */

import { applyOverrides } from './detailParams.js';
import { buildDetailFrame } from './detailFrame.js';
import { signedArea, isSelfIntersecting, triangulate } from './regionGeometry.js';
import { checkRepeat, expandUnit } from './regionRepeat.js';
import { topPlanes, topZ } from '../geometry/wallTop.js';
import { topPieces } from '../detail-axo/detailAxo.js';
import { mitreSectors, splitOnSectors } from '../geometry/mitreSectors.js';
import { nearestWall, centroidOf, wallStanding, standingWalls } from './regionWalls.js';

const get = (src, id) => (src instanceof Map ? src.get(id) : src?.[id]);
const UPRIGHT = 1 - 1e-6;

/** Keep the part of a polygon {x, y}[] where f(p) >= 0, f linear; [] when less than a sliver is left. */
function clipHalf(points, f) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const da = f(a), db = f(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
  }
  return out.length >= 3 && Math.abs(signedArea(out)) > 1e-12 ? out : [];
}

const planeAt = (pl, p) => pl.c0 + pl.cx * p.x + pl.cy * p.y;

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
 * @param {{ model, grids, elementPaths, elements?, profiles? }} ctx
 *   elements: id -> element JSON (Map or object); with it, and the paths of the junction's elements in elementPaths,
 *   the regions follow the walls' tops (see above). profiles: id -> profile (Map or object), for the height a plan
 *   region stands at where its wall's top sets none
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
  // world plan point -> detail space (the inverse of origin + u * x + v * y), for a bounded plane's boundary
  const det = u.x * v.y - u.y * v.x;
  const toDetail = ([X, Y]) => {
    const dx = X - origin.x, dy = Y - origin.y;
    return { x: (dx * v.y - dy * v.x) / det, y: (u.x * dy - u.y * dx) / det };
  };
  // a plan's planes over detail space, as the height above the datum along w: h = c0 + cx * x + cy * y (as memberTops)
  const local = (planes) => planes.map((p) => {
    const z = (x, y) => topZ([{ point: p.point, n: p.n }], x, y);   // the plane itself, boundary or not
    const z0 = z(origin.x, origin.y);
    const c = { c0: (z0 - origin.z) / w.z, cx: (z(origin.x + u.x, origin.y + u.y) - z0) / w.z, cy: (z(origin.x + v.x, origin.y + v.y) - z0) / w.z };
    return p.boundary ? { ...c, boundary: p.boundary.map(toDetail) } : c;
  });
  const withTops = !upright || !ctx?.elements ? [] : (junction.elements ?? []).flatMap((id) => {
    const points = get(ctx.elementPaths, id);
    if (!points?.length) return [];
    const planes = topPlanes(get(ctx.elements, id)?.top, points);
    const element = get(ctx.elements, id);
    // where its top sets no height, a plan region stands at the wall's profile height, else extrusion_m (#278)
    const standing = wallStanding(get(ctx.profiles, element?.profile_id), extrusion);
    return [{ id, points, planes, standing, inDetail: plan && Math.abs(det) > 1e-12 ? local(planes) : null }];
  });
  // in a plan, a wall below the datum gives way to the one that stands over it (#393)
  const topped = plan ? standingWalls(withTops, origin, (t) => (t.planes.length ? topZ(t.planes, origin.x, origin.y) - origin.z : null)) : withTops;
  const anyTop = topped.some((t) => t.planes.length);
  /**
   * The element whose path runs nearest a polygon's centroid at the junction (w = 0) in plan, of those of the junction
   * with a path (null when none is): regionWalls.js, shared with the detail 3D (#278).
   */
  const nearestTo = (pts) => nearestWall(topped, place(centroidOf(pts), 0));

  // A plan detail at two or more walls is split on the mitres between them, each part taking its own wall's top (#268)
  const sectors = plan && anyTop && topped.length >= 2 ? mitreSectors(topped, origin) : null;
  /** A unit's parts, one per sector of a wall it reaches; the whole unit when it lies in one wall's sectors only. */
  const splitOnMitres = (points) => {
    // the sectors are in world plan: a detail-space point is placed there (geometry/mitreSectors.js)
    const parts = splitOnSectors(points, sectors, (p) => place(p, w0));
    if (new Set(parts.map((q) => q.wall)).size > 1) return parts;
    return [{ points, wall: parts[0]?.wall ?? nearestTo(points) }];
  };
  /**
   * The solids of a unit, or a piece of one, under a wall's top, with the plan area kept (plan) and whether all of it
   * is left out (section).
   */
  const solidsUnder = (points, wall) => {
    const planes = wall?.planes ?? [];
    const whole = { solids: [{ points, bottom: points.map((p) => place(p, w0)), top: points.map((p) => place(p, w1)) }], area: Math.abs(signedArea(points)), gone: false };
    if (!planes.length) return whole;
    if (plan) {
      // split where a different plane is the lowest and along each boundary; each piece's top follows its plane,
      // a piece no plane covers keeps extrusion_m; the part of a piece at or below the base is left out
      const pieces = wall.inDetail ? topPieces(points, wall.inDetail, wall.standing ?? w1) : [];
      const solids = [];
      let area = 0;
      for (const piece of pieces) {
        let pp = piece.plane ? clipHalf(piece.points, (p) => planeAt(piece.plane, p) - w0) : piece.points;
        if (pp.length < 3) continue;
        if (signedArea(pp) < 0) pp = [...pp].reverse();
        area += signedArea(pp);
        solids.push({ points: pp, bottom: pp.map((p) => place(p, w0)), top: pp.map((p) => place(p, piece.plane ? planeAt(piece.plane, p) : piece.high)) });
      }
      return { solids, area, gone: false };
    }
    // section: cut down to the top, never raised
    const { bottom, top } = whole.solids[0];
    const all = [...bottom, ...top];
    const above = all.filter((q) => q.z >= topZ(planes, q.x, q.y) - 1e-9);
    if (above.length === all.length) return { solids: [], area: 0, gone: true };
    const clamp = (q) => { const z = topZ(planes, q.x, q.y); return q.z > z ? { ...q, z } : q; };
    return { solids: [{ points, bottom: bottom.map(clamp), top: top.map(clamp) }], area: 0, gone: false };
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

    const units = expandUnit(pts, region);
    // The wall top the region meets: in a plan detail at two or more walls, each wall's top in its sectors (#268);
    // otherwise that of the element nearest the region's centroid (a repeating region's: each unit's, #257)
    const regionWall = anyTop && !sectors ? nearestTo(pts) : null;
    let lost = false;
    const placedUnits = units.flatMap((unit) => {
      const parts = sectors ? splitOnMitres(unit.points)
        : [{ points: unit.points, wall: anyTop && units.length > 1 ? nearestTo(unit.points) : regionWall }];
      const out = [];
      let kept = 0;
      for (const { points, wall } of parts) {
        const r = solidsUnder(points, wall);
        out.push(...r.solids);
        kept += r.area;
        if (r.gone) lost = true;
      }
      // compared over the whole unit, not piece by piece
      if (plan && kept < Math.abs(signedArea(unit.points)) - 1e-9) lost = true;
      return out;
    });
    if (lost) {
      warnings.push(placedUnits.length
        ? `${where}: the wall's top is at or below part of the region, so that part is left out`
        : `${where}: the wall's top is at or below the region here, so it is left out`);
    }

    const material_id = region.material_id;
    // One solid per unit, or per piece of a unit under a wall's top. A region with no repeat has one unit.
    for (const { points: upts, bottom, top } of placedUnits) {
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
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction-geometry.schema.json',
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
