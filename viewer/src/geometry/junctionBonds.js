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
 * other layers. When the detail does not fit the corner, the detail's own corner_bond holds for the whole junction: a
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
import { offsetPolyline } from './sweep.js';
import { isRightAngle, isBondableAngle, pairLayer, bandUnits, teePartner, teeGap, lateralRange, courseRows, cornerEndLine } from './courseBond.js';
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

/**
 * @param {Array<{id: string, points: Array<{x,y,z}>, shapes: Array, options?: object, profile?: object}>} items
 *   the swept elements: path points as parsed, profile shapes (buildProfileShape), sweep options (sweepOptionsFromElement)
 *   and, for a detail's layer ends, the profile entity
 * @param {Array<object>} junctions - junction entities
 * @param {{details?: Map<string, object>|Array<object>, profiles?: Map<string, object>, courses?: boolean}} [ctx] - detail entities, for
 *   junctions with a detail_id, and the profiles their members use (the items' own profiles are added); `courses: false`
 *   builds no band as units (the building 3D view draws plain layers, #201)
 * @returns {Map<string, {start?: object, end?: object, tees?: Array<object>}>} element id -> the `bonds` option for sweepProfile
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
      if (buttA.length) extraA = { buttLayers: buttA };
      if (buttB.length) extraB = { buttLayers: buttB };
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
      layers.push({ index: p, gap: teeGap(lateralRange(s), tee.arm.binormal, tee.tangent, rep.pitchRun - rep.depth, tee.binormal, rel), rows: courseRows(s).length });
    });
    if (!out.has(tee.butt.id)) out.set(tee.butt.id, {});
    if (!out.has(tee.through.id)) out.set(tee.through.id, {});
    out.get(tee.butt.id)[tee.end] = { dir: tee.tangent, binormal: tee.binormal, shapes: throughShapes, throughFirst: false, tee: { offset: tee.offset, partners } };
    const tb = out.get(tee.through.id);
    (tb.tees ??= []).push({ point: tee.foot, tangent: tee.tangent, layers });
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
