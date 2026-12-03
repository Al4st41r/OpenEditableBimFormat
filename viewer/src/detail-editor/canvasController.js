/**
 * canvasController.js
 *
 * The detail editor canvas as a pure state machine. The DOM layer turns mouse
 * and key events into { type, point (detail space), screen (pixels), key }
 * events, calls handleEvent(), and applies the returned effects. Nothing here
 * touches the DOM, so every interaction is unit-tested.
 *
 *   handleEvent(state, event, ctx) -> { state, effects }
 *
 *   ctx: { doc, model, selection, snap, angleStep, tolerance, material }
 *     doc        the committed document (drags always work from where they began)
 *     model      buildCanvasModel() for the current doc and selection (handles, hit areas)
 *     blocked    optional { members, regions, marks }: true where the layer is hidden or locked (box select skips it)
 *     material   id used by the rectangle and polygon tools, or null
 *
 *   effects (apply in order):
 *     { type: 'doc', doc, transient }  show this document; commit it to history when transient is false
 *     { type: 'select', selection }
 *     { type: 'pan', dx, dy }          pixels, content follows the pointer
 *     { type: 'draft', draft }         rubber band: rect { a, b } or polygon { points, cursor }; null clears
 *     { type: 'message', text, info? } an error unless info is true
 *     { type: 'cancel' }               discard transient changes, show the committed doc
 *     { type: 'hint', hint }           smart cursor: { snap, lastPoint } to show (marker, guides, tooltip), or null to clear
 *     { type: 'picked', points }       a point pick (startPick) finished: the snapped points, or null when cancelled
 *
 *   ctx.snapFn (optional): (point, { lastPoint, exclude, suspend }) => snap result of snap/snapEngine.js.
 *   When absent everything works as before with the step in ctx.snap and no hints.
 *   ctx.suspendSnap: true while the user holds the modifier that suspends snapping.
 */

import { hitTest, hitStack } from './canvasModel.js';
import { dragHandle, translateRegions, regionsInBox, snapValue } from './canvasEdit.js';
import { addRect, addRegion, removeRegions, setLayerStart, setLayerUnit, setLayerEnds } from './detailDocument.js';
import { regionIndices, selectionOfRegions } from './pageState.js';
import { TOOLS } from './detailConstants.js';
import { addAnnotation, removeAnnotation, moveAnnotation, setAnnotationPoint, setDimensionOffset, angleOf, distanceToSegment } from './annotationOps.js';
import { setClip, resolvePlacement } from './referenceOps.js';
import { startFromPoint, runPositionFromPoint } from './memberShapes.js';
import { signedArea, isSelfIntersecting } from '../detail/regionGeometry.js';
import { boundariesOf, trimMark, extendMark, trimRegionMark, extendRegionMark } from './markTrim.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createController(tool = 'select') {
  if (!TOOLS.includes(tool)) throw new Error(`Unknown tool "${tool}"`);
  return { tool, drag: null, draft: null };
}

export const setControllerTool = (_state, tool) => createController(tool);

/**
 * Pick `count` points on the canvas (1 or 2) for a command elsewhere, such as a base point to rotate about, or the two
 * points of a move. The tool stays as it was; while picking, clicks are snapped and give points instead of selecting,
 * with a rubber band from the first point. Escape cancels. Ends with a 'picked' effect.
 */
export function startPick(state, count = 1) {
  if (count !== 1 && count !== 2) throw new Error('Pick one or two points');
  return { ...state, drag: null, draft: null, pick: { count, points: [] } };
}

function pickTool(state, event, ctx) {
  const { type, point } = event;
  const { pick } = state;
  const last = pick.points.at(-1) ?? null;
  const end = (points) => done({ ...state, pick: null, draft: null }, [{ type: 'draft', draft: null }, ...clearHint(ctx), { type: 'picked', points }]);
  if (type === 'key') return event.key === 'Escape' ? end(null) : done(state);
  if (type !== 'move' && type !== 'down') return done(state);
  const s = snapAt(ctx, point, last ? { lastPoint: last } : {});
  if (type === 'move') {
    if (!last) return ctx.snapFn ? done(state, [hintEffect(s)]) : done(state);
    const draft = { kind: 'measure', a: last, b: s.point, fixed: false };
    return done({ ...state, draft }, [{ type: 'draft', draft }, ...(s.snap ? [hintEffect(s)] : [])]);
  }
  const points = [...pick.points, s.point];
  if (points.length >= pick.count) return end(points);
  const draft = { kind: 'measure', a: s.point, b: s.point, fixed: false };
  return done({ ...state, pick: { ...pick, points }, draft }, [{ type: 'draft', draft }]);
}

const stepSnap = (p, snap) => ({ x: snapValue(p.x, snap), y: snapValue(p.y, snap) });

/** Snap a point with the engine when there is one, else to the step. `snap` is the engine result or null. */
function snapAt(ctx, point, extra = {}) {
  if (!ctx.snapFn) return { point: stepSnap(point, ctx.snap), snap: null, lastPoint: null };
  const snap = ctx.snapFn(point, { lastPoint: null, ...extra, suspend: !!ctx.suspendSnap });
  return { point: { x: snap.point.x, y: snap.point.y }, snap, lastPoint: extra.lastPoint ?? null };
}

const hintEffect = (s) => ({ type: 'hint', hint: s.snap ? { snap: s.snap, lastPoint: s.lastPoint } : null });
const clearHint = (ctx) => (ctx.snapFn ? [{ type: 'hint', hint: null }] : []);
const msg = (text) => ({ type: 'message', text });
const done = (state, effects = []) => ({ state, effects });

export function handleEvent(state, event, ctx) {
  if (state.pick) return pickTool(state, event, ctx);
  switch (state.tool) {
    case 'rect': return rectTool(state, event, ctx);
    case 'polygon': return polygonTool(state, event, ctx);
    case 'measure': return measureTool(state, event, ctx);
    case 'line': return lineTool(state, event, ctx);
    case 'dim': return dimTool(state, event, ctx);
    case 'note': return noteTool(state, event, ctx);
    case 'circle': return circleTool(state, event, ctx);
    case 'arc': return arcTool(state, event, ctx);
    case 'trim': return trimExtendTool(state, event, ctx, trimMark);
    case 'extend': return trimExtendTool(state, event, ctx, extendMark);
    default: return rememberClick(selectTool(state, event, ctx), event);
  }
}

// ── select ──────────────────────────────────────────────────────────────────

/** Remember where the last press was, so pressing the same spot again can step down through what is stacked there. */
function rememberClick(result, event) {
  return event.type === 'down' ? { ...result, state: { ...result.state, lastDown: event.point } } : result;
}

const isPicked = (ref, selection) => !!selection && (
  (ref.type === 'region' && selection.type === 'region' && selection.index === ref.index)
  || (ref.type === 'member' && selection.type === 'member' && selection.role === ref.role)
  || (ref.type === 'annotation' && selection.type === 'annotation' && selection.index === ref.index));

/**
 * Select under: pressing the same spot again (within tolerance) when the current selection is one of the things stacked
 * there picks the next one down, wrapping to the top. Returns null when this is not a repeat press.
 */
function underCursor(state, ctx, point) {
  const last = state.lastDown;
  if (!last || Math.hypot(point.x - last.x, point.y - last.y) > ctx.tolerance) return null;
  const seen = new Set();
  const stack = hitStack(ctx.model, point, ctx.tolerance).filter((h) => {
    const key = h.ref.type === 'member' ? `m:${h.ref.role}` : `${h.ref.type}:${h.ref.index}`;
    return seen.has(key) ? false : seen.add(key);   // two layers of one member count once
  });
  const at = stack.findIndex((h) => isPicked(h.ref, ctx.selection));
  if (stack.length < 2 || at < 0) return null;
  return stack[(at + 1) % stack.length];
}

function selectTool(state, event, ctx) {
  const { type, point, screen } = event;

  if (type === 'key') {
    if (state.drag && event.key === 'Escape') return done({ ...state, drag: null, draft: null }, [{ type: 'cancel' }, { type: 'draft', draft: null }, ...clearHint(ctx)]);
    if (!state.drag && (event.key === 'Delete' || event.key === 'Backspace') && ctx.selection?.type === 'region') {
      return done(state, [{ type: 'doc', doc: removeRegions(ctx.doc, regionIndices(ctx.selection)), transient: false }, { type: 'select', selection: null }]);
    }
    if (!state.drag && (event.key === 'Delete' || event.key === 'Backspace') && ctx.selection?.type === 'annotation') {
      return done(state, [{ type: 'doc', doc: removeAnnotation(ctx.doc, ctx.selection.index), transient: false }, { type: 'select', selection: null }]);
    }
    return done(state);
  }

  if (type === 'down') {
    let hit = hitTest(ctx.model, point, ctx.tolerance);
    if (hit && !hit.handle && !event.shift) hit = underCursor(state, ctx, point) ?? hit;
    const base = { startDoc: ctx.doc, current: ctx.doc, moved: false, notified: false };

    if (hit?.handle && hit.ref.type === 'layer-start') {
      return done({ ...state, drag: { kind: 'layer-start', ref: hit.ref, ...base } }, [{ type: 'select', selection: { type: 'member', role: hit.ref.role } }]);
    }
    if (hit?.handle && hit.ref.type === 'layer-end') {
      return done({ ...state, drag: { kind: 'layer-end', ref: hit.ref, ...base } }, [{ type: 'select', selection: { type: 'member', role: hit.ref.role } }]);
    }
    if (hit?.handle && hit.ref.type === 'layer-unit') {
      return done({ ...state, drag: { kind: 'layer-unit', ref: hit.ref, ...base } }, [{ type: 'select', selection: { type: 'member', role: hit.ref.role } }]);
    }
    if (hit?.handle && hit.ref.type === 'clip-edge') {
      return done({ ...state, drag: { kind: 'clip-edge', ref: hit.ref, ...base } });
    }
    if (hit?.handle && !hit.ref.type.startsWith('annotation')) {
      const h = ctx.model.handles.find((x) => x.id === hit.id);
      const selection = hit.ref.type === 'vertex'
        ? { type: 'region', index: hit.ref.region, vertex: hit.ref.vertex }
        : { type: 'member', role: hit.ref.role };
      return done({ ...state, drag: { kind: 'handle', ref: hit.ref, grab: { x: point.x - h.x, y: point.y - h.y }, ...base } },
        [{ type: 'select', selection }]);
    }
    if (hit?.handle && hit.ref.type.startsWith('annotation')) {
      return done({ ...state, drag: { kind: 'annotation-handle', ref: hit.ref, ...base } }, [{ type: 'select', selection: { type: 'annotation', index: hit.ref.index } }]);
    }
    if (hit?.ref.type === 'annotation') {
      return done({ ...state, drag: { kind: 'annotation-body', index: hit.ref.index, start: point, ...base } }, [{ type: 'select', selection: { type: 'annotation', index: hit.ref.index } }]);
    }
    if (hit?.ref.type === 'member') {
      const p = resolvePlacement(ctx.doc, ctx.doc.members.find((m) => m.role === hit.ref.role));
      return done({ ...state, drag: { kind: 'member-body', role: hit.ref.role, grab: { x: point.x - p.offset_x_m, y: point.y - p.offset_y_m }, ...base } },
        [{ type: 'select', selection: { type: 'member', role: hit.ref.role } }]);
    }
    if (hit?.ref.type === 'region') {
      const picked = regionIndices(ctx.selection);
      const i = hit.ref.index;
      if (event.shift) {   // add to or remove from the selection; no drag
        const next = picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i];
        return done(state, [{ type: 'select', selection: selectionOfRegions(next) }]);
      }
      // pressing on a region that is already picked keeps the group, so the group can be dragged
      const group = picked.includes(i) ? picked : [i];
      const selection = picked.includes(i) ? ctx.selection : { type: 'region', index: i };
      return done({ ...state, drag: { kind: 'region-body', indices: group, start: point, ...base } }, [{ type: 'select', selection }]);
    }
    if (event.shift) {   // box select; left to right takes what is wholly inside, right to left what it touches
      const draft = { kind: 'box', a: point, b: point };
      return done({ ...state, drag: { kind: 'box', base: regionIndices(ctx.selection), ...base } , draft }, [{ type: 'draft', draft }]);
    }
    return done({ ...state, drag: { kind: 'pan', last: screen, ...base } }, [{ type: 'select', selection: null }]);
  }

  const drag = state.drag;
  if (!drag) return done(state);

  if (drag.kind === 'box') {
    if (type === 'move') {
      const draft = { ...state.draft, b: point };
      return done({ ...state, draft }, [{ type: 'draft', draft }]);
    }
    if (type === 'up') {
      const hits = ctx.blocked?.regions ? [] : regionsInBox(ctx.doc, state.draft.a, point);
      const picked = [...new Set([...drag.base, ...hits])];
      return done({ ...state, drag: null, draft: null }, [{ type: 'draft', draft: null }, { type: 'select', selection: selectionOfRegions(picked) }]);
    }
    return done(state);
  }

  if (type === 'move') {
    if (drag.kind === 'pan') {
      const dx = screen.x - drag.last.x, dy = screen.y - drag.last.y;
      return done({ ...state, drag: { ...drag, last: screen } }, dx || dy ? [{ type: 'pan', dx, dy }] : []);
    }

    // These drags snap against the drawing as it was when the drag began (the part being moved would otherwise snap to
    // itself as it moves), and show the snap.
    const snapStatic = () => snapAt(ctx, point, { doc: drag.startDoc });
    const withHint = (sp, effects) => [...(sp.snap ? [hintEffect(sp)] : [{ type: 'hint', hint: null }]), ...effects];
    if (drag.kind === 'layer-end') {
      const sp = snapStatic();
      const t = runPositionFromPoint(drag.ref.run, sp.point);
      // near: the further the end is dragged back past the member's end (smaller t), the more it extends; far: the reverse
      const ext = drag.ref.which === 'near' ? drag.ref.run.base - t : t - drag.ref.run.base;
      let doc;
      try { doc = setLayerEnds(drag.startDoc, drag.ref.role, drag.ref.layer, { [drag.ref.which === 'near' ? 'near_m' : 'far_m']: ext }); } catch (err) { return done(state, [msg(err.message)]); }
      const changed = !same(doc, drag.startDoc);
      return done({ ...state, drag: { ...drag, current: doc, moved: drag.moved || changed } }, withHint(sp, changed ? [{ type: 'doc', doc, transient: true }] : []));
    }
    if (drag.kind === 'layer-unit') {
      const sp = snapStatic();
      const size = Math.round((runPositionFromPoint(drag.ref.run, sp.point) - drag.ref.run.first) * 1e6) / 1e6;
      let doc;
      try {
        const m = drag.startDoc.members.find((x) => x.role === drag.ref.role);
        const u = (m.layer_units ?? []).find((x) => x.layer === drag.ref.layer);
        if (!(size > 0)) return done(state);
        const patch = drag.ref.which === 'depth' ? { depth_m: size, repeat_m: Math.max(u.repeat_m, size) } : { repeat_m: Math.max(size, u.depth_m) };
        doc = setLayerUnit(drag.startDoc, drag.ref.role, drag.ref.layer, { ...u, ...patch });
      } catch (err) { return done(state, [msg(err.message)]); }
      const changed = !same(doc, drag.startDoc);
      return done({ ...state, drag: { ...drag, current: doc, moved: drag.moved || changed } }, withHint(sp, changed ? [{ type: 'doc', doc, transient: true }] : []));
    }
    if (drag.kind === 'layer-start') {
      const sp = snapStatic();
      let doc;
      try { doc = setLayerStart(drag.startDoc, drag.ref.role, drag.ref.layer, startFromPoint(drag.ref.frame, sp.point)); } catch (err) { return done(state, [msg(err.message)]); }
      const changed = !same(doc, drag.startDoc);
      return done({ ...state, drag: { ...drag, current: doc, moved: drag.moved || changed } }, withHint(sp, changed ? [{ type: 'doc', doc, transient: true }] : []));
    }
    if (drag.kind === 'clip-edge') {
      const sp = snapStatic();
      const value = drag.ref.side.startsWith('x') ? sp.point.x : sp.point.y;
      let doc;
      try { doc = setClip(drag.startDoc, { [drag.ref.side]: value }); } catch (err) { return done(state, [msg(err.message)]); }
      const changed = !same(doc, drag.startDoc);
      return done({ ...state, drag: { ...drag, current: doc, moved: drag.moved || changed } }, withHint(sp, changed ? [{ type: 'doc', doc, transient: true }] : []));
    }
    if (drag.kind.startsWith('annotation')) {
      let doc, hint = null;
      try {
        if (drag.kind === 'annotation-body') {
          doc = moveAnnotation(drag.startDoc, drag.index, snapValue(point.x - drag.start.x, ctx.snap), snapValue(point.y - drag.start.y, ctx.snap));
        } else {
          const sp = snapAt(ctx, point);
          hint = sp.snap ? hintEffect(sp) : null;
          doc = drag.ref.type === 'annotation-offset'
            ? setDimensionOffset(drag.startDoc, drag.ref.index, sp.point)
            : setAnnotationPoint(drag.startDoc, drag.ref.index, drag.ref.key, sp.point);
        }
      } catch (err) { return done(state, [msg(err.message)]); }
      const changed = !same(doc, drag.startDoc);
      return done({ ...state, drag: { ...drag, current: doc, moved: drag.moved || changed } }, [...(hint ? [hint] : []), ...(changed ? [{ type: 'doc', doc, transient: true }] : [])]);
    }
    let result;
    let hint = null;
    const snapDrag = (exclude) => {
      const s = snapAt(ctx, { x: point.x - drag.grab.x, y: point.y - drag.grab.y }, { exclude });
      hint = s.snap ? hintEffect(s) : null;
      return s.point;                                                     // already the target: dragHandle gets no grab offset
    };
    if (drag.kind === 'handle' && drag.ref.type === 'vertex' && ctx.snapFn) {
      result = dragHandle(drag.startDoc, drag.ref, snapDrag({ regionIndex: drag.ref.region, vertexIndex: drag.ref.vertex }), { snap: 0, grab: { x: 0, y: 0 } });
    } else if (drag.kind === 'handle' && drag.ref.type === 'member-origin' && ctx.snapFn) {
      result = dragHandle(drag.startDoc, drag.ref, snapDrag({ memberRole: drag.ref.role }), { snap: 0, grab: { x: 0, y: 0 } });
    } else if (drag.kind === 'handle') {
      result = dragHandle(drag.startDoc, drag.ref, point, { snap: ctx.snap, angleStep: ctx.angleStep, grab: drag.grab });
    } else if (drag.kind === 'member-body' && ctx.snapFn) {
      result = dragHandle(drag.startDoc, { type: 'member-origin', role: drag.role }, snapDrag({ memberRole: drag.role }), { snap: 0, grab: { x: 0, y: 0 } });
    } else if (drag.kind === 'member-body') {
      result = dragHandle(drag.startDoc, { type: 'member-origin', role: drag.role }, point, { snap: ctx.snap, grab: drag.grab });
    } else {
      result = translateRegions(drag.startDoc, drag.indices, snapValue(point.x - drag.start.x, ctx.snap), snapValue(point.y - drag.start.y, ctx.snap));
    }

    const changed = !same(result.doc, drag.startDoc);
    const effects = [];
    if (hint) effects.push(hint);
    if (changed) effects.push({ type: 'doc', doc: result.doc, transient: true });
    const locked = result.locked.length > 0;
    if (locked && !drag.notified) effects.push(msg('Coordinates driven by a parameter stay put while dragging. Unbind them to move them freely.'));
    return done({ ...state, drag: { ...drag, current: result.doc, moved: drag.moved || changed, notified: drag.notified || locked } }, effects);
  }

  if (type === 'up') {
    const effects = drag.kind !== 'pan' && drag.moved ? [{ type: 'doc', doc: drag.current, transient: false }] : [];
    return done({ ...state, drag: null }, [...effects, ...(drag.kind === 'pan' ? [] : clearHint(ctx))]);
  }

  return done(state);
}

// ── rectangle ───────────────────────────────────────────────────────────────

function needMaterial(state, ctx) {
  return ctx.material ? null : done(state, [msg('Choose a material first.')]);
}

function rectTool(state, event, ctx) {
  const { type, point } = event;

  if (type === 'key') {
    return event.key === 'Escape' && state.draft ? done({ ...state, draft: null }, [{ type: 'draft', draft: null }, ...clearHint(ctx)]) : done(state);
  }
  if (type === 'down') {
    const blocked = needMaterial(state, ctx);
    if (blocked) return blocked;
    const s = snapAt(ctx, point);
    const a = s.point;
    const draft = { kind: 'rect', a, b: a };
    return done({ ...state, draft }, [{ type: 'draft', draft }, ...(s.snap ? [hintEffect(s)] : [])]);
  }
  if (!state.draft) {
    // hovering: show what the first corner would snap to
    return type === 'move' && ctx.snapFn ? done(state, [hintEffect(snapAt(ctx, point))]) : done(state);
  }

  const s = snapAt(ctx, point, { lastPoint: state.draft.a });
  const b = s.point;
  if (type === 'move') {
    const draft = { ...state.draft, b };
    return done({ ...state, draft }, [{ type: 'draft', draft }, ...(s.snap ? [hintEffect(s)] : [])]);
  }
  if (type === 'up') {
    const { a } = state.draft;
    const cleared = { ...state, draft: null };
    const clear = { type: 'draft', draft: null };
    if (a.x === b.x || a.y === b.y) return done(cleared, [clear, ...clearHint(ctx)]);
    const doc = addRect(ctx.doc, ctx.material, a, b);
    return done(cleared, [
      { type: 'doc', doc, transient: false },
      { type: 'select', selection: { type: 'region', index: doc.geometry.regions.length - 1 } },
      clear,
      ...clearHint(ctx),
    ]);
  }
  return done(state);
}

// ── measure ─────────────────────────────────────────────────────────────────
// Two clicks, snapped: the draft carries both points; the DOM layer prints distance, dx, dy and angle. It never
// changes the document. A third click starts a new measurement; Escape clears it.

function measureTool(state, event, ctx) {
  const { type, point } = event;
  const d = state.draft;
  if (type === 'key') return event.key === 'Escape' && d ? done({ ...state, draft: null }, [{ type: 'draft', draft: null }, ...clearHint(ctx)]) : done(state);
  if (type === 'move') {
    const s = snapAt(ctx, point, d && !d.fixed ? { lastPoint: d.a } : {});
    if (d && !d.fixed) {
      const draft = { ...d, b: s.point };
      return done({ ...state, draft }, [{ type: 'draft', draft }, ...(s.snap ? [hintEffect(s)] : [])]);
    }
    return ctx.snapFn ? done(state, [hintEffect(s)]) : done(state);
  }
  if (type !== 'down') return done(state);
  const s = snapAt(ctx, point, d && !d.fixed ? { lastPoint: d.a } : {});
  if (!d || d.fixed) {
    const draft = { kind: 'measure', a: s.point, b: s.point, fixed: false };
    return done({ ...state, draft }, [{ type: 'draft', draft }]);
  }
  const draft = { ...d, b: s.point, fixed: true };
  return done({ ...state, draft }, [{ type: 'draft', draft }, ...clearHint(ctx)]);
}

// ── polygon ─────────────────────────────────────────────────────────────────

function closePolygon(state, ctx) {
  const points = state.draft.points;
  if (points.length < 3) return done(state, [msg('A polygon needs at least three points.')]);
  if (isSelfIntersecting(points)) return done(state, [msg('The polygon edges cross each other. Backspace removes the last point.')]);
  if (Math.abs(signedArea(points)) < 1e-12) return done(state, [msg('The polygon is flat (zero area).')]);

  const vertices = signedArea(points) < 0 ? [...points].reverse() : points;
  const doc = addRegion(ctx.doc, { material_id: ctx.material, vertices });
  return done({ ...state, draft: null }, [
    { type: 'doc', doc, transient: false },
    { type: 'select', selection: { type: 'region', index: doc.geometry.regions.length - 1 } },
    { type: 'draft', draft: null },
    ...clearHint(ctx),
  ]);
}

function polygonTool(state, event, ctx) {
  const { type, point } = event;
  const cancel = () => done({ ...state, draft: null }, [{ type: 'draft', draft: null }, ...clearHint(ctx)]);

  if (type === 'key') {
    if (!state.draft) return done(state);
    if (event.key === 'Escape') return cancel();
    if (event.key === 'Enter') return closePolygon(state, ctx);
    if (event.key === 'Backspace') {
      const points = state.draft.points.slice(0, -1);
      if (points.length === 0) return cancel();
      const draft = { kind: 'polygon', points };
      return done({ ...state, draft }, [{ type: 'draft', draft: { ...draft, cursor: points.at(-1) } }]);
    }
    return done(state);
  }

  if (type === 'down') {
    const blocked = needMaterial(state, ctx);
    if (blocked) return blocked;
    const lastDrawn = state.draft?.points.at(-1) ?? null;
    const s = snapAt(ctx, point, { lastPoint: lastDrawn });
    const p = s.point;
    if (!state.draft) {
      const draft = { kind: 'polygon', points: [p] };
      return done({ ...state, draft }, [{ type: 'draft', draft: { ...draft, cursor: p } }, ...(s.snap ? [hintEffect(s)] : [])]);
    }
    const { points } = state.draft;
    if (points.length >= 3 && Math.hypot(p.x - points[0].x, p.y - points[0].y) <= ctx.tolerance) return closePolygon(state, ctx);
    const last = points.at(-1);
    if (Math.hypot(p.x - last.x, p.y - last.y) < 1e-9) return done(state);
    const draft = { kind: 'polygon', points: [...points, p] };
    return done({ ...state, draft }, [{ type: 'draft', draft: { ...draft, cursor: p } }]);
  }

  if (!state.draft) return type === 'move' && ctx.snapFn ? done(state, [hintEffect(snapAt(ctx, point))]) : done(state);
  if (type === 'move') {
    const s = snapAt(ctx, point, { lastPoint: state.draft.points.at(-1) });
    return done(state, [{ type: 'draft', draft: { ...state.draft, cursor: s.point } }, ...(s.snap ? [hintEffect(s)] : [])]);
  }
  if (type === 'dblclick') return closePolygon(state, ctx);
  return done(state);
}

// ── annotation tools: open line, dimension, note ────────────────────────────

const cancelDraft = (state, ctx) => done({ ...state, draft: null }, [{ type: 'draft', draft: null }, ...clearHint(ctx)]);
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) >= 1e-9;

/** Commit an annotation, select it and clear the draft. A refused annotation leaves the draft alone with a message. */
function commitAnnotation(state, ctx, annotation) {
  let doc;
  try { doc = addAnnotation(ctx.doc, annotation); } catch (err) { return done(state, [msg(err.message)]); }
  return done({ ...state, draft: null }, [
    { type: 'doc', doc, transient: false },
    { type: 'select', selection: { type: 'annotation', index: doc.annotations.length - 1 } },
    { type: 'draft', draft: null },
    ...clearHint(ctx),
  ]);
}

/** Shared by the three tools: Escape cancels; mouse move updates the cursor and the snap marker. */
function hoverOrCancel(state, event, ctx, lastPoint) {
  if (event.type === 'key') return event.key === 'Escape' && state.draft ? cancelDraft(state, ctx) : null;
  if (event.type !== 'move') return null;
  const s = snapAt(ctx, event.point, lastPoint ? { lastPoint } : {});
  const draft = state.draft ? { ...state.draft, cursor: s.point } : null;
  return done(draft ? { ...state, draft } : state, [...(draft ? [{ type: 'draft', draft }] : []), ...(s.snap ? [hintEffect(s)] : [])]);
}

function lineTool(state, event, ctx) {
  const d = state.draft;
  const last = d?.points.at(-1) ?? null;
  const finish = () => (d.points.length < 2 ? done(state, [msg('A line needs at least two points.')]) : commitAnnotation(state, ctx, { type: 'line', points: d.points }));
  if (event.type === 'key' && d) {
    if (event.key === 'Enter') return finish();
    if (event.key === 'Backspace') {
      const points = d.points.slice(0, -1);
      if (points.length === 0) return cancelDraft(state, ctx);
      const draft = { kind: 'line', points, cursor: points.at(-1) };
      return done({ ...state, draft }, [{ type: 'draft', draft }]);
    }
  }
  const handled = hoverOrCancel(state, event, ctx, last);
  if (handled) return handled;
  if (event.type === 'dblclick' && d) return finish();
  if (event.type !== 'down') return done(state);
  const p = snapAt(ctx, event.point, last ? { lastPoint: last } : {}).point;
  if (last && !apart(p, last)) return done(state);   // the first click of a double click
  const draft = { kind: 'line', points: [...(d?.points ?? []), p], cursor: p };
  return done({ ...state, draft }, [{ type: 'draft', draft }]);
}

// Dimension: first end, second end, then a click for where the dimension line sits.
function dimTool(state, event, ctx) {
  const d = state.draft;
  const stage = d?.stage ?? 0;
  const anchor = stage === 1 ? d.a : null;
  if (event.type === 'move' && stage === 2) {
    const draft = { ...d, offset: setOffsetFor(d, event.point) };
    return done({ ...state, draft }, [{ type: 'draft', draft }]);
  }
  if (event.type === 'move' && stage === 1) {
    const s = snapAt(ctx, event.point, { lastPoint: d.a });
    const draft = { ...d, b: s.point };
    return done({ ...state, draft }, [{ type: 'draft', draft }, ...(s.snap ? [hintEffect(s)] : [])]);
  }
  const handled = hoverOrCancel(state, event, ctx, anchor);
  if (handled) return handled;
  if (event.type !== 'down') return done(state);
  if (stage === 2) return commitAnnotation(state, ctx, { type: 'dimension', from: d.a, to: d.b, offset_m: setOffsetFor(d, event.point) });
  const p = snapAt(ctx, event.point, anchor ? { lastPoint: anchor } : {}).point;
  if (stage === 0) {
    const draft = { kind: 'dim', stage: 1, a: p, b: p, offset: 0.1 };
    return done({ ...state, draft }, [{ type: 'draft', draft }]);
  }
  if (!apart(p, d.a)) return done(state, [msg('Pick a second point away from the first.')]);
  const draft = { ...d, stage: 2, b: p };
  return done({ ...state, draft }, [{ type: 'draft', draft }, ...clearHint(ctx)]);
}

/** Signed distance of a point from the line a-b, positive to the left of a to b. */
function setOffsetFor(d, p) {
  const dx = d.b.x - d.a.x, dy = d.b.y - d.a.y;
  const off = (dx * (p.y - d.a.y) - dy * (p.x - d.a.x)) / Math.hypot(dx, dy);
  return Math.round(off * 1e6) / 1e6;
}

// Note: click the point to label, then click where the text goes. A second click on the same spot gives a note with no leader.
function noteTool(state, event, ctx) {
  const d = state.draft;
  const handled = hoverOrCancel(state, event, ctx, null);
  if (handled) return handled;
  if (event.type !== 'down') return done(state);
  const p = snapAt(ctx, event.point).point;
  if (!d) {
    const draft = { kind: 'note', to: p, cursor: p };
    return done({ ...state, draft }, [{ type: 'draft', draft }]);
  }
  const note = { type: 'note', at: p, text: 'Note' };
  if (Math.hypot(p.x - d.to.x, p.y - d.to.y) > ctx.tolerance) note.leader_to = d.to;
  return commitAnnotation(state, ctx, note);
}

// Circle: the centre, then a point on the circle. Arc: the centre, the start (which sets the radius), then the end;
// the arc runs anticlockwise from start to end.
const round6 = (v) => Math.round(v * 1e6) / 1e6;

function circleTool(state, event, ctx) {
  const d = state.draft;
  const handled = hoverOrCancel(state, event, ctx, d?.c ?? null);
  if (handled) return handled;
  if (event.type !== 'down') return done(state);
  const p = snapAt(ctx, event.point, d ? { lastPoint: d.c } : {}).point;
  if (!d) {
    const draft = { kind: 'circle', c: p, cursor: p };
    return done({ ...state, draft }, [{ type: 'draft', draft }]);
  }
  const r = Math.hypot(p.x - d.c.x, p.y - d.c.y);
  if (r < 1e-9) return done(state, [msg('Pick a point away from the centre.')]);
  return commitAnnotation(state, ctx, { type: 'circle', centre: d.c, radius_m: round6(r) });
}

function arcTool(state, event, ctx) {
  const d = state.draft;
  const handled = hoverOrCancel(state, event, ctx, d?.c ?? null);
  if (handled) return handled;
  if (event.type !== 'down') return done(state);
  const p = snapAt(ctx, event.point, d ? { lastPoint: d.c } : {}).point;
  if (!d) {
    const draft = { kind: 'arc', stage: 1, c: p, cursor: p };
    return done({ ...state, draft }, [{ type: 'draft', draft }]);
  }
  const r = Math.hypot(p.x - d.c.x, p.y - d.c.y);
  if (r < 1e-9) return done(state, [msg('Pick a point away from the centre.')]);
  if (d.stage === 1) {
    const draft = { ...d, stage: 2, s: p, cursor: p };
    return done({ ...state, draft }, [{ type: 'draft', draft }]);
  }
  return commitAnnotation(state, ctx, {
    type: 'arc', centre: d.c, radius_m: round6(Math.hypot(d.s.x - d.c.x, d.s.y - d.c.y)),
    start_deg: round6(angleOf(d.c, d.s)), end_deg: round6(angleOf(d.c, p)),
  });
}

// ── trim and extend marks ───────────────────────────────────────────────────
// Click a line, arc or circle. Trim cuts away the piece under the click, back to the nearest crossings with anything
// else drawn or a reference line; extend runs the end nearer the click on to the next thing in its way, or to an edge
// carried on past its end. Trim also takes a region's outline where a straight edge crosses it twice: click the
// outline of the part to cut away; extend also takes a region's edge: stretching the whole edge (ctx.extendStretch, default) or moving the vertex nearer the click on along it.
// ctx.extendCarried (a snap setting): extend always considers edges carried on past their ends. Each click is one
// undo step.

/** The region whose outline passes within `tolerance` of the point, nearest first; null when none does. */
function regionOutlineAt(model, point, tolerance) {
  let best = null;
  for (const p of model.primitives ?? []) {
    if (p.locked || p.ref?.type !== 'region') continue;
    const d = Math.min(...p.points.map((a, i) => distanceToSegment(point, { a, b: p.points[(i + 1) % p.points.length] })));
    if (d <= tolerance && (!best || d < best.d)) best = { d, index: p.ref.index };
  }
  return best?.index ?? null;
}

function trimExtendTool(state, event, ctx, op) {
  if (event.type !== 'down') return done(state);
  const hit = hitStack(ctx.model, event.point, ctx.tolerance).find((h) => h.ref.type === 'annotation' && ['line', 'arc', 'circle'].includes(ctx.doc.annotations?.[h.ref.index]?.type));
  const region = !hit ? regionOutlineAt(ctx.model, event.point, ctx.tolerance) : null;
  if (!hit && region === null) {
    return done(state, [msg(op === trimMark ? 'Click the part of a line, arc, circle or region outline to cut away.' : 'Click a line, arc or region edge near the end to extend.')]);
  }
  const opts = op === extendMark ? { always: !!ctx.extendCarried, stretch: ctx.extendStretch !== false } : {};
  let res;
  try {
    res = hit
      ? op(ctx.doc, hit.ref.index, event.point, boundariesOf(ctx.model, hit.ref.index), opts)
      : (op === trimMark ? trimRegionMark : extendRegionMark)(ctx.doc, region, event.point, boundariesOf(ctx.model, null, { region }), opts);
  } catch (err) { return done(state, [msg(err.message)]); }
  const note = res.carried ? [{ type: 'message', text: 'Nothing was in the way, so it ran on to the nearest edge carried on past its end.', info: true }]
    : !hit && res.pieces > 1 ? [{ type: 'message', text: `The trim left the region in ${res.pieces} pieces, so each is now a region of its own.`, info: true }] : [];
  return done(state, [{ type: 'doc', doc: res.doc, transient: false }, { type: 'select', selection: null }, ...note]);
}
