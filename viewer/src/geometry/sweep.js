/**
 * sweep.js
 *
 * Sweeps an array of 2D profile layer shapes along a 3D polyline path.
 * Returns one mesh object per layer, each with flat typed arrays ready for
 * THREE.BufferGeometry.
 *
 * Framing convention:
 *   World Z is treated as the fixed "up" direction.
 *   binormal = normalize(cross(tangent, worldZ))  — runs across wall thickness
 *   normal   = normalize(cross(binormal, tangent)) — face outward normal
 *
 *   Profile X maps to the binormal direction (across thickness).
 *   Profile Y maps directly to world Z (vertical height).
 *
 * This framing avoids frame twist on horizontal paths — the normal assumption
 * for architectural walls. For vertical paths (tangent ∥ worldZ), binormal
 * falls back to (1, 0, 0) and profile Y runs along tangent × binormal (world Y
 * on an upward path), so a column's section lies in plan.
 *
 * Geometry layout per layer (N path frames, M profile vertices):
 *   Side vertices:   each flat side face has vertices of its own, so that its normal is its own (#210). A profile
 *                    corner or path corner of SMOOTH_ANGLE_DEG or more splits the vertices there; a gentler turn (an
 *                    arc tessellated into short edges) shares them, with a smoothed normal. With every corner crisp:
 *                    (N-1) × M × 4 (a box along a straight line: 16); with every turn gentle: N × M.
 *   Start cap verts: M      (ear-clipped, (M-2) triangles; see polygonTriangles.js)
 *   End cap verts:   M      (same, reversed winding)
 *
 *   Side indices:    (N-1) × M × 6  (two triangles per quad)
 *   Cap indices:     (M-2) × 3 × 2
 *
 * All coordinates in metres, right-hand Z-up (OEBF convention).
 *
 * See: docs/decisions/2026-03-02-junction-trim-algorithm.md
 */
import { polygonTriangles } from './polygonTriangles.js';
import { repeatRunSpans } from '../detail-editor/memberShapes.js';
import { courseRows, lateralRange, pairLayer, isRightAngle, isBondableAngle, cornerEndLine, cornerCourse, endAt, bondedSpans, bandUnits, teeEndLine, teeToothed, cutSpans, cutCells, cutsCourse, lineOnSegment, MIN_CORNER_ANGLE_DEG } from './courseBond.js';
import { topPlanes, insertTopBreaks, maxTopAbovePath, clampMeshToTop, pathHeightAt } from './wallTop.js';

/**
 * Sweep options, taken from an element's fields (see sweepOptionsFromElement).
 *
 * @typedef {object} SweepOptions
 * @property {'perpendicular'|'fixed'|'twisted'} [sweepMode='perpendicular']
 *   perpendicular: the profile follows the path. fixed: the orientation of the
 *   first frame is kept along the whole path. twisted: the profile turns about
 *   the path at twistPerMetre.
 * @property {'flat'|'angled'|'open'|'junction'} [capStart='flat']
 * @property {'flat'|'angled'|'open'|'junction'} [capEnd='flat']
 *   open leaves the end uncapped. angled is cut at capStartAngleDeg / capEndAngleDeg
 *   (square when the angle is absent or 0). junction is capped flat here; junction
 *   ends are trimmed afterwards by the junction renderer.
 * @property {number} [capStartAngleDeg=0] - angle of an angled start, degrees from square:
 *   seen from above, the anticlockwise turn from the path's outward direction at that end
 *   to the outward normal of the end face, which pivots on the path (element schema)
 * @property {number} [capEndAngleDeg=0] - angle of an angled end, measured the same way
 * @property {number} [startOffset=0] - metres removed from the start (negative extends)
 * @property {number} [endOffset=0]   - metres removed from the end (negative extends)
 * @property {number} [twistPerMetre=0] - degrees per metre, twisted mode only
 * @property {object|object[]} [top] - the element's sloping top (#187, wallTop.js): one plane or a list, the lowest wins
 * @property {{start?: JunctionBond, end?: JunctionBond, tees?: Array<TeeBond>}} [bonds] - the other wall at a corner
 *   or T junction at either end of the path, and the walls that butt into this one at a T on its run or cross it, for
 *   bonding coursed layers there (junctionBonds in junctionBonds.js builds it, #191, #201, #366)
 * @property {boolean} [joints=true] - false: no joint mesh for a coursed layer with a joint material (jointShape)
 * @property {boolean} [units=false] - true: a mesh of units laid along the run lists them in `units` (SweptUnit, #367)
 */

/**
 * One physical piece laid in a coursed layer (#367): its triangles are mesh.indices[start .. start + count), a closed
 * solid or abutting closed solids (the parts either side of a path vertex, the convex pieces of a cut unit).
 *
 * @typedef {object} SweptUnit
 * @property {number} start
 * @property {number} count  - a multiple of 3
 * @property {boolean} cut   - not a full unit as made: shorter than the unit along the run, an end that is skewed, part
 *   taken by a gap, region or end cut, bent at a vertex that turns MIN_CORNER_ANGLE_DEG or more, or lowered by the top
 */

/**
 * A wall that butts into this one at a T on its run (#201), or crosses it (#366): each listed layer of this wall has its
 * units cut away over the gap, where the other wall's layer runs, on the courses the entry names. By default those are
 * the toothed courses of a T (courseBond.teeToothed). A butting wall has such an entry of its own only where one of the
 * two walls bends close to the T.
 *
 * @typedef {object} TeeBond
 * @property {{x:number,y:number,z:number}} point - the foot of the butting wall's path end on this wall's path, or where
 *   the two paths cross
 * @property {{x:number,y:number}} tangent        - this wall's direction there, which the gaps are measured along
 * @property {Array<TeeLayer>} layers
 *
 * @typedef {object} TeeLayer
 * @property {number} index                       - this wall's layer (index into its shapes)
 * @property {[number,number,number]} [gap]       - [a, b, slope] from the point along `tangent` (courseBond.teeGap: its
 *   sides slope across the layer at an angle that is not a right angle, #335). Not given on an entry with only `regions`
 * @property {number} rows                        - the courses cut are below this one: how many the other layer has
 * @property {'odd'|'even'|'all'} [cut='odd']     - which courses are cut (courseBond.cutsCourse)
 * @property {number} [from=0]                    - the first course that may be cut
 * @property {number} [clear]                     - at a cross: the gap and regions are the other layer's bare footprint,
 *   and the joint of the layer as swept is left clear on either side, `clear` (1 / sin of the angle) times it along the
 *   run. A T's gap has the joint in it already
 * @property {Array<Array<[number,number,number]>>} [regions] - used instead of `gap` where a wall bends near the junction
 *   (#366): the other layer's footprint, segment by segment, as convex plan regions (courseBond.js, "Bends")
 * @property {number} [reach]                     - with regions: how far along this wall's path either side of the point
 *   the segments lie that they may cut, so that a remote part of a U-shaped or closed path is left alone
 * @property {boolean} [bed]                      - the entry cuts the layer's bed of joint material (bandUnits' `bed`, or
 *   the joint core, jointShape), not its units
 */

/**
 * The wall a path end meets at a corner junction, as far as bonding its coursed layers needs.
 *
 * @typedef {object} JunctionBond
 * @property {{x:number,y:number}} dir      - plan direction of the other wall, away from the junction point
 * @property {{x:number,y:number}} binormal - the other wall's path tangent crossed with Z, in plan
 * @property {Array} shapes                 - the other wall's profile shapes (buildProfileShape)
 * @property {boolean} throughFirst         - this wall runs through on the first course (and every even one)
 * @property {boolean} [courseBond]         - false when the junction's detail has corner_bond 'butt' (#267) and does not
 *   fit the corner: no coursed layer is bonded at this end; each is cut at its layer end, straight, like any other layer
 * @property {number[]} [buttLayers]        - layer numbers (shape.layer, the layer's number in the profile) of this
 *   wall's coursed layers that are not bonded at this end but cut straight at their layer ends (#273): the layer's own
 *   corner bond, or its partner's in the other wall, is 'butt' in the junction's plan detail (junctionBonds.js)
 * @property {number[]} [otherButtLayers]   - the same for the other wall's layers (its own bond's buttLayers): cut straight,
 *   they do not run into the outer corner, so the fill of `extend` does not leave them out (#368)
 * @property {Array<object|null>} [bandUnits] - per layer of this wall (by index), the detail's layer_units entry that
 *   builds that band layer as coursed units (#273; courseBond.bandUnits), or null to keep the layer as it is. Both
 *   bonds of a wall carry the same list; sweepProfile applies it (bondedShapes) before it sweeps. A band so built has a
 *   mesh of units, which carries the joint-material bed as `bed` (a mesh of its own) when the unit has a
 *   joint_material_id
 * @property {boolean|'mitre'} [extend]    - this wall carries its layers on past the path end to fill the outer corner (#199): true on a butt (the wall that runs through), 'mitre' on both walls of a mitre.
 *   At a corner that is not a right angle (#336) a butt runs on to the line of the other wall's outer face, a mitre far
 *   enough for the trim plane on the bisector to cut it
 * @property {{offset:number, partners:number[]}} [tee] - this path end butts into the run of the other wall at a T
 *   (#201): the end's lateral offset from that wall's path, and per layer of this wall the index of the other wall's
 *   layer it toothes into (-1: none, the layer keeps its trim plane). dir and binormal are then the other wall's
 *   direction and binormal at the T, shapes its shapes, and throughFirst false.
 * @property {Array<{at:number, skew:number}|null>} [layerEnds] - per layer of this wall, where it ends so that it meets the
 *   matching layer of the other wall (#206, cornerLayers.js): at the distance at + skew * x from the corner along this
 *   wall's arm, for profile x (skew 0: a square cut; not 0 on a mitre, or at a corner that is not a right angle, #336).
 *   null for a layer with no match, which keeps `extend` and the trim plane
 */

/** Read the sweep options from an element entity. Missing fields give the defaults. */
export function sweepOptionsFromElement(element) {
  const e = element ?? {};
  return {
    sweepMode:     e.sweep_mode ?? 'perpendicular',
    capStart:      e.cap_start ?? 'flat',
    capEnd:        e.cap_end ?? 'flat',
    startOffset:   e.start_offset ?? 0,
    endOffset:     e.end_offset ?? 0,
    twistPerMetre: e.twist_per_metre ?? 0,
    capStartAngleDeg: e.cap_start_angle_deg ?? 0,
    capEndAngleDeg:   e.cap_end_angle_deg ?? 0,
    ...(e.top ? { top: e.top } : {}),
  };
}

/**
 * Shorten (positive) or extend (negative) a polyline at each end, measured
 * along the path. Offsets that would consume the whole path are ignored.
 *
 * @param {Array<{x,y,z}>} points
 * @param {number} startOffset - metres
 * @param {number} endOffset   - metres
 * @returns {Array<{x,y,z}>} new array; the input is not mutated
 */
export function offsetPolyline(points, startOffset = 0, endOffset = 0) {
  if (points.length < 2 || (!startOffset && !endOffset)) return points;
  let total = 0;
  for (let i = 1; i < points.length; i++) total += _len(_sub(points[i], points[i - 1]));
  if (startOffset + endOffset >= total - 1e-9) return points;

  let pts = points.map(p => ({ ...p }));
  pts = _trimEnd(pts, startOffset, true);
  pts = _trimEnd(pts, endOffset, false);
  return pts;
}

/** Trim (or extend) one end of a polyline by `d` metres. */
function _trimEnd(pts, d, atStart) {
  if (!d) return pts;
  if (atStart) pts = pts.reverse();
  // pts now ends at the end being adjusted
  const n = pts.length;
  if (d < 0) {
    const dir = _normalize(_sub(pts[n - 1], pts[n - 2]));
    const e = pts[n - 1];
    pts[n - 1] = { x: e.x - dir.x * d, y: e.y - dir.y * d, z: e.z - dir.z * d };
  } else {
    let remaining = d;
    while (pts.length > 2) {
      const seg = _len(_sub(pts[pts.length - 1], pts[pts.length - 2]));
      if (seg > remaining) break;
      remaining -= seg;
      pts.pop();
    }
    const m = pts.length;
    const a = pts[m - 2], b = pts[m - 1];
    const dir = _normalize(_sub(b, a));
    pts[m - 1] = { x: b.x - dir.x * remaining, y: b.y - dir.y * remaining, z: b.z - dir.z * remaining };
  }
  return atStart ? pts.reverse() : pts;
}

/**
 * Sweep a profile along a polyline path.
 *
 * @param {Array<{x,y,z}>} pathPoints - Pre-tessellated 3D polyline.
 * @param {Array<{materialId:string, points:Array<{x,y}>}>} profileShapes - Per-layer shapes.
 * @param {SweepOptions} [options]
 * @returns {Array<{materialId:string, vertices:Float32Array, normals:Float32Array, indices:Uint32Array, bed?: object,
 *   units?: Array<SweptUnit>}>}
 *   one mesh per profile shape, in order. A band built as units (options.bonds bandUnits, #273) gives the mesh of its
 *   units, with the joint-material bed, when there is one, as the mesh's `bed`. A coursed region layer with a joint
 *   material gives its units with their joints (jointShape, flagged `joints`) as the mesh's `bed`, unless
 *   options.joints is false (the quantities, which count the joints another way). The bed never adds to the list, so
 *   the meshes stay one per shape. With options.units, the mesh of a layer whose units are laid along the run has
 *   `units`, one entry per piece in order (#367); not a layer drawn whole, nor a bed. Triangles of an outer corner patch
 *   belong to no unit, and a unit the sloping top takes away altogether is left out.
 */
export function sweepProfile(pathPoints, profileShapes, options = {}) {
  profileShapes = bondedShapes(profileShapes, options.bonds);
  // a sloping top (#187): the bands are swept tall enough to reach it, and every mesh is then cut down to it
  const planes = topPlanes(options.top, pathPoints);
  if (planes.length) {
    pathPoints = insertTopBreaks(pathPoints, planes);
    const offset = offsetPolyline(pathPoints, options.startOffset ?? 0, options.endOffset ?? 0);
    const raised = _raiseToTop(profileShapes, planes, offset);
    // a wall raised by bounded planes (#253) is brought back to its profile height where no plane applies
    const fallback = raised.shapes !== profileShapes ? pathHeightAt(offset, raised.profileHeight) : null;
    const clamp = (m) => {
      const c = clampMeshToTop(m, planes, fallback);
      return c !== m && c.units ? { ...c, units: _clampedUnits(m, c) } : c;
    };
    return _sweepProfile(pathPoints, raised.shapes, options).map(m => (m.bed ? { ...clamp(m), bed: clamp(m.bed) } : clamp(m)));
  }
  return _sweepProfile(pathPoints, profileShapes, options);
}

/**
 * The units of a mesh once the top has clamped it (#367): a unit with any vertex lowered is cut, and one with (all but)
 * no volume left is dropped. `before` and `after` share their indices and vertex order (clampMeshToTop).
 */
function _clampedUnits(before, after) {
  const idx = before.indices;
  const volume = (v, { start, count }) => {
    const o = 3 * idx[start];
    let six = 0;
    for (let t = start; t < start + count; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => {
        const i = 3 * idx[t + k];
        return { x: v[i] - v[o], y: v[i + 1] - v[o + 1], z: v[i + 2] - v[o + 2] };
      });
      six += _dot(a, _cross(b, c));
    }
    return Math.abs(six) / 6;
  };
  return before.units.flatMap((u) => {
    const lowered = idx.subarray(u.start, u.start + u.count).some(i => after.vertices[3 * i + 2] !== before.vertices[3 * i + 2]);
    if (!lowered) return [u];
    return volume(after.vertices, u) > 0.002 * volume(before.vertices, u) ? [{ ...u, cut: true }] : [];
  });
}

/**
 * The profile shapes as sweepProfile sweeps them with these bonds (#273): each band layer that the junction's plan
 * detail builds as units (bonds.start or bonds.end bandUnits, junctionBonds.js) replaced by its coursed shape
 * (courseBond.bandUnits); every other shape as it is. A shape that is not a plain band of that layer number is kept.
 * @param {Array} shapes - buildProfileShape
 * @param {{start?: JunctionBond, end?: JunctionBond}} [bonds]
 * @returns {Array} `shapes` itself when nothing is replaced
 */
export function bondedShapes(shapes, bonds) {
  const list = bonds?.start?.bandUnits ?? bonds?.end?.bandUnits;
  if (!Array.isArray(list) || !list.some(Boolean)) return shapes;
  let changed = false;
  const out = shapes.map((s, i) => {
    const u = list[i];
    if (!u || s?.repeat || s?.layer !== u.layer) return s;
    const c = bandUnits(s, u);
    if (c) changed = true;
    return c ?? s;
  });
  return changed ? out : shapes;
}

/**
 * The profile shapes with the top of the bands (and of every region that reaches it, and the course top of coursed
 * layers) raised to the highest point of the sloping top above the path, so that the top sets the wall's height (#187).
 * A profile with no band but coursed regions (a brick-only gable, #253) is raised from its course top (rowTop, the
 * profile height). A coursed layer that repeats upwards keeps its unit and gets rows up to the top, the last one
 * reaching past it so that the clamp cuts it to the slope. Returns { shapes, profileHeight }: `shapes` is the input
 * when nothing is raised; `profileHeight` is the height of the wall's top above the path before it is raised.
 */
function _raiseToTop(shapes, planes, points) {
  const bands = shapes.filter(s => s.width > 0 && !s.repeat);   // a band built as units (#273) is coursed, not a band
  const coursed = shapes.filter(s => s.repeat && s.rowTop > 0);
  if (!bands.length && !coursed.length) return { shapes, profileHeight: undefined };
  const wallTop = bands.length
    ? Math.max(...bands.flatMap(s => s.points.map(p => p.y)))
    : Math.max(...coursed.map(s => s.rowTop));
  const reach = Math.max(...shapes.flatMap(s => s.points.map(p => Math.abs(p.x)))) * 2;   // past the faces, for mitres: too tall is cut back
  const h = maxTopAbovePath(planes, points, reach);
  if (!(h > wallTop + 1e-9)) return { shapes, profileHeight: wallTop };
  const reaches = (y) => Math.abs(y - wallTop) < 1e-9;
  const up = (y) => (reaches(y) ? h : y);
  return {
    profileHeight: wallTop,
    shapes: shapes.map((s) => {
      if (s.repeat?.up && s.rowTop !== undefined) {
        // rows go up while a whole row fits under rowTop: let in the row that crosses the top
        const ys = s.points.map(p => p.y);
        const unit = Math.max(...ys) - Math.min(...ys);
        if (!reaches(s.rowTop)) return s;
        // the joint-material bed of a band built as units (#273) is a band: it is raised like one
        const bed = s.bed ? { bed: { ...s.bed, points: s.bed.points.map(p => ({ x: p.x, y: up(p.y) })) } } : {};
        return { ...s, rowTop: h + Math.max(unit - 1e-6, 0), ...bed };
      }
      return {
        ...s,
        points: s.points.map(p => ({ x: p.x, y: up(p.y) })),
        ...(s.rowTop !== undefined ? { rowTop: up(s.rowTop) } : {}),
      };
    }),
  };
}

function _sweepProfile(pathPoints, profileShapes, options) {
  const {
    sweepMode = 'perpendicular', capStart = 'flat', capEnd = 'flat',
    startOffset = 0, endOffset = 0, twistPerMetre = 0,
    capStartAngleDeg = 0, capEndAngleDeg = 0,
  } = options;
  const points = offsetPolyline(pathPoints, startOffset, endOffset);
  // a closed path (last point is the first, after any offsets) is a ring (#212): mitred at the closing vertex like any
  // other, with no end caps, no angled ends and nothing from a junction at its ends. In fixed mode every section is the
  // first, so the two ends meet too (#214); a twisted ring keeps its caps, as its end section is turned from its start.
  const twisting = sweepMode === 'twisted' && twistPerMetre !== 0;
  const ring = !twisting && isClosedPath(points);
  const frames = _angleEnds(_applyMode(_computeFrames(points, ring && sweepMode !== 'fixed'), sweepMode, twistPerMetre),
    capStart === 'angled' && !ring ? capStartAngleDeg : 0, capEnd === 'angled' && !ring ? capEndAngleDeg : 0);
  const caps = ring ? { start: false, end: false } : { start: capStart !== 'open', end: capEnd !== 'open' };
  // a T on the run (#201) is no path end, so a ring keeps its tees
  const bonds = ring ? (options.bonds?.tees ? { tees: options.bonds.tees } : {}) : (options.bonds ?? {});
  const angled = ring ? { start: false, end: false } : { start: capStart === 'angled', end: capEnd === 'angled' };
  const coursedSweep = (pts, frs, shape, index, bondsFor, endCuts, fills) => (shape.repeat && sweepMode === 'perpendicular'
    ? _sweepCourses(pts, frs, shape, caps, { index, bonds: bondsFor, angled, endCuts, fills, units: options.units })
    : null);
  // a plain layer, swept whole; a bed of joint material is cut where the bed of a wall that crosses covers it (#366)
  const plainSweep = (pts, frs, shape, index, isBed) => (isBed && _sweepCutBed(pts, frs, shape, bonds.tees, index))
    || _sweepShape(frs, shape.points, shape.materialId, caps);
  // the layer function travels with the mesh, so the renderer can tell a membrane (#127)
  const sweepLayer = (shape, index, isBed = false) => {
    // each layer meets its own layer at a corner junction (#206): the ends that get their own cut here
    const cuts = {};
    for (const end of ['start', 'end']) {
      const e = bonds[end]?.layerEnds?.[index];
      if (e && !angled[end]) cuts[end] = e;
    }
    let swept = coursedSweep(points, frames, shape, index, bonds);
    let run = { points, frames, bonds };                         // what the layer's courses are laid on
    const bonded = swept?.bondedEnds ?? [];                      // a coursed layer bonded at an end keeps its bond (#191)
    const live = Object.keys(cuts).filter(end => !bonded.includes(end));
    const cutEnds = [];
    if (live.length) {
      const cutLayer = (square) => _cutLayerEnds(points, live.map(end => [end, cuts[end]]), lateralRange(shape), square,
        sweepMode, twistPerMetre, capStartAngleDeg, capEndAngleDeg, angled);
      const cut = cutLayer(false);
      if (cut) {
        cutEnds.push(...cut.ends);
        const rest = { ...bonds };
        for (const end of cut.ends) delete rest[end];
        // units are laid on a path with square ends and cut to a skewed end line one by one (#336)
        const laid = shape.repeat ? cutLayer(true) : cut;
        run = { ...laid, bonds: rest };
        swept = coursedSweep(laid.points, laid.frames, shape, index, rest, laid.endCuts)
          ?? { ...plainSweep(cut.points, cut.frames, shape, index, isBed), ...(shape.repeat ? { whole: true } : {}) };
      }
    }
    // a coursed layer drawn whole (a vertical path, too many units) has no joints to show
    swept ??= { ...plainSweep(points, frames, shape, index, isBed), ...(shape.repeat ? { whole: true } : {}) };
    // outer corner of a butt or mitre (#199), for a layer that has no matching layer in the other wall: the layers not
    // bonded or cut at an end get the outer square filled
    let open = ['start', 'end'].filter(end => bonds[end]?.extend && !angled[end] && !(swept.bondedEnds ?? []).includes(end) && !cutEnds.includes(end));
    // the courses of a coursed layer are laid on over it (#368); a layer of one row (studs) gets the plain patch
    if (open.length && shape.repeat?.up && !swept.whole) {
      const fills = {};
      for (const end of open) {
        const fill = _cornerFill(frames[end === 'start' ? 0 : frames.length - 1], end, shape, bonds[end], profileShapes);
        if (fill) fills[end] = fill;
      }
      const longer = _lengthened(run.points, run.frames, fills);
      const filled = Object.keys(fills).length ? coursedSweep(longer.points, longer.frames, shape, index, run.bonds, run.endCuts, fills) : swept;
      if (filled) { swept = filled; open = []; }
    }
    for (const end of open) {
      const patch = _cornerPatch(frames, end, shape, bonds[end], profileShapes);
      if (patch) swept = _joinMesh(swept, patch);
    }
    if (cutEnds.length) swept = { ...swept, cutEnds };
    return shape.function ? { ...swept, function: shape.function } : swept;
  };
  // a band built as units with a joint material (#273): its bed, a plain band, is swept as the layer would have been
  // (its layer ends, the outer corner) and travels with the units' mesh. A coursed region layer with a joint material
  // gets its joints the same way: the core of the courses, recessed from the faces (jointShape), as its `bed`
  return profileShapes.map((shape, index) => {
    const { whole, ...swept } = sweepLayer(shape, index);
    if (shape.bed) return { ...swept, bed: sweepLayer(shape.bed, index, true) };
    const joints = options.joints !== false && shape.repeat && sweepMode === 'perpendicular' && !whole ? jointShape(shape) : null;
    return joints ? { ...swept, bed: { ...sweepLayer(joints, index, true), joints: true, layer: shape.layer } } : swept;
  });
}

/** How far the joints of a coursed layer are set back from its faces (recessed pointing), in metres. */
export const JOINT_RECESS_M = 0.004;

/**
 * The joints of a coursed region layer that names a joint material (jointMaterialId, profile joint_material_id), as a
 * plain shape to sweep: the bounding rectangle of the unit section over the courses' full height (from the bottom of
 * the first course to the top of the last), set back JOINT_RECESS_M from each face. The units hide it where they are,
 * so it shows only in the joints, recessed, and no face of it lies on a unit face. Null for a layer with no joint
 * material, a band built as units (it has its own `bed`) or a unit too thin to recess.
 * @param {object} shape - a profile shape with `repeat` (buildProfileShape)
 * @returns {{materialId: string, function?: string, layer?: number, width: number, points: Array<{x,y}>}|null}
 */
export function jointShape(shape) {
  if (!shape?.repeat || !shape.jointMaterialId || shape.bed) return null;
  const [x0, x1] = lateralRange(shape);
  const r = JOINT_RECESS_M;
  if (!(x1 - x0 > 2 * r + 1e-6)) return null;
  const ys = shape.points.map(p => p.y);
  const rows = courseRows(shape);
  const y0 = Math.min(...ys) + Math.min(...rows), y1 = Math.max(...ys) + Math.max(...rows);
  return {
    materialId: shape.jointMaterialId,
    ...(shape.function ? { function: shape.function } : {}),
    layer: shape.layer,
    width: 0,
    points: [{ x: x0 + r, y: y0 }, { x: x1 - r, y: y0 }, { x: x1 - r, y: y1 }, { x: x0 + r, y: y1 }],
  };
}

/**
 * The path and frames for one layer whose ends are cut at a corner junction (#206; cornerLayers.js). `cuts` is
 * [[end, {at, skew}]]: the layer ends where the distance from the path end, along the arm away from the corner, is
 * at + skew * x for profile x (negative: past the path end). The end point is moved along its segment to `at` and the
 * end frame skewed (as an angled end is, _angleEnds), so the end face is square for a butt and on the layer's own
 * diagonal for a mitre. An end whose cut would use up its segment anywhere across the layer (`range`, its profile x)
 * is left alone.
 *
 * With `square` (a coursed layer, #336) the end stays square, at the furthest reach of the cut over the range, and the
 * cut line is given in endCuts instead, for _sweepCourses to cut the units by: a unit may be shorter than the reach of
 * the skew, and would fold inside out on a skewed frame. endCuts[end] = {d, skew}: the layer starts d + skew * x after
 * the path start, or stops that far before the path end.
 * @returns {{points: Array, frames: Array, ends: string[], endCuts: {start?: object, end?: object}}|null}
 */
function _cutLayerEnds(points, cuts, range, square, sweepMode, twistPerMetre, startDeg, endDeg, angled) {
  const pts = points.map(p => ({ ...p }));
  const n = pts.length;
  const skews = {}, endCuts = {};
  const ends = [];
  let used = { at: 0, skew: 0 };                                 // what the other end's cut takes of a single segment
  for (const [end, { at, skew: givenSkew }] of cuts) {
    const skew = Math.abs(givenSkew ?? 0) < 1e-12 ? 0 : givenSkew;
    const [i, k] = end === 'start' ? [0, 1] : [n - 1, n - 2];
    const seg = _sub(points[k], points[i]);
    const len = _len(seg);
    const most = at + used.at + Math.max(...range.map(x => (skew + used.skew) * x));
    if (!(len > 1e-9) || !Number.isFinite(most) || !(most < len - 1e-6)) continue;
    const arm = _normalize(seg);                                 // away from the corner
    const to = square ? at + Math.min(...range.map(x => skew * x)) : at;
    pts[i] = { x: pts[i].x + arm.x * to, y: pts[i].y + arm.y * to, z: pts[i].z + arm.z * to };
    // the tangent runs along the arm at the start and against it at the end
    if (!square) skews[end] = end === 'start' ? skew : -skew;
    else if (skew) endCuts[end] = { d: at - to, skew };
    if (n === 2) used = { at, skew };
    ends.push(end);
  }
  if (!ends.length) return null;
  let frames = _angleEnds(_applyMode(_computeFrames(pts), sweepMode, twistPerMetre),
    angled.start ? startDeg : 0, angled.end ? endDeg : 0);
  frames = frames.slice();
  if (skews.start) frames[0] = { ...frames[0], skew: skews.start };
  if (skews.end) frames[n - 1] = { ...frames[n - 1], skew: skews.end };
  return { points: pts, frames, ends, endCuts };
}

/** Clip a polygon to the half-plane sign * x <= 0 (Sutherland-Hodgman); returns [] when nothing is left. */
function _clipHalfPlane(poly, sign) {
  const inside = (p) => sign * p.x <= 1e-12;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) {
      const t = a.x / (a.x - b.x);
      out.push({ x: 0, y: a.y + (b.y - a.y) * t });
    }
  }
  return out.length >= 3 ? out : [];
}

/** Append mesh `b` (typed arrays) to mesh `a`, keeping a's other fields. */
function _joinMesh(a, b) {
  const vertices = new Float32Array(a.vertices.length + b.vertices.length);
  vertices.set(a.vertices); vertices.set(b.vertices, a.vertices.length);
  const normals = new Float32Array(a.normals.length + b.normals.length);
  normals.set(a.normals); normals.set(b.normals, a.normals.length);
  const indices = new Uint32Array(a.indices.length + b.indices.length);
  indices.set(a.indices);
  const base = a.vertices.length / 3;
  for (let i = 0; i < b.indices.length; i++) indices[a.indices.length + i] = b.indices[i] + base;
  return { ...a, vertices, normals, indices };
}

/**
 * The outer corner of a butt or mitre junction (#199). Paths end on the centreline, so the square outside the corner
 * (as wide as the other wall's outer half) belongs to neither wall and shows as a notch. The wall that is to cover it
 * (jb.extend) carries each layer on past its path end over that square: the half of the layer on the outer side of the
 * path, swept for as far as the other wall's outer face. A mitre trim plane then cuts the two patches along the diagonal.
 * A layer of the other wall that is bonded at this corner already runs into the square, so the stretch it covers is left
 * out. Returns mesh data, or null when there is nothing to add. The courses of a coursed layer are not patched but laid
 * on over the same area (_sweepCourses, ctx.fills, #368).
 *
 * At a corner that is not a right angle (#336) the patch is cut from the layer's plan cell past the path end: on a butt
 * to the line of the other wall's outer face, on a mitre a square end past the outer corner, for the trim plane on the
 * bisector to cut. The stretches filled by bonded layers have sloping sides (cutCells), and each piece is a closed solid.
 */
function _cornerPatch(frames, end, shape, jb, ownShapes) {
  const f = frames[end === 'start' ? 0 : frames.length - 1];
  const fill = _cornerFill(f, end, shape, jb, ownShapes);
  if (!fill) return null;
  const { e, taken, line, poly } = fill;
  const out = { positions: [], normals: [], indices: [] };
  if (!fill.right) {
    const [x0, x1] = lateralRange({ points: poly });
    const cell = [{ u: -e, x: x0 }, { u: 0, x: x0 }, { u: 0, x: x1 }, { u: -e, x: x1 }];
    const along = end === 'start' ? 1 : -1;                           // the tangent runs along the arm at the start
    const gaps = [...(line ? [[-FAR, ...line]] : []), ...taken];
    for (const { points } of cutCells(cell, gaps)) _appendCell(out, f, 0, poly, points.map(p => ({ u: along * p.u, x: p.x })));
    return out.indices.length ? _meshOf(out, shape.materialId) : null;
  }

  const spans = [];                                                   // distances u past the path end
  let u = 0;
  for (const [a, b] of taken.map(([lo, hi]) => [-hi, -lo]).sort((p, q) => p[0] - q[0])) {
    if (a > u + 1e-9) spans.push([u, Math.min(a, e)]);
    u = Math.max(u, b);
  }
  if (u < e - 1e-9) spans.push([u, e]);

  const tris = polygonTriangles(poly);
  const dir = end === 'start' ? -1 : 1;                               // along the tangent
  const at = (d) => ({ ...f, origin: { x: f.origin.x + f.tangent.x * dir * d, y: f.origin.y + f.tangent.y * dir * d, z: f.origin.z + f.tangent.z * dir * d } });
  for (const [u0, u1] of spans) {
    if (!(u1 - u0 > 1e-6) || u0 >= e) continue;
    const near = u0 > 1e-9;                                           // a start at the path end is inside the wall, no cap needed
    if (end === 'end') _appendSweep(out, [at(u0), at(u1)], poly, { start: near, end: true }, tris);
    else _appendSweep(out, [at(u1), at(u0)], poly, { start: true, end: near }, tris);
  }
  return out.indices.length ? _meshOf(out, shape.materialId) : null;
}

/** Further along a path than any wall runs (metres): the far side of a gap that takes everything past a line. */
const FAR = 1e6;

/**
 * What a layer fills of the outer corner past its path end (_cornerPatch), in plan: v is the distance from the corner
 * along the own arm (v < 0 past the path end) and x the profile x. At a corner that is not a right angle (#336) a point
 * (v, x) lies at the other wall's profile x of v * k + x * m, so a line along that wall at its profile x = p is
 * v = p / k + slope * x, with slope = -m / k. At a right angle slope is 0.
 *
 * @returns {{e: number, ownSide: number, right: boolean, poly: Array<{x, y}>, line: [number, number]|null,
 *   taken: Array<[number, number, number]>}|null} the fill lies at -e <= v <= 0, on the side of the path where
 *   x * ownSide <= 0 (poly: that part of the section); past the line [v, slope] when there is one; and not in the
 *   stretches taken [v from, v to, slope], which bonded layers of the other wall fill. Null when there is none
 */
function _cornerFill(f, end, shape, jb, ownShapes) {
  if (f.up) return null;
  const out2 = end === 'start' ? { x: f.tangent.x, y: f.tangent.y } : { x: -f.tangent.x, y: -f.tangent.y };   // own arm, away from the corner
  if (!isBondableAngle(out2, jb.dir)) return null;
  const partnerX = jb.shapes.flatMap(sh => sh.points.map(p => p.x));
  if (!partnerX.length) return null;
  const ownSide = Math.sign(f.binormal.x * jb.dir.x + f.binormal.y * jb.dir.y);   // own lateral x of the side that faces the other wall
  if (!ownSide) return null;
  const poly = _clipHalfPlane(shape.points, ownSide);                 // keep the outer side of the path
  if (poly.length < 3) return null;
  const [x0, x1] = lateralRange({ points: poly });
  if (!(x1 - x0 > 1e-6)) return null;

  const right = isRightAngle(out2, jb.dir);
  const k = jb.binormal.x * out2.x + jb.binormal.y * out2.y;          // other wall's lateral x along the arm
  const vAt = (x) => (right ? x * k : x / k);
  const slope = right ? 0 : -(jb.binormal.x * f.binormal.x + jb.binormal.y * f.binormal.y) / k;
  const outer = Math.min(...partnerX.map(vAt));                       // the other wall's outermost face, at x = 0
  let e, line = null;
  if (jb.extend === 'mitre') {
    // the bisector at this wall's own outer face
    const ownOuter = -Math.min(0, ...ownShapes.flatMap(sh => sh.points.map(p => p.x * ownSide)));
    const cotHalf = right ? 1 : (1 + out2.x * jb.dir.x + out2.y * jb.dir.y) / Math.abs(k);
    e = Math.max(-outer, ownOuter * cotHalf);
  } else {
    e = -Math.min(outer + slope * x0, outer + slope * x1);
    if (!right) line = [outer, slope];
  }
  if (!(e > 1e-6)) return null;
  // the stretches already filled by bonded layers of the other wall; one that is cut straight (#267, #273) fills none (#368)
  const taken = [];
  jb.shapes.forEach((ps, j) => {
    if (!ps.repeat || jb.courseBond === false || jb.otherButtLayers?.includes(ps.layer) || !pairLayer(ps, j, ownShapes)) return;
    const vs = ps.points.map(p => vAt(p.x));
    taken.push([Math.min(...vs), Math.max(...vs), slope]);
  });
  return { e, ownSide, right, poly, line, taken };
}

/** A path and its frames with each end that has a fill (_cornerFill) moved out to the fill's far end. */
function _lengthened(points, frames, fills) {
  const pts = points.slice(), frs = frames.slice();
  for (const end of Object.keys(fills)) {
    const i = end === 'start' ? 0 : pts.length - 1, d = end === 'start' ? -fills[end].e : fills[end].e;
    const { origin: o, tangent: t } = frs[i];
    pts[i] = { x: o.x + t.x * d, y: o.y + t.y * d, z: o.z + t.z * d };
    frs[i] = { ...frs[i], origin: pts[i] };
  }
  return { points: pts, frames: frs };
}

/**
 * What the units of a layer laid on over a fill (_cornerFill, _lengthened) must leave clear past the path end, as
 * regions of its end segment (cutCells): the inner side of the path, what lies past the other wall's outer face, and
 * the stretches taken. The corner is at path distance u0; `along` is 1 at the path start and -1 at its end, so that
 * v = along * (u - u0).
 */
function _outsideFill({ ownSide, line, taken }, [lo, hi], u0, along) {
  const past = [-1, 0, 0];                                            // lines as [nv, nx, c], inside where nv * v + nx * x + c >= 0
  const regions = [];
  if (Math.max(lo * ownSide, hi * ownSide) > 1e-9) regions.push([[0, ownSide, 0], past]);
  if (line) regions.push([[-1, line[1], line[0]], past]);
  for (const [a, b, slope] of taken) regions.push([[1, -slope, -a], [-1, slope, b], past]);
  return regions.map(lines => lines.map(([nv, nx, c]) => [nv * along, nx, c - nv * along * u0]));
}

/** The part of a polygon [{x, y}] with x between lo and hi (its edges along lo and hi may run over each other). */
function _strip(points, lo, hi) {
  const half = (pts, sign, at) => pts.flatMap((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const fp = sign * (p.x - at), fq = sign * (q.x - at);
    const out = fp >= 0 ? [p] : [];
    if ((fp > 0 && fq < 0) || (fp < 0 && fq > 0)) out.push({ x: at, y: p.y + (q.y - p.y) * fp / (fp - fq) });
    return out;
  });
  return half(half(points, 1, lo), -1, hi);
}

/**
 * Append a unit cut to a plan cell (#335) to `out`: the profile section swept along one segment between the near and
 * far edges of a convex cell [{u, x}] (u the path distance, u0 at the frame's origin; x the profile x), one closed
 * solid with flat faces. Each edge of the cell is straight between the cell's corners, so the section is split at the
 * corners' x and each strip has one flat end face either way; the strips share their vertices there and no face is
 * made between them.
 */
function _appendCell(out, frame, u0, profilePoints, cell) {
  const near = 1e-9;
  // the cell's near and far edge at x
  const uAt = (x, pick) => {
    const us = [];
    cell.forEach((p, i) => {
      const q = cell[(i + 1) % cell.length];
      if (Math.abs(p.x - x) < near) us.push(p.u);
      else if ((p.x - x) * (q.x - x) < 0 && Math.abs(q.x - x) >= near) us.push(p.u + (q.u - p.u) * (x - p.x) / (q.x - p.x));
    });
    return pick(...us);
  };
  const xs = cell.map(p => p.x).sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] >= near);
  const ends = xs.map(x => [uAt(x, Math.min) - u0, uAt(x, Math.max) - u0]);

  const { origin: o, tangent: t, binormal: b } = frame;
  const place = (u, p) => [o.x + u * t.x + p.x * b.x, o.y + u * t.y + p.x * b.y, o.z + u * t.z + p.x * b.z + p.y];
  // a flat face of triangles over its own vertices, turned to face the way `ref` does
  const face = (verts, faceTris, ref) => {
    const live = faceTris.map((tri) => {
      const [p, q, r] = tri.map(i => ({ x: verts[i][0], y: verts[i][1], z: verts[i][2] }));
      return { tri, n: _cross(_sub(q, p), _sub(r, p)) };
    }).filter(f => _len(f.n) > 1e-14);
    if (!live.length) return;
    const big = live.reduce((m, f) => (_len(f.n) > _len(m.n) ? f : m)).n;
    const s = _dot(big, ref) < 0 ? -1 : 1, l = s / _len(big);
    const n = { x: big.x * l, y: big.y * l, z: big.z * l };
    const base = out.positions.length / 3;
    for (const v of verts) { out.positions.push(...v); out.normals.push(n.x, n.y, n.z); }
    for (const { tri: [i, j, k], n: m } of live) out.indices.push(base + i, ...(_dot(m, n) > 0 ? [base + j, base + k] : [base + k, base + j]));
  };

  const area2 = profilePoints.reduce((s, p, i) => { const q = profilePoints[(i + 1) % profilePoints.length]; return s + p.x * q.y - q.x * p.y; }, 0);
  const ccw = area2 < 0 ? [...profilePoints].reverse() : profilePoints;
  const side = (p, q, [n0, f0], [n1, f1]) => {
    const dx = q.x - p.x, dy = q.y - p.y;                        // anticlockwise, so (dy, -dx) faces out
    face([place(n0, p), place(n1, q), place(f1, q), place(f0, p)], [[0, 1, 2], [0, 2, 3]], { x: dy * b.x, y: dy * b.y, z: dy * b.z - dx });
  };
  const seams = xs.map(() => []);                                // the strips' edges along each corner's x: [y from, y to]
  for (let i = 0; i < xs.length - 1; i++) {
    const [x0, x1] = [xs[i], xs[i + 1]], e0 = ends[i], e1 = ends[i + 1];
    const poly = _strip(ccw, x0, x1).filter((p, k, all) => { const q = all[(k + 1) % all.length]; return Math.hypot(p.x - q.x, p.y - q.y) > near; });
    if (poly.length < 3) continue;
    const at = (x) => { const k = (x - x0) / (x1 - x0); return [e0[0] + (e1[0] - e0[0]) * k, e0[1] + (e1[1] - e0[1]) * k]; };
    const capTris = polygonTriangles(poly);
    face(poly.map(p => place(at(p.x)[0], p)), capTris, { x: -t.x, y: -t.y, z: -t.z });
    face(poly.map(p => place(at(p.x)[1], p)), capTris, t);
    poly.forEach((p, k) => {
      const q = poly[(k + 1) % poly.length];
      const on = [i, i + 1].find(m => Math.abs(p.x - xs[m]) < near && Math.abs(q.x - xs[m]) < near);
      if (on === undefined) side(p, q, at(p.x), at(q.x));
      else seams[on].push([p.y, q.y]);
    });
  }
  // along a corner's x, a face only where the section is on one side of it: edges that run both ways cancel
  seams.forEach((edges, i) => {
    const ys = [...new Set(edges.flat())].sort((a, c) => a - c);
    for (let k = 0; k < ys.length - 1; k++) {
      const [y0, y1] = [ys[k], ys[k + 1]];
      if (y1 - y0 < near) continue;
      const net = edges.reduce((s, [a, c]) => s + (Math.min(a, c) <= y0 && Math.max(a, c) >= y1 ? Math.sign(c - a) : 0), 0);
      const p = { x: xs[i], y: y0 }, q = { x: xs[i], y: y1 };
      if (net > 0) side(p, q, ends[i], ends[i]);
      else if (net < 0) side(q, p, ends[i], ends[i]);
    }
  });
}

/** The most units (pieces) one layer is drawn as; a layer that would need more is swept whole, with a warning. */
export const MAX_COURSE_UNITS = 20000;

const EPS = 1e-9;

/**
 * A region layer that repeats (#182; profile schema depth_m, repeat_x_m, repeat_y_m, offset_x_m, offset_y_m), drawn
 * as units in courses along the path, all in one mesh. shape.repeat is layerRepeat(layer) (detail-editor/memberShapes.js)
 * and shape.rowTop the profile height: rows go up while a whole row fits under it, as in the detail editor's 3D view.
 *
 * Along the run the first unit of row 0 starts at the path start and odd rows are shifted by offset_x_m, so a
 * half-bond starts every second course with a part unit; units are cut at the path ends. A unit that crosses a
 * path vertex is split there, both parts ending on the vertex's mitre frame (the frame the whole-layer sweep uses).
 * The end units take the angled-end skew of the first and last frames. Openings and junction trims then cut the
 * mesh like any other, so units are cut through, not skipped.
 *
 * ctx.endCuts ({start, end}, _cutLayerEnds) are skewed lines the layer ends on at a corner (#336): the path reaches past
 * them, and the units are cut along them as they are along the sloping sides of a T's gap.
 *
 * ctx.bonds.tees (TeeBond) are the walls that butt into this one or cross it: the units are cut round them (_teeGaps).
 *
 * ctx.fills ({start, end}, _cornerFill) are the outer corners the layer fills (#368): the path reaches on over them
 * (_lengthened), the units keep the places they have without the fill and carry on at their pitch, and what lies outside
 * the fill is cut away.
 *
 * With ctx.units, a layer laid along the run lists its pieces in the mesh's `units` (SweptUnit, #367), the triangles of
 * each together; a unit that the cuts leave in separate parts is a piece each.
 *
 * @returns {object|null} mesh data, or null to sweep the layer whole (a vertical path, or too many units)
 */
function _sweepCourses(points, frames, shape, caps, ctx = { index: 0, bonds: {}, angled: {} }) {
  const rep = shape.repeat;
  const n = points.length;
  if (n < 2 || frames.some(f => f.up)) return null;
  const dist = [0];
  for (let i = 1; i < n; i++) dist.push(dist[i - 1] + _len(_sub(points[i], points[i - 1])));
  const L = dist[n - 1];
  if (!(L > EPS)) return null;

  // rows up the profile
  const rows = courseRows(shape);
  const perRow = (rep.alongRun ? Math.ceil(L / rep.pitchRun) + 1 : 1) + (n - 2) + 2 * (n - 1);   // the last term: closers at corners
  if (rows.length * perRow > MAX_COURSE_UNITS) {
    console.warn(`[OEBF] layer ${shape.materialId}: about ${rows.length * perRow} units, more than ${MAX_COURSE_UNITS}; drawn as one sweep`);
    return null;
  }

  // a square frame on each segment, for unit ends that fall between vertices
  const worldUp = { x: 0, y: 0, z: 1 };
  const seg = [];
  for (let j = 0; j < n - 1; j++) {
    const tangent = _normalize(_sub(points[j + 1], points[j]));
    const binormal = _normalize(_cross(tangent, worldUp));
    if (_len(binormal) < 1e-6) return null;
    seg.push({ tangent, binormal, normal: _normalize(_cross(binormal, tangent)) });
  }
  const frameAt = (s, j) => {
    if (Math.abs(s - dist[j]) < EPS) return frames[j];
    if (Math.abs(s - dist[j + 1]) < EPS) return frames[j + 1];
    const t = (s - dist[j]) / (dist[j + 1] - dist[j]);
    const a = points[j], b = points[j + 1];
    return { ...seg[j], origin: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t } };
  };

  const out = { positions: [], normals: [], indices: [] };
  const tris = polygonTriangles(shape.points);
  // where a butting wall toothes into this layer at a T (#201), or a wall crosses it (#366), on the courses it does
  const gapsOf = _teeGaps(points, dist, seg, rep.alongRun ? ctx.bonds?.tees : [], ctx.index, { joint: Math.max(0, rep.pitchRun - rep.depth) });
  // a skewed end cut (#336) takes everything past its line, on every course
  const endGaps = [];
  if (ctx.endCuts?.start) endGaps.push([-FAR, ctx.endCuts.start.d, ctx.endCuts.start.skew]);
  if (ctx.endCuts?.end) endGaps.push([L - ctx.endCuts.end.d, FAR, -ctx.endCuts.end.skew]);
  // the gaps of a row: square ones shorten the spans; when a T's side slopes (#335) they are all cut from the units' plan
  // cells, as the regions near a bend always are (#366)
  const range = lateralRange(shape), fillRegions = [];
  for (const [end, u0, along, j] of [['start', ctx.fills?.start?.e, 1, 0], ['end', L - ctx.fills?.end?.e, -1, n - 2]]) {
    if (!ctx.fills?.[end]) continue;
    const bySeg = [];
    bySeg[j] = _outsideFill(ctx.fills[end], range, u0, along);
    if (bySeg[j].length) fillRegions.push(bySeg);
  }
  const rowGaps = (r) => {
    const { gaps, regions: crossing } = gapsOf(r);
    const regions = [...crossing, ...fillRegions];
    return gaps.some(g => g[2]) ? { square: [], sloped: { gaps: [...gaps, ...endGaps], regions } } : { square: gaps, sloped: { gaps: endGaps, regions } };
  };
  const [cellLo, cellHi] = range;
  // the pieces laid (#367), and the parts appended of the unit being laid
  const units = ctx.units && rep.alongRun ? [] : null;
  let parts = [], unitCut = false;
  const across = [cellLo, cellHi];
  const addPart = (from, part) => { if (units) parts.push({ ...part, from, to: out.indices.length }); };
  /** The unit that runs from a to b along the path is laid: enter its pieces, the triangles of each together. */
  const laid = (a, b) => {
    if (parts.length) {
      const cut = unitCut || b - a < rep.depth - 1e-6;
      // without a cut cell the parts follow on from one another along the path: one piece
      const groups = parts.some(p => p.poly) ? _joinedParts(parts) : [parts];
      let start = parts[0].from;
      const ordered = groups.length > 1 ? groups.flatMap(g => g.flatMap(p => out.indices.slice(p.from, p.to))) : null;
      if (ordered) ordered.forEach((v, i) => { out.indices[start + i] = v; });
      for (const g of groups) {
        const count = g.reduce((s, p) => s + p.to - p.from, 0);
        if (count) units.push({ start, count, cut });
        start += count;
      }
    }
    parts = [];
    unitCut = false;
  };
  const done = () => ({ ..._meshOf(out, shape.materialId), ...(units ? { units } : {}) });
  /**
   * Append one unit, or its part on one segment, swept through frames fs, the first pair of which is on segment j0.
   * Where a sloped gap or a region touches it (#335, #366) its plan cell on each segment is cut, and each piece is
   * extruded on its own.
   */
  const append = (fs, j0, pts, unitCaps, sloped) => {
    // a skewed end, or a mitre frame of a sharp enough turn (the unit is bent there, or ends on its bisector)
    if ([fs[0], fs[fs.length - 1]].some(f => Math.abs(f.skew ?? 0) * (cellHi - cellLo) > 1e-6)
      || fs.some(f => f.mitre >= BENT_MITRE)) unitCut = true;
    if (sloped.gaps.length || sloped.regions.length) {
      const cells = [];
      for (let i = 0; i < fs.length - 1; i++) {
        const j = j0 + i, regions = regionsOn(sloped.regions, j);
        const { cell, folded, ends } = _planCell(fs[i], fs[i + 1], points[j], seg[j].tangent, dist[j], cellLo, cellHi, regions.length > 0);
        cells.push({ j, folded, ends, pieces: cell.length ? cutCells(cell, sloped.gaps, undefined, regions) : [] });
      }
      if (cells.some(c => c.folded || c.pieces.length !== 1 || c.pieces[0].cut)) {
        unitCut = true;
        for (const { j, ends, pieces } of cells) {
          for (const p of pieces) {
            const from = out.indices.length;
            _appendCell(out, { ...seg[j], origin: points[j] }, dist[j], pts, p.points);
            addPart(from, { first: j, last: j, poly: p.points, head: _onEnd(p.points, ends[0], across), tail: _onEnd(p.points, ends[1], across) });
          }
        }
        return;
      }
    }
    const from = out.indices.length;
    _appendSweep(out, fs, pts, unitCaps, tris);
    addPart(from, { first: j0, last: j0 + fs.length - 2, head: across, tail: across });
  };

  const bond = rep.alongRun ? _cornerBonds(points, seg, shape, ctx) : null;
  if (bond) {
    // Units laid from each corner, one run between corners: a straight-through vertex (a ridge point added for a sloping
    // top, #222) does not break the run. A unit that ends at a corner ends on the square frame of its own segment, which
    // may be past the vertex (a unit running through) or short of it, so the mitre frames are not used there. A unit that
    // crosses a straight-through vertex is swept through a frame there, so the clamp to the top can fold at it.
    // At a corner that is not a right angle (#290) the end is a line across the layer, v + slope * x from the vertex: the
    // spans are laid from where it crosses the middle of the layer, and the anchored end unit gets a skewed frame (as an
    // angled end, _place: profile x moves x * skew along the tangent) whose origin is where the line crosses x = 0, so
    // the cut lies on the line for every x. Along the run the path distance of the cut is dist[i0] + v + slope * x at a
    // start (skew = slope) and dist[i1] - v - slope * x at an end (skew = -slope).
    const squareAt = (s, j, skew = 0) => {
      const a = points[j], d = s - dist[j];
      const f = { ...seg[j], origin: { x: a.x + seg[j].tangent.x * d, y: a.y + seg[j].tangent.y * d, z: a.z + seg[j].tangent.z * d } };
      return skew ? { ...f, skew } : f;
    };
    const [xlo, xhi] = lateralRange(shape), xmid = (xlo + xhi) / 2;
    const runs = [];                                                  // [first vertex, last vertex] of each run
    let from = 0;
    for (let k = 1; k < n - 1; k++) if (!bond.straight[k]) { runs.push([from, k]); from = k; }
    runs.push([from, n - 1]);
    rows.forEach((dy, r) => {
      const pts = shape.points.map(p => ({ x: p.x, y: p.y + dy }));
      const gaps = rowGaps(r);
      for (const [i0, i1] of runs) {
        const sl = bond.next[i0]?.(r), el = bond.prev[i1]?.(r);
        const lo = dist[i0] + (sl ? endAt(sl, xmid) : 0), hi = dist[i1] - (el ? endAt(el, xmid) : 0);
        const { square: sq, sloped } = gaps;
        for (const [a, b] of cutSpans(bondedSpans(rep, lo, hi, !!sl, !!el), sq)) {
          // an end that is the free end of the path keeps its cap setting and angled-end frame (as in the plain case)
          const freeStart = i0 === 0 && !sl && a <= EPS, freeEnd = i1 === n - 1 && !el && b >= L - EPS;
          // an end anchored on a corner's end line (a skewed cut at an angle that is not a right angle)
          const lineStart = sl && sl.slope && Math.abs(a - lo) < 1e-7, lineEnd = el && el.slope && Math.abs(b - hi) < 1e-7;
          let j = i0;                                                 // the segment the unit starts on
          while (j < i1 - 1 && dist[j + 1] <= a + EPS) j++;
          const j0 = j;
          const fs = [freeStart ? frames[0] : lineStart ? squareAt(dist[i0] + sl.v, j, sl.slope) : squareAt(a, j)];
          for (; j < i1 - 1 && dist[j + 1] < b - EPS; j++) fs.push(squareAt(dist[j + 1], j + 1));
          fs.push(freeEnd ? frames[n - 1] : lineEnd ? squareAt(dist[i1] - el.v, j, -el.slope) : squareAt(b, j));
          append(fs, j0, pts, { start: !freeStart || caps.start, end: !freeEnd || caps.end }, sloped);
          laid(a, b);
        }
      }
    });
    const mesh = done();
    return bond.junctionEnds.length ? { ...mesh, bondedEnds: bond.junctionEnds } : mesh;
  }

  rows.forEach((dy, r) => {
    const pts = shape.points.map(p => ({ x: p.x, y: p.y + dy }));
    const { square: sq, sloped } = rowGaps(r);
    const spans = rep.alongRun ? cutSpans(repeatRunSpans(rep, [0, L], ctx.fills?.start?.e ?? 0, r % 2 ? rep.stagger : 0), sq) : [[0, L]];
    let j = 0;
    for (let [a, b] of spans) {
      const [from, to] = [a, b];
      while (j < n - 2 && a >= dist[j + 1] - EPS) j++;
      while (b - a > EPS) {
        const e = Math.min(b, dist[j + 1]);
        if (e - a > EPS) {
          append([frameAt(a, j), frameAt(e, j)], j, pts, { start: a > EPS || caps.start, end: e < L - EPS || caps.end }, sloped);
        }
        a = e;
        if (a >= dist[j + 1] - EPS && j < n - 2) j++;
        else if (a >= dist[j + 1] - EPS) break;
      }
      laid(from, to);
    }
  });
  return done();
}

/** The mitre (_computeFrames) of a turn of MIN_CORNER_ANGLE_DEG, from which a unit at the vertex is a cut one (#367). */
const BENT_MITRE = 1 / Math.cos((MIN_CORNER_ANGLE_DEG * Math.PI) / 360) - 1e-9;

/** The profile x range [from, to] over which a plan cell piece lies on a segment's end line, u = u0 at lo to u1 at hi. */
function _onEnd(poly, [u0, u1], [lo, hi]) {
  const xs = poly.filter(p => Math.abs(p.u - u0 - (u1 - u0) * (p.x - lo) / (hi - lo)) < 1e-7).map(p => p.x);
  return xs.length ? [Math.min(...xs), Math.max(...xs)] : [0, 0];
}

/** Whether two plan polygons [{u, x}] have edges that run along each other for some length. */
function _shareEdge(a, b) {
  return a.some((p, i) => {
    const q = a[(i + 1) % a.length];
    const du = q.u - p.u, dx = q.x - p.x, len = Math.hypot(du, dx);
    if (!(len > 1e-6)) return false;
    const off = (r) => Math.abs((r.u - p.u) * dx - (r.x - p.x) * du) / len;
    const along = (r) => ((r.u - p.u) * du + (r.x - p.x) * dx) / len;
    return b.some((r, k) => {
      const s = b[(k + 1) % b.length];
      if (off(r) > 1e-7 || off(s) > 1e-7) return false;
      return Math.min(len, Math.max(along(r), along(s))) - Math.max(0, Math.min(along(r), along(s))) > 1e-6;
    });
  });
}

/**
 * The parts of one unit grouped into the pieces they make (#367): parts on one segment that share an edge (the convex
 * pieces of a cut cell), and parts on neighbouring segments that meet on the frame between them.
 */
function _joinedParts(parts) {
  const meet = (a, b) => {
    if (a.first === b.first && a.last === b.last) return !!a.poly && !!b.poly && _shareEdge(a.poly, b.poly);
    const [before, after] = a.last < b.first ? [a, b] : [b, a];
    return after.first === before.last + 1
      && Math.min(before.tail[1], after.head[1]) - Math.max(before.tail[0], after.head[0]) > 1e-6;
  };
  let groups = [];
  for (const part of parts) {
    const touching = groups.filter(g => g.some(other => meet(other, part)));
    groups = [...groups.filter(g => !touching.includes(g)), [...touching.flat(), part]];
  }
  return groups;
}

/**
 * Where the units of a coursed layer end at each corner, if the layer is to be bonded there (#191, courseBond.js): at
 * every vertex of the path (each a corner on a horizontal path), at the closing vertex of a closed path (#199) and at a
 * path end that meets a corner junction (options.bonds). A corner is bonded when it is a right angle or, since #290, any
 * angle between 30 and 150 degrees (isBondableAngle): the units are cut on alternate courses along the corner's
 * bisector (cornerCourse, cornerEndLine). A vertex where the path runs straight on (a ridge point added for a sloping
 * top, #222) is no corner: `straight[k]` marks it, and the units run through it. Returns null to keep the old drawing:
 * units split on the mitre frame at a vertex and only clipped by the trim plane at a junction. That is the case when any
 * other vertex is not a bondable corner (a curve tessellated into many small angles, a very sharp angle, a slope) or
 * when no corner is bonded at all. A junction end is left to be clipped when the other wall's layer has different
 * course heights (or is not coursed), the walls meet at an angle that is not bondable, or the end is angled. A T
 * (jb.tee) is toothed at the same angles (#335), its units cut to the through layer's faces (teeEndLine).
 *
 * `prev[k](r)` and `next[k](r)` give, for the arm that ends at vertex k (the segment before it) and the arm that starts
 * there (the segment after it), where the units of course r end, as a line {v, slope} (courseBond.cornerEndLine): the
 * distance from the vertex along that arm is v + slope * x for profile x (negative: past the vertex). x runs along the
 * arm's own segment binormal (tangent x Z, as _place lays profile x), whichever way the arm runs from the vertex; the
 * partner's binormal is likewise its own segment's (at a junction, jb.binormal), so the partner's profile x is its
 * face coordinate. slope is 0 at a right angle.
 *
 * @returns {{prev: Array, next: Array, straight: boolean[], junctionEnds: string[]}|null}
 */
function _cornerBonds(points, seg, shape, ctx) {
  const n = points.length;
  const rep = shape.repeat;
  if (seg.some(sg => Math.abs(sg.tangent.z) > 1e-6)) return null;
  const range = lateralRange(shape);
  const joint = rep.pitchRun - rep.depth;
  const prev = new Array(n).fill(null), next = new Array(n).fill(null);
  const straight = new Array(n).fill(false);
  const plan = (v) => ({ x: v.x, y: v.y });
  const square = (v) => ({ v, slope: 0 });
  // the two arms of a corner, a (arriving, through on the first course) and b (leaving)
  const corner = (a, b) => {
    const right = isRightAngle(a.dir, b.dir);
    const ownA = { ...a, range, joint }, ownB = { ...b, range, joint };
    const partnerA = { ...b, range }, partnerB = { ...a, range };
    return [
      (r) => cornerEndLine(ownA, partnerA, cornerCourse(r, true, right)),
      (r) => cornerEndLine(ownB, partnerB, cornerCourse(r, false, right)),
    ];
  };

  // corners along the path: the segment before arrives at the vertex, the one after leaves it; the first runs through on
  // even courses
  for (let k = 1; k < n - 1; k++) {
    const a = { dir: { x: -seg[k - 1].tangent.x, y: -seg[k - 1].tangent.y }, binormal: plan(seg[k - 1].binormal) };
    const b = { dir: plan(seg[k].tangent), binormal: plan(seg[k].binormal) };
    if (_straightThrough(seg[k - 1].tangent, seg[k].tangent)) { straight[k] = true; continue; }
    if (!isBondableAngle(a.dir, b.dir)) return null;
    [prev[k], next[k]] = corner(a, b);
  }

  // a closed path (its last point is its first): the closing vertex is a corner too, the arm that arrives being the last
  // segment and the arm that leaves the first. A closing angle that is not bondable leaves the two ends free.
  const closes = isClosedPath(points);
  let closed = false;
  if (closes) {
    const a = { dir: { x: -seg[n - 2].tangent.x, y: -seg[n - 2].tangent.y }, binormal: plan(seg[n - 2].binormal) };
    const b = { dir: plan(seg[0].tangent), binormal: plan(seg[0].binormal) };
    if (isBondableAngle(a.dir, b.dir)) {
      [prev[n - 1], next[0]] = corner(a, b);
      closed = true;
    }
  }

  // a path end at a corner junction
  const junctionEnds = [];
  for (const [end, k, sgi] of [['start', 0, 0], ['end', n - 1, n - 2]]) {
    const jb = ctx.bonds?.[end];
    if (!jb || jb.courseBond === false || ctx.angled?.[end] || closed) continue;   // courseBond false: the junction's detail is a butt (#267)
    const own = {
      dir: end === 'start' ? plan(seg[sgi].tangent) : { x: -seg[sgi].tangent.x, y: -seg[sgi].tangent.y },
      binormal: plan(seg[sgi].binormal), range, joint,
    };
    if (jb.tee) {
      // a T (#201): the layer runs into the through wall's leaf on toothed courses, else stops a joint short of it
      const p = jb.tee.partners?.[ctx.index] ?? -1;
      const partnerShape = p >= 0 ? jb.shapes[p] : null;
      if (!partnerShape) continue;
      if (!isBondableAngle(own.dir, jb.dir)) continue;
      const [plo, phi] = lateralRange(partnerShape);
      const partner = { binormal: jb.binormal, range: [plo - jb.tee.offset, phi - jb.tee.offset] };
      const partnerRows = courseRows(partnerShape).length;
      // above the through wall's last course there is nothing to stop against: run in
      const fn = (r) => teeEndLine(own, partner, r >= partnerRows || teeToothed(r));
      if (end === 'start') next[k] = fn; else prev[k] = fn;
      junctionEnds.push(end);
      continue;
    }
    if (jb.buttLayers?.includes(shape.layer)) continue;                            // this layer, or its partner, ends straight (#273)
    if (!jb.dir || !jb.binormal || !isBondableAngle(own.dir, jb.dir)) continue;
    const partnerShape = pairLayer(shape, ctx.index, jb.shapes);
    if (!partnerShape) continue;
    const right = isRightAngle(own.dir, jb.dir);
    const partner = { dir: jb.dir, binormal: jb.binormal, range: lateralRange(partnerShape) };
    const partnerRows = courseRows(partnerShape).length;
    const fn = (r) => (r >= partnerRows ? square(0) : cornerEndLine(own, partner, cornerCourse(r, jb.throughFirst, right)));
    if (end === 'start') next[k] = fn; else prev[k] = fn;
    junctionEnds.push(end);
  }

  if (!next.some(Boolean) && !prev.some(Boolean)) return null;
  return { prev, next, straight, junctionEnds };
}

/**
 * The plan cell of a sweep between two frames on one segment: u the path distance (u0 at the segment's start), x the
 * profile x from lo to hi, between the lines the frames cut. A piece shorter than its end cuts are skewed has them cross
 * within its width, and its sweep folds through itself. With `unfold` (near a bend, #366, where the fold would stand in
 * the other wall) such a piece is `folded` and its cell is the part between the lines only, empty when there is none.
 * `ends` are the near and far frame lines as [u at lo, u at hi].
 * @returns {{cell: Array<{u: number, x: number}>, folded: boolean, ends: Array<[number, number]>}}
 */
function _planCell(f0, f1, origin, tangent, u0, lo, hi, unfold = false) {
  const uAt = (f, x) => {
    const [px, py, pz] = _place(f, { x, y: 0 });
    return u0 + (px - origin.x) * tangent.x + (py - origin.y) * tangent.y + (pz - origin.z) * tangent.z;
  };
  if (unfold) {
    const a0 = uAt(f0, lo), a1 = uAt(f0, hi), b0 = uAt(f1, lo), b1 = uAt(f1, hi);
    const l0 = b0 - a0, l1 = b1 - a1;                             // the piece's length at either face
    if (Math.min(l0, l1) < -EPS) {
      const ends = [[a0, a1], [b0, b1]];
      if (Math.max(l0, l1) <= EPS) return { cell: [], folded: true, ends };
      const k = l0 / (l0 - l1), tip = { u: a0 + (a1 - a0) * k, x: lo + (hi - lo) * k };
      return { cell: l0 > 0 ? [{ u: a0, x: lo }, { u: b0, x: lo }, tip] : [tip, { u: b1, x: hi }, { u: a1, x: hi }], folded: true, ends };
    }
  }
  const side = (x) => { const b = uAt(f1, x); return [Math.min(uAt(f0, x), b), b]; };
  const [a0, b0] = side(lo), [a1, b1] = side(hi);
  return { cell: [{ u: a0, x: lo }, { u: b0, x: lo }, { u: b1, x: hi }, { u: a1, x: hi }], folded: false, ends: [[a0, a1], [b0, b1]] };
}

/** The regions of a row (_teeGaps) that may cut segment j, each as its lines on that segment. */
const regionsOn = (regions, j) => regions.flatMap(bySeg => bySeg[j] ?? []);

/**
 * The stretches of a layer's run taken by butting walls that tooth into it at T junctions (#201) and by walls that cross
 * it (#366), bonds.tees from junctionBonds.js: for course r, the gaps as path distances. Each tee is placed by projecting
 * its point onto the path (the layer's own, which may have been cut at an end), so the gaps follow the path as this layer
 * has it. A gap [a, b, slope] runs from a + slope * x to b + slope * x at profile x (#335).
 *
 * An entry with regions (a bend near the junction, #366) gives those instead: for each segment that lies within its
 * reach of the point along the path (on a closed path, past the closing vertex too), the regions' lines on that segment.
 * @param {{joint?: number, bed?: boolean}} opts - joint: the swept layer's own, for entries with `clear`; bed: take the
 *   entries for the layer's bed, not its units
 * @returns {(r: number) => {gaps: Array<[number, number, number]>, regions: Array<Array<Array|undefined>>}} regions: per
 *   entry, by segment
 */
function _teeGaps(points, dist, seg, tees, index, { joint = 0, bed = false } = {}) {
  const found = [];
  const L = dist[dist.length - 1];
  const turns = isClosedPath(points) ? [-L, 0, L] : [0];
  for (const tee of tees ?? []) {
    const layers = (tee.layers ?? []).filter(l => l.index === index && !!l.bed === bed);
    if (!layers.length) continue;
    let best = null;
    for (let j = 0; j < points.length - 1; j++) {
      const a = points[j], b = points[j + 1];
      const len = dist[j + 1] - dist[j];
      if (!(len > EPS)) continue;
      const t = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
      const u = Math.max(0, Math.min(len, (tee.point.x - a.x) * t.x + (tee.point.y - a.y) * t.y));
      const d = Math.hypot(a.x + t.x * u - tee.point.x, a.y + t.y * u - tee.point.y);
      if (!best || d < best.d) best = { d, s: dist[j] + u, sign: t.x * tee.tangent.x + t.y * tee.tangent.y < 0 ? -1 : 1 };
    }
    if (!best || best.d > 0.05) continue;
    for (const l of layers) {
      if (l.regions) {
        const wider = l.clear ? joint : 0;
        const bySeg = seg.map(({ tangent, binormal }, j) => (
          turns.some(turn => dist[j] < best.s + turn + l.reach && dist[j + 1] > best.s + turn - l.reach)
            ? l.regions.map(lines => lines.map(([nx, ny, c]) => lineOnSegment([nx, ny, c + wider], points[j], tangent, binormal, dist[j])))
            : undefined));
        found.push({ bySeg, entry: l });
        continue;
      }
      const j = (l.clear ?? 0) * joint;
      const g = [best.s + best.sign * (l.gap[0] - j), best.s + best.sign * (l.gap[1] + j)];
      // measured the other way round, both the run and x turn, so the slope stays
      found.push({ gap: [Math.min(...g), Math.max(...g), l.gap[2] ?? 0], entry: l });
    }
  }
  return (r) => {
    const on = found.filter(f => cutsCourse(f.entry, r));
    return { gaps: on.filter(f => f.gap).map(f => f.gap), regions: on.filter(f => f.bySeg).map(f => f.bySeg) };
  };
}

/**
 * A layer's bed of joint material, a plain layer, with the crossing taken out where the bed of the wall that crosses it
 * covers it (#366; TeeLayer `bed`). Each piece of each segment is a closed solid (_appendCell). Null when nothing is cut:
 * the bed is then swept like any plain layer.
 */
function _sweepCutBed(points, frames, shape, tees, index) {
  if (!tees?.length || frames.some(f => f.up)) return null;
  const dist = [0], seg = [];
  for (let j = 0; j < points.length - 1; j++) {
    const d = _sub(points[j + 1], points[j]);
    const tangent = _normalize(d), binormal = _normalize(_cross(tangent, { x: 0, y: 0, z: 1 }));
    if (_len(binormal) < 1e-6) return null;
    dist.push(dist[j] + _len(d));
    seg.push({ tangent, binormal });
  }
  const { gaps, regions } = _teeGaps(points, dist, seg, tees, index, { bed: true })(0);
  if (!gaps.length && !regions.length) return null;
  const [lo, hi] = lateralRange(shape);
  const cells = seg.map(({ tangent }, j) => cutCells(_planCell(frames[j], frames[j + 1], points[j], tangent, dist[j], lo, hi).cell, gaps, undefined, regionsOn(regions, j)));
  if (!cells.some(c => c.length !== 1 || c[0].cut)) return null;
  const out = { positions: [], normals: [], indices: [] };
  cells.forEach((pieces, j) => {
    for (const p of pieces) _appendCell(out, { ...seg[j], origin: points[j] }, dist[j], shape.points, p.points);
  });
  return _meshOf(out, shape.materialId);
}

/** True when two segment directions run the same way in plan: the vertex between them is no corner (#222). */
function _straightThrough(t0, t1) {
  return t0.x * t1.x + t0.y * t1.y > 0 && Math.abs(t0.x * t1.y - t0.y * t1.x) < 1e-6;
}

/** Adjust the frames for the sweep mode. perpendicular leaves them alone. */
function _applyMode(frames, mode, twistPerMetre) {
  if (mode === 'fixed') {
    const f0 = frames[0];
    return frames.map(f => ({ ...f0, origin: f.origin }));
  }
  if (mode === 'twisted' && twistPerMetre) {
    let dist = 0;
    return frames.map((f, i) => {
      if (i > 0) dist += _len(_sub(f.origin, frames[i - 1].origin));
      const t = dist * twistPerMetre * Math.PI / 180;
      const c = Math.cos(t), s = Math.sin(t);
      const mix = (a, b, ka, kb) => ({ x: a.x * ka + b.x * kb, y: a.y * ka + b.y * kb, z: a.z * ka + b.z * kb });
      return {
        ...f,
        binormal: mix(f.binormal, f.normal, c, s),
        up:       mix(f.binormal, f.normal, -s, c),
      };
    });
  }
  return frames;
}

/** Largest angle drawn, degrees. The schema keeps angles inside ±90; nearer to along the path the face would run off to infinity. */
export const MAX_CAP_ANGLE_DEG = 85;

/** The skew of an end cut `deg` from square: a point x across the wall moves x times this along the path. */
export function capSkew(deg) {
  if (typeof deg !== 'number' || !Number.isFinite(deg) || !deg) return 0;
  const d = Math.max(-MAX_CAP_ANGLE_DEG, Math.min(MAX_CAP_ANGLE_DEG, deg));
  return Math.tan(d * Math.PI / 180);
}

/**
 * Angle the first and last frames. Seen from above, a face turned anticlockwise by a from square has
 * outward normal cos(a)·out + sin(a)·(Z × out). Profile x runs along the binormal (tangent × Z), so a
 * point x across the wall lies on the face when moved x·tan(a) along the tangent, at either end. The
 * frame keeps its axes and carries the skew; _place applies it.
 */
function _angleEnds(frames, startDeg, endDeg) {
  const s = capSkew(startDeg), e = capSkew(endDeg);
  if (!s && !e) return frames;
  const out = frames.slice();
  if (s) out[0] = { ...out[0], skew: s };
  if (e) out[out.length - 1] = { ...out[out.length - 1], skew: e };
  return out;
}

/** True when a path's last point is its first (a ring of at least three segments): its closing vertex is a corner (#212). */
export function isClosedPath(points) {
  const n = points.length;
  if (n < 4) return false;
  const a = points[0], b = points[n - 1];
  return Math.hypot(a.x - b.x, a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;
}

// ─── Frame computation ───────────────────────────────────────────────────────

/** The longest a mitre stretches the section across the path (a turn of about 168 degrees); sharper turns are blunted. */
export const MAX_MITRE_SCALE = 10;

/**
 * Compute a reference frame at each path point.
 * Uses a fixed world-Z "up" reference to keep walls vertical on horizontal paths.
 *
 * At a vertex between two segments the frame is a mitre: its tangent bisects the turn, so the section lies on the plane
 * that halves the corner, and `mitre` (1 / cos of half the turn in plan) stretches the section across the path so that
 * each side face keeps its offset from the path and the wall keeps its width through the corner. On a closed path
 * (`closed`, see isClosedPath) the first and last points are the closing vertex, mitred between the last segment and
 * the first (#212); on an open path they are square to their own segment.
 */
function _computeFrames(points, closed = false) {
  const n = points.length;
  const frames = [];
  const worldUp = { x: 0, y: 0, z: 1 };

  for (let i = 0; i < n; i++) {
    // the segment arriving at the point and the one leaving it; a free end has only one
    let tIn = null, tOut = null;
    if (i > 0) tIn = _normalize(_sub(points[i], points[i - 1]));
    else if (closed) tIn = _normalize(_sub(points[n - 1], points[n - 2]));
    if (i < n - 1) tOut = _normalize(_sub(points[i + 1], points[i]));
    else if (closed) tOut = _normalize(_sub(points[1], points[0]));

    let tangent;
    let mitre = 1;
    if (!tIn || !tOut) {
      tangent = tIn ?? tOut;
    } else {
      // Mitre: average the incoming and outgoing unit tangents so the
      // cross-section ring at this node bisects the corner angle.
      // Without this, the ring is oriented to the outgoing segment only,
      // which makes both wall sides converge onto the path centreline.
      const avg  = { x: tIn.x + tOut.x, y: tIn.y + tOut.y, z: tIn.z + tOut.z };
      // Fall back to incoming tangent for near-180° U-turns (avg ≈ zero vector)
      tangent = _len(avg) > 1e-6 ? _normalize(avg) : tIn;
      const bIn = _normalize(_cross(tIn, worldUp));
      const bMid = _normalize(_cross(tangent, worldUp));
      const c = _dot(bIn, bMid);
      if (_len(bIn) > 1e-6 && _len(bMid) > 1e-6 && c > 1e-9) mitre = Math.min(1 / c, MAX_MITRE_SCALE);
    }

    let binormal = _normalize(_cross(tangent, worldUp));
    if (_len(binormal) < 1e-6) {
      // Vertical path (a column): profile x along world X, profile y along tangent × X, so the section lies in plan.
      binormal = { x: 1, y: 0, z: 0 };
      frames.push({ origin: points[i], tangent, normal: _normalize(_cross(binormal, tangent)), binormal, up: _normalize(_cross(tangent, binormal)) });
      continue;
    }
    const normal = _normalize(_cross(binormal, tangent));

    const frame = { origin: points[i], tangent, normal, binormal };
    if (mitre > 1 + 1e-12) frame.mitre = mitre;
    frames.push(frame);
  }
  return frames;
}

// ─── Shape sweep ────────────────────────────────────────────────────────────

/**
 * World position of profile point p in a frame. Profile y is world Z unless the frame has its own up.
 * An angled end frame (frame.skew, see _angleEnds) moves the point p.x · skew along the tangent.
 * A mitre frame (frame.mitre, see _computeFrames) stretches p.x across the path, for a frame without its own up.
 */
function _place(frame, p) {
  const up = frame.up;
  const k = frame.skew ? p.x * frame.skew : 0;
  const x = frame.mitre && !up ? p.x * frame.mitre : p.x;
  return [
    frame.origin.x + x * frame.binormal.x + (up ? p.y * up.x : 0) + k * frame.tangent.x,
    frame.origin.y + x * frame.binormal.y + (up ? p.y * up.y : 0) + k * frame.tangent.y,
    frame.origin.z + x * frame.binormal.z + (up ? p.y * up.z : p.y) + k * frame.tangent.z,
  ];
}

function _sweepShape(frames, profilePoints, materialId, caps = { start: true, end: true }) {
  const out = { positions: [], normals: [], indices: [] };
  _appendSweep(out, frames, profilePoints, caps, polygonTriangles(profilePoints));
  return _meshOf(out, materialId);
}

function _meshOf({ positions, normals, indices }, materialId) {
  return {
    materialId,
    vertices: new Float32Array(positions),
    normals:  new Float32Array(normals),
    indices:  new Uint32Array(indices),
  };
}

/**
 * Which way round a sweep's faces must go to face out (#208). In a frame, profile x runs along the binormal B and
 * profile y along U (world Z, or frame.up). An anticlockwise profile therefore faces along B x U, which is -T on a
 * horizontal or sloping path (B = T x Z) and +T on a vertical one (U = T x B): the frame's handedness s is the sign of
 * (B x U) . T. With sigma the profile's own winding (+1 anticlockwise), the side triangle (a, b, c) of a quad, a to b
 * along a profile edge and b to c along the path, has the normal edge x T = sigma * s * (outward), and a cap triangle,
 * wound as the profile is (polygonTriangles), faces along sigma * s * T. Returns sigma * s; the sweep winds its faces
 * by it, so they face out whichever way round the profile polygon comes.
 */
function _windingSign(frame, profilePoints) {
  const U = frame.up ?? { x: 0, y: 0, z: 1 };
  const s = Math.sign(_dot(_cross(frame.binormal, U), frame.tangent)) || -1;
  let area2 = 0;
  for (let i = 0; i < profilePoints.length; i++) {
    const a = profilePoints[i], b = profilePoints[(i + 1) % profilePoints.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return (area2 >= 0 ? 1 : -1) * s;
}

/**
 * Largest angle, degrees, between two neighbouring profile edges, or two neighbouring path segments, across which the
 * side faces share vertices and a smoothed normal (#210). Below it the turn is taken as part of a curve (an arc
 * tessellated into short edges); at or above it the faces meet at a crisp edge with a vertex each.
 */
export const SMOOTH_ANGLE_DEG = 30;
const SMOOTH_COS = Math.cos(SMOOTH_ANGLE_DEG * Math.PI / 180);

/**
 * Smoothing groups along a closed or open run of directions (#210). `dirs[i]` is the direction of edge i (unit, or zero
 * for a degenerate edge, which joins whatever it touches). Edge i starts a new group when the turn from edge i-1 is
 * SMOOTH_ANGLE_DEG or more. With `cyclic`, the last group joins the first when the turn back to edge 0 is gentle.
 * @returns {number[]} group id per edge
 */
function _smoothGroups(dirs, cyclic) {
  const n = dirs.length;
  const smoothAt = (i) => {                          // the turn at the start of edge i, from edge i-1
    const a = dirs[(i - 1 + n) % n], b = dirs[i];
    if (_len(a) < 0.5 || _len(b) < 0.5) return true;
    return _dot(a, b) > SMOOTH_COS;
  };
  const group = new Array(n);
  let g = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && !smoothAt(i)) g++;
    group[i] = g;
  }
  if (cyclic && n > 1 && g > 0 && smoothAt(0)) {
    for (let i = n - 1; i >= 0 && group[i] === g; i--) group[i] = 0;
  }
  return group;
}

/**
 * Append one sweep of profilePoints through frames to `out` ({ positions, normals, indices }). `capTris` triangulates the profile.
 *
 * Side faces (#210): each quad (path segment s, profile edge e) uses vertices keyed by its frame, its profile point and
 * the smoothing groups of s and e (_smoothGroups), so the flat faces either side of a crisp profile corner or a sharp
 * path corner (a mitre) have vertices of their own, while the facets of a curve share theirs. Each vertex normal is the
 * area-weighted mean of the outward normals of the triangles that use it, so a flat face has exactly its own normal.
 * A box swept along a straight line has 4 x 2 x 2 side vertices and 2 x 4 cap vertices; the side vertices come first,
 * the caps after (start, then end).
 */
function _appendSweep(out, frames, profilePoints, caps, capTris) {
  const { positions, normals, indices } = out;
  const base    = positions.length / 3;
  const nFrames = frames.length;
  const nVerts  = profilePoints.length;
  const w = _windingSign(frames[0], profilePoints);

  // the placed rings (flat, by frame then profile point), and the smoothing groups along the profile and along the path
  const ring = new Float64Array(nFrames * nVerts * 3);
  frames.forEach((frame, f) => profilePoints.forEach((p, v) => ring.set(_place(frame, p), (f * nVerts + v) * 3)));
  const edgeDirs = profilePoints.map((p, i) => {
    const q = profilePoints[(i + 1) % nVerts];
    return _normalize({ x: q.x - p.x, y: q.y - p.y, z: 0 });
  });
  const segDirs = [];
  for (let s = 0; s < nFrames - 1; s++) segDirs.push(_normalize(_sub(frames[s + 1].origin, frames[s].origin)));
  const edgeGroup = _smoothGroups(edgeDirs, true);
  const segGroup = _smoothGroups(segDirs, false);

  // A vertex at frame f and profile point v is used by segments f-1 and f and by edges v-1 and v; it is shared between
  // the two when they are in one smoothing group. slot[] holds its index for each (segment side, edge side); src[] the
  // ring point it copies, and owner[] the segment and edge it was made for (for a fallback normal).
  const slot = new Int32Array(nFrames * nVerts * 4).fill(-1);
  const src = [], owner = [];
  const vertex = (f, v, s, e) => {
    const sSide = s === f || (f > 0 && f < nFrames - 1 && segGroup[f - 1] === segGroup[f]) ? 1 : 0;
    const eSide = e === v || edgeGroup[(v - 1 + nVerts) % nVerts] === edgeGroup[v] ? 1 : 0;
    const k = (f * nVerts + v) * 4 + sSide * 2 + eSide;
    let i = slot[k];
    if (i < 0) {
      i = slot[k] = src.length;
      const r = (f * nVerts + v) * 3;
      positions.push(ring[r], ring[r + 1], ring[r + 2]);
      src.push(r);
      owner.push(s, e);
    }
    return i;
  };

  // Side quads: two triangles per quad, wound to face out (_windingSign). Each corner of a quad takes the quad's whole
  // normal (the sum of its two triangles' normals, each scaled by twice its area), so a vertex is weighted by the area
  // of the quads round it, whichever diagonal splits them.
  const sum = new Float64Array(nFrames * nVerts * 4 * 3);   // per vertex, the summed face normal (x, y, z); at most 4 vertices per ring point
  let acc0 = 0, acc1 = 0, acc2 = 0;
  const tri = (a, b, c) => {
    indices.push(base + a, base + b, base + c);
    const pa = src[a], pb = src[b], pc = src[c];
    const u0 = ring[pb] - ring[pa], u1 = ring[pb + 1] - ring[pa + 1], u2 = ring[pb + 2] - ring[pa + 2];
    const v0 = ring[pc] - ring[pa], v1 = ring[pc + 1] - ring[pa + 1], v2 = ring[pc + 2] - ring[pa + 2];
    acc0 += u1 * v2 - u2 * v1; acc1 += u2 * v0 - u0 * v2; acc2 += u0 * v1 - u1 * v0;
  };
  const addTo = (i) => {
    sum[3 * i] += acc0; sum[3 * i + 1] += acc1; sum[3 * i + 2] += acc2;
  };
  for (let fi = 0; fi < nFrames - 1; fi++) {
    for (let vi = 0; vi < nVerts; vi++) {
      const next = (vi + 1) % nVerts;
      const a = vertex(fi, vi, fi, vi);
      const b = vertex(fi, next, fi, vi);
      const c = vertex(fi + 1, next, fi, vi);
      const d = vertex(fi + 1, vi, fi, vi);
      acc0 = acc1 = acc2 = 0;
      if (w > 0) { tri(a, b, c); tri(a, c, d); }
      else       { tri(a, c, b); tri(a, d, c); }
      addTo(a); addTo(b); addTo(c); addTo(d);
    }
  }

  for (let i = 0; i < src.length; i++) {
    const nx = sum[3 * i], ny = sum[3 * i + 1], nz = sum[3 * i + 2];
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l > 1e-20) { normals.push(nx / l, ny / l, nz / l); continue; }
    // every face at this vertex is degenerate (a zero-length edge or segment): the profile edge's outward normal in the frame
    const f = frames[owner[2 * i]], U = f.up ?? { x: 0, y: 0, z: 1 }, d = edgeDirs[owner[2 * i + 1]];
    const k = w * (_dot(_cross(f.binormal, U), f.tangent) > 0 ? 1 : -1);   // the profile's own winding: (dy, -dx) is outward when anticlockwise
    const n = _normalize({
      x: k * (d.y * f.binormal.x - d.x * U.x), y: k * (d.y * f.binormal.y - d.x * U.y), z: k * (d.y * f.binormal.z - d.x * U.z),
    });
    normals.push(n.x, n.y, n.z);
  }

  // End caps (separate vertices to allow independent normals): the start faces along -T, the end along +T
  if (caps.start) _addCap(positions, normals, indices, frames[0],           profilePoints, false, w > 0, capTris);
  if (caps.end)   _addCap(positions, normals, indices, frames[nFrames - 1], profilePoints, true,  w < 0, capTris);
}

/**
 * Append cap vertices and their triangle indices. The cap is ear-clipped, so
 * a non-convex region (an L or an I) is filled correctly (#170).
 * @param {number[]} positions - Mutable positions array (xyz flat).
 * @param {number[]} normals   - Mutable normals array.
 * @param {number[]} indices   - Mutable indices array.
 * @param {object}   frame     - Frame at the cap position.
 * @param {Array}    profilePoints - Profile polygon vertices.
 * @param {boolean}  atEnd     - true = end cap (faces along the tangent), false = start cap (faces against it).
 * @param {boolean}  reverse   - true = wind each triangle the other way from capTris, so that it faces out.
 * @param {Array<[number, number, number]>} capTris - polygonTriangles(profilePoints)
 */
function _addCap(positions, normals, indices, frame, profilePoints, atEnd, reverse, capTris) {
  const capBase = positions.length / 3;
  const sign = atEnd ? 1 : -1;
  // outward normal of the end face: the normal of the plane its points lie in, spanned by profile x (the binormal,
  // moved skew along the tangent on an angled end) and profile y (world Z, or frame.up), turned to face along the
  // tangent at the end and against it at the start. On a level path this is sign·(T − skew·B); on a sloping path the
  // face is vertical, not square to the path (#210).
  const k = frame.skew ?? 0;
  const U = frame.up ?? { x: 0, y: 0, z: 1 };
  let n = _normalize(_cross({
    x: frame.binormal.x + k * frame.tangent.x,
    y: frame.binormal.y + k * frame.tangent.y,
    z: frame.binormal.z + k * frame.tangent.z,
  }, U));
  if (sign * _dot(n, frame.tangent) < 0) n = { x: -n.x, y: -n.y, z: -n.z };

  for (const p of profilePoints) {
    positions.push(..._place(frame, p));
    normals.push(n.x, n.y, n.z);
  }

  for (const [a, b, c] of capTris) {
    if (reverse) indices.push(capBase + a, capBase + c, capBase + b);
    else         indices.push(capBase + a, capBase + b, capBase + c);
  }
}

// ─── Vector math ────────────────────────────────────────────────────────────

const _sub      = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const _cross    = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const _dot      = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const _len      = v => Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
const _normalize = v => {
  const l = _len(v);
  return l < 1e-10 ? { ...v } : { x: v.x / l, y: v.y / l, z: v.z / l };
};

/**
 * The meshes of sweepProfile as a flat list to draw (#273): each mesh, then its joint-material bed (a band built as
 * units with a joint material, or the joints of a coursed region layer) as a mesh of its own. The bed is taken off the
 * units' mesh. The list is for drawing only: it no longer has one mesh per profile shape.
 * @param {Array<object>} meshes - sweepProfile's result
 * @returns {Array<object>}
 */
export function meshesWithBeds(meshes) {
  if (!meshes.some((m) => m?.bed)) return meshes;
  return meshes.flatMap((m) => {
    if (!m?.bed) return [m];
    const { bed, ...units } = m;
    return [units, bed];
  });
}
