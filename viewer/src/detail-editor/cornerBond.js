/**
 * cornerBond.js
 *
 * Coursed layers of two members of a plan detail bonded at their corner (#267), as the model editor bonds coursed walls
 * at an L junction (#191). The corner arithmetic is courseBond.js's (cornerEnd, runsThrough, bondedSpans, isBondableAngle,
 * cornerCourse, cornerEndLine), so the detail and the model agree. Pure: no DOM, no Three.js.
 *
 * A coursed layer here is a band layer drawn as units in courses (member.layer_units with height_m and course_m) or a
 * profile region layer that repeats along the run and up the wall (layerRepeat with depth_m, repeat_x_m and
 * repeat_y_m). Two such layers of two members are bonded when:
 *
 *   - the detail is a plan and both layers are 'bonded' (layerCornerBond: layer_bonds, else corner_bond, default
 *     'bonded');
 *   - each member ends at the detail origin (extent 'forward' or 'backward'; a centred member has no end there) and the
 *     two members meet at a right angle or at an angle between 30 and 150 degrees in plan (isBondableAngle, #290); a
 *     centred member is a T's through member or one of a cross (below);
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
 * Corners at other angles (#290): no special units (BS 4729 squints, angle bricks); the units are cut. On even courses
 * the two leaves lap as at a right angle (the first runs through to the other's outer face, the other stops a joint
 * short of the first's inner face), the corner units cut to the other leaf's face; on odd courses both leaves' units
 * are cut along the corner's bisector (the diagonal of S), half a joint either side (cornerCourse 'mitre'). Each bond
 * gives the end of its units as a line across the layer (endLine: v = v0 + slope * local y), which memberShapes.js
 * cuts the first unit of the course on; end(c) is that line at the layer's mid-line, which the rest of the course is
 * laid from. A bed of joint material lies under each leaf up to the bisector, so the corner is bedded once.
 *
 * Members of different heights (#273): with opts.topOf, a layer counts its courses up to its member's top. On a course
 * that the partner layer does not reach (above a lower or sloping wall), this layer runs through and covers the corner
 * square, as sweep.js does in the model (partnerRows), instead of stopping short of an empty square.
 *
 * T junctions (#201, #335): a centred member (the through member: its line runs through its placement origin along its
 * rotation) and a member that ends at its origin (the butting member) at a bondable angle (isBondableAngle), with the
 * butting member's origin on the through member's line, within TEE_TOLERANCE_M. Each coursed layer of the butting member
 * toothes into its partner, the through member's nearest coursed layer on the butting member's side (layers that are not
 * coursed may lie between, another coursed layer may not), when the two are the same material with the same course height
 * and base and the butting layer's own end lies at the partner's strip, give or take a unit. The arithmetic is
 * courseBond.js's T section (teeToothed, teeEndLine, teeGap), as in the model. On odd courses (teeToothed) the butting
 * layer runs in to the partner's far face and the partner's units are cut away over its footprint, a joint clear either
 * side (closers either side); on even courses, course 0 among them, the butting layer stops a joint short of the
 * partner's near face and the partner runs on. At an angle other than a right angle the butting units are cut to the
 * partner's face and the partner's units along the butting layer's faces. With opts.topOf, on the courses the through
 * layer does not reach the butting layer runs in to the partner's far face, and on the courses the butting layer does not
 * reach the through layer runs on. Settings are as for a corner: the pair toothes only when both layers are 'bonded'. A
 * through layer may have several butting partners (one each side, or two Ts); their gaps accumulate. A layer already
 * bonded at an L corner is not toothed.
 *
 * Crosses (#335, #366): two centred members at a bondable angle whose lines cross within both their lengths
 * (lengthOf). Every pair of coursed layers, one from each member, meets where the two strips cross; the first member is,
 * as at a corner, the one whose role names the through wall, else the first in the detail. A pair of the same material
 * with the same course height and base, both 'bonded', interlocks: on even courses the first runs through and the
 * second's units are cut round it, a joint clear either side; on odd courses the reverse. A layer is cut only on the
 * courses the other layer reaches. The bed of joint material covers the crossing once: the layer with more courses (on
 * a tie the first) keeps its bed whole. Any other pair (different material, different course height or base, or a
 * 'butt' setting) cannot interlock and meets straight: the first member's layer runs through whole and the second's
 * units are cut round it (its own joint clear) on every one of its courses that stands beside the first (besideLayer).
 * The second's bed is then cut over the crossing, unless its layer reaches higher than the first's, when the first's
 * bed is cut instead if both have one. The cut layers carry gaps, as a T's through layer does, which add to those of
 * its Ts and of its other crossings.
 *
 * Still out of scope: a butting member whose foot is off the through member's line, a butting member meeting more than
 * one through member, curved members, and section details.
 *
 * Distances along a member's run are measured as v from the member's origin along its arm (away from the origin):
 * local x for a forward member, -local x for a backward one. That is the space buildMemberShapes lays its units in
 * before turning a backward member round. A through member's gaps are in its local x (its run, -length/2..length/2).
 */

import { describeLayers, effectiveOriginX, layerRepeat, isStackedSlab } from './memberShapes.js';
import { resolveMember } from './referenceOps.js';
import { isRightAngle, isBondableAngle, cornerEnd, cornerEndLine, cornerCourse, endAt, runsThrough, teeToothed, teeEndLine, teeGap, besideLayer } from '../geometry/courseBond.js';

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

/**
 * How far (metres) a butting member's origin may lie off a through member's line and still make a T (#201): 10 mm, a
 * joint's width, so a foot placed by hand or snapped to a face a few millimetres out still counts, while a member placed
 * at the through member's face (as in an L corner drawn with a centred member, 100 mm or more off) does not.
 */
export const TEE_TOLERANCE_M = 0.01;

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
 * (of one unit), near (v of the layer's own end at the origin), bed (its units lie on a bed of joint material) }.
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
      course: unit.course_m, base: 0, height: unit.height_m, bed: !!unit.joint_material_id, near: -(info[i].ends.near_m ?? 0),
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

/** The top of the last unit of a coursed layer of so many courses (Infinity: not limited). */
const topOfCourses = (layer, courses) => layer.base + (courses - 1) * layer.course + layer.height;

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
 * [min, max] of S along an arm at any angle (#290), at the middle of the layer's own width (at a right angle the edges
 * of S are square to the arm and this is squareAlong).
 */
function squareAt(arm, range, partner) {
  const own = { dir: arm.dir, binormal: arm.across, range, joint: 0 };
  const mid = (range[0] + range[1]) / 2;
  return [endAt(cornerEndLine(own, partner, 'through'), mid), endAt(cornerEndLine(own, partner, 'stop'), mid)];
}

/**
 * @typedef {object} LayerBond
 * @property {(course: number) => boolean} through - whether this layer runs through the corner on that course (always
 *   on a course the partner layer does not reach)
 * @property {(course: number) => 'through'|'stop'|'mitre'} how - how its units meet the corner on that course: lapped
 *   ('through', 'stop') or, at a corner other than a right angle, cut on the bisector on odd courses ('mitre', #290)
 * @property {(course: number) => number} end      - v where its units end at the corner on that course, at the layer's
 *   mid-line (the course is laid from there)
 * @property {(course: number) => {v: number, slope: number}} endLine - the end as a line across the layer: v + slope *
 *   local y (#290); slope 0 at a right angle
 * @property {number} bedEnd                        - v where a joint-material bed under the units ends, at the layer's
 *   mid-line: over S for the layer that runs through on the first course, at the inner edge of S for the other, so the
 *   bed is not counted twice; at another angle, on the bisector for both
 * @property {{v: number, slope: number}} bedLine   - the bed's end as a line across the layer (slope 0 at a right angle)
 * @property {boolean} [angled]                     - the corner is not a right angle (#290)
 * @property {[number, number]} square             - S along this member's arm, [outer, inner] in v (at the layer's
 *   mid-line)
 * @property {string} partnerRole
 * @property {number} partnerLayer
 * @property {number} partnerCourses               - how many courses the partner layer has (Infinity: not limited)
 * @property {'bonded'|'butt'} setting             - the pair's setting: 'butt' only with opts.ignoreSettings
 * @property {boolean} [tee]                        - the butting layer of a T (#201): through(c) is true on the courses
 *   it runs in to its partner's far face (toothed, or above the partner's top); square is the partner's strip along
 *   this member's arm, [far face, near face] in v at the layer's mid-line; the bed ends on the near face
 */

/**
 * The through layer of a T (#201), or either layer of a cross (#335).
 * @typedef {object} TeeThroughBond
 * @property {true} tee
 * @property {(course: number) => Array<[number, number, number]>} gaps - stretches of the member's local x (its run)
 *   where its units are cut away on that course, as courseBond.teeGap gives them ([a, b, slope]: from a + slope * local y
 *   to b + slope * local y): the footprint of each layer that runs in or through there, a joint clear either side
 * @property {Array<{gap: [number, number, number], on: (course: number) => boolean}>} cuts - every gap and its courses
 * @property {Array<[number, number, number]>} bedGaps - where its bed of joint material is cut away, at a cross whose
 *   other layer covers the crossing
 * @property {string} partnerRole                  - the first partner's member; a partner it can bond with comes before
 *   one it cannot (unlike)
 * @property {number} partnerLayer
 * @property {number} partnerCourses
 * @property {Array<{role: string, layer: number, courses: number, setting: 'bonded'|'butt', unlike?: true}>} partners -
 *   every layer that toothes into it or crosses it; unlike: a crossing layer of another material or other courses, which
 *   cannot interlock whatever the settings (#366), with setting 'butt'. The first layer of a straight crossing has a
 *   bond only when its bed is cut (no gaps), or when it has other partners.
 * @property {'bonded'|'butt'} setting             - 'bonded' when any partner bonds
 */

/**
 * The bonded layers of a plan detail.
 * @param {object} detail
 * @param {(id: string) => object|undefined} profileOf
 * @param {{ ignoreSettings?: boolean, topOf?: (member: object, profile: object) => number|undefined }} [opts]
 *   ignoreSettings: every pair that meets at the corner, whatever corner_bond and layer_bonds say (each bond's setting
 *   says whether it would bond); topOf: the member's top at the corner (detail-space height above the datum), so a
 *   layer runs through on the courses its partner does not reach. Without it every course alternates.
 * @returns {Map<string, Map<number, LayerBond|TeeThroughBond>>} member role -> layer key -> its bond (L corners, Ts and crosses)
 */
export function detailCornerBonds(detail, profileOf, opts = {}) {
  const out = new Map();
  if ((detail?.plane ?? 'section') !== 'plan') return out;
  const all = (detail.members ?? []).map((m0, index) => {
    const m = resolveMember(detail, m0);
    const profile = profileOf(m.profile_id);
    if (!profile) return null;
    const top = opts.topOf?.(m, profile);
    return { m, index, width: profile.width, arm: armOf(m), top: Number.isFinite(top) ? top : Infinity, layers: coursedLayers(m, profile) };
  }).filter((x) => x && x.layers.length);
  const members = all.filter((x) => x.arm);

  const taken = new Set();                                      // 'role:key': one partner per layer
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const [A, B] = [members[i], members[j]].sort((p, q) => throughRank(p) - throughRank(q) || p.index - q.index);
      if (!isBondableAngle(A.arm.dir, B.arm.dir)) continue;
      const right = isRightAngle(A.arm.dir, B.arm.dir);
      for (const la of A.layers) {
        if (taken.has(`${A.m.role}:${la.key}`)) continue;
        const candidates = B.layers.filter((lb) => !taken.has(`${B.m.role}:${lb.key}`) && lb.materialId === la.materialId && sameCourses(la, lb));
        candidates.sort((p, q) => (p.key === la.key ? 0 : 1) - (q.key === la.key ? 0 : 1));
        for (const lb of candidates) {
          // the partner's dir is needed for a cut on the bisector (#290)
          const pa = { ...partnerOf(A.arm, B.arm, lb), dir: B.arm.dir }, pb = { ...partnerOf(B.arm, A.arm, la), dir: A.arm.dir };
          const sa = right ? squareAlong(A.arm, pa) : squareAt(A.arm, la.across, pa);
          const sb = right ? squareAlong(B.arm, pb) : squareAt(B.arm, lb.across, pb);
          // each layer's own end lies at the corner square, give or take a unit
          const near = (v, [s0, s1], tol) => v >= s0 - tol - EPS && v <= s1 + tol + EPS;
          if (!near(la.near, sa, la.depth) || !near(lb.near, sb, lb.depth)) continue;
          taken.add(`${A.m.role}:${la.key}`); taken.add(`${B.m.role}:${lb.key}`);
          // each layer's own setting (#273): the pair bonds only when both are bonded
          const setting = layerCornerBond(detail, A.m, la.key) === 'bonded' && layerCornerBond(detail, B.m, lb.key) === 'bonded' ? 'bonded' : 'butt';
          if (setting === 'butt' && !opts.ignoreSettings) break;
          const bond = (own, arm, partner, square, first, partnerRole, partnerLayer, partnerCourses) => {
            const joint = Math.max(0, own.pitch - own.depth);
            const common = { square, partnerRole, partnerLayer, partnerCourses, setting };
            if (right) {
              const spec = { dir: arm.dir, joint };
              // above the partner's last course the corner square is this layer's to cover (#273)
              const through = (c) => c >= partnerCourses || runsThrough(c, first);
              const end = (c) => cornerEnd(spec, partner, through(c));
              const bedEnd = first ? square[0] : square[1];
              return { through, how: (c) => (through(c) ? 'through' : 'stop'), end, endLine: (c) => ({ v: end(c), slope: 0 }), bedEnd, bedLine: { v: bedEnd, slope: 0 }, ...common };
            }
            // another angle (#290): lapped on even courses, cut on the bisector on odd ones; through above the partner
            const spec = { dir: arm.dir, binormal: arm.across, range: own.across, joint };
            const mid = (own.across[0] + own.across[1]) / 2;
            const how = (c) => (c >= partnerCourses ? 'through' : cornerCourse(c, first, false));
            const endLine = (c) => cornerEndLine(spec, partner, how(c));
            const bedLine = cornerEndLine({ ...spec, joint: 0 }, partner, 'mitre');
            return {
              angled: true, how, through: (c) => how(c) === 'through', end: (c) => endAt(endLine(c), mid), endLine,
              bedEnd: endAt(bedLine, mid), bedLine, ...common,
            };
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
  teeBonds(detail, all, taken, out, opts);
  crossBonds(detail, all, out, opts);
  return out;
}

/** Members whose role names the through wall come first: they run through on the first course. */
const throughRank = (x) => (/through/.test(x.m.role) ? 0 : 1);

/** The through member's frame: its line through the placement origin along its rotation, or null when not centred. */
function lineOf(member) {
  if ((member.extent ?? 'centred') !== 'centred') return null;
  const pl = member.placement ?? {};
  const a = ((pl.rotation_deg ?? 0) * Math.PI) / 180;
  return { origin: { x: pl.offset_x_m ?? 0, y: pl.offset_y_m ?? 0 }, dir: { x: Math.cos(a), y: Math.sin(a) }, across: { x: -Math.sin(a), y: Math.cos(a) } };
}

const bondOut = (out, role) => { if (!out.has(role)) out.set(role, new Map()); return out.get(role); };

const pairSetting = (detail, X, lx, Y, ly) => (
  layerCornerBond(detail, X.m, lx.key) === 'bonded' && layerCornerBond(detail, Y.m, ly.key) === 'bonded' ? 'bonded' : 'butt');

/**
 * Adds a gap to the bond of layer `lt` of the centred member T, for layer `lb` of member B; `on` says on which courses
 * it is cut. With no gap, only the partner is recorded (a cross whose bed alone is cut, #366). Returns the bond.
 */
function addGap(out, T, lt, B, lb, gap, on, setting, unlike = false) {
  const layers = bondOut(out, T.m.role);
  const courses = coursesUnder(lb, B.top);
  let bond = layers.get(lt.key);
  if (!bond) {
    const cuts = [];
    bond = {
      tee: true, cuts, bedGaps: [], partners: [], partnerRole: B.m.role, partnerLayer: lb.key, partnerCourses: courses, setting,
      gaps: (c) => cuts.filter((e) => e.on(c)).map((e) => [...e.gap]),
    };
    layers.set(lt.key, bond);
  }
  if (gap) bond.cuts.push({ gap, on });
  bond.partners.push({ role: B.m.role, layer: lb.key, courses, setting, ...(unlike ? { unlike: true } : {}) });
  const lead = bond.partners.find((p) => !p.unlike) ?? bond.partners[0];
  Object.assign(bond, { partnerRole: lead.role, partnerLayer: lead.layer, partnerCourses: lead.courses });
  if (setting === 'bonded') bond.setting = 'bonded';
  return bond;
}

/** T junctions (#201, #335): adds the butting and through layers' bonds to `out`. `taken` holds the layers bonded at an L. */
function teeBonds(detail, all, taken, out, opts) {
  const throughs = all.map((x) => ({ ...x, line: lineOf(x.m) })).filter((x) => x.line);
  for (const T of throughs) {
    for (const B of all) {
      if (B === T || !B.arm || !isBondableAngle(T.line.dir, B.arm.dir)) continue;
      const rel = { x: B.arm.origin.x - T.line.origin.x, y: B.arm.origin.y - T.line.origin.y };
      if (Math.abs(dot(rel, T.line.across)) > TEE_TOLERANCE_M + EPS) continue;
      const foot = dot(rel, T.line.dir);                         // where the butting member meets the line, in T's local x
      if (T.m.length_m > 0 && Math.abs(foot) > T.m.length_m / 2 + EPS) continue;
      const side = Math.sign(dot(B.arm.dir, T.line.across));    // +1: the butting member lies on T's +local y side
      // the through member's coursed layer nearest the butting member: the largest hi on the +y side, smallest lo on -y
      const lt = T.layers.reduce((best, l) => (!best || (side > 0 ? l.across[1] > best.across[1] : l.across[0] < best.across[0]) ? l : best), null);
      if (!lt) continue;
      for (const lb of B.layers) {
        if (taken.has(`${B.m.role}:${lb.key}`)) continue;
        if (lb.materialId !== lt.materialId || !sameCourses(lb, lt)) continue;
        const partner = partnerOf(B.arm, T.line, lt);
        const square = squareAt(B.arm, lb.across, partner);      // [far face, near face] along the butting arm
        if (!(lb.near >= square[0] - lb.depth - EPS && lb.near <= square[1] + lb.depth + EPS)) continue;
        const setting = pairSetting(detail, T, lt, B, lb);
        taken.add(`${B.m.role}:${lb.key}`);
        if (setting === 'butt' && !opts.ignoreSettings) continue;
        const partnerCourses = coursesUnder(lt, T.top), buttCourses = coursesUnder(lb, B.top);
        const spec = { dir: B.arm.dir, binormal: B.arm.across, range: lb.across, joint: Math.max(0, lb.pitch - lb.depth) };
        const mid = (lb.across[0] + lb.across[1]) / 2;
        // runs in to the far face when toothed, and above the through layer's top, where there is nothing to stop against
        const through = (c) => c >= partnerCourses || teeToothed(c);
        const endLine = (c) => teeEndLine(spec, partner, through(c));
        const bedLine = teeEndLine({ ...spec, joint: 0 }, partner, false);
        bondOut(out, B.m.role).set(lb.key, {
          tee: true, through, endLine, end: (c) => endAt(endLine(c), mid), bedLine, bedEnd: endAt(bedLine, mid), square,
          ...(isRightAngle(T.line.dir, B.arm.dir) ? {} : { angled: true }),
          partnerRole: T.m.role, partnerLayer: lt.key, partnerCourses, setting,
        });
        const gap = teeGap(lb.across, B.arm.across, T.line.dir, lt.pitch - lt.depth, T.line.across, rel);
        addGap(out, T, lt, B, lb, gap, (c) => teeToothed(c) && c < buttCourses, setting);
      }
    }
  }
}

/** A centred member's length along its line: its own length_m, else as the detail's 3D view draws it. */
function lengthOf(detail, x) {
  if (x.m.length_m > 0) return x.m.length_m;
  if (x.m.kind === 'column' && x.width > 0) return x.width;
  const ext = detail?.geometry?.extrusion_m;
  return ext > 0 ? ext : Infinity;
}

/** Crosses of two centred members (#335, #366): adds the gaps of each pair of layers that meet to `out`. */
function crossBonds(detail, all, out, opts) {
  const centred = all.map((x) => ({ ...x, line: lineOf(x.m) })).filter((x) => x.line)
    .sort((p, q) => throughRank(p) - throughRank(q) || p.index - q.index);
  for (let i = 0; i < centred.length; i++) {
    for (let j = i + 1; j < centred.length; j++) {
      const A = centred[i], B = centred[j];                      // A runs through on the first course
      if (!isBondableAngle(A.line.dir, B.line.dir)) continue;
      const rel = { x: B.line.origin.x - A.line.origin.x, y: B.line.origin.y - A.line.origin.y };
      const back = { x: -rel.x, y: -rel.y };
      // where the lines cross, along each from its own origin
      const alongA = dot(rel, B.line.across) / dot(A.line.dir, B.line.across);
      const alongB = dot(back, A.line.across) / dot(B.line.dir, A.line.across);
      if (Math.abs(alongA) > lengthOf(detail, A) / 2 + EPS || Math.abs(alongB) > lengthOf(detail, B) / 2 + EPS) continue;
      for (const la of A.layers) {
        for (const lb of B.layers) {
          const unlike = la.materialId !== lb.materialId || !sameCourses(la, lb);
          const setting = unlike ? 'butt' : pairSetting(detail, A, la, B, lb);
          const coursesA = coursesUnder(la, A.top), coursesB = coursesUnder(lb, B.top);
          const gapA = (joint) => teeGap(lb.across, B.line.across, A.line.dir, joint, A.line.across, rel);
          const gapB = (joint) => teeGap(la.across, A.line.across, B.line.dir, joint, B.line.across, back);
          if (!unlike && (setting === 'bonded' || opts.ignoreSettings)) {
            const bondA = addGap(out, A, la, B, lb, gapA(la.pitch - la.depth), (c) => !runsThrough(c, true) && c < coursesB, setting);
            const bondB = addGap(out, B, lb, A, la, gapB(lb.pitch - lb.depth), (c) => runsThrough(c, true) && c < coursesA, setting);
            if (setting === 'bonded' && la.bed && lb.bed) {
              if (coursesB > coursesA) bondA.bedGaps.push(gapA(0)); else bondB.bedGaps.push(gapB(0));
            }
            continue;
          }
          // straight (#366): A's layer runs through whole, B's stops either side of it wherever it stands beside it
          const topA = topOfCourses(la, coursesA);
          const beside = (c) => besideLayer(lb.base + c * lb.course, lb.base + c * lb.course + lb.height, la.base, topA);
          const bondB = addGap(out, B, lb, A, la, gapB(lb.pitch - lb.depth), beside, setting, unlike);
          if (!lb.bed) continue;
          if (!(topOfCourses(lb, coursesB) > topA + EPS)) bondB.bedGaps.push(gapB(0));
          else if (la.bed) addGap(out, A, la, B, lb, null, null, setting, unlike).bedGaps.push(gapA(0));
        }
      }
    }
  }
}
