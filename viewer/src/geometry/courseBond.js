/**
 * courseBond.js
 *
 * The plan arithmetic of bonding coursed layers at a corner (#191), kept apart from sweep.js and the junction code so it
 * can be tested on its own. Nothing here touches Three.js or typed arrays.
 *
 * A corner is two arms meeting at a point J: two walls that meet at a junction, or two segments of one path. An arm
 * runs away from J along the unit direction `dir`; its layers sit at lateral offsets x (profile x, origin applied) from
 * the path along `binormal` (the path tangent crossed with world Z). With v the distance from J along an arm, a layer of
 * the other arm covers, along this arm, the strip v = x * (otherBinormal . dir) for x across its own thickness. Where
 * the two strips cross is the corner square S: the bricks at the corner.
 *
 * As a bricklayer does it, on one course the unit of arm A runs through to cover S and arm B stops against it; on the
 * next course the reverse. The units of each course are then laid from the corner outwards (closers where grids meet),
 * so the joints stagger by the width of S plus a joint, which is the half-bond.
 *
 * Only a plain corner is bonded: two horizontal arms at right angles, layers with the same course height. Anything else
 * (a T, an angle other than 90 degrees, different course heights, a curve) keeps the old behaviour: the units are only
 * clipped by the trim plane (junctions) or split on the mitre frame (path corners).
 */

const EPS = 1e-9;

/** How near to a right angle (the dot product of the arm directions) a corner must be to be bonded. */
export const RIGHT_ANGLE_TOLERANCE = 0.02;

/** The most course rows one layer can have (a guard, as in sweep.js). */
const MAX_ROWS = 20001;

/**
 * Row offsets (the dy added to the unit's profile) of a coursed layer: rows go up while a whole row fits under shape.rowTop.
 * @param {{repeat: object, points: Array<{x,y}>, rowTop?: number}} shape
 * @returns {number[]}
 */
export function courseRows(shape) {
  const rep = shape.repeat;
  const yhi = Math.max(...shape.points.map(p => p.y));
  const rows = [];
  for (let r = 0; rows.length < MAX_ROWS; r++) {
    const dy = rep.rise + (rep.up ? r * rep.pitchUp : 0);
    if (r > 0 && (!rep.up || !(shape.rowTop > 0) || yhi + dy > shape.rowTop + EPS)) break;
    rows.push(dy);
  }
  return rows;
}

/** [min, max] of the profile x of a shape (its lateral extent across the wall). */
export function lateralRange(shape) {
  const xs = shape.points.map(p => p.x);
  return [Math.min(...xs), Math.max(...xs)];
}

/**
 * Whether two coursed layers have the same course height, so that course r of one is level with course r of the other.
 * The bottom of the unit is compared too, as the rows are placed from it.
 */
export function sameCourses(a, b) {
  const ra = a?.repeat, rb = b?.repeat;
  if (!ra || !rb || !ra.alongRun || !rb.alongRun || !ra.up || !rb.up) return false;
  const near = (x, y) => Math.abs(x - y) < 1e-6;
  const low = (s) => Math.min(...s.points.map(p => p.y));
  return near(ra.pitchUp, rb.pitchUp) && near(ra.rise, rb.rise) && near(low(a), low(b));
}

/**
 * The partner of a layer among the layers of the profile on the other arm: the layer at the same place in the assembly
 * when it is the same material with the same course height, else the first layer that is.
 */
export function pairLayer(shape, index, partnerShapes) {
  const ok = (p) => p && p !== null && p.materialId === shape.materialId && sameCourses(shape, p);
  if (ok(partnerShapes[index])) return partnerShapes[index];
  return partnerShapes.find(ok) ?? null;
}

const dot2 = (a, b) => a.x * b.x + a.y * b.y;

/** Whether two plan directions are at right angles. */
export function isRightAngle(a, b) {
  return Math.abs(dot2(a, b)) < RIGHT_ANGLE_TOLERANCE;
}

/**
 * Where the units of one arm end at the corner, on each course, as the distance v from J along the arm (negative: past J
 * on the far side, which is outside the corner). On a course where this arm runs through, its units end at the near
 * edge of S (the face of the other arm's layer that is nearest to J) so they cover S; where it stops, they end a joint
 * short of the far edge of S, so the other arm's unit that covers S has its joint.
 *
 * @param {{dir:{x,y}, range:[number,number], joint:number}} own      - this arm: direction away from J, lateral extent of its layer, joint (pitch - unit length)
 * @param {{binormal:{x,y}, range:[number,number]}} partner           - the other arm's layer
 * @param {boolean} through
 */
export function cornerEnd(own, partner, through) {
  const k = dot2(partner.binormal, own.dir);                      // +-1 for arms at right angles
  const a = partner.range[0] * k, b = partner.range[1] * k;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return through ? lo : hi + Math.max(0, own.joint);
}

/**
 * Which arm runs through on course r: the arm that runs through on the first course does so on every even course.
 * @param {number} r
 * @param {boolean} throughFirst
 */
export const runsThrough = (r, throughFirst) => (r % 2 === 0) === throughFirst;

/**
 * Spans of units along a run between lo and hi (path distances) for a coursed layer, with the ends that meet a corner
 * anchored: a unit of full length starts exactly at lo (an anchored start) and another ends exactly at hi (an anchored
 * end), and the rest follow at the layer's pitch from the anchored end. A free end is cut where the run ends.
 *
 * When both ends are anchored the grids laid from each end meet in the middle of the run; the gap is filled with a
 * closer. A closer is at least a quarter of a unit, and the last unit of the start grid is shortened to make it so.
 *
 * @param {{depth:number, pitchRun:number}} rep
 * @returns {Array<[number, number]>} spans in increasing order
 */
export function bondedSpans(rep, lo, hi, startAnchored, endAnchored) {
  const { depth, pitchRun: pitch } = rep;
  const total = hi - lo;
  if (!(total > EPS)) return [];
  const joint = Math.max(0, pitch - depth);
  const fromStart = (limit) => {
    const out = [];
    for (let k = 0; ; k++) {
      const a = lo + k * pitch;
      if (a >= limit - EPS) break;
      out.push([a, Math.min(a + depth, limit)]);
      if (out.length > MAX_ROWS) break;
    }
    return out;
  };
  if (startAnchored && !endAnchored) return fromStart(hi);
  if (!startAnchored && endAnchored) {
    // laid from hi, so mirror: the same grid measured from the other end
    const m = bondedSpans(rep, 0, total, true, false);
    return m.map(([a, b]) => [hi - b, hi - a]).reverse();
  }
  if (!startAnchored && !endAnchored) return fromStart(hi);

  // both anchored
  const minCloser = depth / 4;
  if (total <= 2 * depth + joint + EPS) return fromStart(hi);
  const out = [];
  let lastEnd = lo;
  for (let k = 0; ; k++) {
    const a = lo + k * pitch, b = a + depth;
    if (b > hi - depth - joint + EPS) break;
    out.push([a, b]);
    lastEnd = b;
  }
  const endUnit = [hi - depth, hi];
  let closer = (hi - depth - joint) - (lastEnd + joint);      // room between the last unit and the end unit, less two joints
  if (closer < minCloser) {
    const shorten = minCloser - closer;                       // take it from the last unit so the closer is not a sliver
    const last = out[out.length - 1];
    last[1] -= shorten;
    lastEnd = last[1];
    closer = minCloser;
  }
  out.push([lastEnd + joint, lastEnd + joint + closer]);
  out.push(endUnit);
  return out;
}

/** How far (metres) the joint-material bed of a band built as units is set back from each face of the band, at most. */
export const BED_RECESS_M = 0.002;

/**
 * A band layer drawn as units in courses by a plan detail (#273): the member's layer_units entry for the layer, with
 * height_m and course_m, turns the band into a coursed layer that sweep.js lays and bonds like a profile region layer
 * that repeats along and up the wall (layerRepeat). The unit is as thick as the band, height_m tall, its first course
 * on the band's bottom; depth_m long, at a pitch of repeat_m along the run; courses at course_m up to the band's top
 * (rowTop, the wall's height, so courseRows counts the courses as the detail's 3D view does). bond 'running' shifts
 * every second course by half the pitch, as the detail does away from a corner. start_m and count are not used: the
 * units fill the run, laid from a bonded corner or else from the path start. With joint_material_id the shape carries
 * it (jointMaterialId, as a coursed region layer does) and `bed`: the band in the joint material, set back by
 * BED_RECESS_M (at most a quarter of the band's thickness) from each face, which the units sit in, as the detail draws
 * the bed; set back, its faces do not fight the units' faces and the joints read as recessed.
 *
 * @param {{points: Array<{x,y}>, materialId: string, width: number, layer: number, function?: string}} band - a band
 *   shape (buildProfileShape)
 * @param {{depth_m: number, repeat_m: number, height_m: number, course_m: number, bond?: string, material_id?: string,
 *   joint_material_id?: string}|null|undefined} unit
 * @returns {object|null} the coursed shape, or null when the band is not a band or the unit cannot be coursed
 */
export function bandUnits(band, unit) {
  const pos = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (!band || band.repeat || !(band.width > 0) || !Array.isArray(band.points) || band.points.length < 3) return null;
  if (!unit || !pos(unit.depth_m) || !pos(unit.repeat_m) || !pos(unit.height_m) || !pos(unit.course_m)) return null;
  const xs = band.points.map(p => p.x), ys = band.points.map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), top = Math.max(...ys);
  if (!(top - y0 >= unit.height_m - EPS)) return null;
  const pitchRun = Math.max(unit.repeat_m, unit.depth_m);
  const rect = (a, b, lo, hi) => [{ x: a, y: lo }, { x: b, y: lo }, { x: b, y: hi }, { x: a, y: hi }];
  const joint = typeof unit.joint_material_id === 'string' && unit.joint_material_id ? unit.joint_material_id : null;
  const r = Math.min(BED_RECESS_M, (x1 - x0) / 4);
  return {
    materialId: unit.material_id ?? band.materialId,
    function:   band.function,
    layer:      band.layer,
    width:      band.width,
    points:     rect(x0, x1, y0, y0 + unit.height_m),
    repeat:     { alongRun: true, up: true, depth: unit.depth_m, pitchRun, pitchUp: unit.course_m, stagger: unit.bond === 'running' ? pitchRun / 2 : 0, rise: 0 },
    rowTop:     top,
    fromBand:   true,
    ...(joint ? { jointMaterialId: joint, bed: { materialId: joint, function: band.function, layer: band.layer, width: band.width, points: rect(x0 + r, x1 - r, y0, top) } } : {}),
  };
}

/**
 * T junctions (#201). One wall (the butting wall) ends on the run of another (the through wall), at right angles. As a
 * bricklayer toothes it: on even courses the through wall's units run on past the junction and the butting wall's
 * units stop a joint short of the through wall's leaf; on odd courses the butting wall's units run into that leaf, as
 * far as its far face, and the through wall's units are cut back either side of them (closers), a joint clear. Only a
 * coursed layer of the butting wall and the coursed layer of the through wall that it meets (teePartner) are toothed;
 * every other layer keeps its plain end. Course 0 is never toothed, so a T reads like a butt on the first course.
 *
 * The butting wall's end on each course is cornerEnd(own, partner, teeToothed(r)): the partner's far face when toothed
 * (cornerEnd 'through'), a joint beyond its near face otherwise. The through wall's gap is teeGap.
 */

/** Whether the butting layer runs into the through wall's leaf on course r (and the through layer is cut round it). */
export const teeToothed = (r) => r % 2 === 1;

/**
 * The layer of the through wall that a coursed layer of the butting wall toothes into: the nearest coursed layer of the
 * through wall on the butting wall's side, when it is the same material with the same course height. Layers that are
 * not coursed (a plaster finish, say) may lie between, as the toothing runs through them; another coursed layer may not.
 *
 * @param {object} shape - the butting wall's layer (profile shape with repeat)
 * @param {Array<object>} throughShapes - the through wall's profile shapes
 * @param {number} side - +1 when the butting wall lies on the through wall's +x (binormal) side, -1 on its -x side
 * @returns {number} index into throughShapes, or -1
 */
export function teePartner(shape, throughShapes, side) {
  if (!shape?.repeat?.alongRun || !shape.repeat.up || !(side === 1 || side === -1)) return -1;
  let best = -1, bestFace = -Infinity;
  throughShapes.forEach((s, i) => {
    if (!s?.repeat?.alongRun || !s.repeat.up) return;
    const [lo, hi] = lateralRange(s);
    const face = side > 0 ? hi : -lo;                            // the face that the butting wall meets, larger is nearer
    if (face > bestFace + 1e-9) { best = i; bestFace = face; }
  });
  if (best < 0) return -1;
  const p = throughShapes[best];
  return p.materialId === shape.materialId && sameCourses(shape, p) ? best : -1;
}

/**
 * The stretch of the through wall's run that a toothed course of the butting layer takes up, a joint clear either side:
 * [a, b] as distances along the through wall from the foot of the butting wall's path end.
 * @param {[number, number]} buttRange - lateralRange of the butting layer (about the butting wall's path)
 * @param {{x,y}} buttBinormal - the butting wall's binormal in plan
 * @param {{x,y}} throughTangent - the through wall's direction in plan
 * @param {number} joint - the through layer's joint (pitch - unit length)
 */
export function teeGap(buttRange, buttBinormal, throughTangent, joint) {
  const k = dot2(buttBinormal, throughTangent);                 // +-1 at right angles
  const a = buttRange[0] * k, b = buttRange[1] * k;
  const j = Math.max(0, joint);
  return [Math.min(a, b) - j, Math.max(a, b) + j];
}

/**
 * Spans with the gaps taken out: each span is cut where it overlaps a gap; pieces shorter than `minPiece` are dropped.
 * @param {Array<[number, number]>} spans
 * @param {Array<[number, number]>} gaps
 * @param {number} [minPiece]
 */
export function cutSpans(spans, gaps, minPiece = 1e-4) {
  if (!gaps?.length) return spans;
  let out = spans.map(s => [s[0], s[1]]);
  for (const [g0, g1] of gaps) {
    const next = [];
    for (const [a, b] of out) {
      if (b <= g0 || a >= g1) { next.push([a, b]); continue; }
      if (g0 - a >= minPiece) next.push([a, g0]);
      if (b - g1 >= minPiece) next.push([g1, b]);
    }
    out = next;
  }
  return out;
}
