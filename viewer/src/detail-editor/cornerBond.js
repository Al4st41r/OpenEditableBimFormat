/**
 * cornerBond.js
 *
 * Coursed layers of two members of a plan detail bonded at their corner (#267), as the model editor bonds coursed walls
 * at an L junction (#191). The corner arithmetic is courseBond.js's (cornerEnd, runsThrough, bondedSpans, isRightAngle),
 * so the detail and the model agree. Pure: no DOM, no Three.js.
 *
 * A coursed layer here is a band layer drawn as units in courses (member.layer_units with height_m and course_m) or a
 * profile region layer that repeats along the run and up the wall (layerRepeat with depth_m, repeat_x_m and
 * repeat_y_m). Two such layers of two members are bonded when:
 *
 *   - the detail is a plan and both layers are 'bonded' (layerCornerBond: layer_bonds, else corner_bond, default
 *     'bonded');
 *   - each member ends at the detail origin (extent 'forward' or 'backward'; a centred member has no end there) and the
 *     two members run at right angles in plan. Other angles and centred members are out of scope (#290); T junctions
 *     are #201. Such corners keep straight layer ends;
 *   - the layers are the same material (the unit's material, else the layer's) with the same course height and base;
 *   - the layers cross, and each layer's own end (its layer_ends near_m, or the member's end for a region layer) lies
 *     at the corner square S, where the two layers' strips cross, give or take one unit length.
 *
 * Each layer has its own setting (#273): a member's layer_bonds entry for it, else the detail's corner_bond
 * (layerCornerBond). A pair bonds only when both of its layers are 'bonded', so a brick outer leaf can bond while the
 * block inner leaf butts.
 *
 * Then, as a bricklayer does it, on one course the units of one leaf run through to cover S and the other leaf stops a
 * joint short of S; on the next course the reverse. The member whose role names the through wall, else the first of
 * the two in the detail, runs through on the first course. Each course is laid from the corner outwards, so the joints
 * stagger by the width of S plus a joint: the half bond of a stretcher bond with 215 mm bricks in a 102.5 mm leaf.
 * Stored layer_ends near_m values are not used for a bonded layer's units, only to find the corner.
 *
 * Members of different heights (#273): with opts.topOf, a layer counts its courses up to its member's top. On a course
 * that the partner layer does not reach (above a lower or sloping wall), this layer runs through and covers the corner
 * square, as sweep.js does in the model (partnerRows), instead of stopping short of an empty square.
 *
 * Distances along a member's run are measured as v from the member's origin along its arm (away from the origin):
 * local x for a forward member, -local x for a backward one. That is the space buildMemberShapes lays its units in
 * before turning a backward member round.
 */

import { describeLayers, effectiveOriginX, layerRepeat, isStackedSlab } from './memberShapes.js';
import { resolveMember } from './referenceOps.js';
import { isRightAngle, cornerEnd, runsThrough } from '../geometry/courseBond.js';

/** The detail's corner bond setting: 'bonded' (default) or 'butt' (straight ends, eg at a movement joint). */
export const CORNER_BONDS = ['bonded', 'butt'];
export const cornerBondOf = (detail) => (detail?.corner_bond === 'butt' ? 'butt' : 'bonded');

/**
 * A layer's own corner bond (#273): the member's layer_bonds entry for the layer (its number in the profile's
 * assembly), else the detail's corner_bond. A pair of coursed layers bonds only when both layers are 'bonded'.
 * @param {object} detail
 * @param {object} member - a detail member (may carry layer_bonds: [{ layer, corner_bond }])
 * @param {number} layerKey
 * @returns {'bonded'|'butt'}
 */
export function layerCornerBond(detail, member, layerKey) {
  const own = (member?.layer_bonds ?? []).find((e) => e?.layer === layerKey)?.corner_bond;
  return own === 'butt' || own === 'bonded' ? own : cornerBondOf(detail);
}

const EPS = 1e-6;
const dot = (a, b) => a.x * b.x + a.y * b.y;

/** The member's arm in detail space, or null when it does not end at its origin. */
function armOf(member) {
  const ext = member.extent;
  if (ext !== 'forward' && ext !== 'backward') return null;
  const pl = member.placement ?? {};
  const a = ((pl.rotation_deg ?? 0) * Math.PI) / 180;
  const ex = { x: Math.cos(a), y: Math.sin(a) };
  const s = ext === 'forward' ? 1 : -1;
  return { origin: { x: pl.offset_x_m ?? 0, y: pl.offset_y_m ?? 0 }, dir: { x: s * ex.x, y: s * ex.y }, across: { x: -ex.y, y: ex.x } };
}

/**
 * The coursed layers of a member: { key, materialId, across: [lo, hi] (local y), depth, pitch, course, base, height
 * (of one unit), near (v of the layer's own end at the origin) }.
 */
export function coursedLayers(member, profile) {
  if (!Array.isArray(profile?.assembly) || isStackedSlab(profile)) return [];
  const info = describeLayers(member, profile);
  const originX = effectiveOriginX(member, profile);
  const out = [];
  profile.assembly.forEach((layer, i) => {
    const lo = info[i].start - originX, hi = lo + info[i].width;
    if (!(hi > lo)) return;
    const across = [-hi, -lo];                                    // local y = -(profile x), as memberShapes.js draws it
    if (layer.type === 'region') {
      const rep = layerRepeat(layer);
      if (!rep?.alongRun || !rep.up || !Array.isArray(layer.vertices) || layer.vertices.length < 3) return;
      const low = Math.min(...layer.vertices.map((v) => v.y));
      out.push({ key: info[i].key, materialId: layer.material_id, across, depth: rep.depth, pitch: rep.pitchRun, course: rep.pitchUp, base: low + rep.rise, height: Math.max(...layer.vertices.map((v) => v.y)) - low, near: 0 });
      return;
    }
    const unit = info[i].unit;
    if (!unit || !(unit.course_m > 0) || !(unit.height_m > 0) || !(unit.depth_m > 0) || !(unit.repeat_m > 0)) return;
    out.push({
      key: info[i].key, materialId: unit.material_id ?? layer.material_id, across, depth: unit.depth_m, pitch: unit.repeat_m,
      course: unit.course_m, base: 0, height: unit.height_m, near: -(info[i].ends.near_m ?? 0),
    });
  });
  return out;
}

const sameCourses = (a, b) => Math.abs(a.course - b.course) < EPS && Math.abs(a.base - b.base) < EPS;

/**
 * How many courses of a coursed layer stand under a top (as memberShapes.js and courseRows lay them: a course is laid
 * while the whole unit fits under the top; the first always is). Infinity when the top is not known.
 */
export function coursesUnder(layer, top) {
  if (!Number.isFinite(top)) return Infinity;
  return Math.max(1, Math.floor((top - layer.base - layer.height) / layer.course + 1e-9) + 1);
}

/**
 * The top a plan member stands to where no sloping top applies, as the detail's 3D view builds it: the element's top
 * (memberTops heightM) when there is one, else the profile's height_limit_m within the detail's extrusion_m, else
 * Infinity (not known).
 * @param {object} detail
 * @param {object|undefined} profile
 * @param {{heightM?: number}|null|undefined} elementTop
 */
export function plainMemberTop(detail, profile, elementTop) {
  if (Number.isFinite(elementTop?.heightM)) return elementTop.heightM;
  const ext = detail?.geometry?.extrusion_m;
  const lim = profile?.height_limit_m;
  if (ext > 0) return Math.min(ext, Number.isFinite(lim) ? lim : ext);
  return Number.isFinite(lim) ? lim : Infinity;
}

/** Where the partner layer's strip crosses this member's arm, as cornerEnd takes it: its binormal and range from this member's origin. */
function partnerOf(own, other, layer) {
  const c = dot({ x: own.origin.x - other.origin.x, y: own.origin.y - other.origin.y }, other.across);
  return { binormal: other.across, range: [layer.across[0] - c, layer.across[1] - c] };
}

/** [min, max] of S along an arm: where the partner's strip crosses it. */
const squareAlong = (arm, partner) => [cornerEnd({ dir: arm.dir, joint: 0 }, partner, true), cornerEnd({ dir: arm.dir, joint: 0 }, partner, false)];

/**
 * @typedef {object} LayerBond
 * @property {(course: number) => boolean} through - whether this layer runs through the corner on that course (always
 *   on a course the partner layer does not reach)
 * @property {(course: number) => number} end      - v where its units end at the corner on that course (the first unit starts there)
 * @property {number} bedEnd                        - v where a joint-material bed under the units ends: over S for the
 *   layer that runs through on the first course, at the inner edge of S for the other, so the bed is not counted twice
 * @property {[number, number]} square             - S along this member's arm, [outer, inner] in v
 * @property {string} partnerRole
 * @property {number} partnerLayer
 * @property {number} partnerCourses               - how many courses the partner layer has (Infinity: not limited)
 * @property {'bonded'|'butt'} setting             - the pair's setting: 'butt' only with opts.ignoreSettings
 */

/**
 * The bonded layers of a plan detail.
 * @param {object} detail
 * @param {(id: string) => object|undefined} profileOf
 * @param {{ ignoreSettings?: boolean, topOf?: (member: object, profile: object) => number|undefined }} [opts]
 *   ignoreSettings: every pair that meets at the corner, whatever corner_bond and layer_bonds say (each bond's setting
 *   says whether it would bond); topOf: the member's top at the corner (detail-space height above the datum), so a
 *   layer runs through on the courses its partner does not reach. Without it every course alternates.
 * @returns {Map<string, Map<number, LayerBond>>} member role -> layer key -> its bond
 */
export function detailCornerBonds(detail, profileOf, opts = {}) {
  const out = new Map();
  if ((detail?.plane ?? 'section') !== 'plan') return out;
  const members = (detail.members ?? []).map((m0, index) => {
    const m = resolveMember(detail, m0);
    const arm = armOf(m);
    const profile = profileOf(m.profile_id);
    if (!arm || !profile) return null;
    const top = opts.topOf?.(m, profile);
    return { m, index, arm, top: Number.isFinite(top) ? top : Infinity, layers: coursedLayers(m, profile) };
  }).filter((x) => x && x.layers.length);

  const taken = new Set();                                      // 'role:key': one partner per layer
  const throughRank = (x) => (/through/.test(x.m.role) ? 0 : 1);
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const [A, B] = [members[i], members[j]].sort((p, q) => throughRank(p) - throughRank(q) || p.index - q.index);
      if (!isRightAngle(A.arm.dir, B.arm.dir)) continue;
      for (const la of A.layers) {
        if (taken.has(`${A.m.role}:${la.key}`)) continue;
        const candidates = B.layers.filter((lb) => !taken.has(`${B.m.role}:${lb.key}`) && lb.materialId === la.materialId && sameCourses(la, lb));
        candidates.sort((p, q) => (p.key === la.key ? 0 : 1) - (q.key === la.key ? 0 : 1));
        for (const lb of candidates) {
          const pa = partnerOf(A.arm, B.arm, lb), pb = partnerOf(B.arm, A.arm, la);
          const sa = squareAlong(A.arm, pa), sb = squareAlong(B.arm, pb);
          // each layer's own end lies at the corner square, give or take a unit
          const near = (v, [s0, s1], tol) => v >= s0 - tol - EPS && v <= s1 + tol + EPS;
          if (!near(la.near, sa, la.depth) || !near(lb.near, sb, lb.depth)) continue;
          taken.add(`${A.m.role}:${la.key}`); taken.add(`${B.m.role}:${lb.key}`);
          // each layer's own setting (#273): the pair bonds only when both are bonded
          const setting = layerCornerBond(detail, A.m, la.key) === 'bonded' && layerCornerBond(detail, B.m, lb.key) === 'bonded' ? 'bonded' : 'butt';
          if (setting === 'butt' && !opts.ignoreSettings) break;
          const bond = (own, arm, partner, square, first, partnerRole, partnerLayer, partnerCourses) => {
            const spec = { dir: arm.dir, joint: Math.max(0, own.pitch - own.depth) };
            // above the partner's last course the corner square is this layer's to cover (#273)
            const through = (c) => c >= partnerCourses || runsThrough(c, first);
            return { through, end: (c) => cornerEnd(spec, partner, through(c)), bedEnd: first ? square[0] : square[1], square, partnerRole, partnerLayer, partnerCourses, setting };
          };
          if (!out.has(A.m.role)) out.set(A.m.role, new Map());
          if (!out.has(B.m.role)) out.set(B.m.role, new Map());
          out.get(A.m.role).set(la.key, bond(la, A.arm, pa, sa, true, B.m.role, lb.key, coursesUnder(lb, B.top)));
          out.get(B.m.role).set(lb.key, bond(lb, B.arm, pb, sb, false, A.m.role, la.key, coursesUnder(la, A.top)));
          break;
        }
      }
    }
  }
  return out;
}
