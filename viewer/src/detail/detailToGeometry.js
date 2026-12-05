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
 * and no wall thickness. A unit that lies in one wall's sectors only is not split. In a section detail (v up), and in
 * a plan detail at a single wall, a region is matched to the element whose path runs nearest its centroid (a repeating
 * region unit by unit, each by its own centroid, #257); a section is not split, as its extrusion runs horizontally
 * and a split in plan would not give upright prisms.
 *
 * In a plan detail the region's top is set to the wall's top, raising or lowering it in place of extrusion_m: the
 * region is split exactly where a different plane is the lowest (a ridge) and along a bounded plane's boundary
 * (topPieces in detail-axo/detailAxo.js, as the plan detail's 3D view does, #257), so each piece is a prism with a
 * planar top and upright planar sides; where no plane applies it keeps extrusion_m. The part of a piece where its top
 * is at or below the region's base is left out, with a warning. In a section detail any vertex above the top is
 * brought down onto it, as the sweep does for a wall (clampMeshToTop). With no top, or a frame that is not upright,
 * the regions are extruded as before.
 */

import { applyOverrides } from './detailParams.js';
import { buildDetailFrame } from './detailFrame.js';
import { signedArea, isSelfIntersecting, triangulate } from './regionGeometry.js';
import { checkRepeat, expandUnit } from './regionRepeat.js';
import { topPlanes, topZ } from '../geometry/wallTop.js';
import { topPieces } from '../detail-axo/detailAxo.js';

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

const TAU = 2 * Math.PI;
/** The counter-clockwise turn from angle a to angle b, in [0, 2 pi). */
const ccwGap = (a, b) => { const g = (b - a) % TAU; return g < 0 ? g + TAU : g; };

/**
 * A wall's arms at the junction (#268): the point Q of its path nearest o in plan, the leg Q is on, and the plan
 * directions the wall leaves Q in, one at an end of the path (along the first leg, or back along the last), two where
 * the wall runs through. Null for a path with no horizontal run.
 */
function wallArms(points, o) {
  const legs = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy);
    if (l > 1e-12) legs.push({ a, dx, dy, l, dir: { x: dx / l, y: dy / l } });
  }
  if (!legs.length) return null;
  let best = null;
  for (const g of legs) {
    const s = Math.max(0, Math.min(1, ((o.x - g.a.x) * g.dx + (o.y - g.a.y) * g.dy) / (g.l * g.l)));
    const q = { x: g.a.x + s * g.dx, y: g.a.y + s * g.dy };
    const d = Math.hypot(q.x - o.x, q.y - o.y);
    if (!best || d < best.d) best = { d, q, dir: g.dir };
  }
  const first = points[0], last = points[points.length - 1];
  const head = legs[0].dir, tail = legs[legs.length - 1].dir;
  const dirs = Math.hypot(best.q.x - first.x, best.q.y - first.y) <= 1e-6 ? [head]
    : Math.hypot(best.q.x - last.x, best.q.y - last.y) <= 1e-6 ? [{ x: -tail.x, y: -tail.y }]
      : [best.dir, { x: -best.dir.x, y: -best.dir.y }];
  return { q: best.q, dir: best.dir, dirs };
}

/**
 * The sectors about the junction point that the walls' tops apply in, split on the mitres (#268), each spanning at
 * most pi so it is the meet of two half-planes: { J, list: [{ wall, d0, d1 }] }, the sector running counter-clockwise
 * from direction d0 to d1 (d1 null for a sector of exactly pi, the half-plane left of d0). A sector wider than pi is
 * given as two, split at its mid angle. Null when the arms are all of one wall (no split).
 * @param {object[]} topped - the junction's walls with a path
 * @param {{x, y}} o - the frame origin
 */
function mitreSectors(topped, o) {
  const walls = topped.map((t) => ({ t, arms: wallArms(t.points, o) })).filter((w) => w.arms);
  const arms = walls.flatMap(({ t, arms: a }) => a.dirs.map((dir) => ({ wall: t, dir, angle: Math.atan2(dir.y, dir.x) })));
  if (new Set(arms.map((a) => a.wall)).size < 2) return null;
  // J: where the lines of the first two walls that are not parallel cross; failing that, the frame origin
  let J = null;
  for (let i = 0; i < walls.length && !J; i++) {
    for (let j = i + 1; j < walls.length && !J; j++) {
      const a = walls[i].arms, b = walls[j].arms;
      const cr = a.dir.x * b.dir.y - a.dir.y * b.dir.x;
      if (Math.abs(cr) < 1e-9) continue;
      const s = ((b.q.x - a.q.x) * b.dir.y - (b.q.y - a.q.y) * b.dir.x) / cr;
      J = { x: a.q.x + s * a.dir.x, y: a.q.y + s * a.dir.y };
    }
  }
  J ??= { x: o.x, y: o.y };
  arms.sort((a, b) => a.angle - b.angle);
  const ray = (angle) => ({ x: Math.cos(angle), y: Math.sin(angle) });
  const list = [];
  arms.forEach((arm, k) => {
    const prev = arms[(k + arms.length - 1) % arms.length], next = arms[(k + 1) % arms.length];
    // from the bisector with the clockwise neighbour to the bisector with the counter-clockwise one
    const start = prev.angle + ccwGap(prev.angle, arm.angle) / 2;
    const span = ccwGap(prev.angle, arm.angle) / 2 + ccwGap(arm.angle, next.angle) / 2;
    // a sector of pi is one half-plane: clipping by both rays, on one line, would leave a stray vertex on it
    if (Math.abs(span - Math.PI) <= 1e-9) list.push({ wall: arm.wall, d0: ray(start), d1: null });
    else if (span < Math.PI) list.push({ wall: arm.wall, d0: ray(start), d1: ray(start + span) });
    else {
      list.push({ wall: arm.wall, d0: ray(start), d1: ray(start + span / 2) });
      list.push({ wall: arm.wall, d0: ray(start + span / 2), d1: ray(start + span) });
    }
  });
  return { J, list };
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
  const topped = !upright || !ctx?.elements ? [] : (junction.elements ?? []).flatMap((id) => {
    const points = get(ctx.elementPaths, id);
    if (!points?.length) return [];
    const planes = topPlanes(get(ctx.elements, id)?.top, points);
    return [{ id, points, planes, inDetail: plan && Math.abs(det) > 1e-12 ? local(planes) : null }];
  });
  const anyTop = topped.some((t) => t.planes.length);
  /** The element nearest a placed point in plan, of those of the junction with a path (null when none is). */
  const nearest = (p) => {
    let best = null, d = Infinity;
    for (const t of topped) {
      const dt = distanceToPath(t.points, p.x, p.y);
      if (dt < d) { d = dt; best = t; }
    }
    return best;
  };
  const centroid = (pts) => pts.reduce((s, p) => ({ x: s.x + p.x / pts.length, y: s.y + p.y / pts.length }), { x: 0, y: 0 });

  // A plan detail at two or more walls is split on the mitres between them, each part taking its own wall's top (#268)
  const sectors = plan && anyTop && topped.length >= 2 ? mitreSectors(topped, origin) : null;
  /** A unit's parts, one per sector of a wall it reaches; the whole unit when it lies in one wall's sectors only. */
  const splitOnMitres = (points) => {
    const { J, list } = sectors;
    // which side of the line through J along d a detail-space point lies, in world plan (place is affine, so linear)
    const side = (d) => (p) => { const q = place(p, w0); return d.x * (q.y - J.y) - d.y * (q.x - J.x); };
    const parts = [];
    for (const { wall, d0, d1 } of list) {
      let piece = clipHalf(points, side(d0));
      if (piece.length && d1) piece = clipHalf(piece, (p) => -side(d1)(p));
      if (piece.length) parts.push({ points: piece, wall });
    }
    if (new Set(parts.map((q) => q.wall)).size > 1) return parts;
    return [{ points, wall: parts[0]?.wall ?? nearest(place(centroid(points), w0)) }];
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
      const pieces = wall.inDetail ? topPieces(points, wall.inDetail, w1) : [];
      const solids = [];
      let area = 0;
      for (const piece of pieces) {
        let pp = piece.plane ? clipHalf(piece.points, (p) => planeAt(piece.plane, p) - w0) : piece.points;
        if (pp.length < 3) continue;
        if (signedArea(pp) < 0) pp = [...pp].reverse();
        area += signedArea(pp);
        solids.push({ points: pp, bottom: pp.map((p) => place(p, w0)), top: pp.map((p) => place(p, piece.plane ? planeAt(piece.plane, p) : w1)) });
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
    const regionWall = anyTop && !sectors ? nearest(place(centroid(pts), w0)) : null;
    let lost = false;
    const placedUnits = units.flatMap((unit) => {
      const parts = sectors ? splitOnMitres(unit.points)
        : [{ points: unit.points, wall: anyTop && units.length > 1 ? nearest(place(centroid(unit.points), w0)) : regionWall }];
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
