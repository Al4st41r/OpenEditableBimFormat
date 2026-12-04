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
 *   - the detail is a plan and its corner_bond is not 'butt' (the default is 'bonded');
 *   - each member ends at the detail origin (extent 'forward' or 'backward'; a centred member has no end there) and the
 *     two members run at right angles in plan;
 *   - the layers are the same material (the unit's material, else the layer's) with the same course height and base;
 *   - the layers cross, and each layer's own end (its layer_ends near_m, or the member's end for a region layer) lies
 *     at the corner square S, where the two layers' strips cross, give or take one unit length.
 *
 * Then, as a bricklayer does it, on one course the units of one leaf run through to cover S and the other leaf stops a
 * joint short of S; on the next course the reverse. The member whose role names the through wall, else the first of
 * the two in the detail, runs through on the first course. Each course is laid from the corner outwards, so the joints
 * stagger by the width of S plus a joint: the half bond of a stretcher bond with 215 mm bricks in a 102.5 mm leaf.
 * Stored layer_ends near_m values are not used for a bonded layer's units, only to find the corner.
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
 * The coursed layers of a member: { key, materialId, across: [lo, hi] (local y), depth, pitch, course, base, near (v
 * of the layer's own end at the origin) }.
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
      out.push({ key: info[i].key, materialId: layer.material_id, across, depth: rep.depth, pitch: rep.pitchRun, course: rep.pitchUp, base: low + rep.rise, near: 0 });
      return;
    }
    const unit = info[i].unit;
    if (!unit || !(unit.course_m > 0) || !(unit.height_m > 0) || !(unit.depth_m > 0) || !(unit.repeat_m > 0)) return;
    out.push({
      key: info[i].key, materialId: unit.material_id ?? layer.material_id, across, depth: unit.depth_m, pitch: unit.repeat_m,
      course: unit.course_m, base: 0, near: -(info[i].ends.near_m ?? 0),
    });
  });
  return out;
}

const sameCourses = (a, b) => Math.abs(a.course - b.course) < EPS && Math.abs(a.base - b.base) < EPS;

/** Where the partner layer's strip crosses this member's arm, as cornerEnd takes it: its binormal and range from this member's origin. */
function partnerOf(own, other, layer) {
  const c = dot({ x: own.origin.x - other.origin.x, y: own.origin.y - other.origin.y }, other.across);
  return { binormal: other.across, range: [layer.across[0] - c, layer.across[1] - c] };
}

/** [min, max] of S along an arm: where the partner's strip crosses it. */
const squareAlong = (arm, partner) => [cornerEnd({ dir: arm.dir, joint: 0 }, partner, true), cornerEnd({ dir: arm.dir, joint: 0 }, partner, false)];

/**
 * @typedef {object} LayerBond
 * @property {(course: number) => boolean} through - whether this layer runs through the corner on that course
 * @property {(course: number) => number} end      - v where its units end at the corner on that course (the first unit starts there)
 * @property {number} bedEnd                        - v where a joint-material bed under the units ends: over S for the
 *   layer that runs through on the first course, at the inner edge of S for the other, so the bed is not counted twice
 * @property {[number, number]} square             - S along this member's arm, [outer, inner] in v
 * @property {string} partnerRole
 * @property {number} partnerLayer
 */

/**
 * The bonded layers of a plan detail.
 * @param {object} detail
 * @param {(id: string) => object|undefined} profileOf
 * @returns {Map<string, Map<number, LayerBond>>} member role -> layer key -> its bond
 */
export function detailCornerBonds(detail, profileOf) {
  const out = new Map();
  if ((detail?.plane ?? 'section') !== 'plan' || cornerBondOf(detail) === 'butt') return out;
  const members = (detail.members ?? []).map((m0, index) => {
    const m = resolveMember(detail, m0);
    const arm = armOf(m);
    const profile = profileOf(m.profile_id);
    return arm && profile ? { m, index, arm, layers: coursedLayers(m, profile) } : null;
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
          const bond = (own, arm, partner, square, first, partnerRole, partnerLayer) => {
            const spec = { dir: arm.dir, joint: Math.max(0, own.pitch - own.depth) };
            const through = (c) => runsThrough(c, first);
            return { through, end: (c) => cornerEnd(spec, partner, through(c)), bedEnd: first ? square[0] : square[1], square, partnerRole, partnerLayer };
          };
          if (!out.has(A.m.role)) out.set(A.m.role, new Map());
          if (!out.has(B.m.role)) out.set(B.m.role, new Map());
          out.get(A.m.role).set(la.key, bond(la, A.arm, pa, sa, true, B.m.role, lb.key));
          out.get(B.m.role).set(lb.key, bond(lb, B.arm, pb, sb, false, A.m.role, la.key));
          taken.add(`${A.m.role}:${la.key}`); taken.add(`${B.m.role}:${lb.key}`);
          break;
        }
      }
    }
  }
  return out;
}
