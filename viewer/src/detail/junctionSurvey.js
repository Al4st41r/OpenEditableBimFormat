/**
 * junctionSurvey.js (#129)
 *
 * Finds where walls meet (L corners, T junctions, crossings, straight joints),
 * gives every junction a type key and groups the junctions by that key, so a
 * detail can be modelled once and applied to every matching location.
 *
 * The rules are fixed by fixtures/junction-survey/README.md, which a Python twin
 * (ifc-tools/src/oebf/junction_survey.py) also follows: keep the two identical.
 * Pure: no DOM, no three.js. Inputs are never mutated.
 *
 * Elements: `{ id, ifc_type, profile_id, points: [{x, y, z}] }`, where `points`
 * is the path's polyline of segment end points (see `pathPolyline`).
 * Profiles: `{ [id]: { width } }`.
 */

import { elementKind } from './detailUsage.js';
import { MEET_TOLERANCE_M } from './junctionPosition.js';

/** Base tolerance, metres. */
export const TOL = MEET_TOLERANCE_M;

const STRAIGHT_DEG = 175;
const PARALLEL_EPS = 1e-9;

const TOPOLOGY_NAME = { L: 'L corner', T: 'T junction', X: 'crossing', I: 'straight joint' };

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

const isWall = (el) => elementKind(el) === 'wall';
const usable = (el) => Array.isArray(el?.points) && el.points.length >= 2;
const baseLevel = (el) => Math.min(...el.points.map((p) => p.z ?? 0));
const halfWidth = (el, profiles) => {
  const w = profiles?.[el?.profile_id]?.width;
  return typeof w === 'number' && Number.isFinite(w) ? w / 2 : 0;
};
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
 * Classifies how two walls meet (README rules 1, 3, 5, 6, 7): null when either
 * is not a wall or they do not meet. The "existing junction" skip is the caller's business.
 * @returns {{ topology: 'L'|'T'|'X'|'I', elements: string[], priority: string[], point: {x, y, z}, angle_deg: number }|null}
 */
export function classifyPair(a, b, profiles) {
  if (!isWall(a) || !isWall(b) || !usable(a) || !usable(b)) return null;
  if (Math.abs(baseLevel(a) - baseLevel(b)) > TOL) return null;
  const tol = TOL + Math.max(halfWidth(a, profiles), halfWidth(b, profiles));
  return endToEnd(a, b, tol) ?? endOnSegment(a, b, tol) ?? crossing(a, b);
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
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
  const [a, b] = members;

  const c = classifyPair(a, b, ctx.profiles);   // the junction's own order; the base-level skip applies
  const topology = c?.topology ?? '?';
  const angle = c ? String(c.angle_deg) : '-';

  const kinds = members.map((m) => elementKind(m)).sort().join('+');

  let profiles;
  if (c?.topology === 'T') {
    profiles = c.elements.map((id) => els.get(id)?.profile_id || '-').join('>');
  } else {
    profiles = [a, b].map((m) => m?.profile_id || '-').sort().join('+');
  }
  return `${topology}:${kinds}:${profiles}:${angle}`;
}

/**
 * Detects the wall-to-wall junctions not already in the bundle (README rules 1 to 9).
 * @param {{ elements: object[], profiles: object, junctions?: object[], usedIds?: Iterable<string> }} input
 * @returns {Array<{ id, topology, elements, priority, point, angle_deg, key, entity }>}
 */
export function detectJunctions({ elements, profiles, junctions = [], usedIds = [] }) {
  const walls = (elements ?? []).filter((e) => isWall(e) && usable(e)).slice().sort(byId);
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
  for (let i = 0; i < walls.length; i++) {
    for (let k = i + 1; k < walls.length; k++) {
      const a = walls[i], b = walls[k];
      if (existing.has(pairKey(a.id, b.id))) continue;
      const c = classifyPair(a, b, profiles);
      if (!c) continue;
      const id = nextId(c.topology);
      const entity = {
        $schema: 'oebf://schema/0.1/junction',
        id,
        type: 'Junction',
        description: `Detected ${TOPOLOGY_NAME[c.topology]} between ${a.id} and ${b.id}`,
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
      kinds: kinds.split('+'),
      profiles: profs.split(topology === 'T' ? '>' : '+'),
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
