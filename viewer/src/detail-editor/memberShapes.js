/**
 * memberShapes.js
 *
 * Profile -> 2D polygons for one detail member, in detail space (y up), for the
 * detail editor canvas (design note 2026-10-08-detail-editor-design.md, E4).
 *
 * A member has its own local frame, placed in detail space by rotating about
 * the local origin (anticlockwise, degrees) and then translating by the
 * offsets:
 *
 *   section  local x = profile x (origin at 0, +x to the right), local y up
 *   plan     the member runs along local x (its direction of travel) and the
 *            across axis is local y = -(profile x). That matches the 3D model,
 *            where the first layer (profile -x, eg the brick leaf) lies on the
 *            LEFT of travel.
 *
 * In plan, member.extent says how far the strips run from the origin:
 * centred (default), forward (away from it) or backward (arriving at it).
 * It is a drawing aid only; geometry never uses it.
 *
 * Region layers are drawn from their own vertices in section, and as a strip
 * over their across-extent in plan (an approximation: from above only the
 * extent shows).
 */

import { signedArea } from '../geometry/convexParts.js';
import { bondedSpans, cutSpans, cutCells, endAt as endLineAt } from '../geometry/courseBond.js';

/** A unit of a T's through layer (#201), or of a cross's, that ends at a gap is a closer: { bonded: 'closer' }, else nothing. */
function closerMark(u0, u1, gaps) {
  const at = (v, w) => Math.abs(v - w) < 1e-9;
  return gaps.some(([g0, g1]) => at(u1, g0) || at(u0, g1)) ? { bonded: 'closer' } : {};
}

/**
 * The units of a centred layer's course with a bond's gaps cut out (#201, #335), over local y from yA to yB: a list of
 * { pts, mark }. Square gaps shorten the units (cutSpans). A gap with sloping sides (a T or cross at another
 * angle) leaves cut pieces (cutCells): closers, marked cut: true too when a side slopes.
 */
function gappedUnits(spans, gaps, yA, yB) {
  const cell = (u0, u1) => [{ x: u0, y: yA }, { x: u1, y: yA }, { x: u1, y: yB }, { x: u0, y: yB }];
  if (!gaps.some((g) => g[2])) {
    return (gaps.length ? cutSpans(spans, gaps) : spans).map(([u0, u1]) => ({ pts: cell(u0, u1), mark: closerMark(u0, u1, gaps) }));
  }
  return spans.flatMap(([u0, u1]) => cutCells(cell(u0, u1).map((p) => ({ u: p.x, x: p.y })), gaps).map(({ points, cut }) => {
    const slopes = points.some((p, i) => {
      const q = points[(i + 1) % points.length];
      return Math.abs(p.u - q.u) > 1e-9 && Math.abs(p.x - q.x) > 1e-9;
    });
    return {
      pts: points.map((p) => ({ x: p.u, y: p.x })),
      mark: cut ? { bonded: 'closer', ...(slopes ? { cut: true } : {}) } : {},
    };
  }));
}

/**
 * A plan cell of a unit in v (along the arm, away from the origin) across local y from yA to yB, with its start (the
 * corner end, at v0 on the mid-line) cut on an end line (#290): v = line.v + line.slope * y. `back` turns v round into
 * local x for a backward member. With no line, or a square one, the cell is the plain rectangle. The cut end is kept
 * short of the unit's far end, so a very sharp cut does not fold the cell.
 * @returns {{ cell: Array<{x, y}>, cut: boolean }}
 */
function cornerCell(v0, v1, yA, yB, line, back) {
  const x = (v) => (back ? -v : v);
  const cut = !!line && line.slope !== 0;
  const ends = cut ? [yA, yB].map((y) => Math.min(endLineAt(line, y), v1 - 1e-4)) : [v0, v0];
  // the corners in increasing local x along each edge, as the plain cells are drawn
  const cell = back
    ? [{ x: x(v1), y: yA }, { x: x(ends[0]), y: yA }, { x: x(ends[1]), y: yB }, { x: x(v1), y: yB }]
    : [{ x: ends[0], y: yA }, { x: v1, y: yA }, { x: v1, y: yB }, { x: ends[1], y: yB }];
  return { cell, cut };
}

const DEFAULT_HEIGHT_M = 2.7;
const DEFAULT_LENGTH_M = 0.6;

/** Rotate anticlockwise about the local origin, then translate. */
export function placePoint(placement, p) {
  const a = ((placement.rotation_deg ?? 0) * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return {
    x: c * p.x - s * p.y + (placement.offset_x_m ?? 0),
    y: s * p.x + c * p.y + (placement.offset_y_m ?? 0),
  };
}

const ccw = (pts) => (signedArea(pts) < 0 ? [...pts].reverse() : pts);

function boundsOf(shapes) {
  if (shapes.length === 0) return null;
  const b = { min: { x: Infinity, y: Infinity }, max: { x: -Infinity, y: -Infinity } };
  for (const s of shapes) {
    for (const p of s.points) {
      b.min.x = Math.min(b.min.x, p.x); b.min.y = Math.min(b.min.y, p.y);
      b.max.x = Math.max(b.max.x, p.x); b.max.y = Math.max(b.max.y, p.y);
    }
  }
  return b;
}

/**
 * A slab profile with its alignment on a face stacks its layers away from that face (top-face: downwards from y = 0;
 * bottom-face: upwards), across the profile's width. The profile editor's own slab profiles (alignment centre) keep
 * their layers across x like a wall, and are not stacked.
 */
export function isStackedSlab(profile) {
  return profile?.profile_type === 'slab' && (profile.alignment === 'top-face' || profile.alignment === 'bottom-face');
}

/**
 * A stacked slab member (isStackedSlab) is one strip of the profile's width: on a real slab that width is one typical
 * strip repeating across the plan, and each region is one continuous piece along the span; region repeat fields are
 * not applied on a slab (#221; see geometry/slabProfile.js).
 *
 *   section  each band across the width, stacked from the origin face (down from a top face, up from a bottom face);
 *            with member.length_m the bands run that length from the insertion point as member.extent says, and
 *            member.layer_ends trims or extends each band at its near and far end (#279);
 *            each region from its vertices: x from the left edge of the width, y from the origin face into the slab.
 *   plan     from above only what reaches the top surface shows: the top band (the first on a top-face profile, the
 *            last on a bottom-face one) as a footprint, and on top of it the footprint of each region that touches the
 *            top surface.
 *
 * With opts.courses (the 3D view of a plan detail) every band and region is given as a footprint with its own w range
 * (w0, w1): the origin face lies at w = 0, the detail's datum, and the layers stack away from it in the same direction
 * as in section (a top-face slab hangs below the datum, where the walls of the plan stand; a bottom-face one rises).
 */
function stackedSlabShapes(member, profile, { plane, x0, x1, mode, origin, originX, courses = false }) {
  const placement = member.placement ?? {};
  const width = profile.width > 0 ? profile.width : 1;
  const down = profile.alignment === 'top-face' ? -1 : 1;
  const key = (layer, i) => layer.layer ?? i + 1;
  const place = (local) => ccw(local.map((p) => placePoint(placement, p)));
  const footprint = (lo, hi) => [{ x: x0, y: lo }, { x: x1, y: lo }, { x: x1, y: hi }, { x: x0, y: hi }];
  // the w range of a depth range [d0, d1] measured from the origin face into the slab
  const wRange = (d0, d1) => (down < 0 ? { w0: -d1 + 0, w1: -d0 + 0 } : { w0: d0, w1: d1 });   // + 0 turns -0 into 0

  const bands = [];
  let cursor = 0;
  profile.assembly.forEach((layer, i) => {
    if (layer.type === 'region') return;
    const t = layer.thickness ?? 0;
    if (!(t > 0)) return;
    bands.push({ layer, i, d0: cursor, d1: cursor + t });
    cursor += t;
  });
  const total = cursor;
  const regions = profile.assembly.flatMap((layer, i) => {
    if (layer.type !== 'region' || !Array.isArray(layer.vertices) || layer.vertices.length < 3) return [];
    const vx = layer.vertices.map((v) => v.x), vy = layer.vertices.map((v) => v.y);
    return [{ layer, i, xMin: Math.min(...vx), xMax: Math.max(...vx), d0: Math.min(...vy), d1: Math.max(...vy) }];
  });

  const shapes = [];
  const push = (points, { layer, i }, extra = {}) => shapes.push({ points, materialId: layer.material_id, function: layer.function, layer: i, key: key(layer, i), startPoint: null, ...extra });
  if (plane === 'section') {
    // The strip across the drawing: the profile's width about its origin, or with length_m (#279) that length laid
    // from the insertion point as extent says (forward: away from it, backward: arriving at it, centred: about it).
    // Each band's layer_ends then move its near (origin) end and far end, eg a ceiling lining stopping at a beam.
    const [s0, s1] = member.length_m > 0 ? [x0, x1] : [-originX, width - originX];
    const back = member.length_m > 0 && mode === 'backward';
    for (const b of bands) {
      const ends = (member.layer_ends ?? []).find((e) => e.layer === key(b.layer, b.i)) ?? {};
      const near = ends.near_m ?? 0, far = ends.far_m ?? 0;
      const [e0, e1] = back ? [s0 - far, s1 + near] : [s0 - near, s1 + far];
      if (!(e1 > e0)) continue;
      const a = down * b.d0, c = down * b.d1;
      push(place([{ x: e0, y: a }, { x: e1, y: a }, { x: e1, y: c }, { x: e0, y: c }]), b);
    }
    for (const r of regions) push(place(r.layer.vertices.map((v) => ({ x: v.x - originX, y: down * v.y }))), r);
  } else {
    // In the 3D view a layer below the top surface is marked as a lower course (course 1), so the review's plan
    // drawing with no cut height leaves it out as this 2D plan does (drawRole in detail-review/detailSvg.js).
    const z = (item, shown) => (courses ? { ...wRange(item.d0, item.d1), ...(shown ? {} : { course: 1 }) } : {});
    const top = down < 0 ? bands[0] : bands.at(-1);
    for (const b of bands) {
      if (!courses && b !== top) continue;
      push(place(footprint(-originX, width - originX)), b, z(b, b === top));
    }
    const reachesTop = (r) => (down < 0 ? r.d0 <= 1e-6 : r.d1 >= total - 1e-6);
    for (const r of regions) {
      if (!(r.xMax > r.xMin) || (!courses && !reachesTop(r))) continue;
      push(place(footprint(r.xMin - originX, r.xMax - originX)), r, z(r, reachesTop(r)));
    }
  }
  return { shapes, origin, bounds: boundsOf(shapes), warnings: [] };
}

const MAX_UNITS = 400;
const MAX_COURSE_SHAPES = 1500;

/**
 * Positions of the repeating units that replace a layer: [start, end] pairs along the run, in metres in the member's
 * frame. `extent` is the run the units may fill ([x0, x1] in plan, [0, height] in a section). Without a count the
 * units fill the run; with one, exactly that many are placed, from the start offset.
 * @returns {{ spans: Array<[number, number]>, truncated: boolean }}
 */
export function unitSpans(spec, extent) {
  const [lo, hi] = extent;
  const first = lo + (spec.start_m ?? 0);
  const fit = Math.floor((hi - first - spec.depth_m) / spec.repeat_m + 1e-9) + 1;
  const wanted = spec.count ?? Math.max(fit, 0);
  const n = Math.min(wanted, MAX_UNITS);
  return { spans: Array.from({ length: n }, (_, k) => [first + k * spec.repeat_m, first + k * spec.repeat_m + spec.depth_m]), truncated: wanted > MAX_UNITS };
}

/**
 * The units of an odd course in a running bond: a half unit (a bat) at the start, then whole units offset by half a
 * pitch. Units that would run past the end of the run are left out.
 * @returns {Array<[number, number]>}
 */
export function runningBondSpans(spec, extent) {
  const [lo, hi] = extent;
  const first = lo + (spec.start_m ?? 0);
  const joint = spec.repeat_m - spec.depth_m;
  const bat = (spec.depth_m - joint) / 2;
  const spans = [];
  if (bat > 0.01 && first + bat <= hi + 1e-9) spans.push([first, first + bat]);
  for (let k = 0; ; k++) {
    const u0 = first + spec.repeat_m / 2 + k * spec.repeat_m;
    if (u0 + spec.depth_m > hi + 1e-9 || (spec.count !== undefined && k >= spec.count)) break;
    spans.push([u0, u0 + spec.depth_m]);
  }
  return spans;
}

/**
 * A profile region layer's own repeat (profile schema, assembly items; issue #77), or null when it has none:
 *
 *   depth_m, repeat_x_m   the unit's length along the run and its pitch along the run (both needed)
 *   repeat_y_m            pitch of rows up the profile (profile y)
 *   offset_x_m            shift along the run of every second row, for a bond (half the pitch gives a half-bond)
 *   offset_y_m            shift up of the first row
 *
 * The region's vertices draw one unit's cross-section.
 */
export function layerRepeat(layer) {
  const pos = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const alongRun = pos(layer?.depth_m) && pos(layer?.repeat_x_m);
  const up = pos(layer?.repeat_y_m);
  if (!alongRun && !up) return null;
  return { alongRun, up, depth: layer.depth_m, pitchRun: layer.repeat_x_m, pitchUp: layer.repeat_y_m, stagger: num(layer.offset_x_m), rise: num(layer.offset_y_m) };
}

/**
 * Spans along a run of the units of a layerRepeat: units `depth` long at `anchor + shift + k * pitch` for every whole
 * k, kept where they overlap [lo, hi] and trimmed to it.
 * @returns {Array<[number, number]>}
 */
export function repeatRunSpans(rep, [lo, hi], anchor, shift = 0) {
  const start = anchor + shift;
  const k0 = Math.floor((lo - start - rep.depth) / rep.pitchRun) + 1;
  const out = [];
  for (let k = k0; out.length < MAX_UNITS; k++) {
    const u0 = start + k * rep.pitchRun;
    if (u0 >= hi - 1e-9) break;
    const a = Math.max(u0, lo), b = Math.min(u0 + rep.depth, hi);
    if (b - a > 1e-9) out.push([a, b]);
  }
  return out;
}

/**
 * Handles on the first unit of a layer drawn as units: the far end of the unit (drag to set its size) and the start of
 * the next unit (drag to set the pitch). `run` carries what turns a dragged point back into a size: the run's first
 * unit position, the direction sign and the view.
 */
function unitHandles(unit, extent, sign, plane, placement, across) {
  const first = extent[0] + (unit.start_m ?? 0);
  const at = (t) => {
    const along = sign * t;
    return placePoint(placement, plane === 'section' ? { x: across, y: along } : { x: along, y: -across });
  };
  const run = { first, sign, plane, placement };
  return [{ which: 'depth', point: at(first + unit.depth_m), run }, { which: 'pitch', point: at(first + unit.repeat_m), run }];
}

/** The position along a unit run (the first unit starts at run.first) of a point in detail space: the inverse of the unit handles. */
export function runPositionFromPoint(run, point) {
  const pl = run.placement ?? {};
  const a = ((pl.rotation_deg ?? 0) * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const dx = point.x - (pl.offset_x_m ?? 0), dy = point.y - (pl.offset_y_m ?? 0);
  const local = { x: c * dx + s * dy, y: -s * dx + c * dy };
  return run.sign * (run.plane === 'section' ? local.y : local.x);
}

/** The x of a profile, from its left face, that the member's placement turns about. */
export const profileOriginX = (profile) => profile?.origin?.x ?? (profile?.width ?? 0) / 2;

/**
 * The profile x the member's placement turns about: the profile's own origin, or, when the member has an `insertion`,
 * the left face, centre or right face of the chosen layer (where that layer starts for this member).
 */
export function effectiveOriginX(member, profile) {
  const ins = member.insertion;
  if (ins) {
    const layer = describeLayers(member, profile).find((l) => l.key === ins.layer);
    if (layer) return layer.start + (ins.at === 'centre' ? layer.width / 2 : ins.at === 'right-face' ? layer.width : 0);
  }
  return profileOriginX(profile);
}

/**
 * Where each layer of a profile starts across its width, in profile x (from the left face): the natural start (the
 * layers stacked one after another) and the member's own override, if any (member.layer_starts). Region layers start at
 * the left edge of their vertices. A layer is keyed by its number in the profile.
 * @returns {Array<{ index: number, key: number, name: string, type: string, thickness: number, natural: number, override: number|undefined, start: number }>}
 */
export function describeLayers(member, profile) {
  if (!Array.isArray(profile?.assembly)) return [];
  const overrides = new Map((member.layer_starts ?? []).map((o) => [o.layer, o.start_m]));
  let cursor = 0;
  return profile.assembly.map((layer, index) => {
    const key = layer.layer ?? index + 1;
    const override = overrides.get(key);
    let natural;
    if (layer.type === 'region') natural = Array.isArray(layer.vertices) && layer.vertices.length ? Math.min(...layer.vertices.map((v) => v.x)) : 0;
    else { natural = cursor; cursor += layer.thickness ?? 0; }
    const width = layer.type === 'region' ? (Array.isArray(layer.vertices) && layer.vertices.length ? Math.max(...layer.vertices.map((v) => v.x)) - natural : 0) : layer.thickness ?? 0;
    return { index, key, name: layer.name ?? '', type: layer.type ?? 'band', thickness: layer.thickness ?? 0, width, natural, override, start: override ?? natural, ends: (member.layer_ends ?? []).find((e) => e.layer === key) ?? {}, unit: (member.layer_units ?? []).find((u) => u.layer === key) };
  });
}

/**
 * The start of a layer implied by a point in detail space: the inverse of where the start handle is drawn. `frame` is
 * { placement, originX, plane }. In a section the layer start is the local x; in a plan it runs across the member, along -y.
 */
export function startFromPoint(frame, point) {
  const pl = frame.placement ?? {};
  const a = ((pl.rotation_deg ?? 0) * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const dx = point.x - (pl.offset_x_m ?? 0), dy = point.y - (pl.offset_y_m ?? 0);
  const local = { x: c * dx + s * dy, y: -s * dx + c * dy };
  return (frame.plane === 'section' ? local.x : -local.y) + frame.originX;
}

/**
 * @param {object} member - { role, kind, profile_id, placement }
 * @param {object|undefined} profile - bundle profile (assembly dialect)
 * @param {{ plane: 'plan'|'section', length?: number, extent?: 'centred'|'forward'|'backward', heightM?: number,
 *   runFromM?: number }} opts
 *   extent overrides member.extent for every member (used by the canvas for previews)
 *   runFromM (section only): where the bands start up the member's local y, so they run from runFromM to
 *   runFromM + heightM (default 0). Region layers keep their own heights above the member's base (issue #243).
 *   cornerBonds (plan only): layer key -> LayerBond (detailCornerBonds in cornerBond.js, #267). A bonded coursed layer
 *   is laid from the corner on each course, running through it or stopping short of it in turn (bonded: 'through' or
 *   'stop'). At a corner other than a right angle (#290) odd courses are cut on the bisector (bonded: 'mitre'), and the
 *   corner unit of every course has its corner end cut on the bond's endLine; such a unit is marked cut: true, so it can
 *   be counted as a cut unit. The bed of joint material ends on the bond's bedLine. The butting layer of a
 *   T (#201) is laid the same way; the through layer of a T and the cut layers of a cross (centred members, a bond with
 *   gaps: both where they interlock, else the second, #366) have their units cut away over each gap on the courses that have one, and the pieces next to a gap are marked
 *   bonded: 'closer' (and cut: true where they are cut at an angle, #335). A cross's bed is cut at the bond's bedGaps.
 *   cutHeightM (the 2D plan only, not with opts.courses): the detail's cut height. A coursed layer is drawn as the
 *   course the cut passes through (the one below when the cut is in a bed joint), not the first course.
 * @returns {{ shapes: Array<{ points, materialId, function, layer }>, origin: {x, y}, bounds: object|null, warnings: string[] }}
 */
export function buildMemberShapes(member, profile, opts = {}) {
  const { plane } = opts;
  // the member's own length_m (#279) wins over the drawing's: along the run in a plan, across a stacked slab in a section
  const ownLength = member.length_m > 0 && (plane === 'plan' || isStackedSlab(profile));
  const length = ownLength ? member.length_m : opts.length ?? DEFAULT_LENGTH_M;
  if (plane !== 'plan' && plane !== 'section') throw new Error(`Unknown plane "${plane}" (expected "plan" or "section")`);

  const placement = member.placement ?? {};
  const origin = { x: placement.offset_x_m ?? 0, y: placement.offset_y_m ?? 0 };
  const empty = (warning) => ({ shapes: [], origin, bounds: null, warnings: [warning] });

  if (!profile) return empty(`Profile "${member.profile_id}" for member "${member.role}" was not found`);
  if (!Array.isArray(profile.assembly)) return empty(`Profile "${member.profile_id}" has no assembly`);

  const height = opts.heightM ?? (profile.height > 0 ? profile.height : DEFAULT_HEIGHT_M);
  const runFrom = plane === 'section' && Number.isFinite(opts.runFromM) ? opts.runFromM : 0;
  const originX = effectiveOriginX(member, profile);
  const mode = opts.extent ?? member.extent ?? 'centred';
  const [x0, x1] = mode === 'forward' ? [0, length] : mode === 'backward' ? [-length, 0] : [-length / 2, length / 2];

  if (isStackedSlab(profile)) return stackedSlabShapes(member, profile, { plane, x0, x1, mode, origin, originX, courses: !!opts.courses });

  const shapes = [];
  const warnings = [];
  const info = describeLayers(member, profile);

  // A region layer with its own repeat: rows up the profile, and units along the run. In a section the units along the
  // run lie across the drawing plane, so they are made only for the 3D view (opts.courses); they are centred on the
  // cut (w = 0), so the drawing cuts a whole unit in the first row. In a plan they lie in the drawing plane and start at
  // the member's origin end; rows up the wall are made for the 3D view only, as courses.
  function repeatedRegion(rep, pts, lo, hi, i) {
    const layer = profile.assembly[i];
    const ys = pts.map((p) => p.y);
    const ylo = Math.min(...ys), yhi = Math.max(...ys);
    const top = plane === 'section' ? runFrom + height : opts.courses && opts.wallTop > 0 ? opts.wallTop : null;
    const rows = [];   // [row number, dy]
    const cutRow = plane === 'plan' && !opts.courses && rep.up && Number.isFinite(opts.cutHeightM)
      ? Math.max(0, Math.floor((opts.cutHeightM - ylo - rep.rise) / rep.pitchUp + 1e-9)) : null;
    if (cutRow !== null) rows.push([cutRow, rep.rise + cutRow * rep.pitchUp]);
    for (let r = 0; cutRow === null && rows.length < MAX_UNITS; r++) {
      const dy = rep.rise + (rep.up ? r * rep.pitchUp : 0);
      if (r > 0 && (!rep.up || top === null || yhi + dy > top + 1e-9)) break;
      rows.push([r, dy]);
    }
    const found = plane === 'plan' && rep.alongRun && rep.up ? opts.cornerBonds?.get(info[i].key) : null;
    const bond = found && !found.gaps && mode !== 'centred' ? found : null;
    const tee = found?.gaps && mode === 'centred' ? found : null;   // the through layer of a T (#201) or a layer of a cross (#335)
    let made = 0;
    const push = (local, extra) => {
      if (made >= MAX_COURSE_SHAPES) return;
      const first = made === 0;
      made++;
      const points = ccw(local.map((p) => placePoint(placement, p)));
      const startPoint = !first ? null : plane === 'section'
        ? placePoint(placement, { x: lo, y: (ylo + yhi) / 2 + rows[0][1] })
        : placePoint(placement, { x: (x0 + x1) / 2, y: -lo });
      shapes.push({ points, materialId: layer.material_id, function: layer.function, layer: i, key: info[i].key, unit: made - 1, startPoint, ...extra });
    };
    const back = plane === 'plan' && mode === 'backward';
    rows.forEach(([r, dy]) => {
      const shift = r % 2 ? rep.stagger : 0;
      if (plane === 'section') {
        const local = pts.map((p) => ({ x: p.x, y: p.y + dy }));
        if (rep.alongRun && opts.courses) {
          for (const [w0, w1] of repeatRunSpans(rep, [-length / 2, length / 2], -rep.depth / 2, shift)) push(local, { w0, w1 });
        } else push(local, {});
        return;
      }
      if (!(hi > lo)) return;
      const z = top !== null && rep.up ? { w0: ylo + dy, w1: Math.min(yhi + dy, top), course: r } : {};
      // bonded at the corner (#267): laid from the corner on each course, in v (away from the origin), then turned round
      const how = bond ? { bonded: bond.how ? bond.how(r) : bond.through(r) ? 'through' : 'stop' } : {};
      if (bond) {
        // the first unit's corner end is cut on the bond's end line at a corner other than a right angle (#290)
        const line = bond.endLine?.(r);
        bondedSpans(rep, bond.end(r), length, true, false).forEach(([v0, v1], k) => {
          const { cell, cut } = cornerCell(v0, v1, -hi, -lo, k === 0 ? line : null, back);
          push(cell, { ...z, ...how, ...(cut ? { cut: true } : {}) });
        });
        return;
      }
      const spans = rep.alongRun ? repeatRunSpans(rep, [x0, x1], back ? x1 - rep.depth : x0, back ? -shift : shift) : [[x0, x1]];
      for (const { pts: cell, mark } of gappedUnits(spans, tee ? tee.gaps(r) : [], -hi, -lo)) push(cell, { ...z, ...mark });
    });
    if (made >= MAX_COURSE_SHAPES) warnings.push(`Layer ${info[i].key} of "${member.role}" has more than ${MAX_COURSE_SHAPES} repeated units; showing the first`);
  }

  profile.assembly.forEach((layer, i) => {
    let local; // polygon in the member's local frame
    let startPoint = null;
    let endHandles = null;
    if (layer.type === 'region') {
      if (!Array.isArray(layer.vertices) || layer.vertices.length < 3) return;
      const shift = info[i].start - info[i].natural;            // a region moves as a whole
      const pts = layer.vertices.map((v) => ({ x: v.x - originX + shift, y: v.y }));
      const lo = Math.min(...pts.map((p) => p.x)), hi = Math.max(...pts.map((p) => p.x));
      const rep = layerRepeat(layer);
      if (rep) {
        repeatedRegion(rep, pts, lo, hi, i);
        return;
      }
      if (plane === 'section') {
        local = pts;
        const ys = pts.map((p) => p.y);
        startPoint = placePoint(placement, { x: lo, y: (Math.min(...ys) + Math.max(...ys)) / 2 });
      } else {
        if (!(hi > lo)) return;
        local = [{ x: x0, y: -hi }, { x: x1, y: -hi }, { x: x1, y: -lo }, { x: x0, y: -lo }];
        startPoint = placePoint(placement, { x: (x0 + x1) / 2, y: -lo });
      }
    } else {
      const t = layer.thickness ?? 0;
      if (!(t > 0)) return;
      const a = info[i].start - originX, b = a + t;
      // This layer's run: the member's, with the layer's own extension at its near (origin) end and far end. Negative
      // values shorten it, so layers can start and finish at different points.
      const near = info[i].ends.near_m ?? 0, far = info[i].ends.far_m ?? 0;
      const [ex0, ex1] = plane === 'section' ? [runFrom - near, runFrom + height + far] : mode === 'backward' ? [x0 - far, x1 + near] : [x0 - near, x1 + far];
      if (!(ex1 > ex0)) return;
      local = plane === 'section'
        ? [{ x: a, y: ex0 }, { x: b, y: ex0 }, { x: b, y: ex1 }, { x: a, y: ex1 }]
        : [{ x: ex0, y: -b }, { x: ex1, y: -b }, { x: ex1, y: -a }, { x: ex0, y: -a }];
      startPoint = plane === 'section' ? placePoint(placement, { x: a, y: (ex0 + ex1) / 2 }) : placePoint(placement, { x: (ex0 + ex1) / 2, y: -a });
      // handles at each end of the layer: drag to extend or shorten it
      const sign = plane === 'plan' && mode === 'backward' ? -1 : 1;
      const tNear = plane === 'plan' && mode === 'centred' ? x0 : plane === 'section' ? runFrom : 0;
      const tFar = plane === 'section' ? runFrom + height : mode === 'centred' ? x1 : length;
      const endAt = (along) => placePoint(placement, plane === 'section' ? { x: (a + b) / 2, y: along } : { x: along, y: -(a + b) / 2 });
      endHandles = [
        { which: 'near', point: endAt(plane === 'plan' && mode === 'backward' ? ex1 : ex0), run: { plane, placement, sign, base: tNear } },
        { which: 'far', point: endAt(plane === 'plan' && mode === 'backward' ? ex0 : ex1), run: { plane, placement, sign, base: tFar } },
      ];

      // The layer drawn as repeating units (a brick, a block, a tile) instead of one strip. The joints are empty, or
      // filled by the joint material when there is one, which keeps the strip underneath as the bed.
      const unit = (member.layer_units ?? []).find((u) => u.layer === info[i].key);
      if (unit) {
        // Units start at the member's origin end and run away from it, so a wall arriving at a junction starts with a whole unit there
        const run = plane === 'section' ? [ex0, ex1] : mode === 'centred' ? [ex0, ex1] : [-near, length + far];
        const found = unitSpans(unit, run);
        const truncated = found.truncated;
        const orient = (sp) => (plane === 'plan' && mode === 'backward' ? sp.map(([u0, u1]) => [-u1, -u0]) : sp);
        const spans = orient(found.spans);
        if (truncated) warnings.push(`Layer ${info[i].key} of "${member.role}" needs more than ${MAX_UNITS} units; showing ${MAX_UNITS}`);
        // bonded with a coursed layer of another member at the corner (#267): each course is laid from its corner end
        const foundBond = plane === 'plan' && unit.course_m > 0 && unit.height_m > 0 ? opts.cornerBonds?.get(info[i].key) : null;
        const bond = foundBond && !foundBond.gaps && mode !== 'centred' ? foundBond : null;   // only in a plan
        // the through layer of a T (#201) or a layer of a cross (#335): its units are cut round the other layer on the
        // courses that one runs in or through; its bed stays whole, but for a cross's bedGaps
        const tee = foundBond?.gaps && mode === 'centred' ? foundBond : null;
        if (unit.joint_material_id) {
          // a bonded bed covers the corner square once: under the layer that runs through on the first course, or at
          // another angle (#290) under each layer up to the bisector
          const sloped = bond?.bedLine && bond.bedLine.slope !== 0;
          const [eb, ea] = sloped ? [endLineAt(bond.bedLine, -b), endLineAt(bond.bedLine, -a)] : [bond?.bedEnd, bond?.bedEnd];
          const strip = !bond ? local : mode === 'backward'
            ? [{ x: ex0, y: -b }, { x: -eb, y: -b }, { x: -ea, y: -a }, { x: ex0, y: -a }]
            : [{ x: eb, y: -b }, { x: ex1, y: -b }, { x: ex1, y: -a }, { x: ea, y: -a }];
          // at a cross (#335) the other layer's bed may cover the crossing: this one is cut there
          const beds = tee?.bedGaps?.length
            ? cutCells(strip.map((p) => ({ u: p.x, x: p.y })), tee.bedGaps).map((c) => c.points.map((p) => ({ x: p.u, y: p.x }))) : [strip];
          beds.forEach((bed, k) => shapes.push({
            points: ccw(bed.map((p) => placePoint(placement, p))), materialId: unit.joint_material_id, function: layer.function, layer: i, key: info[i].key,
            startPoint: k ? null : startPoint, bed: true, ...(k ? {} : { endHandles }),
          }));
        }
        // 3D of a plan detail: the wall in courses, each a row of units, every second one offset in a running bond
        const coursed = opts.courses && plane === 'plan' && unit.course_m && unit.height_m && opts.wallTop > 0;
        const courses = coursed ? Math.max(1, Math.floor((opts.wallTop - unit.height_m) / unit.course_m + 1e-9) + 1) : 1;
        // the 2D plan shows the course its cut passes through (#267), else the first
        const shown = !coursed && plane === 'plan' && unit.course_m > 0 && Number.isFinite(opts.cutHeightM) ? Math.max(0, Math.floor(opts.cutHeightM / unit.course_m + 1e-9)) : 0;
        const cell = (u0, u1) => (plane === 'section'
          ? [{ x: a, y: u0 }, { x: b, y: u0 }, { x: b, y: u1 }, { x: a, y: u1 }]
          : [{ x: u0, y: -b }, { x: u1, y: -b }, { x: u1, y: -a }, { x: u0, y: -a }]);
        const rowOf = (c) => {
          return unit.bond === 'running' && c % 2 === 1 ? orient(runningBondSpans(unit, run)) : spans;
        };
        // the units of a course as cells: a bonded course is laid from its corner end in v (away from the corner), its
        // corner unit first, cut on the bond's end line at a corner other than a right angle (#290), then turned round
        const unitsOf = (c) => {
          if (tee) return gappedUnits(rowOf(c), tee.gaps(c), -b, -a);
          if (!bond) return rowOf(c).map(([u0, u1]) => ({ pts: cell(u0, u1), cut: false }));
          const line = bond.endLine?.(c), back = mode === 'backward';
          return bondedSpans({ depth: unit.depth_m, pitchRun: unit.repeat_m }, bond.end(c), run[1], true, false).map(([v0, v1], k) => {
            const { cell: pts, cut } = cornerCell(v0, v1, -b, -a, k === 0 ? line : null, back);
            return { pts, cut };
          });
        };
        // the unit handles measure from the first unit as drawn: a bonded layer's starts at its corner end
        const handleRun = bond ? [bond.end(shown) - (unit.start_m ?? 0), run[1]] : run;
        let made = 0;
        for (let n = 0; n < courses && made < MAX_COURSE_SHAPES; n++) {
          const c = coursed ? n : shown;
          unitsOf(c).forEach(({ pts, cut, mark }, k) => {
            if (made >= MAX_COURSE_SHAPES) return;
            made++;
            const z = coursed ? { w0: c * unit.course_m, w1: Math.min(c * unit.course_m + unit.height_m, opts.wallTop), course: c } : {};
            shapes.push({
              points: ccw(pts.map((p) => placePoint(placement, p))), materialId: unit.material_id ?? layer.material_id, function: layer.function,
              layer: i, key: info[i].key, unit: k, ...z, startPoint: n === 0 && k === 0 && !unit.joint_material_id ? startPoint : null,
              ...(n === 0 && k === 0 ? { ...(unit.joint_material_id ? {} : { endHandles }), unitHandles: unitHandles(unit, handleRun, plane === 'plan' && mode === 'backward' ? -1 : 1, plane, placement, (a + b) / 2) } : {}),
              ...(bond ? { bonded: bond.how ? bond.how(c) : bond.through(c) ? 'through' : 'stop' } : {}),
              ...(cut ? { cut: true } : {}),
              ...(mark ?? {}),
            });
          });
        }
        if (coursed && made >= MAX_COURSE_SHAPES) warnings.push(`Layer ${info[i].key} of "${member.role}" has more than ${MAX_COURSE_SHAPES} units in courses; showing the lower courses`);
        return;
      }
    }
    shapes.push({
      points: ccw(local.map((p) => placePoint(placement, p))),
      materialId: layer.material_id,
      function: layer.function,
      layer: i,
      key: info[i].key,
      startPoint,
      ...(endHandles ? { endHandles } : {}),
    });
  });

  return { shapes, origin, bounds: boundsOf(shapes), warnings };
}
