/**
 * aiMemberOverlaps.js — a design rule of the browser tier only (#294, from #279): a detail region that overlaps the
 * layers of a member (a profile drawn in the detail). The region-vs-region rule (regionOverlaps in aiRules.js) has a
 * Python twin; this one has none, since the members' layer polygons come from the JS member geometry
 * (buildMemberShapes, through buildCanvasModel, so the polygons are what the detail editor draws).
 *
 * The detail is judged on its own, as the detail editor shows it before a junction is chosen: parameters at their
 * defaults and each member at its profile's height (no wall tops, which depend on the junction: memberTops.js).
 *
 * Exempt, as the #279 decision has it (an item that sits in a layer on purpose is drawn on top and owns the overlap):
 *   - a region in a membrane material, and the part of a layer in a membrane material (a membrane laps over and
 *     through layers; regionOverlaps exempts membrane regions alike);
 *   - a region wholly inside the member (inside the union of its layers): an item drawn in the layer, eg a bracket;
 *     likewise a region wholly inside the drawn members together, eg a bracket set where a wall meets a floor;
 *   - a region with a priority other than 0: members have 0, so the author has said which solid owns the area, as
 *     regionOverlaps exempts two regions with different priorities;
 *   - the part of a layer in the region's own material: the region continues that layer;
 *   - a region that crosses the member: it covers the full thickness of every drawn layer and the layer runs on past
 *     it, ie an item passing through (a pipe through a floor, a coping or a roof across a wall's drawn top). On its
 *     own a detail draws a member to its profile's height or a default length, so a region across its end is not a
 *     drafting fault;
 *   - a reference member (draw: false, #250): it is outlined only and the regions it stands behind draw the build-up.
 *
 * Plain JSON in, no DOM. The member geometry imports three only for THREE.ShapeUtils (pure JS), so this runs under
 * Node as well as in the browser.
 */

import { buildCanvasModel } from '../detail-editor/canvasModel.js';
import { overlapArea } from './aiRules.js';
import { convexParts } from '../geometry/convexParts.js';

const OVERLAP_AREA = 1e-8;   // m² (0.01 mm²): as aiRules.js, less than this is a shared edge, not an overlap

const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a / 2);
}

function bbox(pts) {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const apart = (a, b) => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];

const THROUGH_TOL = 1e-6;   // m

/** The part of a convex polygon on the side f(x, y) >= 0 of a line (Sutherland-Hodgman, one edge). */
function clipHalf(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const fp = f(p), fq = f(q);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const u = fp / (fp - fq);
      out.push({ x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u });
    }
  }
  return out;
}

/**
 * The area of `poly` that no polygon of `cutters` covers, so that overlaps among the cutters are not counted twice.
 * Each convex part of the polygon loses each convex part of each cutter in turn: a convex P less a convex Q (counter-
 * clockwise) is the disjoint pieces P ∩ inside(e1..ek-1) ∩ outside(ek) over Q's edges ek.
 */
function areaOutside(poly, cutters) {
  let pieces = convexParts(poly) ?? [];
  for (const c of cutters) {
    for (const q of convexParts(c) ?? []) {
      const qb = bbox(q);
      const next = [];
      for (const piece of pieces) {
        if (apart(bbox(piece), qb)) { next.push(piece); continue; }
        let rest = piece;
        for (let k = 0; k < q.length && rest.length >= 3; k++) {
          const a = q[k], b = q[(k + 1) % q.length];
          const side = (p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);   // > 0 inside a ccw edge
          const outside = clipHalf(rest, (p) => -side(p));
          if (outside.length >= 3 && polyArea(outside) > 0) next.push(outside);
          rest = clipHalf(rest, side);
        }
      }
      pieces = next;
    }
  }
  return pieces.reduce((t, piece) => t + polyArea(piece), 0);
}

/** The direction a layer runs: the longest edge of its largest shape, as a unit vector. */
function runDirection(shapes) {
  const big = shapes.reduce((a, b) => (polyArea(b.points) > polyArea(a.points) ? b : a));
  let best = null, len = 0;
  big.points.forEach((p, i) => {
    const q = big.points[(i + 1) % big.points.length];
    const l = Math.hypot(q.x - p.x, q.y - p.y);
    if (l > len) { len = l; best = { x: (q.x - p.x) / l, y: (q.y - p.y) / l }; }
  });
  return best;
}

function interval(points, d) {
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { const t = p.x * d.x + p.y * d.y; lo = Math.min(lo, t); hi = Math.max(hi, t); }
  return [lo, hi];
}

/**
 * Whether a region passes through a member (a pipe through a floor, a duct through a wall, a frame in an opening):
 * across every drawn layer the region covers the layer's full thickness, and the layer runs on past it on both sides.
 * Measured on the layer's run direction and the one square to it.
 */
function passesThrough(regionPts, layers) {
  for (const shapes of layers.values()) {
    const d = runDirection(shapes);
    if (!d) return false;
    const n = { x: -d.y, y: d.x };
    const pts = shapes.flatMap((s) => s.points);
    const [l0, l1] = interval(pts, d), [r0, r1] = interval(regionPts, d);
    const [a0, a1] = interval(pts, n), [b0, b1] = interval(regionPts, n);
    if (!(l0 < r0 - THROUGH_TOL || l1 > r1 + THROUGH_TOL)) return false;   // the layer runs on past it
    if (!(b0 <= a0 + THROUGH_TOL && b1 >= a1 - THROUGH_TOL)) return false;  // the region spans the layer's thickness
  }
  return true;
}

/**
 * The overlaps of one detail's regions with its members' layers as [{ region, role, layer, name, profile, area }]:
 * region index, member role, layer key (its number in the profile), layer name ('' when unnamed), profile id and the
 * shared area in m² (summed over the layer's shapes: units and bed joints). Exemptions as the module header.
 * @param {object} detail
 * @param {Object<string, object>} profiles - by id
 * @param {Set<string>} membraneIds - membrane material ids
 */
export function memberOverlaps(detail, profiles, membraneIds) {
  if (!isDict(detail)) return [];
  const regions = Array.isArray(detail.geometry?.regions) ? detail.geometry.regions : [];
  if (!regions.length || !Array.isArray(detail.members) || !detail.members.length) return [];
  const model = buildCanvasModel(detail, { profiles: isDict(profiles) ? profiles : {} });

  // Member layer shapes by role, reference members left out
  const members = new Map();   // role -> { profile, shapes: [{ layer, materialId, points, box }] }
  // the canvas lists shapes in paint order: members are taken in the detail's order, regions by index
  const roles = detail.members.map((m) => m?.role);
  const layerShapes = model.primitives.filter((p) => p.kind === 'member-layer').sort((a, b) => roles.indexOf(a.ref.role) - roles.indexOf(b.ref.role));
  for (const p of layerShapes) {
    if (p.reference || p.points.length < 3) continue;
    const role = p.ref.role;
    if (!members.has(role)) {
      const m = detail.members.find((x) => x?.role === role);
      members.set(role, { profile: m?.profile_id, shapes: [] });
    }
    members.get(role).shapes.push({ layer: p.ref.layer, materialId: p.materialId, points: p.points, box: bbox(p.points) });
  }

  /** A member's shapes by layer index. */
  const layersOf = (shapes) => {
    const m = new Map();
    for (const s of shapes) { if (!m.has(s.layer)) m.set(s.layer, []); m.get(s.layer).push(s); }
    return m;
  };

  const out = [];
  for (const p of model.primitives.filter((q) => q.kind === 'region').sort((a, b) => a.ref.index - b.ref.index)) {
    if (p.points.length < 3) continue;
    const ri = p.ref.index;
    const region = regions[ri];
    if (!isDict(region) || p.points.some((q) => !Number.isFinite(q.x) || !Number.isFinite(q.y))) continue;
    if (typeof region.material_id === 'string' && membraneIds.has(region.material_id)) continue;
    if ((Number.isInteger(region.priority) ? region.priority : 0) !== 0) continue;
    const box = bbox(p.points);
    const found = [];
    const near = [];   // the member shapes the region touches
    for (const [role, { profile, shapes }] of members) {
      const byLayer = new Map();   // layer index -> area shared with shapes in another material, not a membrane
      const touched = [];
      for (const s of shapes) {
        if (apart(box, s.box)) continue;
        const shared = overlapArea(p.points, s.points);
        if (shared <= 0) continue;
        touched.push(s.points);
        if (s.materialId === region.material_id || membraneIds.has(s.materialId)) continue;
        byLayer.set(s.layer, (byLayer.get(s.layer) ?? 0) + shared);
      }
      if (!touched.length) continue;
      near.push(...touched);
      if (![...byLayer.values()].some((a) => a > OVERLAP_AREA)) continue;
      if (areaOutside(p.points, touched) <= OVERLAP_AREA) continue;   // wholly inside the member: an item in its layer
      if (byLayer.size && passesThrough(p.points, layersOf(shapes))) continue;   // crosses it: passes through or caps it
      for (const [li, shared] of [...byLayer].sort((a, b) => a[0] - b[0])) {
        if (shared <= OVERLAP_AREA) continue;
        const layer = profiles?.[profile]?.assembly?.[li] ?? {};
        found.push({ region: ri, role, layer: layer.layer ?? li + 1, name: typeof layer.name === 'string' ? layer.name : '', profile, area: shared });
      }
    }
    // wholly inside the members together: an item set in the build-up where they meet, eg a bracket from wall to floor
    if (found.length && areaOutside(p.points, near) > OVERLAP_AREA) out.push(...found);
  }
  return out;
}

const roundMm2 = (m2) => (Math.round(m2 * 1e6 * 10) / 10).toFixed(1);
const layerLabel = (o) => (o.name ? `${o.layer} "${o.name}"` : String(o.layer));

/**
 * A detail region should not cover a member's layers (#294): the drawing shows only one of them and quantities count
 * the shared area twice. One warning per region and member, naming the layers. `b` as checkRules in aiRules.js
 * receives it: b.details, b.profiles, b.materials by id. A detail whose data cannot be read is skipped; the first
 * tier reports it.
 */
export function checkMemberOverlaps(b, add) {
  const materials = isDict(b?.materials) ? b.materials : {};
  const profiles = isDict(b?.profiles) ? b.profiles : {};
  const details = isDict(b?.details) ? b.details : {};
  const membrane = new Set(Object.keys(materials).filter((mid) => materials[mid]?.category === 'membrane'));
  for (const did of Object.keys(details).sort()) {
    let found;
    try {
      found = memberOverlaps(details[did], profiles, membrane);
    } catch {
      continue;   // malformed data the first tier reports
    }
    const groups = new Map();   // "region|role" -> overlaps, in the order found
    for (const o of found) {
      const k = `${o.region}|${o.role}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(o);
    }
    for (const list of groups.values()) {
      const { region, role, profile } = list[0];
      const total = list.reduce((t, o) => t + o.area, 0);
      const what = list.length === 1 ? `layer ${layerLabel(list[0])}` : `layers ${list.map(layerLabel).join(', ')}`;
      add('region-member-overlap', `details/${did}.json`,
        `region ${region} (${details[did].geometry.regions[region].material_id}) overlaps ${what} of member "${role}" (profile "${profile}") by ${roundMm2(total)} mm²`,
        `/geometry/regions/${region}`);
    }
  }
}
