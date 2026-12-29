/**
 * detailAxo.js
 *
 * Turn a Detail into a list of prisms for an axonometric view. Pure: no Three.js, no DOM.
 *
 * A prism is a 2D polygon in detail space (u, v) plus a range along the third axis (w):
 *
 *   plan     the polygon lies in the horizontal plane (u, v), and w is up. Regions rise from the
 *            datum by extrusion_m (as detailToGeometry does). Members rise by their profile's
 *            height_limit_m, never beyond extrusion_m (a member drawn to its wall's top, below, may pass it).
 *
 * A column member is as long as it is wide (its profile width), not as long as the detail.
 *   section  the polygon lies in the vertical plane (u across, v up), and w runs along the member,
 *            centred on the location, from -extrusion_m / 2 to +extrusion_m / 2.
 *
 * Members are drawn from their profile layers (buildMemberShapes). A slab or roof profile that stacks its layers from
 * a face (isStackedSlab, #221) is one strip of the profile's width:
 *
 *   section  its bands and regions as drawn in 2D, run along w like any other member. It is not re-based as a wall is:
 *            it sits where the 2D drawing puts it.
 *   plan     each band and region as its footprint, raised over its own depth. The origin face lies at w = 0, the
 *            detail's datum (a plan detail's datum is the storey elevation, where its walls stand, and a member has
 *            no elevation of its own): a top-face floor hangs below the walls, a bottom-face slab rises from the datum.
 *
 * A wall's sloping top (#222). With ctx.memberTops (memberTops in detail/memberTops.js: the elements of one junction
 * that uses the detail), a member that stands for an element with a `top` is drawn to that top instead of its
 * profile's height_limit_m. In a section its shapes are cut below the top's line across the wall. In a plan the top
 * varies over the member (#253): each member shape is split where a different plane is the lowest (a ridge) and where
 * a bounded plane's boundary runs, and each piece rises to its plane, carried as the prism's `topPlane` { c0, cx, cy }
 * (the top at (x, y) is c0 + cx * x + cy * y; w1 is the highest point of it on the piece). A boundary is cut exactly,
 * convex or not (#257): a non-convex one is split into convex parts (ear clipping, then diagonals removed where the
 * union stays convex), and the shape is clipped to each part (inside) and cut away from every part (outside); only a
 * self-intersecting boundary, which cannot be split so, falls back to testing each piece's centroid. A member whose
 * wall has a top is drawn up to it, however high, not stopped at extrusion_m, the height of the detail's box (#257);
 * where no plane applies it stands at its profile's height_limit_m. A piece is split where its plane rises above a
 * course's own top (drawn level there), and cut where its plane falls to the datum (or to a course's base) and dropped
 * below it. A bounded plane sets the top inside its boundary, raising as well as cutting (#253, as in wallTop.js).
 * Brick courses are laid up to the highest point of the top over the member and then cut by it. A level top gives no
 * `topPlane`, as before. With only a heightM, members are drawn level at the top's height at the junction. Without
 * memberTops, members rise by their profile's height_limit_m within extrusion_m, as before.
 *
 * A plan region under a wall's top (#266). A region rises to extrusion_m unless it overlaps, in plan, a member: then it
 * is cut at the lowest of those members' tops over it, whatever sets them (an element's top from memberTops, level or
 * sloping, however high (#257), or else the profile's height_limit_m, within extrusion_m), so a cavity closer or
 * barrier inside a wall never stands above the wall. A member's footprint is the convex hull of its shapes in plan (a
 * straight wall's whole strip, the gaps where a layer is cut back included, which is where closers and barriers lie);
 * "overlaps" means the region and that footprint share more than a sliver of area, so a region that only touches a
 * wall face does not take its top, and one straddling a face takes the top of the wall it reaches into. The region
 * takes the member's own top whatever it is (a level top: the member's height, above extrusion_m too, as the member
 * (#257); planes: the same pieces, topPlane and caps as a member shape, with the member's standing height, its
 * profile's height_limit_m, where no plane applies; a top at or below the datum leaves the region out). A region in no
 * member keeps extrusion_m, unless the junction's walls give it a top (ctx.mitres, below, #275).
 *
 * A plan region at a junction of two or more walls (#274). With ctx.mitres (memberTops in detail/memberTops.js), a
 * region (or unit) that lies in a member is split on the mitres between the walls instead (splitOnSectors in
 * geometry/mitreSectors.js, as the model's placed detail and the IFC export split it, #268): each part takes the top
 * of the wall whose sector it lies in, whichever member's footprint it overlaps; a unit in one wall's sectors only is
 * not split and takes that wall's top. So a post across a corner of walls 3.0 m and 2.4 m high is stepped on the
 * mitre, not cut at the lower. A region in no member is split and topped the same way (#275): a cavity closer that
 * only touches the walls along an edge takes the top of the wall whose sector it lies in, as in the model, not
 * extrusion_m. A plan at a single wall (mitres with an empty list and `sole`) gives every region that wall's top
 * (#275, as the model does), and so does a junction of two or more walls where no split can be made, eg one element
 * has no horizontal run (mitres with an empty list and the walls' `paths`): each region (or unit) takes the top of the
 * wall nearest its centroid (#278, nearestWall in detail/regionWalls.js, as the model). Where that wall's top sets no
 * height (outside a bounded plane) the region stands at the wall's `standing` height, its profile's height_limit_m or
 * else extrusion_m, as in the model (#278). A part whose wall has no top in mitres falls back to the lowest top above,
 * or keeps extrusion_m in no member. A section region (ctx.mitres from memberTops, with the walls' `lines`) is cut
 * below the top of the wall nearest its centroid at the junction, never raised, and left out when nothing is below it
 * (#278, as the model's placed detail cuts it). A section's `walls` holds only walls with their own `top`: a region
 * nearest a wall without one is drawn whole, whatever its profile's height (#370). A region (or unit) split by a sloping top or a mitre
 * gives several prisms, numbered as a member shape's pieces are. The 2D plan reads w1 from these prisms
 * (drawRole in detailSvg.js), so a region cut below the cut height is drawn seen there, as its wall is.
 *
 * A plan corner of coursed leaves (#267). Two members' coursed layers that meet at a right angle, or at an angle between
 * 30 and 150 degrees (#290), at the detail origin are bonded (detailCornerBonds in detail-editor/cornerBond.js) unless
 * the detail's corner_bond is 'butt': on alternate courses one leaf's corner unit runs through and the other stops a
 * joint short, so the corner interlocks. At another angle the lapped courses alternate with courses cut on the
 * corner's bisector, and the corner units are cut (their plan footprints are not rectangles; each is extruded as it
 * is drawn, from w0 to w1, like any other member shape). A member's
 * layer_bonds can set a layer 'butt' or 'bonded' on its own (#273). Each layer counts its courses up to its wall's top
 * at the corner (cornerTop), so on the courses above a lower wall the higher wall's leaf runs through the corner.
 * A member ending on a centred one is a T, toothed on odd courses (#201), and two centred members that cross interlock,
 * taking turns to run through (#335), both at any of those angles.
 *
 * A member with `draw: false` is a reference (#250): it still gives the regions inside it their top, but it is not
 * drawn, so regions that draw the same build-up with a local variation are not drawn over.
 *
 * `skipped` is kept for callers and is always empty now.
 */

import { evaluateCoordinate } from '../detail-editor/detailDocument.js';
import { referenceLinesOf, clipOf, resolveMember } from '../detail-editor/referenceOps.js';
import { buildMemberShapes, isStackedSlab } from '../detail-editor/memberShapes.js';
import { detailCornerBonds, plainMemberTop } from '../detail-editor/cornerBond.js';
import { signedArea } from '../detail/regionGeometry.js';
import { checkRepeat, expandUnit } from '../detail/regionRepeat.js';
import { clipBelowLine } from '../detail/memberTops.js';
import { insidePolygon } from '../geometry/wallTop.js';
import { convexParts } from '../geometry/convexParts.js';
import { splitOnSectors } from '../geometry/mitreSectors.js';
import { nearestWall, centroidOf, regionPlanPoint } from '../detail/regionWalls.js';

export { convexParts };

const PIECE = Symbol('piece');
const AREA_EPS = 1e-12;
const LEVEL_EPS = 1e-9;
const TIE_EPS = 1e-12;

/** Keep the part of a polygon where f(p) >= 0, f linear (Sutherland-Hodgman, one edge). [] when nothing is left. */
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
  return out.length >= 3 && Math.abs(signedArea(out)) > AREA_EPS ? out : [];
}

const planeAt = (pl, p) => pl.c0 + pl.cx * p.x + pl.cy * p.y;

/** The left side (inside, for a counter-clockwise polygon) of the edge a -> b, as a linear function. */
const leftOf = (a, b) => (p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

/** The pieces of a polygon outside a convex polygon (counter-clockwise): outside edge i and inside edges 0..i-1. */
function outsideConvex(points, convex) {
  const edges = convex.map((a, i) => leftOf(a, convex[(i + 1) % convex.length]));
  const out = [];
  edges.forEach((f, i) => {
    let pts = clipHalf(points, (p) => -f(p));
    for (let j = 0; j < i && pts.length; j++) pts = clipHalf(pts, edges[j]);
    if (pts.length) out.push(pts);
  });
  return out;
}

/** The part of a polygon inside a convex polygon (counter-clockwise), or []. */
function insideConvex(points, convex) {
  const edges = convex.map((a, i) => leftOf(a, convex[(i + 1) % convex.length]));
  return edges.reduce((pts, f) => (pts.length ? clipHalf(pts, f) : pts), points);
}

/**
 * Split a polygon exactly by a boundary polygon, convex or not (#257): `inside` and `outside` are polygons that
 * together tile it, every piece wholly on one side of the boundary's edges. Null when the boundary cannot be split
 * into convex parts (it crosses itself).
 * @param {Array<{x, y}>} points
 * @param {Array<{x, y}>|Array<Array<{x, y}>>} boundary - the boundary, or its convexParts
 * @returns {{ inside: Array<Array<{x, y}>>, outside: Array<Array<{x, y}>> }|null}
 */
export function splitByPolygon(points, boundary) {
  const parts = Array.isArray(boundary[0]) ? boundary : convexParts(boundary);
  if (!parts) return null;
  const inside = parts.map((part) => insideConvex(points, part)).filter((pts) => pts.length);
  let outside = [points];
  for (const part of parts) outside = outside.flatMap((pts) => outsideConvex(pts, part));
  return { inside, outside };
}

/**
 * Split a shape's footprint by the planes of its top: where each bounded plane applies (cut exactly at its boundary,
 * #257), then where each plane is the lowest. Each piece is { points, plane (null where none applies), cap (how high
 * the member may stand there), high }.
 */
export function topPieces(points, planes, standing) {
  let cells = [{ points, active: planes.filter((p) => !p.boundary) }];
  for (const pl of planes.filter((p) => p.boundary)) {
    const next = [];
    const bnd = ccw(pl.boundary);
    const parts = convexParts(bnd);
    for (const cell of cells) {
      if (!parts) {
        // a boundary that crosses itself cannot be split: the plane applies to the whole cell when its centroid is inside
        const c = cell.points.reduce((s, p) => ({ x: s.x + p.x / cell.points.length, y: s.y + p.y / cell.points.length }), { x: 0, y: 0 });
        next.push(insidePolygon(bnd.map((p) => [p.x, p.y]), c.x, c.y) ? { ...cell, active: [...cell.active, pl] } : cell);
        continue;
      }
      const { inside, outside } = splitByPolygon(cell.points, parts);
      for (const pts of inside) next.push({ points: pts, active: [...cell.active, pl] });
      for (const pts of outside) next.push({ points: pts, active: cell.active });
    }
    cells = next;
  }
  const out = [];
  for (const cell of cells) {
    if (!cell.active.length) { out.push({ points: cell.points, plane: null, cap: standing, high: standing }); continue; }
    // a plane that applies here sets the top, raising as well as cutting, bounded or not (#253)
    const cap = Infinity;
    cell.active.forEach((pl, i) => {
      let pts = cell.points;
      cell.active.forEach((q, j) => {
        if (j === i || !pts.length) return;
        // pl is kept where it is the lowest; where two planes are equal the earlier one takes the piece
        pts = clipHalf(pts, j < i ? (p) => planeAt(q, p) - planeAt(pl, p) - TIE_EPS : (p) => planeAt(q, p) - planeAt(pl, p));
      });
      if (pts.length) out.push({ points: pts, plane: pl, cap, high: Math.min(cap, Math.max(...pts.map((p) => planeAt(pl, p)))) });
    });
  }
  return out;
}

/**
 * Prisms for one member shape from its top pieces, between w0 and w1 (the shape's course, or the datum and the
 * member's top): each piece is cut where its plane falls below w0, and split where it rises above w1 (drawn level).
 * @returns {Array<{ points, w0, w1, topPlane? }>}
 */
function slopedPrisms(pieces, w0, w1) {
  const out = [];
  for (const piece of pieces) {
    const hi = Math.min(w1, piece.cap);
    if (!(hi > w0)) continue;
    const pl = piece.plane;
    if (!pl) { out.push({ points: piece.points, w0, w1: hi }); continue; }
    const f = (p) => planeAt(pl, p);
    const above = clipHalf(piece.points, (p) => f(p) - w0);
    if (!above.length) continue;
    const level = Math.abs(pl.cx) < LEVEL_EPS && Math.abs(pl.cy) < LEVEL_EPS;
    if (level) { out.push({ points: above, w0, w1: Math.min(hi, pl.c0) }); continue; }
    const capped = clipHalf(above, (p) => f(p) - hi);
    if (capped.length) out.push({ points: capped, w0, w1: hi });
    const sloped = clipHalf(above, (p) => hi - f(p));
    if (sloped.length) {
      const top = Math.max(...sloped.map(f));
      if (top > w0) out.push({ points: sloped, w0, w1: top, topPlane: { c0: pl.c0, cx: pl.cx, cy: pl.cy } });
    }
  }
  return out;
}

const ccw = (pts) => (signedArea(pts) < 0 ? [...pts].reverse() : pts);

const OVERLAP_EPS = 1e-8;   // m²: less than this is a shared edge, not an overlap

/** The convex hull of a set of points (monotone chain), counter-clockwise. */
function hullOf(pts) {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list) => list.reduce((h, q) => {
    while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop();
    h.push(q);
    return h;
  }, []);
  const lo = half(p), hi = half([...p].reverse());
  return [...lo.slice(0, -1), ...hi.slice(0, -1)];
}

/**
 * The top over a plan region (#266): the planes of every plan member whose footprint it overlaps,
 * the lowest of which wins in topPieces, and the lowest of their standing heights; null when it overlaps none.
 * @param {Array<{x, y}>} points - the region (or unit)
 * @param {Array<{ foot: Array<{x, y}>, planes: object[], standing: number }>} feet - members with a top; foot is the
 *   convex hull of the member's shapes, counter-clockwise
 */
function regionTop(points, feet) {
  const overlaps = (foot) => {
    let pts = points;
    for (let i = 0; i < foot.length && pts.length; i++) pts = clipHalf(pts, leftOf(foot[i], foot[(i + 1) % foot.length]));
    return pts.length > 0 && Math.abs(signedArea(pts)) > OVERLAP_EPS;
  };
  const hit = feet.filter((f) => f.foot.length >= 3 && overlaps(f.foot));
  return hit.length ? { planes: hit.flatMap((f) => f.planes), standing: Math.min(...hit.map((f) => f.standing)) } : null;
}

/**
 * The wall whose path runs nearest a region's centroid at the junction (#278, regionWalls.js, as the model picks it):
 * the element id, `sole` when there is only one wall, or null.
 */
function nearestOf(points, mitres, plane) {
  if (mitres.sole) return mitres.sole;
  const walls = Object.entries(mitres.paths ?? {}).map(([id, pts]) => ({ id, points: pts }));
  return nearestWall(walls, regionPlanPoint(plane, centroidOf(points)))?.id ?? null;
}

/**
 * A plan region's parts on the mitres between the walls (#274): one per wall sector it reaches, each { points, wall }
 * (the element id); the whole region with its one wall when it lies in one wall's sectors only. Where no split can be
 * made (a single wall, #275; a wall with no horizontal run, #278), the whole region with the wall nearest it. With no
 * mitres, the whole region and wall null (the lowest top of the members it lies in applies).
 */
function mitreParts(points, mitres) {
  if (!mitres) return [{ points, wall: null }];
  if (!mitres.list.length) return [{ points, wall: nearestOf(points, mitres, 'plan') }];
  const parts = splitOnSectors(points, mitres);
  if (new Set(parts.map((q) => q.wall)).size > 1) return parts.map((q) => ({ points: ccw(q.points), wall: q.wall }));
  return [{ points, wall: parts[0]?.wall ?? null }];
}

function boundsOf(polys) {
  const b = { minU: Infinity, maxU: -Infinity, minV: Infinity, maxV: -Infinity };
  for (const pts of polys) {
    for (const p of pts) {
      b.minU = Math.min(b.minU, p.x); b.maxU = Math.max(b.maxU, p.x);
      b.minV = Math.min(b.minV, p.y); b.maxV = Math.max(b.maxV, p.y);
    }
  }
  return Number.isFinite(b.minU) ? b : null;
}

/**
 * A plan member's top at its insertion point, where it meets the corner (#273): the lowest of its top's planes that
 * apply there, the profile's height where none does, else plainMemberTop.
 */
export function cornerTop(detail, member, profile, elementTop) {
  const planes = elementTop?.planes;
  if (!planes?.length) return plainMemberTop(detail, profile, elementTop);
  const p = { x: member.placement?.offset_x_m ?? 0, y: member.placement?.offset_y_m ?? 0 };
  const active = planes.filter((pl) => !pl.boundary || insidePolygon(pl.boundary.map((q) => [q.x, q.y]), p.x, p.y));
  if (!active.length) return profile?.height_limit_m ?? detail?.geometry?.extrusion_m ?? Infinity;
  return Math.min(...active.map((pl) => planeAt(pl, p)));
}

/**
 * @param {object} detail - Detail entity
 * @param {{ profiles: Map<string, object>|Object<string, object>,
 *   memberTops?: Map<string, { heightM?: number, planes?: Array<{c0, cx, cy, boundary?}>, lines?: Array<{c0, c1}> }>,
 *   mitres?: { J, list: Array<{ wall, d0, d1 }>, sole?, paths?, walls: Object<string, { heightM?, planes?, lines?, standing? }> }|null }} ctx
 *   mitres: the walls whose tops the regions take (memberTops): the sectors of the junction's walls in detail space
 *   for a plan's regions (#274), or the walls' paths for the nearest-wall rule (#275, #278)
 * @returns {{ plane: 'plan'|'section', extrusion: number, prisms: Array<object>, skipped: string[],
 *             warnings: string[], bounds: object|null }}
 *   prism: { id, kind: 'region'|'member', role, materialId, points, w0, w1, profileId?, layer?, function?, regionIndex?, unit?,
 *            course?, outlineMm?, priority?, topPlane? } (outlineMm: the region's own outline_mm; priority: its own non-zero
 *            priority; topPlane { c0, cx, cy }: a sloping top, w = c0 + cx * x + cy * y, never above w1 or below w0). A
 *            member shape split by its top gives several prisms: the first keeps the id the shape would have had
 *            (item-n), the others are item-n.1, item-n.2, ..., so the ids of every other prism stay as they were.
 *   cutHeight: a plan detail's cut_height_m, or null (see drawRole in detailSvg.js)
 */
export function buildAxoModel(detail, ctx = {}) {
  const plane = detail.plane ?? 'section';
  const extrusion = detail.geometry?.extrusion_m;
  const regions = detail.geometry?.regions ?? [];
  const warnings = [];
  const skipped = [];
  const prisms = [];

  if (!(extrusion > 0)) {
    return { plane, extrusion: 0, prisms, skipped, warnings: [`Detail "${detail.id}" has no positive extrusion_m`], bounds: null, clip: clipOf(detail), refLines: referenceLinesOf(detail) };
  }
  const [w0, w1] = plane === 'plan' ? [0, extrusion] : [-extrusion / 2, extrusion / 2];
  const profileOf = (id) => (ctx.profiles instanceof Map ? ctx.profiles.get(id) : ctx.profiles?.[id]);

  // A vertex bound to a parameter takes the parameter's default. A region that cannot be resolved is left out, with a warning.
  const regionPolys = regions.map((r, i) => {
    try {
      return ccw(r.vertices.map((v) => ({ x: evaluateCoordinate(v.x, detail.parameters), y: evaluateCoordinate(v.y, detail.parameters) })));
    } catch (err) {
      warnings.push(`Region ${i} not drawn: ${err.message}`);
      return null;
    }
  });
  const rb = boundsOf(regionPolys.filter(Boolean));
  const feet = [];   // every plan member's footprint and top, for the regions inside them (#266)
  // coursed layers bonded at the corner of a plan (#267), each counting its courses up to its wall's top there (#273)
  const bonds = detailCornerBonds(detail, profileOf, { topOf: (m, profile) => (isStackedSlab(profile) ? undefined : cornerTop(detail, m, profile, ctx.memberTops?.get(m.role))) });

  for (const member of detail.members ?? []) {
    const profile = profileOf(member.profile_id);
    if (!profile) { warnings.push(`Profile "${member.profile_id}" for member "${member.role}" was not found`); continue; }
    const stacked = isStackedSlab(profile);
    const placed = resolveMember(detail, member);
    let heightM = profile.height_limit_m;
    let runFromM;
    let top = extrusion;
    const elementTop = stacked ? null : ctx.memberTops?.get(member.role) ?? null;
    if (plane === 'section' && !stacked) {
      // Draw the wall's bands a little beyond the regions, centred on the datum, rather than from y = 0 up. The member
      // keeps its own base, so its profile region layers (a DPC) stay where the 2D drawing puts them (issue #243).
      const lo = rb ? rb.minV - 0.15 : -1.0;
      const hi = rb ? rb.maxV + 0.15 : 1.0;
      heightM = hi - lo;
      // The band window in the member's local y; a member turned upside down (rotation near 180) runs the other way.
      const baseY = placed.placement?.offset_y_m ?? 0;
      const flipped = Math.cos(((placed.placement?.rotation_deg ?? 0) * Math.PI) / 180) < 0;
      runFromM = flipped ? baseY - hi : lo - baseY;
    } else if (plane === 'plan') {
      // A wall with a top is drawn up to it, however high (#257); otherwise to its profile height, within the box.
      top = Number.isFinite(elementTop?.heightM) ? elementTop.heightM : Math.min(extrusion, profile.height_limit_m ?? extrusion);
    }
    const planes = plane === 'plan' && elementTop?.planes?.length ? elementTop.planes : null;

    // A column is a square prism as long as it is wide, not a strip as long as the detail.
    const length = member.kind === 'column' && profile.width > 0 ? profile.width : extrusion;
    const build = (wallTop) => buildMemberShapes(placed, profile, { plane, length, heightM, runFromM, courses: true, wallTop, cornerBonds: bonds.get(member.role) });
    let built = build(plane === 'plan' ? Math.max(top, 0) : 0);
    // the regions inside it are cut at its top, even when the member itself is not drawn (a shape's footprint in plan does not depend on its top)
    // Every plan member, whatever sets its height (an element's top, the profile's height_limit_m or the box): a
    // region in a wall never stands above the wall as drawn (#266). Where no plane applies it stands at the profile's
    // height, as the member does, above the box if need be (#257).
    if (plane === 'plan') {
      feet.push({ foot: hullOf(built.shapes.flatMap((s) => s.points)), planes: planes ?? [{ c0: top, cx: 0, cy: 0 }], standing: profile.height_limit_m ?? extrusion });
    }
    // A reference member (draw: false, #250) gives no prisms: the detail's regions draw that build-up. It still gives
    // the regions inside it their top (above).
    if (member.draw === false) continue;
    if (plane === 'plan' && !planes && !(top > 0)) { warnings.push(`Member "${member.role}": the wall's top is at or below the datum here, so it is not drawn`); continue; }
    let tops = null;   // plan with planes: the pieces of each shape under its top
    if (planes) {
      // Where no plane applies the member stands at its profile height (#222), above the detail's box if need be (#257).
      const standing = profile.height_limit_m ?? extrusion;
      tops = built.shapes.map((s) => topPieces(s.points, planes, standing));
      const highest = Math.max(-Infinity, ...tops.flat().map((p) => p.high));
      if (!(highest > 0)) { warnings.push(`Member "${member.role}": the wall's top is at or below the datum here, so it is not drawn`); continue; }
      if (Math.abs(highest - top) > 1e-9) {
        // lay the courses up to the highest point of the top (a shape's footprint in plan does not depend on it)
        built = build(highest);
        tops = built.shapes.map((s) => topPieces(s.points, planes, standing));
      }
      top = highest;
    }
    const [m0, m1] = plane === 'plan' ? [0, top] : [-length / 2, length / 2];
    warnings.push(...built.warnings);
    const lines = plane === 'section' ? elementTop?.lines ?? [] : [];
    built.shapes.forEach((s, k) => {
      if (lines.length) s.points = lines.reduce((pts, l) => (pts.length ? clipBelowLine(pts, l) : pts), s.points);
      if (s.points.length < 3) return;   // wholly above the wall's top
      const base = { kind: 'member', role: member.role, profileId: member.profile_id, layer: s.layer, function: s.function, materialId: s.materialId };
      const course = s.course !== undefined ? { course: s.course } : {};
      if (!tops) {
        prisms.push({ ...base, points: ccw(s.points), w0: s.w0 ?? m0, w1: s.w1 ?? m1, ...course });
        return;
      }
      slopedPrisms(tops[k], s.w0 ?? m0, s.w1 ?? m1).forEach((piece, i) => {
        prisms.push({ ...base, points: ccw(piece.points), w0: piece.w0, w1: piece.w1, ...course, ...(piece.topPlane ? { topPlane: piece.topPlane } : {}), ...(i ? { [PIECE]: i } : {}) });
      });
    });
  }

  const m = ctx.mitres;
  const mitres = m && (m.list?.length || m.sole || Object.keys(m.paths ?? {}).length) ? { ...m, list: m.list ?? [] } : null;
  regions.forEach((r, i) => {
    if (!regionPolys[i]) return;
    const problems = checkRepeat(r, regionPolys[i]);
    if (problems.length) warnings.push(`Region ${i}: ${problems[0].message}; drawn as one unit`);
    // One prism per unit, so each brick or tile can be selected on its own.
    const units = problems.length ? [{ points: regionPolys[i], ix: 0, iy: 0 }] : expandUnit(regionPolys[i], r);
    for (const u of units) {
      const base = {
        kind: 'region', role: units.length > 1 ? `region ${i} unit ${u.ix},${u.iy}` : `region ${i}`, regionIndex: i, unit: { ix: u.ix, iy: u.iy },
        materialId: r.material_id, ...(r.outline_mm !== undefined ? { outlineMm: r.outline_mm } : {}),
        ...(Number.isInteger(r.priority) && r.priority !== 0 ? { priority: r.priority } : {}),
      };
      if (plane === 'section') {
        // cut down to the top of the wall nearest it, never raised (#278, as the model's placed detail cuts it)
        const lines = mitres ? mitres.walls?.[nearestOf(u.points, mitres, 'section')]?.lines ?? [] : [];
        const pts = lines.reduce((acc, l) => (acc.length ? clipBelowLine(acc, l) : acc), u.points);
        if (pts.length >= 3) prisms.push({ ...base, points: ccw(pts), w0, w1 });
        else {
          const gone = `Region ${i}: the wall's top is at or below it here, so it is not drawn`;
          if (!warnings.includes(gone)) warnings.push(gone);
        }
        continue;
      }
      const top = plane === 'plan' && feet.length ? regionTop(u.points, feet) : null;
      if (!top && !mitres) { prisms.push({ ...base, points: u.points, w0, w1 }); continue; }
      // under a wall's top (#266): cut, split and sloped as a member shape is, up to the top however high (#257); at
      // two or more walls, split on the mitres first, each part under its own wall's top (#274), whether or not it
      // lies in a member (#275, as the model's placed detail); at a single wall, under that wall's top (#275)
      const pieces = mitreParts(u.points, mitres).flatMap(({ points, wall }) => {
        const own = wall !== null ? mitres.walls?.[wall] : null;
        const t = own ? { planes: own.planes?.length ? own.planes : [{ c0: own.heightM, cx: 0, cy: 0 }], standing: own.standing ?? top?.standing ?? w1 } : top;
        // a part whose wall has no top, in no member, keeps extrusion_m, as the model leaves it
        if (!t) return [{ points, w0, w1 }];
        const under = topPieces(points, t.planes, t.standing);
        return slopedPrisms(under, w0, Math.max(w0, ...under.map((piece) => piece.high)));
      });
      const gone = `Region ${i}: the wall's top is at or below the datum here, so it is not drawn`;
      if (!pieces.length && !warnings.includes(gone)) warnings.push(gone);
      pieces.forEach((piece, k) => {
        prisms.push({ ...base, points: ccw(piece.points), w0: piece.w0, w1: piece.w1, ...(piece.topPlane ? { topPlane: piece.topPlane } : {}), ...(k ? { [PIECE]: k } : {}) });
      });
    }
  });

  // A stable id per prism, shared by every view of the model (the 3D pane and the 2D drawing select by it).
  // The further pieces of a member shape split by a sloping top are numbered after the first, not counted.
  let n = -1;
  for (const p of prisms) {
    if (p[PIECE]) { p.id = `item-${n}.${p[PIECE]}`; delete p[PIECE]; } else p.id = `item-${++n}`;
  }

  // A plan's cut height (cut_height_m). A section is always cut at w = 0, so it has none.
  const cutHeight = plane === 'plan' && Number.isFinite(detail.cut_height_m) && detail.cut_height_m >= 0 ? detail.cut_height_m : null;
  return { plane, extrusion, cutHeight, prisms, skipped, warnings, annotations: detail.annotations ?? [], clip: clipOf(detail), refLines: referenceLinesOf(detail), bounds: boundsOf(prisms.map((p) => p.points)) };
}

/** World position of a detail-space point and a w value (Z up in both planes). */
export function toWorld(plane, p, w) {
  return plane === 'plan' ? { x: p.x, y: p.y, z: w } : { x: p.x, y: -w, z: p.y };
}

/**
 * Clip planes in world space for a clip box, each as { normal: {x,y,z}, constant }. A point p is kept when
 * normal . p + constant >= 0 (the three.js convention). Detail x is world x in both views; detail y is world y in a
 * plan detail and world z in a section.
 */
export function clipWorldPlanes(plane, clip) {
  if (!clip) return [];
  const axis = (a) => (a === 'x' ? { x: 1, y: 0, z: 0 } : plane === 'plan' ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 });
  const out = [];
  const add = (a, value, sign) => {
    const n = axis(a);
    out.push({ normal: { x: n.x * sign + 0, y: n.y * sign + 0, z: n.z * sign + 0 }, constant: -sign * value + 0 });   // + 0 turns -0 into 0
  };
  if (clip.x_min_m !== undefined) add('x', clip.x_min_m, 1);
  if (clip.x_max_m !== undefined) add('x', clip.x_max_m, -1);
  if (clip.y_min_m !== undefined) add('y', clip.y_min_m, 1);
  if (clip.y_max_m !== undefined) add('y', clip.y_max_m, -1);
  return out;
}

/**
 * Cut a polygon (detail space) to the clip box with Sutherland-Hodgman, one box edge at a time. The clip only ever
 * bounds detail x and y, which lie in the polygon's own plane, so cutting the polygon gives a solid that is closed at
 * the cut (plane clipping would leave an open shell). Returns [] when nothing is left.
 */
export function clipPolygon(points, clip) {
  if (!clip) return points;
  const edges = [
    ['x', 1, clip.x_min_m], ['x', -1, clip.x_max_m], ['y', 1, clip.y_min_m], ['y', -1, clip.y_max_m],
  ].filter((e) => e[2] !== undefined);
  let pts = points;
  for (const [axis, sign, value] of edges) {
    const d = (p) => sign * (p[axis] - value);   // >= 0 is kept
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const da = d(a), db = d(b);
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
    }
    pts = out;
    if (pts.length < 3) return [];
  }
  return pts;
}

/**
 * Line segments for the 3D view, in world space: the reference lines (through the datum plane, w = 0) and the edges of
 * the clip box. Lines run across the model's extent, or across the clip box when there is one.
 * @returns {{ refs: Array<{ a, b, label, implicit }>, clipBox: Array<{ a, b }> }}
 */
export function guideSegments(model) {
  const b = model.bounds;
  if (!b || !model.prisms.length) return { refs: [], clipBox: [] };
  const pad = 0.1 * Math.max(b.maxU - b.minU, b.maxV - b.minV, 0.1);
  const c = model.clip ?? {};
  const x0 = c.x_min_m ?? b.minU - pad, x1 = c.x_max_m ?? b.maxU + pad;
  const y0 = c.y_min_m ?? b.minV - pad, y1 = c.y_max_m ?? b.maxV + pad;
  const w0 = Math.min(...model.prisms.map((p) => p.w0)), w1 = Math.max(...model.prisms.map((p) => p.w1));
  const W = (x, y, w) => toWorld(model.plane, { x, y }, w);
  const refs = (model.refLines ?? []).map((l) => ({
    label: l.label, implicit: l.implicit,
    a: l.axis === 'x' ? W(l.offset_m, y0, 0) : W(x0, l.offset_m, 0),
    b: l.axis === 'x' ? W(l.offset_m, y1, 0) : W(x1, l.offset_m, 0),
  }));
  const clipBox = [];
  if (model.clip) {
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = corners[i], [bx, by] = corners[(i + 1) % 4];
      clipBox.push({ a: W(ax, ay, w0), b: W(bx, by, w0) }, { a: W(ax, ay, w1), b: W(bx, by, w1) }, { a: W(ax, ay, w0), b: W(ax, ay, w1) });
    }
  }
  return { refs, clipBox };
}

/** Material ids used by a model, with how many prisms use each. */
export function materialsUsed(model) {
  const counts = new Map();
  for (const p of model.prisms) counts.set(p.materialId, (counts.get(p.materialId) ?? 0) + 1);
  return counts;
}

/** Junctions that reference the detail, with a short description of where. */
export function usagesOf(detailId, junctions) {
  return (junctions ?? [])
    .filter((j) => j.detail_id === detailId)
    .map((j) => ({
      id: j.id,
      description: j.description ?? '',
      axes: j.location?.axes ?? [],
      level: j.location?.level_id ?? null,
    }));
}

/**
 * Axonometric camera presets, looking at the model centre. Azimuth is clockwise from above, 0 = camera on the
 * -y side (looking north); offset from the target = (sin az cos el, -cos az cos el, sin el).
 */
export const AXO_VIEWS = {
  'iso-se': { label: 'Isometric SE', azimuth: 45, elevation: 35.264 },
  'iso-ne': { label: 'Isometric NE', azimuth: 135, elevation: 35.264 },
  'iso-nw': { label: 'Isometric NW', azimuth: 225, elevation: 35.264 },
  'iso-sw': { label: 'Isometric SW', azimuth: 315, elevation: 35.264 },
  'military': { label: 'Military (plan oblique)', azimuth: 45, elevation: 60 },
  'plan': { label: 'Plan', azimuth: 0, elevation: 89.9 },
  'front': { label: 'Front elevation', azimuth: 0, elevation: 0.1 },
};
