/**
 * detailEnds.js
 *
 * A member's layer_ends are lengths worked out from the other members' layers, eg a brick leaf run on to the far face
 * of the other wall. A member with no drawn_for record cannot be checked against its profile (#300), but the ends can
 * be checked against the layers they were meant to meet (#343): an end that was set out on a face and no longer lies
 * on any face suggests the detail describes an old build-up. Pure; the band layout is that of buildMemberShapes.
 */

import { describeLayers, effectiveOriginX, isStackedSlab, placePoint } from './memberShapes.js';
import { resolveMember } from './referenceOps.js';

const MEET_M = 0.001;                               // an end this close to a face meets it
const PARALLEL = Math.sin((0.1 * Math.PI) / 180);   // faces within 0.1 degrees of the end line are square to the run

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A line through two points, with its unit direction. */
function lineOf(p, q) {
  const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
  return d > 0 ? { x: p.x, y: p.y, ux: dx / d, uy: dy / d, mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } } : null;
}

/**
 * One member as drawn, in detail space: the long faces of its band layers, and the ends that its layer_ends set and
 * that can be judged. A wall in a section runs up the drawing, so only its near (origin) end is known without its
 * height; a far end, and a centred member's near end, are only the drawing's extent without length_m.
 */
function layoutOf(doc, member, profiles) {
  const out = { faces: [], ends: [] };
  if (!isObj(member) || !Array.isArray(profiles?.[member.profile_id]?.assembly)) return out;
  const m = resolveMember(doc, member);
  const profile = profiles[m.profile_id];
  const section = (doc.plane ?? 'section') === 'section';
  const stacked = isStackedSlab(profile);
  if (stacked && !section) return out;   // seen from above, a slab shows a footprint, not its layers
  const placement = m.placement ?? {};
  const originX = effectiveOriginX(m, profile);
  const mode = m.extent ?? 'centred';
  const own = m.length_m > 0;
  const length = own ? m.length_m : 0;
  const [x0, x1] = mode === 'forward' ? [0, length] : mode === 'backward' ? [-length, 0] : [-length / 2, length / 2];

  // Run `t` along the member and `c` across it, as a point in detail space
  const alongX = stacked || !section;
  const at = (t, c) => placePoint(placement, alongX ? { x: t, y: c } : { x: c, y: t });

  let cursor = 0;
  describeLayers(m, profile).forEach((info) => {
    const layer = profile.assembly[info.index];
    const t = layer.thickness ?? 0;
    if (layer.type === 'region' || !(t > 0)) return;
    let a, c;   // the faces, across the run
    if (stacked) {
      const down = profile.alignment === 'top-face' ? -1 : 1;
      a = down * cursor; c = down * (cursor + t);
    } else if (section) {
      a = info.start - originX; c = a + t;
    } else {
      c = -(info.start - originX); a = c - t;
    }
    cursor += t;
    const ends = info.ends;
    const near = ends.near_m ?? 0, far = ends.far_m ?? 0;

    // where the near and far ends lie along the run
    let tNear, tFar, judgeNear = isNum(ends.near_m), judgeFar = isNum(ends.far_m) && own;
    if (stacked) {
      const [s0, s1] = own ? [x0, x1] : [-originX, (profile.width > 0 ? profile.width : 1) - originX];
      const back = own && mode === 'backward';
      [tNear, tFar] = back ? [s1 + near, s0 - far] : [s0 - near, s1 + far];
    } else if (section) {
      tNear = -near; tFar = null; judgeFar = false;
    } else {
      [tNear, tFar] = mode === 'backward' ? [x1 + near, x0 - far] : [x0 - near, x1 + far];
      if (mode === 'centred' && !own) judgeNear = false;
    }
    // a layer trimmed away altogether is not drawn (only known when both its ends are)
    if (own && tFar !== null && !((mode === 'backward' ? tNear - tFar : tFar - tNear) > 0)) return;

    // a face is a line along the run at one side of the layer
    for (const side of [a, c]) out.faces.push(lineOf(at(0, side), at(1, side)));
    for (const [end, t1, judged] of [['near', tNear, judgeNear], ['far', tFar, judgeFar]]) {
      if (judged && isNum(t1)) out.ends.push({ layer: info.key, end, line: lineOf(at(t1, a), at(t1, c)) });
    }
  });
  return out;
}

/**
 * The layer ends of a detail that meet no face of another member's band layers, although another member has faces
 * square to them: per member index, a list of { layer, end: 'near'|'far', distance_m } (to the nearest such face).
 * Members that are not drawn (draw: false) are not judged, but their faces count.
 *
 * @returns {Array<Array<{ layer: number, end: string, distance_m: number }>>}
 */
export function looseEnds(detail, profiles) {
  const members = Array.isArray(detail?.members) ? detail.members : [];
  const layouts = members.map((m) => layoutOf(detail, m, profiles));
  return members.map((m, i) => {
    if (m?.draw === false) return [];
    const out = [];
    for (const { layer, end, line } of layouts[i].ends) {
      if (!line) continue;
      let best = null;
      layouts.forEach((other, j) => {
        if (j === i) return;
        for (const face of other.faces) {
          if (!face || Math.abs(line.ux * face.uy - line.uy * face.ux) > PARALLEL) continue;
          const d = Math.abs((line.mid.x - face.x) * face.uy - (line.mid.y - face.y) * face.ux);
          if (best === null || d < best) best = d;
        }
      });
      if (best !== null && best > MEET_M + 1e-9) out.push({ layer, end, distance_m: best });
    }
    return out;
  });
}

/** A distance in millimetres to 0.1 mm, a whole number without its .0. */
export const endDistanceMm = (d) => String(Number((d * 1000).toFixed(1)));

/**
 * The browser-only design rule detail-ends-loose (tier "browser-rules"): a member without a drawn_for record whose
 * layer_ends meet no other member's layers. `b` = { profiles, details }.
 */
export function checkDetailEnds(b, add) {
  for (const did of Object.keys(b.details ?? {}).sort()) {
    try {
      const d = b.details[did];
      const loose = looseEnds(d, b.profiles ?? {});
      loose.forEach((ends, i) => {
        const m = d.members[i];
        if (!ends.length || isObj(m.drawn_for)) return;
        const said = ends.map((e) => `layer ${e.layer} ${e.end} end is ${endDistanceMm(e.distance_m)} mm from the nearest layer face`).join(', ');
        add('detail-ends-loose', `details/${did}.json`, `member "${m.role}" has no drawn_for record, and its layer_ends no longer meet `
          + `another member's layers: ${said}; the detail may describe an old build-up of profile "${m.profile_id}"`, `/members/${i}/layer_ends`);
      });
    } catch { /* malformed data the first tier reports */ }
  }
}
