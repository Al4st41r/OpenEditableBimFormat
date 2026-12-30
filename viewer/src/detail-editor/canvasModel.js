/**
 * canvasModel.js
 *
 * Turns a Detail document into a flat, DOM-free description of what the canvas
 * draws, and answers hit tests against it. The DOM layer only has to paint the
 * primitives and handles.
 *
 * All coordinates are detail space, metres, y up. The renderer flips y for SVG.
 *
 * Ids are stable across edits that do not change structure:
 *   member:<role>:layer:<i>   region:<r>   region:<r>:vertex:<v>
 *   member:<role>:origin      member:<role>:rotate
 *
 * Primitives are listed bottom to top, `order` being the index: reference members' dashed outlines first, then the
 * rest in the published drawing's paint order (paintOrder, #374): lower region `priority` first, then larger area
 * first, ties in model order (members, then regions). Members have priority 0. A member layer is ranked on the area it
 * has in the drawing, which draws members at another length (plan) or height (section) from the canvas.
 */

import { clipOutline, isWholeRing } from './clipOutline.js';
import { paintOrder } from '../detail-review/visibleArea.js';
import { buildMemberShapes, placePoint, effectiveOriginX, isStackedSlab, runPositionFromPoint } from './memberShapes.js';
import { clipBelowLine } from '../detail/memberTops.js';
import { detailCornerBonds, plainMemberTop } from './cornerBond.js';
import { evaluateCoordinate } from './detailDocument.js';
import { referenceLinesOf, clipOf, resolveMember } from './referenceOps.js';
import { dimensionGeometry, annotationSegments, distanceToSegment, arcPoints, pointAtAngle } from './annotationOps.js';

const DEFAULT_FILL = '#888888';
const MIN_VIEW_M = 0.5;
const DEFAULT_HEIGHT_M = 2.7;   // as memberShapes.js, for a profile with no height

// ── geometry helpers ────────────────────────────────────────────────────────

/** Ray casting; points on the boundary count as inside. Either winding. */
export function pointInPolygon(pt, poly) {
  const n = poly.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = poly[i], b = poly[j];
    const cross = (b.x - a.x) * (pt.y - a.y) - (b.y - a.y) * (pt.x - a.x);
    const within = pt.x >= Math.min(a.x, b.x) - 1e-12 && pt.x <= Math.max(a.x, b.x) + 1e-12 &&
                   pt.y >= Math.min(a.y, b.y) - 1e-12 && pt.y <= Math.max(a.y, b.y) + 1e-12;
    if (Math.abs(cross) <= 1e-12 && within) return true;
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const tidy = (x) => Math.round(x * 1e9) / 1e9 + 0;

/** Ticks at multiples of a "nice" step (1, 2 or 5 x 10^n) that gives about `target` ticks. */
export function rulerTicks(min, max, target = 8) {
  const span = max - min;
  if (!(span > 0)) return { step: 0, ticks: [] };
  const raw = span / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw - 1e-12);
  return { step, ticks: ticksWithStep(min, max, step) };
}

function ticksWithStep(min, max, step) {
  if (!(step > 0)) return [];
  const out = [];
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + 1e-9; k++) out.push(tidy(k * step));
  return out;
}

function boundsOfPoints(pts) {
  const b = { min: { x: Infinity, y: Infinity }, max: { x: -Infinity, y: -Infinity } };
  for (const p of pts) {
    b.min.x = Math.min(b.min.x, p.x); b.min.y = Math.min(b.min.y, p.y);
    b.max.x = Math.max(b.max.x, p.x); b.max.y = Math.max(b.max.y, p.y);
  }
  return b;
}

// ── model ───────────────────────────────────────────────────────────────────

/**
 * A band's end handles in a section, moved to where the band is drawn against a wall top (#257). The far end of the
 * band as drawn (`drawn`: built to the height the member is raised to) is brought down along the band to the lowest
 * top line; the far handle sits there, and its run's base moves with it, so a drag still changes the layer's stored
 * far_m (against the profile's height) by the distance dragged. The near handle is unchanged. The start handle keeps
 * its place across the band, half way between the drawn ends. Null when the band is wholly above the top (not drawn).
 * @param {Array<{which, point, run}>} ends - the band's end handles at the profile's own height
 * @param {Array<{which, point, run}>} drawn - the same handles as the band is drawn, raised
 * @param {Array<{c0: number, c1: number}>} lines - the top lines, y = c0 + c1 * x
 */
function topEnds(ends, drawn, lines) {
  const of = (list, which) => list.find((e) => e.which === which);
  const near = of(drawn, 'near')?.point, far = of(drawn, 'far')?.point, own = of(ends, 'far');
  if (!near || !far || !own) return null;
  let top = far;
  for (const l of lines) {
    const d = (p) => l.c0 + l.c1 * p.x - p.y;   // >= 0 on or below the line
    const dn = d(near), df = d(top);
    if (dn < 0) return null;
    if (df < 0) {
      const t = dn / (dn - df);
      top = { x: near.x + t * (top.x - near.x), y: near.y + t * (top.y - near.y) };
    }
  }
  const shift = { x: top.x - own.point.x, y: top.y - own.point.y };
  const delta = runPositionFromPoint(own.run, top) - runPositionFromPoint(own.run, own.point);
  return {
    ends: ends.map((e) => (e.which === 'far' ? { ...e, point: top, run: { ...e.run, base: e.run.base + delta } } : e)),
    start: (p) => ({ x: p.x + shift.x / 2, y: p.y + shift.y / 2 }),
  };
}

/**
 * @param {object} doc - Detail document
 * @param {{ profiles?: Object<string, object>, materials?: Object<string, {colour_hex?: string}>,
 *           values?: Object<string, number>, selection?: object|null, handleDistance?: number, length?: number,
 *           memberTops?: Map<string, { heightM?: number, lines?: Array<{c0: number, c1: number}> }> }} [ctx]
 *   values: parameter values for the preview slider (defaults otherwise)
 *   selection: { type: 'member', role } | { type: 'region', index, vertex? }
 *   memberTops: the tops of the walls at a junction, by member role (memberTops in detail/memberTops.js). In a section
 *     a member is drawn tall enough to reach its top lines and cut below the lowest of them (#253). A plan is unchanged.
 */
export function buildCanvasModel(doc, ctx = {}) {
  const { profiles = {}, materials = {}, values, selection = null, handleDistance = 0.2 } = ctx;
  // Members are drawn as long as the detail needs: with a clip box, far enough to fill it, so the clip is meaningful
  const clipBox = clipOf(doc);
  const reach = clipBox ? Math.max(0, ...Object.values(clipBox).map(Math.abs)) + 0.1 : 0;
  const length = ctx.length ?? (reach > 0.3 ? 2 * reach : undefined);
  const plane = doc.plane ?? 'section';
  const colour = (id) => materials[id]?.colour_hex ?? DEFAULT_FILL;

  const primitives = [];
  const handles = [];
  const warnings = [];

  const selMember = selection?.type === 'member' ? selection.role : null;
  const selRegion = selection?.type === 'region' ? selection.index : null;
  const selAlso = new Set(selection?.type === 'region' ? selection.also ?? [] : []);

  /** The options the member's shapes are built with: in a section with a wall top, tall enough to reach the top. */
  // Coursed layers bonded at the corner (#267), and in a plan the course the cut passes through
  // (#273: a layer runs through on the courses its partner's wall does not reach)
  const bonds = detailCornerBonds(doc, (id) => profiles[id], { topOf: (m, profile) => plainMemberTop(doc, profile, ctx.memberTops?.get(m.role)) });
  const planOpts = (member) => (plane === 'plan'
    ? { cornerBonds: bonds.get(member.role), ...(Number.isFinite(doc.cut_height_m) ? { cutHeightM: doc.cut_height_m } : {}) }
    : {});
  const optsFor = (member) => {
    const opts = { plane, length, ...planOpts(member) };
    const lines = topLinesOf(member);
    const profile = profiles[member.profile_id];
    if (!lines.length || !profile) return opts;
    const r = buildMemberShapes(member, profile, opts);
    if (!r.bounds) return opts;
    // The member's local y runs up the drawing when it is not turned over; only then can a taller member reach the top
    const a = ((member.placement?.rotation_deg ?? 0) * Math.PI) / 180;
    if (Math.cos(a) < 1e-3) return opts;
    // The highest any top line reaches over the member's drawn width: overshooting is harmless, the shapes are clipped
    const reach = Math.max(...lines.flatMap((l) => [r.bounds.min.x, r.bounds.max.x].map((x) => l.c0 + l.c1 * x)));
    const height = profile.height > 0 ? profile.height : DEFAULT_HEIGHT_M;
    const needed = (reach - (member.placement?.offset_y_m ?? 0)) / Math.cos(a) + 0.05;
    return needed > height ? { ...opts, heightM: needed } : opts;
  };
  /** The top lines that cut a member in a section (none for a plan, a stacked slab or a member with no top). */
  const topLinesOf = (member) => (plane === 'section' && !isStackedSlab(profiles[member.profile_id])
    ? ctx.memberTops?.get(member.role)?.lines ?? [] : []);
  /** Cut a shape below every top line (the lowest wins); [] when nothing is left. */
  const clipToTop = (points, lines) => lines.reduce((pts, l) => (pts.length ? clipBelowLine(pts, l) : pts), points);

  const drawnOutline = new Map();   // member primitive -> its outline as the drawing builds it, for the paint order
  const extrusion = doc.geometry?.extrusion_m;
  /** The height range of the regions, 0.15 m beyond: how far a section's walls run in the drawing (buildAxoModel). */
  const sectionRun = () => {
    const ys = [];
    for (const region of doc.geometry?.regions ?? []) {
      try { ys.push(...region.vertices.map((v) => evaluateCoordinate(v.y, doc.parameters, values))); } catch { /* warned below */ }
    }
    return ys.length ? [Math.min(...ys) - 0.15, Math.max(...ys) + 0.15] : [-1, 1];
  };
  const [lo, hi] = sectionRun();
  /** The options buildAxoModel builds a member's shapes with, as far as they set a shape's size. */
  const drawnOptsFor = (m, profile) => {
    const opts = optsFor(m);
    if (!profile) return opts;
    if (plane === 'section' && !isStackedSlab(profile)) {
      const baseY = m.placement?.offset_y_m ?? 0;
      const flipped = Math.cos(((m.placement?.rotation_deg ?? 0) * Math.PI) / 180) < 0;
      return { ...opts, heightM: hi - lo, runFromM: flipped ? baseY - hi : lo - baseY };
    }
    const own = m.kind === 'column' && profile.width > 0 ? profile.width : extrusion;
    return own > 0 ? { ...opts, length: own } : opts;
  };
  const suffix = (s) => `${s.layer}${s.bed ? ':bed' : s.unit !== undefined ? `:unit:${s.unit}` : ''}`;

  (doc.members ?? []).forEach((m0) => {
    const m = resolveMember(doc, m0);
    const r = buildMemberShapes(m, profiles[m.profile_id], optsFor(m));
    warnings.push(...r.warnings);
    const lines = topLinesOf(m);
    // units and bed joints have the same size at any length, so they are ranked on their own outline
    const drawn = new Map(buildMemberShapes(m, profiles[m.profile_id], drawnOptsFor(m, profiles[m.profile_id])).shapes
      .filter((s) => !s.bed && s.unit === undefined).map((s) => [suffix(s), lines.length ? clipToTop(s.points, lines) : s.points]));
    for (const s of r.shapes) {
      const points = lines.length ? clipToTop(s.points, lines) : s.points;
      if (points.length < 3) continue;   // wholly above the wall's top
      primitives.push({
        id: `member:${m.role}:layer:${suffix(s)}`, kind: 'member-layer', points,
        fill: colour(s.materialId), stroke: '#333333', materialId: s.materialId,
        selected: m.role === selMember,
        // a reference member (draw: false, #250) is outlined only, so the regions it stands behind draw the build-up
        ...(m.draw === false ? { reference: true } : {}),
        ref: { type: 'member', role: m.role, layer: s.layer, ...(s.unit !== undefined ? { unit: s.unit } : {}) },
      });
      const own = drawn.get(suffix(s));
      if (own?.length >= 3) drawnOutline.set(primitives[primitives.length - 1], own);
    }
  });

  const evaluated = new Map(); // region index -> points
  (doc.geometry?.regions ?? []).forEach((region, r) => {
    try {
      const pts = region.vertices.map((v) => ({
        x: evaluateCoordinate(v.x, doc.parameters, values),
        y: evaluateCoordinate(v.y, doc.parameters, values),
      }));
      evaluated.set(r, pts);
      primitives.push({
        id: `region:${r}`, kind: 'region', points: pts,
        fill: colour(region.material_id), stroke: '#333333', materialId: region.material_id,
        selected: r === selRegion || selAlso.has(r),
        ...(Number.isInteger(region.priority) && region.priority !== 0 ? { priority: region.priority } : {}),
        ref: { type: 'region', index: r },
      });
    } catch (err) {
      warnings.push(`Region ${r} not drawn: ${err.message}`);
    }
  });

  // A reference member's dashed outline stops where it passes inside another drawn member (#279), eg a floor drawn
  // on both sides of a wall. A reference floor also stops at a reference column or wall, which the regions draw (#332, #375). In a section the 2D drawing starts a wall at the datum, but the 3D view runs it through
  // the regions' height (0.15 m beyond them, as buildAxoModel does), so the cutters do too.
  const refs = primitives.filter((p) => p.reference);
  if (refs.length) {
    const cutters = new Map();   // role -> polygons
    for (const m0 of doc.members ?? []) {
      if (m0.draw === false && m0.kind !== 'column' && m0.kind !== 'wall') continue;
      const m = resolveMember(doc, m0);
      const profile = profiles[m.profile_id];
      const opts = plane === 'section' ? drawnOptsFor(m, profile) : optsFor(m);
      cutters.set(m.role, { reference: m.draw === false, polys: buildMemberShapes(m, profile, opts).shapes.map((sh) => sh.points) });
    }
    for (const p of refs) {
      const floor = (doc.members ?? []).find((m) => m.role === p.ref.role)?.kind === 'slab';
      const own = [...cutters].filter(([role, c]) => role !== p.ref.role && (floor || !c.reference)).flatMap(([, c]) => c.polys);
      if (!own.length) continue;
      const outline = clipOutline(p.points, own);
      if (!isWholeRing(outline)) p.outline = outline;
    }
  }

  // Bottom to top, as the published drawing paints (#374); hit tests and exports follow this order
  const ranked = primitives.filter((p) => !p.reference).map((p) => ({ p, points: drawnOutline.get(p) ?? p.points, priority: p.priority }));
  const sorted = [...refs, ...paintOrder(ranked).map((e) => e.p)];
  sorted.forEach((p, i) => { p.order = i; });

  // Handles exist only for the selection, to keep the canvas uncluttered.
  const member = selMember ? (doc.members ?? []).map((m) => resolveMember(doc, m)).find((m) => m.role === selMember) : null;
  if (member) {
    const placement = member.placement ?? {};
    const o = { x: placement.offset_x_m ?? 0, y: placement.offset_y_m ?? 0 };
    const tip = placePoint(placement, { x: handleDistance, y: 0 });
    // One start handle per layer: drag it across the member to set where that layer starts (not for stacked slabs)
    const profile = profiles[member.profile_id];
    if (profile && !isStackedSlab(profile)) {
      const frame = { placement, originX: effectiveOriginX(member, profile), plane };
      // The handles are worked out at the profile's own height, since a layer's end is stored against it; against a
      // wall top (#253) they are then moved to where the layer is drawn (#257): see topEnds below.
      const lines = topLinesOf(member);
      const drawnEnds = new Map();   // layer key -> its end handles as drawn up to the top
      if (lines.length) {
        for (const sh of buildMemberShapes(member, profile, optsFor(member)).shapes) {
          if (sh.endHandles && !drawnEnds.has(sh.key)) drawnEnds.set(sh.key, sh.endHandles);
        }
      }
      for (const sh of buildMemberShapes(member, profile, { plane, length, ...planOpts(member) }).shapes) {
        if (!sh.startPoint) continue;
        const shown = sh.endHandles && drawnEnds.has(sh.key) ? topEnds(sh.endHandles, drawnEnds.get(sh.key), lines) : null;
        const start = shown ? shown.start(sh.startPoint) : sh.startPoint;
        handles.push({ id: `member:${member.role}:layer:${sh.key}:start`, kind: 'layer-start', x: start.x, y: start.y, selected: false, ref: { type: 'layer-start', role: member.role, layer: sh.key, frame } });
        for (const eh of (shown ? shown.ends : sh.endHandles) ?? []) {
          handles.push({ id: `member:${member.role}:layer:${sh.key}:end-${eh.which}`, kind: 'layer-end', which: eh.which, x: eh.point.x, y: eh.point.y, selected: false,
            ref: { type: 'layer-end', role: member.role, layer: sh.key, which: eh.which, run: eh.run } });
        }
        // the first unit of a layer drawn as units: drag its far end for the size, the start of the next for the pitch
        for (const uh of sh.unitHandles ?? []) {
          handles.push({ id: `member:${member.role}:layer:${sh.key}:unit-${uh.which}`, kind: 'unit-handle', which: uh.which, x: uh.point.x, y: uh.point.y, selected: false,
            ref: { type: 'layer-unit', role: member.role, layer: sh.key, which: uh.which, run: uh.run } });
        }
      }
    }
    handles.push(
      { id: `member:${member.role}:origin`, kind: 'origin', x: o.x, y: o.y, selected: false, ref: { type: 'member-origin', role: member.role } },
      { id: `member:${member.role}:rotate`, kind: 'rotate', x: tip.x, y: tip.y, selected: false, ref: { type: 'member-rotate', role: member.role } },
    );
  }
  if (selRegion !== null && evaluated.has(selRegion)) {
    const region = doc.geometry.regions[selRegion];
    evaluated.get(selRegion).forEach((pt, v) => {
      const bound = (c) => (c && typeof c === 'object' ? c.param : null);
      handles.push({
        id: `region:${selRegion}:vertex:${v}`, kind: 'vertex', x: pt.x, y: pt.y,
        selected: selection.vertex === v,
        ref: { type: 'vertex', region: selRegion, vertex: v, bound: { x: bound(region.vertices[v].x), y: bound(region.vertices[v].y) } },
      });
    });
  }

  // Annotations: drawn over the shapes; only the selected one shows handles
  const selAnn = selection?.type === 'annotation' ? selection.index : null;
  const annotations = (doc.annotations ?? []).map((ann, index) => ({ id: `annotation:${index}`, index, ann, selected: index === selAnn }));
  const selected = annotations.find((a) => a.selected)?.ann;
  if (selected) {
    const h = (key, p, kind = 'annotation-point') => handles.push({
      id: `annotation:${selAnn}:${key}`, kind: 'vertex', x: p.x, y: p.y, selected: false, ref: { type: kind, index: selAnn, key },
    });
    if (selected.type === 'line') selected.points.forEach((p, k) => h(k, p));
    else if (selected.type === 'dimension') {
      h('from', selected.from); h('to', selected.to);
      h('offset', dimensionGeometry(selected).mid, 'annotation-offset');
    } else if (selected.type === 'arc') {
      h('centre', selected.centre); h('start', pointAtAngle(selected, selected.start_deg)); h('end', pointAtAngle(selected, selected.end_deg));
    } else if (selected.type === 'circle') {
      h('centre', selected.centre); h('radius', pointAtAngle(selected, 0));
    } else { h('at', selected.at); if (selected.leader_to) h('leader_to', selected.leader_to); }
  }
  const annPoints = annotations.flatMap(({ ann }) => ann.type === 'line' ? ann.points : ann.type === 'dimension' ? [ann.from, ann.to] : ann.type === 'arc' || ann.type === 'circle' ? arcPoints(ann) : [ann.at]);

  const bounds = primitives.length || annPoints.length ? boundsOfPoints([...primitives.flatMap((p) => p.points), ...annPoints]) : null;

  // View box: content plus the origin, a margin, and a minimum size.
  const box = boundsOfPoints([{ x: 0, y: 0 }, ...(bounds ? [bounds.min, bounds.max] : [])]);
  // With a clip box the view fits the unclipped zone, not the members drawn out to fill it.
  if (clipBox) {
    const lo = { x: Math.max(box.min.x, clipBox.x_min_m ?? -Infinity), y: Math.max(box.min.y, clipBox.y_min_m ?? -Infinity) };
    const hi = { x: Math.min(box.max.x, clipBox.x_max_m ?? Infinity), y: Math.min(box.max.y, clipBox.y_max_m ?? Infinity) };
    if (hi.x > lo.x && hi.y > lo.y) { box.min = lo; box.max = hi; }
  }
  const margin = Math.max(0.1 * Math.max(box.max.x - box.min.x, box.max.y - box.min.y), 0.05);
  let [x0, y0, x1, y1] = [box.min.x - margin, box.min.y - margin, box.max.x + margin, box.max.y + margin];
  for (const [lo, hi, set] of [[x0, x1, (a, b) => { x0 = a; x1 = b; }], [y0, y1, (a, b) => { y0 = a; y1 = b; }]]) {
    if (hi - lo < MIN_VIEW_M) set((lo + hi) / 2 - MIN_VIEW_M / 2, (lo + hi) / 2 + MIN_VIEW_M / 2);
  }
  const viewBox = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };

  // Clip box: one handle per side that is set, parked near the edge of the view so it is easy to find and drag
  const clip = clipOf(doc);
  for (const [side, v] of Object.entries(clip ?? {})) {
    const onX = side.startsWith('x');
    handles.push({
      id: `clip:${side}`, kind: 'clip', selected: false, ref: { type: 'clip-edge', side },
      x: onX ? v : viewBox.x + viewBox.width * 0.04, y: onX ? viewBox.y + viewBox.height * 0.96 : v,
    });
  }
  const refLines = referenceLinesOf(doc);

  const { step } = rulerTicks(0, Math.max(viewBox.width, viewBox.height), 8);
  const ruler = { step, x: ticksWithStep(viewBox.x, viewBox.x + viewBox.width, step), y: ticksWithStep(viewBox.y, viewBox.y + viewBox.height, step) };

  return { primitives: sorted, annotations, refLines, clip, handles, bounds, viewBox, ruler, warnings };
}

// ── hit testing ─────────────────────────────────────────────────────────────

/**
 * Handles first (the nearest within `tolerance`), then the topmost primitive
 * containing the point.
 *
 * @returns {{ id: string, ref: object, handle: boolean }|null}
 */
export function hitTest(model, pt, tolerance = 0.02) {
  let best = null;
  for (const h of model.handles) {
    const d = Math.hypot(h.x - pt.x, h.y - pt.y);
    if (d <= tolerance && (!best || d < best.d)) best = { d, h };
  }
  if (best) return { id: best.h.id, ref: best.h.ref, handle: true };

  return hitStack(model, pt, tolerance)[0] ?? null;
}

/**
 * Everything under the point, topmost first, handles excluded: annotations (nearest first), then shapes in
 * drawing order from the top. Clicking the same spot again steps down this list ("select under").
 *
 * @returns {Array<{ id: string, ref: object, handle: false }>}
 */
export function hitStack(model, pt, tolerance = 0.02) {
  const marks = [];
  for (const a of (model.annotations ?? []).filter((x) => !x.locked)) {
    const anchor = a.ann.type === 'note' ? [{ a: a.ann.at, b: a.ann.at }] : [];
    const d = Math.min(...[...annotationSegments(a.ann), ...anchor].map((seg) => distanceToSegment(pt, seg)));
    if (d <= tolerance) marks.push({ d, item: { id: a.id, ref: { type: 'annotation', index: a.index }, handle: false } });
  }
  marks.sort((a, b) => a.d - b.d);
  const shapes = [...model.primitives].filter((p) => !p.locked && pointInPolygon(pt, p.points)).sort((a, b) => b.order - a.order);
  return [...marks.map((m) => m.item), ...shapes.map((p) => ({ id: p.id, ref: p.ref, handle: false }))];
}
