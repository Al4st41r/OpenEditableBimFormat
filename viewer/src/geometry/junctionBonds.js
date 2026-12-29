/**
 * junctionBonds.js
 *
 * Finds the corner junctions at which coursed layers are bonded (#191) and gives each wall what it needs to know about
 * the wall it meets (sweep.js, option `bonds`). The junction entities are read but not changed, and the trim planes in
 * junction-trimmer.js are unchanged: junction-renderer.js only leaves a trim plane off a coursed layer that has been
 * bonded at that end, because its units already end where they should.
 *
 * A junction is bonded when it is a butt or a mitre between two walls whose paths end at one point, both ends being
 * horizontal and at a right angle or, since #290, any angle between 30 and 150 degrees (courseBond.isBondableAngle).
 * Anything else (three walls; a sharper or flatter angle; a curve; a wall that is not swept perpendicular) keeps the
 * clip-only behaviour, and so does a pair of coursed layers with different course heights (see courseBond.js).
 *
 * A corner that is not a right angle is built like one that is (#290, #336): its coursed layers are cut on alternate
 * courses along the corner's bisector (sweep.js, courseBond.cornerEndLine), its other layers end on lines along the
 * matching layer's faces (cornerLayers.js), its plan detail is placed on the two walls when it is drawn at the same
 * angle (detailPlanMap), and the outer corner is filled (_cornerPatch). One thing differs. A coursed layer's units go by
 * the bond, but the bed or joint core they sit in goes by layerEnds, so at such a corner the layerEnds entry of a bonded
 * layer is the bisector (beddedEnds): each wall's bed covers its own half of the corner, as the detail editor draws it.
 *
 * T junctions (#201). A butt junction where one wall's path ends inside the other's footprint, on its run and at a right
 * angle or, since #335, any angle between 30 and 150 degrees (junctionTee), is toothed: each coursed layer of the butting wall that meets a coursed layer of the through
 * wall of the same material and course height (courseBond.teePartner) runs into that layer on odd courses and stops a
 * joint short of it on even ones; the through wall's bond lists the T in `tees`, and its layer's units are cut round
 * the butting layer on the toothed courses (sweep.js, _teeGaps). At an angle that is not a right angle the units are cut:
 * the butting layer's ends to the through layer's faces, the through layer's units along the butting layer's faces. The butting wall's other layers keep their trim plane.
 * A junction whose detail has corner_bond 'butt' is not toothed. A path end that makes a corner is not also a T.
 *
 * Crosses (#366). A butt junction of two walls that is neither a corner nor a T, whose paths cross in mid-run at an angle
 * between 30 and 150 degrees (junctionCrosses; bent walls may cross more than once), bonds every pair of coursed layers,
 * one from each wall, as courseBond.js ("Crosses") sets out. A pair of the same material and courses interlocks: the
 * first wall (priority[0], else elements[0]) runs through on even courses and the second on odd ones, the other's units
 * cut round it a joint clear. Any other pair, and every pair when the junction's detail has corner_bond 'butt', meets
 * straight: the first wall's layer is whole and the second's is cut on every course beside it. The cuts are entries in
 * both walls' `tees`, like those of a T's through wall, so a wall's Ts and crosses add up; no path end is bonded. Where
 * both layers have a bed of joint material (bandUnits' bed, or the joint core, sweep.js jointShape) one bed is cut back
 * to the other, so the crossing is bedded once: the first wall's bed is whole, unless the second's layer is the higher.
 * Layers that are not coursed run through each other as before. A CSG junction (trim_method 'csg') has no cross.
 *
 * Bends (#366). The gap of a T or cross is laid out along the straight segment it is on. Where either wall bends so close
 * that the gap reaches the bend (_clearOfBends), or the segment beyond a near bend meets the other wall (_meetsBeyond), the other wall's footprint near the junction is used in its place, one
 * convex region per segment (_regions), and each cuts only the segments near the junction. At a T the butting wall is
 * then cut too: on the courses where it stops, round the through wall's next segment when that turns towards it; on
 * toothed courses its tooth is trimmed to the outer face of that segment. Limits: where the through wall bends away from
 * the butting wall the tooth does not follow the bent far face. It stays on the line of the segment the T is on, and the
 * through units past that line stop a joint clear of it; on the other courses the butting layer likewise stops on the line
 * of the T's segment, which leaves a wedge open to the bent near face. A T's beds are not cut, bent or not.
 *
 * The same corner is what the outer-corner patch (#199) needs: paths end on the centreline, so the square outside the
 * corner is part of neither wall. `extend` on a bond tells a wall to carry its layers that are not bonded on over that
 * square (sweep.js, _cornerPatch): the wall that runs through on a butt; both walls of a mitre, which the trim planes
 * then cut on the diagonal.
 *
 * Since #206 each bond also carries `layerEnds`: where each layer of the wall ends at the corner so that it meets the
 * matching layer of the other wall (cornerLayers.js), from the junction's plan detail when it has layer_ends that fit,
 * else nested L shapes on a butt and a diagonal per layer on a mitre. sweep.js cuts each layer there and leaves the
 * trim plane and the outer-corner fill to the layers that have no end (no matching layer in the other wall).
 *
 * Corner bond per layer (#267, #273). When the junction's plan detail fits the corner (cornerLayers.js, detailPlanMap),
 * each wall takes the detail member mapped onto it, and each coursed layer of the wall its own corner bond from that
 * member (layerCornerBond: the member's layer_bonds entry for the layer, else the detail's corner_bond). A layer and its
 * partner in the other wall (pairLayer) bond only when both are 'bonded'; when either is 'butt', both are listed in
 * their bonds' `buttLayers` (layer numbers in the profile) and sweep.js cuts them straight at their layer ends like the
 * other layers. Each bond also carries the other wall's list as `otherButtLayers`, for the outer-corner fill
 * (#368). When the detail does not fit the corner, the detail's own corner_bond holds for the whole junction: a
 * 'butt' detail sets courseBond: false on both bonds, as before #273.
 *
 * Bands built as units (#273). A detail member's layer_units entry with height_m and course_m draws a band layer as
 * units in courses in the detail. A wall at a corner whose plan detail fits, whose mapped member has such an entry for
 * one of the wall's band layers, has that band built as coursed units in the model too: its bonds carry `bandUnits`,
 * the entry per layer of the wall (null for a layer left as it is), and sweep.js (bondedShapes, courseBond.bandUnits)
 * sweeps the band as units that bond at the corner like a coursed region layer. Each wall has one set: when it has
 * two such corners, the first junction (in the order given) whose detail gives it any units wins, and both its bonds
 * carry that set. The partner's `shapes` in each bond are the partner's shapes as swept, units included, so that the
 * two walls pair their layers and count their courses on the same shapes.
 */
import { offsetPolyline, isClosedPath, jointShape } from './sweep.js';
import { isRightAngle, isBondableAngle, pairLayer, sameCourses, bandUnits, teePartner, teeGap, besideLayer, regionsMeet, lateralRange, courseRows, cornerEndLine } from './courseBond.js';
import { cornerLayerEnds, detailPlanMap } from './cornerLayers.js';
import { cornerBondOf, layerCornerBond } from '../detail-editor/cornerBond.js';

/** How near (metres) the ends of two paths must be to be one corner. */
export const CORNER_TOLERANCE = 0.01;

const dist2d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** The wall's end at `end` as a plan point, the direction away from it along the wall, and the wall's binormal, or null for a sloping end. */
function _arm(item, end) {
  const pts = offsetPolyline(item.points, item.options?.startOffset ?? 0, item.options?.endOffset ?? 0);
  if (pts.length < 2) return null;
  const at = end === 'start' ? pts[0] : pts[pts.length - 1];
  const inner = end === 'start' ? pts[1] : pts[pts.length - 2];
  const dx = inner.x - at.x, dy = inner.y - at.y, dz = inner.z - at.z;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-9) || Math.abs(dz) > 1e-6 * Math.max(1, len)) return null;
  const dir = { x: dx / len, y: dy / len };
  // binormal = tangent x Z, and the tangent runs towards the path end
  const t = end === 'start' ? dir : { x: -dir.x, y: -dir.y };
  return { point: at, dir, binormal: { x: t.y, y: -t.x } };
}

/**
 * The corner a butt or mitre junction makes between two swept walls whose paths end at one point at a bondable angle
 * (a right angle, or 30 to 150 degrees, #290), or null when it makes none (see the top of this file). `right` says
 * whether it is a right angle.
 * @param {{id, points, shapes, options?}} A - the junction's first element
 * @param {{id, points, shapes, options?}} B - its second
 * @param {object} j - the junction entity
 * @returns {{ea: string, eb: string, a: object, b: object, throughA: boolean, right: boolean, walls: Array<{arm, binormal, shapes}>}|null}
 *   the path ends that meet ('start' or 'end') and their arms (_arm), whether A runs through, and the two walls as
 *   cornerLayers.js takes them: [the wall that runs through on a butt (the one named first in priority), the other]
 */
export function junctionCorner(A, B, j) {
  if (!j || (j.rule !== 'butt' && j.rule !== 'mitre')) return null;
  if (!A || !B || A === B) return null;
  if ((A.options?.sweepMode ?? 'perpendicular') !== 'perpendicular' || (B.options?.sweepMode ?? 'perpendicular') !== 'perpendicular') return null;

  // the ends of the two paths that are one point
  let best = null;
  for (const ea of ['start', 'end']) {
    for (const eb of ['start', 'end']) {
      const a = _arm(A, ea), b = _arm(B, eb);
      if (!a || !b) continue;
      const d = dist2d(a.point, b.point);
      if (d <= CORNER_TOLERANCE && Math.abs(a.point.z - b.point.z) <= CORNER_TOLERANCE && (!best || d < best.d)) best = { d, ea, eb, a, b };
    }
  }
  if (!best || !isBondableAngle(best.a.dir, best.b.dir)) return null;
  const right = isRightAngle(best.a.dir, best.b.dir);

  // the wall named first in priority (the one that runs through) is through on the first course
  const throughA = j.priority?.[0] === B.id ? false : true;
  const wall = (item, arm) => ({ arm: arm.dir, binormal: arm.binormal, shapes: item.shapes });
  const walls = throughA ? [wall(A, best.a), wall(B, best.b)] : [wall(B, best.b), wall(A, best.a)];
  return { ea: best.ea, eb: best.eb, a: best.a, b: best.b, throughA, right, walls };
}

/**
 * The T a butt junction makes (#201): one wall (the butting wall) ends on the run of the other (the through wall), at a
 * bondable angle (a right angle, or 30 to 150 degrees, #335), its path end inside the through wall's footprint and away from the through wall's own ends. Both walls
 * swept perpendicular, the butting end and the through wall's segment there horizontal. Null when the junction is no
 * such T (a corner is junctionCorner's).
 * @returns {{butt: object, end: string, arm: object, through: object, foot: {x,y,z}, tangent: {x,y}, binormal: {x,y},
 *   offset: number, side: number}|null} the butting wall and its end and arm (_arm), the through wall, the foot of the
 *   butting path end on the through wall's path, the through segment's direction and binormal there, the path end's
 *   lateral offset from the through path (along that binormal), and the side of the through wall the butting wall is on
 */
export function junctionTee(A, B, j) {
  if (!j || j.rule !== 'butt' || !A || !B || A === B) return null;
  if ((A.options?.sweepMode ?? 'perpendicular') !== 'perpendicular' || (B.options?.sweepMode ?? 'perpendicular') !== 'perpendicular') return null;
  let best = null;
  for (const [butt, through] of [[A, B], [B, A]]) {
    const pts = offsetPolyline(through.points, through.options?.startOffset ?? 0, through.options?.endOffset ?? 0);
    if (pts.length < 2 || !through.shapes?.length) continue;
    const xs = through.shapes.flatMap(s => s.points.map(p => p.x));
    const [wlo, whi] = [Math.min(...xs), Math.max(...xs)];
    let total = 0;
    const lens = [];
    for (let i = 0; i < pts.length - 1; i++) { lens.push(Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)); total += lens[i]; }
    if (isClosedPath(offsetPolyline(butt.points, butt.options?.startOffset ?? 0, butt.options?.endOffset ?? 0))) continue;   // a ring has no end to butt
    for (const end of ['start', 'end']) {
      const arm = _arm(butt, end);
      if (!arm) continue;
      let s0 = 0;
      for (let i = 0; i < pts.length - 1; s0 += lens[i], i++) {
        const a = pts[i], b = pts[i + 1], len = lens[i];
        if (!(len > 1e-9) || Math.abs(b.z - a.z) > 1e-6 * Math.max(1, len)) continue;
        const t = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
        const u = (arm.point.x - a.x) * t.x + (arm.point.y - a.y) * t.y;
        if (u < -1e-9 || u > len + 1e-9) continue;
        const s = s0 + u;
        if (s <= CORNER_TOLERANCE || s >= total - CORNER_TOLERANCE) continue;   // at an end of the through wall: a corner
        if (Math.abs(arm.point.z - a.z) > CORNER_TOLERANCE) continue;
        const binormal = { x: t.y, y: -t.x };
        const offset = (arm.point.x - a.x) * binormal.x + (arm.point.y - a.y) * binormal.y;
        if (offset < wlo - CORNER_TOLERANCE || offset > whi + CORNER_TOLERANCE) continue;   // the end is not in the wall
        if (!isBondableAngle(arm.dir, t)) continue;
        const side = Math.sign(arm.dir.x * binormal.x + arm.dir.y * binormal.y);
        const d = Math.abs(offset);
        if (!best || d < best.d) best = { d, butt, end, arm, through, foot: { x: a.x + t.x * u, y: a.y + t.y * u, z: a.z }, tangent: t, binormal, offset, side };
      }
    }
  }
  if (!best) return null;
  const { d, ...tee } = best;
  return tee;
}

const dot2 = (a, b) => a.x * b.x + a.y * b.y;
const cross2 = (a, b) => a.x * b.y - a.y * b.x;

/**
 * Whether two paths pass through each other at a point: the ways b runs, back and on, lie on either side of a. `a` and
 * `b` are each [the direction back along the path, the direction on].
 */
function _passThrough(a, b) {
  const turn = (d) => { const t = Math.atan2(cross2(a[0], d), dot2(a[0], d)); return t < 0 ? t + 2 * Math.PI : t; };
  const on = turn(a[1]);
  return (turn(b[0]) < on) !== (turn(b[1]) < on);
}

/**
 * Where two walls on a butt junction cross in mid-run (#366): both swept perpendicular, both segments horizontal there, at
 * one level, at a bondable angle, and the crossing not at a free end of either path. Bent and closed paths can cross more
 * than once; a crossing on a path vertex is given once, and paths that only touch at a vertex do not cross. Empty when the
 * junction is a corner (junctionCorner) or a T (junctionTee), is cut by CSG, or has another rule.
 * @returns {Array<{point: {x,y,z}, first: CrossArm, second: CrossArm}>} the first wall is the one named first in priority,
 *   else the junction's first element. A CrossArm is { item, tangent, binormal }: the wall and its segment's direction and
 *   binormal in plan at the crossing
 */
export function junctionCrosses(A, B, j) {
  if (!j || j.rule !== 'butt' || j.trim_method === 'csg' || !A || !B || A === B) return [];
  if ((A.options?.sweepMode ?? 'perpendicular') !== 'perpendicular' || (B.options?.sweepMode ?? 'perpendicular') !== 'perpendicular') return [];
  if (junctionCorner(A, B, j) || junctionTee(A, B, j)) return [];
  const [F, S] = j.priority?.[0] === B.id ? [B, A] : [A, B];
  const segments = (item) => {
    const pts = offsetPolyline(item.points, item.options?.startOffset ?? 0, item.options?.endOffset ?? 0);
    const list = [];
    let s = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], len = Math.hypot(b.x - a.x, b.y - a.y);
      if (!(len > 1e-9)) continue;
      const t = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
      list.push({ a, len, s, t, n: { x: t.y, y: -t.x }, level: Math.abs(b.z - a.z) <= 1e-6 * Math.max(1, len) });
      s += len;
    }
    return { list, total: s, closed: isClosedPath(pts) };
  };
  const f = segments(F), g = segments(S);
  const TOL = 1e-6;
  // the directions back and on at u along segment i of a path
  const ways = (path, i, u) => {
    const { list, closed } = path, n = list.length, seg = list[i];
    const before = u < TOL ? (i > 0 ? list[i - 1] : closed ? list[n - 1] : seg) : seg;
    const after = u > seg.len - TOL ? (i < n - 1 ? list[i + 1] : closed ? list[0] : seg) : seg;
    return [{ x: -before.t.x, y: -before.t.y }, after.t];
  };
  const inRun = (path, s) => path.closed || (s > CORNER_TOLERANCE && s < path.total - CORNER_TOLERANCE);
  const same = (path, s0, s1) => { const d = Math.abs(s0 - s1); return d < 4 * TOL || (path.closed && path.total - d < 4 * TOL); };
  const found = [];
  f.list.forEach((p, i) => g.list.forEach((q, k) => {
    if (!p.level || !q.level || Math.abs(p.a.z - q.a.z) > CORNER_TOLERANCE || !isBondableAngle(p.t, q.t)) return;
    const rel = { x: q.a.x - p.a.x, y: q.a.y - p.a.y };
    const det = cross2(p.t, q.t);
    const u = cross2(rel, q.t) / det, v = cross2(rel, p.t) / det;
    if (u < -TOL || u > p.len + TOL || v < -TOL || v > q.len + TOL) return;
    if (!inRun(f, p.s + u) || !inRun(g, q.s + v)) return;
    if (found.some(c => same(f, c.sf, p.s + u) && same(g, c.sg, q.s + v))) return;
    if (!_passThrough(ways(f, i, u), ways(g, k, v))) return;
    found.push({
      sf: p.s + u, sg: q.s + v,
      point: { x: p.a.x + p.t.x * u, y: p.a.y + p.t.y * u, z: p.a.z },
      first: { item: F, tangent: p.t, binormal: p.n }, second: { item: S, tangent: q.t, binormal: q.n },
    });
  }));
  return found.map(({ sf, sg, ...c }) => c);
}

// ─── Bends near a T or cross (#366) ──────────────────────────────────────────

/**
 * A wall's path as straight runs in plan, a vertex the path runs straight on through left out: each {a, t, b, len, s0, s1},
 * its start, direction, binormal, plan length and path distances. `loose` says at which free ends the layers may run past
 * the path end (a bonded or an angled end).
 */
function _runs(item, bond) {
  const o = item.options ?? {};
  const pts = offsetPolyline(item.points, o.startOffset ?? 0, o.endOffset ?? 0);
  const runs = [];
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const p = pts[i], q = pts[i + 1];
    const len = Math.hypot(q.x - p.x, q.y - p.y), rise = q.z - p.z, s0 = s;
    s += Math.hypot(len, rise);
    if (!(len > 1e-9)) continue;
    const t = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
    const last = runs[runs.length - 1];
    if (last && last.s1 === s0 && dot2(last.t, t) > 0 && Math.abs(cross2(last.t, t)) < 1e-6 && Math.abs(last.rise - rise / len) < 1e-6) {
      last.len += len; last.s1 = s;
    } else runs.push({ a: { x: p.x, y: p.y }, t, b: { x: t.y, y: -t.x }, len, s0, s1: s, rise: rise / len });
  }
  return { runs, total: s, closed: isClosedPath(pts), loose: { start: !!bond?.start || o.capStart === 'angled', end: !!bond?.end || o.capEnd === 'angled' } };
}

/** The run after (step 1) or before (step -1) run i, round the closing vertex of a closed path; null at a free end. */
function _nextRun(path, i, step) {
  const n = path.runs.length, k = i + step;
  if (k >= 0 && k < n) return k;
  return path.closed && n > 1 ? (k + n) % n : null;
}

/** Which way the path turns between run i and the run `step` from it: 1 to the left (-x), -1 to the right (+x), 0 straight on or back. */
function _turn(path, i, k, step) {
  const c = step > 0 ? cross2(path.runs[i].t, path.runs[k].t) : cross2(path.runs[k].t, path.runs[i].t);
  return Math.abs(c) < 1e-6 ? 0 : Math.sign(c);
}

/** The run that a point of the path lies on with the direction `t`, and the point's plan distance along it. */
function _locate(path, point, t) {
  let best = null;
  path.runs.forEach((r, i) => {
    if (dot2(r.t, t) < 1 - 1e-9) return;
    const rel = { x: point.x - r.a.x, y: point.y - r.a.y };
    const u = dot2(rel, r.t);
    const d = Math.abs(dot2(rel, r.b)) + Math.max(0, -u, u - r.len);
    if (!best || d < best.d) best = { d, i, u };
  });
  return best;
}

/**
 * How far from its end (step 1) or start (step -1) a run's layer, over the profile x of `range`, may meet the next run's:
 * as far as the corner square where their units are bonded, or the mitre at a bend too slight for that. The next run's
 * units may also run on past the vertex, over path distances that are this run's, so a gap kept clear of those too can be
 * given as path distances. -Infinity at a free end, where there is nothing to meet.
 */
function _bendReach(path, i, step, range) {
  const k = _nextRun(path, i, step);
  if (k === null) return -Infinity;
  if (!_turn(path, i, k, step)) return 0;
  const own = path.runs[i], other = path.runs[k];
  const cos = dot2(own.t, other.t), sin = Math.abs(cross2(own.t, other.t));
  if (cos > 0 && !isBondableAngle(own.t, other.t)) return Math.max(...range.map(Math.abs)) * sin / (1 + cos);
  const along = step * -dot2(other.b, own.t), across = dot2(other.b, own.b);
  // both ways about: the corner is the same seen from either run, but a layer off the path lies short of it or past it
  return Math.max(0, ...range.flatMap(x => range.map(p => Math.abs((p - x * across) / along))));
}

/** The extent [from, to] along the run of a gap [a, b, slope] over a layer's profile x range. */
const _extent = ([a, b, slope], range) => [Math.min(...range.map(x => a + slope * x)), Math.max(...range.map(x => b + slope * x))];

/** Whether a gap, laid out from `at` ({i, u}, _locate), keeps clear of the bends at either end of its run. */
function _clearOfBends(path, at, gap, range) {
  const [from, to] = _extent(gap, range);
  return at.u + from >= _bendReach(path, at.i, -1, range) - 1e-9
    && at.u + to <= path.runs[at.i].len - _bendReach(path, at.i, 1, range) + 1e-9;
}

/**
 * Whether the walls meet away from the straight runs that the junction is on: the footprint of a near run of one, other
 * than its run at the junction, over a near run of the other.
 */
function _meetsBeyond(pathA, atA, reachA, rangeA, pathB, atB, reachB, rangeB, margin) {
  const b = _nearRuns(pathB, atB, reachB).map(i => ({ main: i === atB.i, lines: _region(pathB, i, rangeB, margin) }));
  return _nearRuns(pathA, atA, reachA).some((i) => {
    const lines = _region(pathA, i, rangeA, 0);
    return b.some(o => !(o.main && i === atA.i) && regionsMeet(lines, o.lines, pathA.runs[atA.i].a));
  });
}

/**
 * How far along the path either side of the junction a gap near a bend can matter: the gap itself, and a corner as sharp
 * as 30 degrees, whose inner faces meet 3.7 (1 / tan 15) times the layer's distance from the path short of the vertex.
 */
function _reachOf(gap, range) {
  const [from, to] = _extent(gap, range);
  return Math.max(Math.abs(from), Math.abs(to)) + 4 * Math.max(...range.map(Math.abs));
}

/** The runs within `reach` of the junction along the path, round the closing vertex of a closed path too. */
function _nearRuns(path, at, reach) {
  const s = path.runs[at.i].s0 + at.u;
  const turns = path.closed ? [-path.total, 0, path.total] : [0];
  return path.runs.map((_, i) => i).filter(i => i === at.i
    || turns.some(turn => path.runs[i].s0 < s + turn + reach && path.runs[i].s1 > s + turn - reach));
}

/** The side of a run's profile line x = `x` (as a plan line [nx, ny, c], courseBond.js) where sign * profile x is the greater. */
const _face = (run, x, sign) => [sign * run.b.x, sign * run.b.y, sign * (-dot2(run.b, run.a) - x)];

/** How far past a loose path end a layer's footprint is taken: farther than any unit runs on over a corner. */
const LOOSE_END_M = 1;

/**
 * The footprint of a layer (its profile x `range`) on run i, as a convex region: between its two faces, on past a bend to
 * the next run's outer face, so that the regions of the runs together cover the corner whichever way its units are laid;
 * to the path end at a free end. Every line is moved out by `margin`.
 */
function _region(path, i, range, margin) {
  const run = path.runs[i], [lo, hi] = range;
  const lines = [_face(run, lo, 1), _face(run, hi, -1)];
  for (const step of [-1, 1]) {
    const k = _nextRun(path, i, step);
    const turn = k === null ? 0 : _turn(path, i, k, step);
    if (turn) { lines.push(turn > 0 ? _face(path.runs[k], hi, -1) : _face(path.runs[k], lo, 1)); continue; }
    const past = k === null && path.loose[step > 0 ? 'end' : 'start'] ? LOOSE_END_M : 0;
    const u = step > 0 ? run.len + past : -past;                 // step * (u - own distance) >= 0
    lines.push([-step * run.t.x, -step * run.t.y, step * (u + dot2(run.t, run.a))]);
  }
  return lines.map(([nx, ny, c]) => [nx, ny, c + margin]);
}

/** The footprint of a layer near the junction: _region of each run within `reach`. */
const _regions = (path, at, reach, range, margin) => _nearRuns(path, at, reach).map(i => _region(path, i, range, margin));

/**
 * What a T's layers are cut by where either wall bends near it (#366; see the top of this file), or null when the gap is
 * clear of the bends and holds as it is.
 * @param {object} tee - junctionTee
 * @param {object} T - the through wall's path (_runs)
 * @param {object} B - the butting wall's
 * @param {[number, number]} rt - the through layer's lateralRange
 * @param {[number, number]} rb - the butting layer's
 * @param {[number, number, number]} gap - teeGap, along the through wall from the foot
 * @param {{t: number, b: number}} joint - of the through layer, and of the butting layer
 * @returns {{through: object, stop: object, tooth: object|null}|null} the regions and reach of the through layer's entry
 *   (toothed courses), and of the butting layer's on the courses it stops and on toothed ones (TeeLayer)
 */
function _bentTee(tee, T, B, rt, rb, gap, joint) {
  const at = _locate(T, tee.foot, tee.tangent);
  const i = tee.end === 'start' ? 0 : B.runs.length - 1;
  const own = B.runs[i];
  const end = { i, u: tee.end === 'start' ? 0 : own.len };
  const rel = { x: tee.foot.x - tee.arm.point.x, y: tee.foot.y - tee.arm.point.y };
  const across = teeGap(rt, tee.binormal, own.t, joint.b, own.b, rel);
  const reachT = _reachOf(gap, rt), reachB = _reachOf(across, rb);
  if (_clearOfBends(T, at, gap, rt) && _clearOfBends(B, end, across, rb)
    && !_meetsBeyond(T, at, reachT, rt, B, end, reachB, rb, Math.max(joint.t, joint.b))) return null;
  const [lo, hi] = rt, run = T.runs[at.i];
  // the butting layer as far as the through leaf's far face on the T's segment: a through unit beyond keeps a joint clear
  const farLine = tee.side > 0 ? _face(run, lo - joint.t, 1) : _face(run, hi + joint.t, -1);
  const through = { regions: _regions(B, end, reachB, rb, joint.t).map(lines => [...lines, farLine]), reach: reachT };
  const stop = { regions: _regions(T, at, reachT, rt, joint.b), reach: reachB };
  // where the through wall turns towards the butting wall, the tooth ends on the outer face of the segments beyond
  const near = _nearRuns(T, at, reachT), trims = [];
  for (const step of [-1, 1]) {
    for (let k = at.i, n = _nextRun(T, k, step); n !== null && n !== at.i && near.includes(n); k = n, n = _nextRun(T, k, step)) {
      if (_turn(T, k, n, step) !== -tee.side || dot2(T.runs[n].b, run.b) < -0.9) break;
      const outer = tee.side > 0 ? _face(T.runs[n], lo, -1) : _face(T.runs[n], hi, 1);
      trims.push([_face(run, lo, 1), _face(run, hi, -1), outer]);
    }
  }
  return { through, stop, tooth: trims.length ? { regions: trims, reach: reachB } : null };
}

/**
 * The entries (TeeLayer) that one crossing adds to each wall's `tees` (#366; see the top of this file).
 * @param {object} c - a crossing (junctionCrosses)
 * @param {Array} shapesF - the first wall's shapes as swept
 * @param {Array} shapesS - the second's
 * @param {object} pathF - the first wall's path (_runs)
 * @param {object} pathS - the second's
 * @param {boolean} butt - the junction's detail has corner_bond 'butt': no pair interlocks
 * @returns {{first: object[], second: object[]}}
 */
function _crossLayers(c, shapesF, shapesS, pathF, pathS, butt) {
  const out = { first: [], second: [] };
  const coursed = (s) => s?.repeat?.alongRun && s.repeat.up;
  const jointOf = (s) => Math.max(0, s.repeat.pitchRun - s.repeat.depth);
  const F = { ...c.first, path: pathF, at: _locate(pathF, c.point, c.first.tangent) };
  const S = { ...c.second, path: pathS, at: _locate(pathS, c.point, c.second.tangent) };
  const clear = 1 / Math.abs(cross2(F.tangent, S.tangent));
  const gapOn = (own, other, range, joint = 0) => teeGap(range, other.binormal, own.tangent, joint, own.binormal);
  const ys = (s) => s.points.map(p => p.y);
  shapesF.forEach((sf, i) => shapesS.forEach((ss, k) => {
    if (!coursed(sf) || !coursed(ss)) return;
    const rf = lateralRange(sf), rs = lateralRange(ss);
    const rowsF = courseRows(sf), rowsS = courseRows(ss);
    const gapF = gapOn(F, S, rs, jointOf(sf)), gapS = gapOn(S, F, rf, jointOf(ss));
    const reachF = _reachOf(gapF, rf), reachS = _reachOf(gapS, rs);
    const bent = !_clearOfBends(F.path, F.at, gapF, rf) || !_clearOfBends(S.path, S.at, gapS, rs)
      || _meetsBeyond(F.path, F.at, reachF, rf, S.path, S.at, reachS, rs, Math.max(jointOf(sf), jointOf(ss)));
    // the first (or second) wall's layer cut by the other's over its profile x range
    const cutF = (range) => ({ index: i, gap: gapOn(F, S, range), ...(bent ? { regions: _regions(S.path, S.at, reachS, range, 0), reach: reachF } : {}) });
    const cutS = (range) => ({ index: k, gap: gapOn(S, F, range), ...(bent ? { regions: _regions(F.path, F.at, reachF, range, 0), reach: reachS } : {}) });

    const interlock = !butt && sf.materialId === ss.materialId && sameCourses(sf, ss);
    if (interlock) {
      out.first.push({ ...cutF(rs), clear, cut: 'odd', rows: rowsS.length });
      out.second.push({ ...cutS(rf), clear, cut: 'even', rows: rowsF.length });
    } else {
      const p0 = Math.min(...ys(sf)) + rowsF[0], p1 = Math.max(...ys(sf)) + rowsF[rowsF.length - 1];
      const beside = rowsS.map((dy) => besideLayer(Math.min(...ys(ss)) + dy, Math.max(...ys(ss)) + dy, p0, p1));
      const from = beside.indexOf(true);
      if (from < 0) return;                                          // one stands wholly above the other
      out.second.push({ ...cutS(rf), clear, cut: 'all', from, rows: beside.lastIndexOf(true) + 1 });
    }

    // one bed of joint material over the crossing: that of the higher layer, the first's when they are the same
    const bf = sf.bed ?? jointShape(sf), bs = ss.bed ?? jointShape(ss);
    if (!bf || !bs) return;
    const bed = { bed: true, cut: 'all', rows: 1 };
    const second = interlock ? rowsS.length > rowsF.length : Math.max(...ys(bs)) > Math.max(...ys(bf)) + 1e-6;
    if (second) out.first.push({ ...cutF(lateralRange(bs)), ...bed });
    else out.second.push({ ...cutS(lateralRange(bf)), ...bed });
  }));
  return out;
}

/**
 * @param {Array<{id: string, points: Array<{x,y,z}>, shapes: Array, options?: object, profile?: object}>} items
 *   the swept elements: path points as parsed, profile shapes (buildProfileShape), sweep options (sweepOptionsFromElement)
 *   and, for a detail's layer ends, the profile entity
 * @param {Array<object>} junctions - junction entities
 * @param {{details?: Map<string, object>|Array<object>, profiles?: Map<string, object>, courses?: boolean}} [ctx] - detail entities, for
 *   junctions with a detail_id, and the profiles their members use (the items' own profiles are added); `courses: false`
 *   builds no band as units (the building 3D view draws plain layers, #201)
 * @returns {Map<string, {start?: object, end?: object, tees?: Array<object>}>} (tees: sweep.js TeeBond) element id -> the `bonds` option for sweepProfile
 */
export function junctionBonds(items, junctions, ctx = {}) {
  const byId = new Map(items.map(i => [i.id, i]));
  const details = ctx.details instanceof Map ? ctx.details : new Map((ctx.details ?? []).filter(Boolean).map(d => [d.id, d]));
  const profiles = new Map([...(ctx.profiles ?? []), ...items.filter(i => i.profile?.id).map(i => [i.profile.id, i.profile])]);

  // the corners, one per path end, and how each junction's plan detail sits there
  const corners = [];
  const taken = new Set();                                    // 'id:end', one corner per path end
  for (const j of junctions ?? []) {
    if (!j || !Array.isArray(j.elements) || j.elements.length !== 2) continue;
    const [A, B] = j.elements.map(id => byId.get(id));
    const best = junctionCorner(A, B, j);
    if (!best) continue;
    if (taken.has(`${A.id}:${best.ea}`) || taken.has(`${B.id}:${best.eb}`)) continue;
    taken.add(`${A.id}:${best.ea}`); taken.add(`${B.id}:${best.eb}`);
    const detail = j.detail_id ? details.get(j.detail_id) : undefined;
    // a CSG junction (junction-csg.js) is cut by the other wall's solid, so its detail is not placed
    const map = detail && j.trim_method !== 'csg' ? detailPlanMap(detail, best.walls, profiles) : null;
    corners.push({ j, A, B, best, detail, map });
  }

  // bands built as units (#273): one set per wall, from the first corner whose detail gives it any
  const units = new Map();                                    // element id -> layer_units entry per shape (or null)
  for (const { A, B, best, map } of corners) {
    if (!map || ctx.courses === false) continue;
    const [T, O] = best.throughA ? [A, B] : [B, A];
    for (const [item, member] of [[T, map.members?.a], [O, map.members?.b]]) {
      if (units.has(item.id) || !Array.isArray(member?.layer_units)) continue;
      const list = item.shapes.map((s) => {
        const u = member.layer_units.find((e) => e?.layer === s.layer);
        return u && bandUnits(s, u) ? u : null;
      });
      if (list.some(Boolean)) units.set(item.id, list);
    }
  }
  const shapesOf = (item) => {
    const list = units.get(item.id);
    return list ? item.shapes.map((s, i) => (list[i] ? bandUnits(s, list[i]) : s)) : item.shapes;
  };

  const out = new Map();
  for (const { j, A, B, best, detail, map } of corners) {
    const { throughA } = best;
    if (!out.has(A.id)) out.set(A.id, {});
    if (!out.has(B.id)) out.set(B.id, {});
    const shapesA = shapesOf(A), shapesB = shapesOf(B);
    // the outer corner (#199): a butt is covered by the wall that runs through; a mitre by both, cut on the diagonal by
    // the trim planes, so it needs a trim plane for each wall
    const mitred = j.rule === 'mitre';
    const trimmed = (id) => (j.trim_planes ?? []).some(tp => tp.element_id === id);
    const extendA = mitred ? (trimmed(A.id) && trimmed(B.id) ? 'mitre' : false) : throughA;
    const extendB = mitred ? extendA : !throughA;
    // each layer to its own layer (#206): T is the wall that runs through on a butt
    const [shapesT, shapesO] = throughA ? [shapesA, shapesB] : [shapesB, shapesA];
    const walls = [{ ...best.walls[0], shapes: shapesT }, { ...best.walls[1], shapes: shapesO }];
    const ends = cornerLayerEnds(walls[0], walls[1], mitred ? 'mitre' : 'butt');
    if (j.trim_method === 'csg') ends.a.fill(null), ends.b.fill(null);
    // the detail's layer ends, when its members have any
    const hasEnds = map && detail.members.some((m) => Array.isArray(m.layer_ends) && m.layer_ends.length);
    const fromDetail = hasEnds ? map.ends : null;
    const layerEnds = (shapes, own, byKey) => shapes.map((s, i) => byKey?.get(s.layer) ?? own[i]);
    const endsT = layerEnds(shapesT, ends.a, fromDetail?.a), endsO = layerEnds(shapesO, ends.b, fromDetail?.b);

    // the corner bond (#267, #273): per layer from the detail's members when the detail fits, else the detail's own
    let extraA = {}, extraB = {};
    if (map) {
      const [memberA, memberB] = throughA ? [map.members.a, map.members.b] : [map.members.b, map.members.a];
      const [buttA, buttB] = buttLayers(detail, shapesA, memberA, shapesB, memberB);
      const extra = (own, other) => ({ ...(own.length ? { buttLayers: own } : {}), ...(other.length ? { otherButtLayers: other } : {}) });
      extraA = extra(buttA, buttB);
      extraB = extra(buttB, buttA);
    } else if (detail && cornerBondOf(detail) === 'butt') {
      extraA = extraB = { courseBond: false };
    }
    let [endsA, endsB] = throughA ? [endsT, endsO] : [endsO, endsT];
    if (!best.right && j.trim_method !== 'csg') {
      endsA = beddedEnds(endsA, shapesA, best.a, shapesB, best.b, extraA);
      endsB = beddedEnds(endsB, shapesB, best.b, shapesA, best.a, extraB);
    }
    // a wall's units are the same at both its ends (units is complete before this loop), so either bond gives them
    const unitsA = units.get(A.id), unitsB = units.get(B.id);
    out.get(A.id)[best.ea] = { dir: best.b.dir, binormal: best.b.binormal, shapes: shapesB, throughFirst: throughA, extend: extendA, layerEnds: endsA, ...extraA, ...(unitsA ? { bandUnits: unitsA } : {}) };
    out.get(B.id)[best.eb] = { dir: best.a.dir, binormal: best.a.binormal, shapes: shapesA, throughFirst: !throughA, extend: extendB, layerEnds: endsB, ...extraB, ...(unitsB ? { bandUnits: unitsB } : {}) };
  }

  // T junctions (#201): the butting wall's coursed layers tooth into the through wall's leaf on alternate courses; the
  // through wall's layer is cut round them on those courses (its bond's `tees`)
  const teed = [];                                            // for the bends, once every wall's bonded ends are known
  for (const j of junctions ?? []) {
    if (!j || !Array.isArray(j.elements) || j.elements.length !== 2) continue;
    const [A, B] = j.elements.map(id => byId.get(id));
    if (!A || !B) continue;
    const tee = junctionTee(A, B, j);
    if (!tee || taken.has(`${tee.butt.id}:${tee.end}`)) continue;
    const detail = j.detail_id ? details.get(j.detail_id) : undefined;
    if (detail && cornerBondOf(detail) === 'butt') continue;
    const buttShapes = shapesOf(tee.butt), throughShapes = shapesOf(tee.through);
    const partners = buttShapes.map(s => teePartner(s, throughShapes, tee.side));
    if (!partners.some(p => p >= 0)) continue;
    taken.add(`${tee.butt.id}:${tee.end}`);
    const layers = [];
    const rel = { x: tee.offset * tee.binormal.x, y: tee.offset * tee.binormal.y };   // the butting path end from the foot
    buttShapes.forEach((s, i) => {
      const p = partners[i];
      if (p < 0) return;
      const rep = throughShapes[p].repeat;
      const layer = { index: p, gap: teeGap(lateralRange(s), tee.arm.binormal, tee.tangent, rep.pitchRun - rep.depth, tee.binormal, rel), rows: courseRows(s).length };
      layers.push(layer);
      teed.push({ tee, i, butt: s, through: throughShapes[p], layer });
    });
    if (!out.has(tee.butt.id)) out.set(tee.butt.id, {});
    if (!out.has(tee.through.id)) out.set(tee.through.id, {});
    out.get(tee.butt.id)[tee.end] = { dir: tee.tangent, binormal: tee.binormal, shapes: throughShapes, throughFirst: false, tee: { offset: tee.offset, partners } };
    const tb = out.get(tee.through.id);
    (tb.tees ??= []).push({ point: tee.foot, tangent: tee.tangent, layers });
  }

  // crosses (#366): both walls run on, and each is cut round the other. One junction per pair of walls
  const crossed = [], pairs = new Set();
  for (const j of junctions ?? []) {
    if (!j || !Array.isArray(j.elements) || j.elements.length !== 2) continue;
    const [A, B] = j.elements.map(id => byId.get(id));
    const crosses = junctionCrosses(A, B, j);
    const pair = [...j.elements].sort().join('|');
    if (!crosses.length || pairs.has(pair)) continue;
    pairs.add(pair);
    const detail = j.detail_id ? details.get(j.detail_id) : undefined;
    for (const c of crosses) crossed.push({ c, butt: !!detail && cornerBondOf(detail) === 'butt' });
  }

  const paths = new Map();
  const pathOf = (item) => {
    if (!paths.has(item.id)) paths.set(item.id, _runs(item, out.get(item.id)));
    return paths.get(item.id);
  };
  const addTees = (id, tee) => {
    if (!tee.layers.length) return;
    if (!out.has(id)) out.set(id, {});
    (out.get(id).tees ??= []).push(tee);
  };
  // a T near a bend (#366)
  for (const { tee, i, butt, through, layer } of teed) {
    const joint = (s) => Math.max(0, s.repeat.pitchRun - s.repeat.depth);
    const bent = _bentTee(tee, pathOf(tee.through), pathOf(tee.butt), lateralRange(through), lateralRange(butt), layer.gap, { t: joint(through), b: joint(butt) });
    if (!bent) continue;
    Object.assign(layer, bent.through);
    const rows = courseRows(through).length;
    addTees(tee.butt.id, {
      point: tee.arm.point, tangent: tee.arm.dir,
      layers: [{ index: i, ...bent.stop, cut: 'even', rows }, ...(bent.tooth ? [{ index: i, ...bent.tooth, cut: 'odd', rows }] : [])],
    });
  }
  for (const { c, butt } of crossed) {
    const { first: f, second: s } = c;
    const layers = _crossLayers(c, shapesOf(f.item), shapesOf(s.item), pathOf(f.item), pathOf(s.item), butt);
    addTees(f.item.id, { point: c.point, tangent: f.tangent, layers: layers.first });
    addTees(s.item.id, { point: c.point, tangent: s.tangent, layers: layers.second });
  }
  return out;
}

/**
 * A wall's layer ends at a corner that is not a right angle (#336), with those of its bonded coursed layers put on the
 * corner's bisector. The units of such a layer go by the bond, not by this end; the bed or joint core they sit in, and
 * a layer with too many units, which is swept whole, are cut here, so the two walls' beds meet and do not overlap.
 * @param {Array<object|null>} ends - the wall's layer ends, one per shape
 * @param {Array} shapes
 * @param {{dir, binormal}} arm - the wall's arm (_arm)
 * @param {Array} partnerShapes
 * @param {{dir, binormal}} partnerArm
 * @param {{courseBond?: boolean, buttLayers?: number[]}} bond - what the wall's bond says of its corner bond
 * @returns {Array<object|null>}
 */
function beddedEnds(ends, shapes, arm, partnerShapes, partnerArm, bond) {
  if (bond.courseBond === false) return ends;
  return shapes.map((s, i) => {
    const partner = s.repeat && !bond.buttLayers?.includes(s.layer) ? pairLayer(s, i, partnerShapes) : null;
    if (!partner) return ends[i];
    const line = cornerEndLine({ ...arm, range: lateralRange(s), joint: 0 }, { ...partnerArm, range: lateralRange(partner) }, 'mitre');
    return { at: line.v, skew: line.slope, source: 'bond' };
  });
}

/**
 * The coursed layers of each wall that end straight at the corner (#273): a layer whose own corner bond (layerCornerBond
 * with the detail member mapped onto its wall) is 'butt', and the layer it pairs with in the other wall (pairLayer, in
 * either direction), since a pair bonds only when both layers are 'bonded'.
 * @returns {[number[], number[]]} layer numbers of A's shapes and of B's
 */
export function buttLayers(detail, shapesA, memberA, shapesB, memberB) {
  const butt = [new Set(), new Set()];
  const sides = [[shapesA, memberA], [shapesB, memberB]];
  for (const [k, l] of [[0, 1], [1, 0]]) {
    const [own, memOwn] = sides[k], [other, memOther] = sides[l];
    own.forEach((s, i) => {
      if (!s?.repeat) return;
      const p = pairLayer(s, i, other);
      const ownButt = layerCornerBond(detail, memOwn, s.layer) === 'butt';
      const partnerButt = !!p && layerCornerBond(detail, memOther, p.layer) === 'butt';
      if (!ownButt && !partnerButt) return;
      butt[k].add(s.layer);
      if (p) butt[l].add(p.layer);
    });
  }
  return [[...butt[0]], [...butt[1]]];
}
