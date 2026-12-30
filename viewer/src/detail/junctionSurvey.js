/**
 * junctionSurvey.js (#129)
 *
 * Finds where walls meet (L corners, T junctions, crossings, straight joints), where
 * one wall stands on another (stacked, #310) and where walls meet slabs (wall on
 * slab, slab on wall, slab edge at a wall; #310), gives every junction a type key
 * and groups the junctions by that key, so a detail can be modelled once and
 * applied to every matching location. Slabs sharing a boundary path and stacked
 * without a gap are one floor build-up, with one junction per wall (#345).
 * A slab with edge slopes is pitched: walls meet it at the height of the roof (#371).
 *
 * The rules are fixed by fixtures/junction-survey/README.md, which a Python twin
 * (ifc-tools/src/oebf/junction_survey.py) also follows: keep the two identical.
 * Pure: no DOM, no three.js. Inputs are never mutated.
 *
 * Elements: `{ id, ifc_type, profile_id, points: [{x, y, z}] }`, where `points`
 * is the path's polyline of segment end points (see `pathPolyline`). A slab or
 * roof also has `elevation_m` (its top) and `thickness_m`; its points are its boundary,
 * and `boundary_path_id` (optional) names that boundary's path. A slab may also
 * have `edge_slopes_deg` and a wall `top_attach` (#371).
 * Profiles: `{ [id]: { width, height } }`, height being the profile's height_limit_m.
 */

import { elementKind } from './elementKind.js';
import { faceGradient, hasEdgeSlopes, roofFaces } from '../geometry/roofSlopes.js';
import { MEET_TOLERANCE_M } from './meetTolerance.js';
import { DEFAULT_WALL_HEIGHT_M } from '../loader/loadProfile.js';

/** Base tolerance, metres. */
export const TOL = MEET_TOLERANCE_M;
/** The largest gap between a lower element's top and an upper one's base for them to count as stacked (a floor zone). */
export const STACK_GAP_M = 0.6;
/** The largest gap between two layers on one boundary path for them to belong to one build-up (#345). */
export const BUILDUP_GAP_M = 0.001;

const STRAIGHT_DEG = 175;
const PARALLEL_EPS = 1e-9;
const RUN_DEG = 5;
const SAMPLE_M = 0.1;

const TOPOLOGY_NAME = {
  L: 'L corner', T: 'T junction', X: 'crossing', I: 'straight joint',
  S: 'stacked junction', ON: 'wall on slab', UNDER: 'slab on wall', EDGE: 'slab edge at wall',
};
/** Topologies whose key keeps the elements' order (joined with '>'). */
const ORDERED = new Set(['T', 'S', 'ON', 'UNDER', 'EDGE']);
const SECTION = new Set(['S', 'ON', 'UNDER', 'EDGE']);
const PLAN = new Set(['L', 'T', 'X', 'I']);

/** 'plan', 'section' or null: the kind of detail a junction of this topology wants. */
export function topologyPlane(topology) {
  return PLAN.has(topology) ? 'plan' : SECTION.has(topology) ? 'section' : null;
}

/**
 * A path's polyline of segment end points (an arc counts as its chord).
 * @param {{ segments: Array<{ start?: object, end?: object, points?: object[] }> }} pathData
 * @returns {Array<{x: number, y: number, z: number}>}
 */
export function pathPolyline(pathData) {
  const segs = pathData?.segments ?? [];
  const pt = (p) => ({ x: p.x, y: p.y, z: p.z ?? 0 });
  const out = [];
  for (const s of segs) {
    const start = s.start ?? s.points?.[0];
    const end = s.end ?? s.points?.at(-1);
    if (!start || !end) continue;
    if (out.length === 0) out.push(pt(start));
    out.push(pt(end));
  }
  return out;
}

/**
 * A slab's `edge_slopes_deg` as a survey element takes it (#371): left out when its boundary path has a segment that is
 * not a line, as the slab is then drawn flat.
 */
export function surveyRoofFields(slab, pathData) {
  return hasEdgeSlopes(slab) && !(pathData?.segments ?? []).some((s) => s.type !== 'line')
    ? { edge_slopes_deg: slab.edge_slopes_deg } : {};
}

const isWall = (el) => elementKind(el) === 'wall';
const isUpright = (el) => ['wall', 'column'].includes(elementKind(el)) && usable(el);
const usable = (el) => Array.isArray(el?.points) && el.points.length >= 2;
const baseLevel = (el) => Math.min(...el.points.map((p) => p.z ?? 0));
const halfWidth = (el, profiles) => {
  const w = profiles?.[el?.profile_id]?.width;
  return typeof w === 'number' && Number.isFinite(w) ? w / 2 : 0;
};
const height = (el, profiles) => {
  const h = profiles?.[el?.profile_id]?.height;
  return typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : DEFAULT_WALL_HEIGHT_M;
};
const topLevel = (el, profiles) => baseLevel(el) + height(el, profiles);

/** A slab's (or roof's) closed boundary, or null when it is not a usable slab-like element. */
export function slabBoundary(el) {
  const k = elementKind(el);
  if ((k !== 'slab' && k !== 'roof') || typeof el.thickness_m !== 'number' || !Array.isArray(el.points)) return null;
  const pts = el.points.slice();
  if (pts.length > 1 && pts[0].x === pts.at(-1).x && pts[0].y === pts.at(-1).y) pts.pop();
  return pts.length >= 3 ? pts : null;
}
const slabTop = (s) => (typeof s.elevation_m === 'number' ? s.elevation_m : 0);
const slabBottom = (s) => slabTop(s) - s.thickness_m;
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const planLength = (el) => {
  let len = 0;
  for (let i = 1; i < el.points.length; i++) len += dist(el.points[i - 1], el.points[i]);
  return len;
};
const round6 = (v) => Math.round(v * 1e6) / 1e6 + 0; // `+ 0` turns -0 into 0
const round5 = (deg) => Math.round(deg / 5) * 5 + 0;
const unit = (dx, dy) => {
  const l = Math.hypot(dx, dy);
  return l > 0 ? { x: dx / l, y: dy / l } : { x: 0, y: 0 };
};
const cross = (u, v) => u.x * v.y - u.y * v.x;
const segments = (el) => el.points.slice(1).map((q, i) => [el.points[i], q]);

/** Angle between two directions, degrees 0..180. */
function angleBetween(u, v) {
  const c = Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y));
  return (Math.acos(c) * 180) / Math.PI;
}

/** Acute angle between the lines of two segments, degrees 0..90. */
function acuteAngle([p1, p2], [q1, q2]) {
  const u = unit(p2.x - p1.x, p2.y - p1.y), v = unit(q2.x - q1.x, q2.y - q1.y);
  return (Math.acos(Math.min(1, Math.abs(u.x * v.x + u.y * v.y))) * 180) / Math.PI;
}

const longer = (a, b) => (planLength(b) > planLength(a) ? b : a);
const point = (x, y, z) => ({ x: round6(x), y: round6(y), z: round6(z) });

function endToEnd(a, b, tol) {
  const ends = (el) => [
    { p: el.points[0], next: el.points[1] },
    { p: el.points.at(-1), next: el.points.at(-2) },
  ];
  let best = null;
  for (const ea of ends(a)) {
    for (const eb of ends(b)) {
      const d = dist(ea.p, eb.p);
      if (!best || d < best.d) best = { d, ea, eb };
    }
  }
  if (best.d > tol) return null;

  const { ea, eb } = best;
  const ua = unit(ea.next.x - ea.p.x, ea.next.y - ea.p.y);
  const ub = unit(eb.next.x - eb.p.x, eb.next.y - eb.p.y);
  const theta = angleBetween(ua, ub);
  const topology = theta >= STRAIGHT_DEG ? 'I' : 'L';

  let x, y;
  const c = cross(ua, ub);
  if (Math.abs(c) < PARALLEL_EPS) {
    x = (ea.p.x + eb.p.x) / 2;
    y = (ea.p.y + eb.p.y) / 2;
  } else {
    // ea.p + s * ua = eb.p + t * ub
    const s = cross({ x: eb.p.x - ea.p.x, y: eb.p.y - ea.p.y }, ub) / c;
    x = ea.p.x + s * ua.x;
    y = ea.p.y + s * ua.y;
  }
  return {
    topology,
    elements: [a.id, b.id],
    priority: [longer(a, b).id],
    point: point(x, y, baseLevel(a)),
    angle_deg: round5(theta),
  };
}

function endOnSegment(a, b, tol) {
  const tries = [[b, a], [a, b]]; // [branch, through]: B's ends first, then A's
  for (const [branch, through] of tries) {
    for (const e of [branch.points[0], branch.points.at(-1)]) {
      for (const seg of segments(through)) {
        const [s0, s1] = seg;
        const dx = s1.x - s0.x, dy = s1.y - s0.y;
        const len2 = dx * dx + dy * dy;
        if (len2 === 0) continue;
        const t = ((e.x - s0.x) * dx + (e.y - s0.y) * dy) / len2;
        if (t < 0 || t > 1) continue;
        const proj = { x: s0.x + t * dx, y: s0.y + t * dy };
        if (dist(proj, s0) <= tol || dist(proj, s1) <= tol) continue;
        if (dist(proj, e) > tol) continue;
        const branchSeg = segments(branch).find(([p, q]) => p === e || q === e) ?? segments(branch)[0];
        return {
          topology: 'T',
          elements: [through.id, branch.id],
          priority: [through.id],
          point: point(proj.x, proj.y, baseLevel(through)),
          angle_deg: round5(acuteAngle(seg, branchSeg)),
        };
      }
    }
  }
  return null;
}

function crossing(a, b) {
  for (const sa of segments(a)) {
    for (const sb of segments(b)) {
      const [p, p2] = sa, [q, q2] = sb;
      const r = { x: p2.x - p.x, y: p2.y - p.y };
      const s = { x: q2.x - q.x, y: q2.y - q.y };
      const den = cross(r, s);
      if (Math.abs(den) < 1e-12) continue;   // parallel
      const qp = { x: q.x - p.x, y: q.y - p.y };
      const t = cross(qp, s) / den;
      const u = cross(qp, r) / den;
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
      return {
        topology: 'X',
        elements: [a.id, b.id],
        priority: [longer(a, b).id],
        point: point(p.x + t * r.x, p.y + t * r.y, baseLevel(a)),
        angle_deg: round5(acuteAngle(sa, sb)),
      };
    }
  }
  return null;
}

/**
 * Whether segment v shares a run with the reference segment u (README "Shared run"):
 * the run's point on u, or null.
 */
function sharedRun([p0, p1], [q0, q1], tol) {
  if (acuteAngle([p0, p1], [q0, q1]) > RUN_DEG) return null;
  const L = dist(p0, p1);
  if (L === 0) return null;
  const d = unit(p1.x - p0.x, p1.y - p0.y);
  const tq0 = (q0.x - p0.x) * d.x + (q0.y - p0.y) * d.y;
  const tq1 = (q1.x - p0.x) * d.x + (q1.y - p0.y) * d.y;
  const lo = Math.max(0, Math.min(tq0, tq1));
  const hi = Math.min(L, Math.max(tq0, tq1));
  if (hi - lo <= TOL) return null;
  const m = { x: p0.x + (d.x * (lo + hi)) / 2, y: p0.y + (d.y * (lo + hi)) / 2 };
  const v = unit(q1.x - q0.x, q1.y - q0.y);
  if (Math.abs(cross(v, { x: m.x - q0.x, y: m.y - q0.y })) > tol) return null;
  return m;
}

/** The point of the segment (a, b) nearest to p, in plan. */
function nearestOnSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return { x: a.x + t * dx, y: a.y + t * dy };
}
const distToSegment = (p, a, b) => dist(p, nearestOnSegment(p, a, b));

/** Even-odd point in polygon (README "Wall over a slab"). */
function inside(p, poly) {
  let inn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inn = !inn;
  }
  return inn;
}

/** The roof faces of a slab's boundary, or null when it is flat or its slopes give no roof (README "Pitched slabs"). */
function facesOf(slab) {
  if (!hasEdgeSlopes(slab)) return null;
  const pts = slabBoundary(slab);
  const segs = pts.map((p, i) => ({ type: 'line', start: p, end: pts[(i + 1) % pts.length] }));
  return roofFaces(slab, { segments: segs }).faces ?? null;
}

/** The roof's height above the eaves at p: the plane of the face nearest in plan, at p held to that face. */
function riseAt(faces, p) {
  if (!faces) return 0;
  let best = null;
  for (const { poly } of faces) {
    let q = p, d = 0;
    if (!inside(p, poly)) {
      d = Infinity;
      poly.forEach((a, i) => {
        const c = nearestOnSegment(p, a, poly[(i + 1) % poly.length]);
        if (dist(p, c) < d) { d = dist(p, c); q = c; }
      });
    }
    if (best && d >= best.d - 1e-9) continue;
    const g = faceGradient(poly);
    best = { d, rise: poly[0].rise + g.x * (q.x - poly[0].x) + g.y * (q.y - poly[0].y) };
  }
  return best.rise;
}

/** The wall's length over a slab boundary, the covered samples and the middle one (README "Wall over a slab"). */
function coverage(wall, poly, tol) {
  const edges = poly.map((p, i) => [p, poly[(i + 1) % poly.length]]);
  const covered = [];
  let length = 0;
  for (const [a, b] of segments(wall)) {
    const len = dist(a, b);
    const n = Math.max(1, Math.ceil(len / SAMPLE_M));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (inside(p, poly) || edges.some(([e0, e1]) => distToSegment(p, e0, e1) <= tol)) {
        covered.push({ ...p, len: len / n });
        length += len / n;
      }
    }
  }
  return { length, samples: covered, point: covered[Math.floor(covered.length / 2)] ?? null };
}

function stacked(a, b, profiles) {
  const [lower, upper] = baseLevel(b) < baseLevel(a) ? [b, a] : [a, b];
  const gap = baseLevel(upper) - topLevel(lower, profiles);
  if (gap < -TOL || gap > STACK_GAP_M) return null;
  const tol = TOL + Math.max(halfWidth(lower, profiles), halfWidth(upper, profiles));
  for (const u of segments(lower)) {
    for (const v of segments(upper)) {
      const m = sharedRun(u, v, tol);
      if (!m) continue;
      return {
        topology: 'S',
        elements: [lower.id, upper.id],
        priority: [lower.id],
        point: point(m.x, m.y, topLevel(lower, profiles)),
        angle_deg: null,
      };
    }
  }
  return null;
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Groups usable slab-like elements into build-ups (README "Floor build-ups"). A build-up is
 * `{ id (its lowest), layers (highest first), poly and faces (the first layer's), top, bottom, main (the thickest) }`.
 * Layers have the same boundary path and the same effective slopes (#371); top and bottom are those at the eaves.
 */
export function buildUps(slabs) {
  const byPath = new Map();
  for (const s of slabs) {
    // without a path id, a build-up of its own; a flat slab and a pitched one on one boundary are not one build-up
    const key = s.boundary_path_id ? JSON.stringify([s.boundary_path_id, facesOf(s) ? s.edge_slopes_deg : null]) : s;
    if (!byPath.has(key)) byPath.set(key, []);
    byPath.get(key).push(s);
  }
  const stacks = [];
  for (const group of byPath.values()) {
    group.sort((a, b) => slabTop(b) - slabTop(a) || byId(a, b));
    let stack = null;
    for (const s of group) {
      if (stack && stack.bottom - slabTop(s) <= BUILDUP_GAP_M) {
        stack.layers.push(s);
        stack.bottom = Math.min(stack.bottom, slabBottom(s));
      } else {
        stack = { layers: [s], bottom: slabBottom(s) };
        stacks.push(stack);
      }
    }
  }
  return stacks.map(({ layers, bottom }) => ({
    id: layers.map((l) => l.id).sort()[0],
    layers,
    poly: slabBoundary(layers[0]),
    faces: facesOf(layers[0]),
    top: slabTop(layers[0]),
    bottom,
    main: layers.reduce((m, l) => (l.thickness_m > m.thickness_m ? l : m)),
  }));
}

/** A wall against a build-up: the junction and its named layer's id, or null. */
function wallAndSlab(wall, { layers, poly, faces, top: slabsTop, bottom: slabsBottom, main }, profiles) {
  const tol = TOL + halfWidth(wall, profiles);
  const base = baseLevel(wall), top = topLevel(wall, profiles);
  const result = (topology, priority, named, p, z) => ({
    junction: {
      topology, elements: [wall.id, ...layers.map((l) => l.id)], priority: [priority.id], point: point(p.x, p.y, z), angle_deg: null,
    },
    named: named.id,
  });
  let over;
  const covered = () => (over ??= coverage(wall, poly, tol));
  const nearest = (level, of) => layers.reduce((m, l) => (Math.abs(of(l) - level) < Math.abs(of(m) - level) ? l : m));
  // The covered samples where `level` meets the bearing face (at `face` on the eaves) and is no nearer to the build-up's
  // other face: the middle one, when their length is over TOL and at least half the covered length (#371)
  const meets = (level, face, other) => {
    const fits = (rise) => Math.abs(level - face - rise) <= TOL && Math.abs(level - face - rise) <= Math.abs(level - other - rise);
    if (!faces && !fits(0)) return null;   // flat: every sample alike
    const { length, samples } = covered();
    const met = faces ? samples.filter((p) => fits(riseAt(faces, p))) : samples;
    const metLength = met.reduce((sum, p) => sum + p.len, 0);
    return length > TOL && metLength > TOL && metLength >= length / 2 - 1e-9 ? met[Math.floor(met.length / 2)] : null;
  };
  // the bearing layer is chosen at the middle covered sample
  const midRise = faces && covered().point ? riseAt(faces, covered().point) : 0;

  // ON: standing on the bearing layer, and no nearer to the build-up's underside than to it
  const on = nearest(base - midRise, slabTop);
  const onAt = meets(base, slabTop(on), slabsBottom);
  if (onAt) return result('ON', on, on, onAt, slabTop(on) + riseAt(faces, onAt));
  // UNDER: the bearing layer on the wall; a wall run up to the finished level is EDGE instead. A wall whose top is
  // attached to a layer of a pitched build-up is under it, whatever its height
  const attached = faces ? layers.find((l) => l.id === wall.top_attach) : undefined;
  const under = attached ?? nearest(top - midRise, slabBottom);
  const underAt = attached ? (covered().length > TOL ? covered().point : null) : meets(top, slabBottom(under), slabsTop);
  if (underAt) return result('UNDER', under, under, underAt, slabBottom(under) + riseAt(faces, underAt));
  // EDGE: the heights are compared at the run's point, so a later run may qualify on a pitch
  const edges = poly.map((p, i) => [p, poly[(i + 1) % poly.length]]);
  for (const u of segments(wall)) {
    for (const v of edges) {
      const m = sharedRun(u, v, tol);
      if (!m) continue;
      const rise = riseAt(faces, m);
      if (slabsBottom + rise <= top + TOL && slabsTop + rise >= base - TOL) return result('EDGE', wall, main, m, slabsTop + rise);
    }
  }
  return null;
}

/** As `classifyPair`, for elements or build-ups: `{ junction, named }` (the named layer of a section junction) or null. */
function meet(a, b, profiles) {
  if (!a || !b) return null;
  const plain = (junction) => junction && { junction };
  if (isUpright(a) && isUpright(b)) {
    const overlap = Math.min(topLevel(a, profiles), topLevel(b, profiles)) - Math.max(baseLevel(a), baseLevel(b));
    if (overlap >= Math.min(height(a, profiles), height(b, profiles)) / 2) {
      if (!isWall(a) || !isWall(b)) return null;   // plan junctions are between walls
      const tol = TOL + Math.max(halfWidth(a, profiles), halfWidth(b, profiles));
      return plain(endToEnd(a, b, tol) ?? endOnSegment(a, b, tol) ?? crossing(a, b));
    }
    return plain(stacked(a, b, profiles));
  }
  for (const [w, s] of [[a, b], [b, a]]) {
    if (isWall(w) && usable(w)) {
      const stack = s.layers ? s : slabBoundary(s) ? buildUps([s])[0] : null;
      if (stack) return wallAndSlab(w, stack, profiles);
    }
  }
  return null;
}

/**
 * Classifies how two elements meet (README "Classifying a pair"): plan junctions between walls
 * at the same level, stacked walls or columns, and walls meeting slabs (one slab being a build-up
 * of one layer). Null when they do not meet. The "existing junction" skip is the caller's business.
 * @returns {{ topology: 'L'|'T'|'X'|'I'|'S'|'ON'|'UNDER'|'EDGE', elements: string[], priority: string[], point: {x, y, z}, angle_deg: number|null }|null}
 */
export function classifyPair(a, b, profiles) {
  return meet(a, b, profiles)?.junction ?? null;
}

/** A junction's first two elements classified, a slab standing for its build-up among the slabs listed. */
function meetListed(ids, els, profiles) {
  const stacks = buildUps([...new Set(ids)].map((id) => els.get(id)).filter((e) => e && slabBoundary(e)));
  const [a, b] = ids.slice(0, 2).map((id) => stacks.find((s) => s.layers.some((l) => l.id === id)) ?? els.get(id));
  return meet(a, b, profiles);
}

/**
 * `classifyPair` for a junction's elements (README "Type key"): the first two ids are classified, a
 * slab-like one standing for its build-up among the slabs listed in `ids`.
 * @param {string[]} ids
 * @param {Map<string, object>|object[]} elementsById
 */
export function classifyJunction(ids, elementsById, profiles) {
  return meetListed(ids ?? [], toMap(elementsById), profiles)?.junction ?? null;
}

const pairKey = (x, y) => (x < y ? `${x}\u0000${y}` : `${y}\u0000${x}`);
const toMap = (elements) =>
  elements instanceof Map ? elements : new Map((elements ?? []).map((e) => [e.id, e]));

/**
 * The type key of a junction (README "Type key").
 * @param {object} junction
 * @param {{ elementsById: Map<string, object>|object[], profiles: object }} ctx
 */
export function junctionKey(junction, ctx = {}) {
  const els = toMap(ctx.elementsById ?? ctx.elements);
  const ids = junction.elements ?? [];
  const members = ids.map((id) => els.get(id));
  const found = meetListed(ids, els, ctx.profiles);   // the junction's own order; the level tests apply
  const c = found?.junction;
  const topology = c?.topology ?? '?';
  const angle = c && c.angle_deg != null ? String(c.angle_deg) : '-';

  const kinds = members.map((m) => elementKind(m)).sort().join('+');

  // the first two elements as classified, a build-up giving its named layer
  const pair = found?.named ? [c.elements[0], found.named] : c?.elements ?? ids.slice(0, 2);
  const names = [0, 1].map((i) => els.get(pair[i])?.profile_id || '-');
  const profiles = ORDERED.has(c?.topology) ? names.join('>') : names.sort().join('+');
  return `${topology}:${kinds}:${profiles}:${angle}`;
}

/**
 * Detects the junctions not already in the bundle (README "Candidates" to "Results").
 * @param {{ elements: object[], profiles: object, junctions?: object[], usedIds?: Iterable<string> }} input
 * @returns {Array<{ id, topology, elements, priority, point, angle_deg, key, entity }>}
 */
export function detectJunctions({ elements, profiles, junctions = [], usedIds = [] }) {
  const all = elements instanceof Map ? [...elements.values()] : elements ?? [];
  const candidates = [...all.filter(isUpright), ...buildUps(all.filter(slabBoundary))].sort(byId);
  const idsOf = (c) => (c.layers ? c.layers.map((l) => l.id) : [c.id]);
  const existing = new Set();
  for (const j of junctions) {
    const ids = j.elements ?? [];
    for (let i = 0; i < ids.length; i++) {
      for (let k = i + 1; k < ids.length; k++) existing.add(pairKey(ids[i], ids[k]));
    }
  }
  const used = new Set([...junctions.map((j) => j.id), ...usedIds]);
  const counters = {};
  const nextId = (topology) => {
    const t = topology.toLowerCase();
    let n = counters[t] ?? 1;
    while (used.has(`junction-${t}-${n}`)) n++;
    counters[t] = n + 1;
    const id = `junction-${t}-${n}`;
    used.add(id);
    return id;
  };

  const ctx = { elementsById: toMap(elements), profiles };
  const out = [];
  for (let i = 0; i < candidates.length; i++) {
    for (let k = i + 1; k < candidates.length; k++) {
      const a = candidates[i], b = candidates[k];
      if (idsOf(a).some((x) => idsOf(b).some((y) => existing.has(pairKey(x, y))))) continue;
      const found = meet(a, b, profiles);
      if (!found) continue;
      const c = found.junction;
      const layers = c.elements.length - 1;
      const id = nextId(c.topology);
      const entity = {
        $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json',
        id,
        type: 'Junction',
        description: `Detected ${TOPOLOGY_NAME[c.topology]} between ${c.elements[0]} and ${found.named ?? c.elements[1]}`
          + `${layers > 1 ? ` in a build-up of ${layers} slabs` : ''}${SECTION.has(c.topology) ? ' (section detail)' : ''}`,
        elements: [...c.elements],
        rule: 'butt',
        priority: [...c.priority],
        trim_method: 'none',
      };
      out.push({ id, ...c, key: junctionKey(entity, ctx), entity });
    }
  }
  return out;
}

/**
 * Groups junctions by type key (README "Survey").
 * @param {object[]} junctions existing and/or detected junction entities
 * @param {{ elements: object[]|Map, profiles: object }} ctx
 */
export function surveyJunctions(junctions, { elements, profiles } = {}) {
  const ctx = { elementsById: toMap(elements), profiles };
  const groups = new Map();
  for (const j of junctions ?? []) {
    const key = junctionKey(j, ctx);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(j);
  }
  const out = [...groups].map(([key, js]) => {
    const [topology, kinds, profs, angle] = key.split(':');
    return {
      key,
      topology,
      plane: topologyPlane(topology),
      kinds: kinds.split('+'),
      profiles: profs.split(ORDERED.has(topology) ? '>' : '+'),
      angle_deg: angle === '-' ? null : Number(angle),
      junction_ids: js.map((j) => j.id).sort(),
      with_detail: js.filter((j) => j.detail_id).length,
      detail_ids: [...new Set(js.map((j) => j.detail_id).filter(Boolean))].sort(),
    };
  });
  out.sort((a, b) => b.junction_ids.length - a.junction_ids.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

/** A human label for a survey group. */
export function typeLabel(group) {
  const [p1, p2] = group.profiles ?? [];
  const angle = group.angle_deg != null ? `, ${group.angle_deg}°` : '';
  switch (group.topology) {
    case 'T': return `T junction: ${p1} (through) and ${p2}${angle}`;
    case 'L': return `L corner: ${p1} and ${p2}${angle}`;
    case 'I': return `Straight joint: ${p1} and ${p2}`;
    case 'X': return `Crossing: ${p1} and ${p2}${angle}`;
    case 'S': return `Stacked (section): ${p2} on ${p1}`;
    case 'ON': return `Wall on slab (section): ${p1}${p2 && p2 !== '-' ? ` on ${p2}` : ''}`;
    case 'UNDER': return `Slab on wall (section): ${p1}${p2 && p2 !== '-' ? ` under ${p2}` : ''}`;
    case 'EDGE': return `Slab edge at wall (section): ${p1}${p2 && p2 !== '-' ? ` and ${p2}` : ''}`;
    default: {
      const kinds = (group.kinds ?? []).filter(Boolean).join(' + ') || 'no elements';
      const profs = (group.profiles ?? []).filter((x) => x && x !== '-');
      return `Unclassified: ${kinds}${profs.length ? ` (${profs.join(', ')})` : ''}`;
    }
  }
}

/**
 * The junction entities to rewrite so that a group uses a detail: copies with
 * `detail_id` set, for those without a detail (or all of them with `overwrite`).
 * Junctions already on that detail are left out.
 */
export function assignDetailToGroup(junctions, group, detailId, { overwrite = false } = {}) {
  const ids = new Set(group?.junction_ids ?? []);
  return (junctions ?? [])
    .filter((j) => ids.has(j.id) && j.detail_id !== detailId && (overwrite || !j.detail_id))
    .map((j) => ({ ...j, detail_id: detailId }));
}
