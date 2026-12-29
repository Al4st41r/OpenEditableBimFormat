import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildCanvasModel, hitTest, hitStack, pointInPolygon, rulerTicks } from './canvasModel.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { paintOrder, visibleArea } from '../detail-review/visibleArea.js';
import { signedArea } from '../detail/regionGeometry.js';
import { moveMember, setPlane, bindCoordinate, addParameter } from './detailDocument.js';
import { exampleDetail, exampleCtx, readExample, deepFreeze, BUNDLE } from './testUtils.js';

const close = (a, b, d = 9) => expect(a).toBeCloseTo(b, d);
const PROFILES = () => ({ 'profile-cavity-250': readExample('profiles/profile-cavity-250.json') });
const MATERIALS = () => Object.fromEntries(readExample('materials/library.json').materials.map((m) => [m.id, m]));
const ctx = (extra = {}) => ({ profiles: PROFILES(), materials: MATERIALS(), ...extra });
const model = (doc = exampleDetail(), extra = {}) => buildCanvasModel(doc, ctx(extra));
const ids = (m) => m.primitives.map((p) => p.id);

describe('primitives', () => {
  test('example detail: four layers per member plus one region, members first', () => {
    const m = model();
    expect(m.primitives).toHaveLength(9);
    expect(m.primitives.filter((p) => p.ref.type === 'member')).toHaveLength(8);
    expect(m.primitives.find((p) => p.id === 'region:0').ref).toEqual({ type: 'region', index: 0 });
  });

  test('ids are stable and descriptive', () => {
    expect(ids(model()).sort()).toEqual([
      'member:through-wall:layer:0', 'member:through-wall:layer:1', 'member:through-wall:layer:2', 'member:through-wall:layer:3',
      'member:butting-wall:layer:0', 'member:butting-wall:layer:1', 'member:butting-wall:layer:2', 'member:butting-wall:layer:3',
      'region:0',
    ].sort());
  });

  test('ids do not change when a member is moved', () => {
    expect(ids(model(moveMember(exampleDetail(), 'through-wall', { offset_x_m: 0.3 }))).sort()).toEqual(ids(model()).sort());
  });

  test('draw order is increasing', () => {
    const orders = model().primitives.map((p) => p.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(new Set(orders).size).toBe(orders.length);
  });

  test('fill comes from the material colour, grey when unknown', () => {
    const first = (m) => m.primitives.find((p) => p.id === 'member:through-wall:layer:0');
    expect(first(model()).fill).toBe(MATERIALS()['mat-brick-common'].colour_hex);
    const noMats = buildCanvasModel(exampleDetail(), { profiles: PROFILES(), materials: {} });
    expect(first(noMats).fill).toBe('#888888');
  });

  test('all points are finite', () => {
    for (const p of model().primitives) for (const pt of p.points) expect(Number.isFinite(pt.x) && Number.isFinite(pt.y)).toBe(true);
  });

  test('the plane follows the document: plan strips are flat, section shapes are tall', () => {
    const plan = model(exampleDetail());
    const section = model(setPlane(exampleDetail(), 'section'));
    const height = (m) => { const ys = m.primitives.find((p) => p.kind === 'member-layer').points.map((p) => p.y); return Math.max(...ys) - Math.min(...ys); };
    expect(height(section)).toBeGreaterThan(2);
    expect(height(plan)).toBeLessThan(0.2);
  });

  test('a detail with no regions or geometry still builds', () => {
    const d = exampleDetail(); delete d.geometry;
    expect(model(d).primitives).toHaveLength(8);
  });

  test('does not mutate its inputs', () => {
    expect(() => buildCanvasModel(deepFreeze(exampleDetail()), deepFreeze(ctx()))).not.toThrow();
  });
});

describe('regions and parameter preview', () => {
  const regionPts = (m) => m.primitives.find((p) => p.id === 'region:0').points;
  const span = (pts, k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]));

  test('region vertices are evaluated at the parameter defaults', () => {
    // example: y runs 0.145 .. 0.145 + width (default 0.05) in detail space
    close(span(regionPts(model()), 'y'), 0.05);
  });

  test('preview values change only the bound vertices', () => {
    const wide = model(exampleDetail(), { values: { cavity_closer_width_m: 0.1 } });
    close(span(regionPts(wide), 'y'), 0.1);
    close(span(regionPts(wide), 'x'), 0.05);
  });

  test('a region that cannot be evaluated is omitted with a warning', () => {
    const d = exampleDetail();
    d.geometry.regions[0].vertices[1].x = { param: 'ghost' };
    const m = model(d);
    expect(ids(m)).not.toContain('region:0');
    expect(m.warnings.join(' ')).toMatch(/ghost/);
  });

  test('a missing profile omits that member and warns, others still draw', () => {
    const m = buildCanvasModel(exampleDetail(), { profiles: {}, materials: MATERIALS() });
    expect(m.primitives.map((p) => p.ref.type)).toEqual(['region']);
    expect(m.warnings.join(' ')).toMatch(/profile-cavity-250/);
  });
});

describe('paint order (#374)', () => {
  const rect = (x0, y0, x1, y1, extra = {}) => ({ material_id: 'mat-timber', vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], ...extra });
  const withRegions = (...regions) => { const d = exampleDetail(); d.geometry.regions = regions; return d; };
  const small = (extra) => rect(2, 2, 2.1, 2.1, extra);
  const large = (extra) => rect(1.5, 1.5, 2.5, 2.5, extra);
  const at = { x: 2.05, y: 2.05 };
  const stack = (m, pt = at) => hitStack(m, pt).map((h) => h.id);
  /** A point inside a member layer, and a large region over it. */
  const layerPoint = () => {
    const p = model(withRegions()).primitives.find((q) => q.id === 'member:through-wall:layer:0');
    return { x: p.points.reduce((t, q) => t + q.x, 0) / p.points.length, y: p.points.reduce((t, q) => t + q.y, 0) / p.points.length };
  };
  const cover = (extra) => rect(-3, -3, 3, 3, extra);

  test('the smaller region is on top at equal priority, whatever the array order', () => {
    expect(stack(model(withRegions(small(), large())))).toEqual(['region:0', 'region:1']);
    expect(stack(model(withRegions(large(), small())))).toEqual(['region:1', 'region:0']);
  });

  test('a higher-priority large region is over a smaller region and hit first', () => {
    const m = model(withRegions(large({ priority: 1 }), small()));
    expect(stack(m)).toEqual(['region:0', 'region:1']);
    expect(hitTest(m, at).id).toBe('region:0');
    expect(m.primitives.at(-1)).toMatchObject({ id: 'region:0', priority: 1 });
  });

  test('a higher-priority large region is over the member layers', () => {
    const pt = layerPoint();
    const m = model(withRegions(cover({ priority: 1 })));
    expect(stack(m, pt)[0]).toBe('region:0');
    expect(stack(m, pt)).toContain('member:through-wall:layer:0');
  });

  test('a large region without priority, or a negative one, lies under the member layers', () => {
    const pt = layerPoint();
    for (const extra of [{}, { priority: -1 }]) {
      const s = stack(model(withRegions(cover(extra))), pt);
      expect(s.at(-1)).toBe('region:0');
      expect(s[0]).toMatch(/^member:/);
    }
    // negative priority puts even a small region under the layer
    const tiny = rect(pt.x - 0.001, pt.y - 0.001, pt.x + 0.001, pt.y + 0.001, { priority: -1 });
    expect(stack(model(withRegions(tiny)), pt).at(-1)).toBe('region:0');
  });

  test('only a non-zero integer priority is carried', () => {
    const m = model(withRegions(small({ priority: 0 }), large({ priority: 1.5 })));
    expect(m.primitives.filter((p) => 'priority' in p)).toEqual([]);
  });

  test('reference members stay at the bottom', () => {
    const d = withRegions(cover({ priority: -5 }));
    d.members[1].draw = false;
    const m = model(d);
    const refs = m.primitives.filter((p) => p.reference);
    expect(refs.length).toBeGreaterThan(0);
    expect(m.primitives.slice(0, refs.length)).toEqual(refs);
    expect(m.primitives.map((p) => p.order)).toEqual(m.primitives.map((_, i) => i));
  });

  test('on every example detail, overlapping shapes are stacked as in the published drawing', () => {
    const root = path.resolve(BUNDLE, '..');
    const json = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    const overlap = (a, b) => Math.abs(signedArea(b)) - visibleArea(b, [a]) > 1e-8;
    const keyOnCanvas = (p) => (p.kind === 'region' ? `region ${p.ref.index}` : `${p.ref.role} ${p.ref.layer}`);
    const keyInDrawing = (p) => (p.kind === 'region' ? `region ${p.regionIndex}` : `${p.role} ${p.layer}`);
    const wrong = [];
    let pairs = 0;
    for (const bundle of fs.readdirSync(root).filter((n) => fs.existsSync(path.join(root, n, 'details')))) {
      const profiles = Object.fromEntries(json(path.join(root, bundle, 'profiles')).map((p) => [p.id, p]));
      for (const d of json(path.join(root, bundle, 'details'))) {
        const shapes = buildCanvasModel(d, { profiles }).primitives.filter((p) => !p.reference);
        const prisms = new Map();   // canvas key -> [{ points, rank }]
        paintOrder(buildAxoModel(d, { profiles }).prisms).forEach((p, rank) => {
          const k = keyInDrawing(p);
          if (!prisms.has(k)) prisms.set(k, []);
          prisms.get(k).push({ points: p.points, rank });
        });
        shapes.forEach((lo, i) => shapes.slice(i + 1).forEach((hi) => {
          if (keyOnCanvas(lo) === keyOnCanvas(hi) || !overlap(lo.points, hi.points)) return;
          pairs++;
          const bad = (prisms.get(keyOnCanvas(lo)) ?? []).some((a) => (prisms.get(keyOnCanvas(hi)) ?? []).some((b) => a.rank > b.rank && overlap(a.points, b.points)));
          if (bad) wrong.push(`${bundle} ${d.id}: ${hi.id} over ${lo.id}`);
        }));
      }
    }
    expect(pairs).toBeGreaterThan(100);
    expect(wrong).toEqual([]);
  });
});

describe('handles and selection', () => {
  test('nothing selected: no handles, nothing flagged selected', () => {
    const m = model();
    expect(m.handles).toEqual([]);
    expect(m.primitives.some((p) => p.selected)).toBe(false);
  });

  test('selecting a member shows its origin and rotate handles and one start handle per layer', () => {
    const m = model(exampleDetail(), { selection: { type: 'member', role: 'butting-wall' } });
    expect(m.handles.map((h) => h.id).filter((id) => !id.includes(':layer:'))).toEqual(['member:butting-wall:origin', 'member:butting-wall:rotate']);
    const starts = m.handles.filter((h) => h.kind === 'layer-start');
    expect(starts).toHaveLength(4);                                    // the cavity profile has four layers
    expect(starts.map((h) => h.ref.layer)).toEqual([1, 2, 3, 4]);
    const origin = m.handles.find((h) => h.kind === 'origin');
    close(origin.x, 0); close(origin.y, -0.145);
  });

  test('the rotate handle sits on the member x axis at the handle distance', () => {
    const m = model(exampleDetail(), { selection: { type: 'member', role: 'butting-wall' }, handleDistance: 0.3 });
    const r = m.handles.find((h) => h.kind === 'rotate');   // butting wall: rotation 90, origin (0, -0.145)
    close(r.x, 0, 6); close(r.y, -0.145 + 0.3, 6);
  });

  test('selecting a member flags all of its layers selected', () => {
    const m = model(exampleDetail(), { selection: { type: 'member', role: 'through-wall' } });
    expect(m.primitives.filter((p) => p.selected).map((p) => p.ref.role)).toEqual(Array(4).fill('through-wall'));
  });

  test('selecting a region shows one handle per vertex and flags the region', () => {
    const m = model(exampleDetail(), { selection: { type: 'region', index: 0 } });
    expect(m.handles.map((h) => h.id)).toEqual(['region:0:vertex:0', 'region:0:vertex:1', 'region:0:vertex:2', 'region:0:vertex:3']);
    expect(m.primitives.find((p) => p.id === 'region:0').selected).toBe(true);
  });

  test('bound axes are reported on the vertex handles', () => {
    const m = model(exampleDetail(), { selection: { type: 'region', index: 0 } });
    expect(m.handles[0].ref.bound).toEqual({ x: null, y: null });
    expect(m.handles[2].ref.bound).toEqual({ x: null, y: 'cavity_closer_width_m' });
  });

  test('a selected vertex is flagged', () => {
    const m = model(exampleDetail(), { selection: { type: 'region', index: 0, vertex: 2 } });
    expect(m.handles.filter((h) => h.selected).map((h) => h.id)).toEqual(['region:0:vertex:2']);
  });

  test('selecting a member whose profile is missing still gives handles', () => {
    const m = buildCanvasModel(exampleDetail(), { profiles: {}, materials: {}, selection: { type: 'member', role: 'through-wall' } });
    expect(m.handles.map((h) => h.id)).toContain('member:through-wall:origin');
  });

  test('an unknown selection is ignored', () => {
    expect(model(exampleDetail(), { selection: { type: 'member', role: 'nope' } }).handles).toEqual([]);
    expect(model(exampleDetail(), { selection: { type: 'region', index: 9 } }).handles).toEqual([]);
  });
});

describe('view box and ruler', () => {
  test('the view box contains every primitive point and the origin, with a margin', () => {
    const m = model();
    const vb = m.viewBox;
    for (const p of m.primitives) for (const pt of p.points) {
      expect(pt.x).toBeGreaterThanOrEqual(vb.x); expect(pt.x).toBeLessThanOrEqual(vb.x + vb.width);
      expect(pt.y).toBeGreaterThanOrEqual(vb.y); expect(pt.y).toBeLessThanOrEqual(vb.y + vb.height);
    }
    expect(0).toBeGreaterThanOrEqual(vb.x); expect(0).toBeLessThanOrEqual(vb.x + vb.width);
    expect(vb.width).toBeGreaterThan(m.bounds.max.x - m.bounds.min.x);
  });

  test('an empty drawing still has a usable view box', () => {
    const d = exampleDetail(); delete d.geometry;
    const m = buildCanvasModel(d, { profiles: {}, materials: {} });
    expect(m.viewBox.width).toBeGreaterThanOrEqual(0.5);
    expect(m.viewBox.height).toBeGreaterThanOrEqual(0.5);
  });

  test('the model is y-up: bounds are in detail space', () => {
    const m = model(setPlane(exampleDetail(), 'section'));
    expect(m.bounds.max.y).toBeGreaterThan(2);
  });

  test('ruler ticks cover the view box on both axes', () => {
    const m = model();
    const { x, y, step } = m.ruler;
    expect(step).toBeGreaterThan(0);
    expect(x[0]).toBeLessThanOrEqual(m.viewBox.x + step);
    expect(x.at(-1)).toBeGreaterThanOrEqual(m.viewBox.x + m.viewBox.width - step);
    expect(y.length).toBeGreaterThan(1);
  });
});

describe('rulerTicks', () => {
  test('uses 1, 2 or 5 times a power of ten', () => {
    for (const span of [0.07, 0.3, 0.9, 2.7, 13, 480]) {
      const { step } = rulerTicks(0, span, 8);
      const mantissa = step / 10 ** Math.floor(Math.log10(step));
      expect([1, 2, 5]).toContain(Math.round(mantissa * 1e6) / 1e6);
    }
  });
  test('ticks are multiples of the step and inside the range', () => {
    const { ticks, step } = rulerTicks(-0.33, 1.2, 8);
    for (const t of ticks) { expect(t).toBeGreaterThanOrEqual(-0.33 - 1e-9); expect(t).toBeLessThanOrEqual(1.2 + 1e-9); close(Math.round(t / step) * step, t, 9); }
    expect(ticks).toContain(0);
  });
  test('roughly the target count', () => {
    const n = rulerTicks(0, 2.7, 8).ticks.length;
    expect(n).toBeGreaterThanOrEqual(4); expect(n).toBeLessThanOrEqual(14);
  });
  test('a zero or negative span returns no ticks', () => {
    expect(rulerTicks(1, 1, 8).ticks).toEqual([]);
    expect(rulerTicks(2, 1, 8).ticks).toEqual([]);
  });
});

describe('pointInPolygon', () => {
  const sq = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const L = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 2 }, { x: 0, y: 2 }];
  test('inside, outside and on the boundary', () => {
    expect(pointInPolygon({ x: 0.5, y: 0.5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 1.5, y: 0.5 }, sq)).toBe(false);
    expect(pointInPolygon({ x: 1, y: 0.5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 0, y: 0 }, sq)).toBe(true);
  });
  test('concave polygon: the notch is outside', () => {
    expect(pointInPolygon({ x: 1.5, y: 1.5 }, L)).toBe(false);
    expect(pointInPolygon({ x: 0.5, y: 1.5 }, L)).toBe(true);
    expect(pointInPolygon({ x: 1.5, y: 0.5 }, L)).toBe(true);
  });
  test('works for either winding', () => {
    expect(pointInPolygon({ x: 0.5, y: 0.5 }, [...sq].reverse())).toBe(true);
  });
});

describe('hitTest', () => {
  test('a point in a region selects the region, even over a member layer', () => {
    const m = model();
    const region = m.primitives.find((p) => p.id === 'region:0');
    const c = region.points.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
    expect(hitTest(m, c)?.ref).toEqual({ type: 'region', index: 0 });
  });

  test('a point in a member layer selects that member and layer', () => {
    const m = model();
    const hit = hitTest(m, { x: 0, y: -0.07 });         // inside layer 2 of the through wall (y -0.132..-0.032)
    expect(hit.ref.type).toBe('member');
    expect(hit.ref.role).toBe('through-wall');
  });

  test('the later (upper) member wins where members overlap exactly', () => {
    const d = exampleDetail();
    d.members[1].placement = { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 }; // sits on the through wall
    d.members[1].extent = 'forward';
    d.members[1].role = 'second-wall';
    const m = buildCanvasModel(d, ctx());
    expect(hitTest(m, { x: 0, y: -0.07 })?.ref.role).toBe('second-wall');
  });

  test('a miss returns null', () => {
    expect(hitTest(model(), { x: 5, y: 5 })).toBeNull();
  });

  test('handles win over the shapes beneath them, within the tolerance', () => {
    const m = model(exampleDetail(), { selection: { type: 'region', index: 0 } });
    const h = m.handles[0];
    expect(hitTest(m, { x: h.x + 0.004, y: h.y }, 0.01)?.id).toBe(h.id);
    expect(hitTest(m, { x: h.x + 0.05, y: h.y }, 0.01)?.id).not.toBe(h.id);
  });

  test('the nearest handle wins when two are in range', () => {
    const m = model(exampleDetail(), { selection: { type: 'region', index: 0 } });
    const [a, b] = m.handles;
    const mid = { x: a.x * 0.8 + b.x * 0.2, y: a.y * 0.8 + b.y * 0.2 };
    expect(hitTest(m, mid, 1)?.id).toBe(a.id);
  });

  test('unselected things have no handles to hit', () => {
    const m = model();
    expect(hitTest(m, { x: 0.125, y: 0 }, 0.01)?.id ?? '').not.toMatch(/vertex|origin|rotate/);
  });

  test('results carry the id and ref of what was hit', () => {
    const hit = hitTest(model(), { x: 0.0, y: 0.0 });
    if (hit) { expect(typeof hit.id).toBe('string'); expect(hit.ref).toBeDefined(); }
  });
});

describe('view box with a clip box', () => {
  test('fits the unclipped zone, so the clip handles sit inside the view', () => {
    const doc = { ...exampleDetail(), clip: { x_max_m: 0.767, y_min_m: -0.673 } };
    const v = buildCanvasModel(doc, { profiles: { 'profile-cavity-250': readExample('profiles/profile-cavity-250.json') } }).viewBox;
    expect(v.x + v.width).toBeGreaterThan(0.767);
    expect(v.x + v.width).toBeLessThan(0.767 + 0.2);
    expect(v.y).toBeGreaterThan(-0.673 - 0.2);
    expect(v.y).toBeLessThan(-0.673);
  });
});

describe('reference member outline (#279)', () => {
  const wallProfile = {
    id: 'profile-wall', type: 'Profile', width: 0.2, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5,
    assembly: [
      { layer: 1, name: 'outer', material_id: 'mat-a', thickness: 0.1, function: 'finish' },
      { layer: 2, name: 'inner', material_id: 'mat-b', thickness: 0.1, function: 'structure' },
    ],
  };
  const doc = (draw) => ({
    id: 'detail-p', type: 'Detail', plane: 'plan', datum: { kind: 'storey', reference: 'elevation' },
    members: [
      { role: 'wall', kind: 'wall', profile_id: 'profile-wall', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 }, ...(draw === undefined ? {} : { draw }) },
      { role: 'cross', kind: 'wall', profile_id: 'profile-wall', placement: { offset_x_m: 0.1, offset_y_m: 0, rotation_deg: 90 } },
    ],
  });
  const build = (d) => buildCanvasModel(d, { profiles: { 'profile-wall': wallProfile }, materials: {} });

  test('the dashed outline of a reference member stops inside a drawn member', () => {
    const m = build(doc(false));
    const refs = m.primitives.filter((p) => p.reference);
    expect(refs.length).toBeGreaterThan(0);
    const cross = m.primitives.filter((p) => p.ref.role === 'cross');
    const xs = cross.flatMap((p) => p.points.map((q) => q.x)), ys = cross.flatMap((p) => p.points.map((q) => q.y));
    const [cx0, cx1, cy0, cy1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    expect(refs.some((p) => p.outline)).toBe(true);
    for (const p of refs) for (const pt of (p.outline ?? []).flat()) {
      expect(pt.x > cx0 + 1e-6 && pt.x < cx1 - 1e-6 && pt.y > cy0 + 1e-6 && pt.y < cy1 - 1e-6).toBe(false);
    }
  });

  test('a drawn member has no outline, and a reference alone is unclipped', () => {
    expect(build(doc()).primitives.every((p) => p.outline === undefined)).toBe(true);
    const d = doc(false); d.members = d.members.slice(0, 1);
    expect(build(d).primitives.every((p) => p.outline === undefined)).toBe(true);
  });
});
