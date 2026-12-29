import { describe, test, expect } from 'vitest';
import { buildCanvasModel } from './canvasModel.js';
import { detailToDxf } from './dxfExport.js';
import { runPositionFromPoint } from './memberShapes.js';
import { loadDetailContext } from './detailStore.js';
import { junctionForDetail, memberTops } from '../detail/memberTops.js';
import { makeFsAdapter } from './testUtils.js';

// A two-band wall 0.2 m thick and 1 m high, centred on its origin
const PROFILE = {
  id: 'p-wall', width: 0.2, height: 1.0, origin: { x: 0.1, y: 0 },
  assembly: [
    { layer: 1, name: 'outer', type: 'band', thickness: 0.1, material_id: 'm1', function: 'structure' },
    { layer: 2, name: 'inner', type: 'band', thickness: 0.1, material_id: 'm2', function: 'structure' },
  ],
};
const doc = (plane = 'section') => ({
  id: 'd', type: 'Detail', plane,
  members: [{ role: 'wall', kind: 'wall', profile_id: 'p-wall', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } }],
  geometry: { extrusion_m: 1, regions: [] },
});
const build = (d, memberTops) => buildCanvasModel(d, { profiles: { 'p-wall': PROFILE }, ...(memberTops ? { memberTops } : {}) });
const layers = (m) => m.primitives.filter((p) => p.kind === 'member-layer');
const byId = (m, i) => m.primitives.find((p) => p.id === `member:wall:layer:${i}`);   // list order is paint order (#374)
const maxY = (p) => Math.max(...p.points.map((q) => q.y));

describe('section canvas against a wall top (#253)', () => {
  test('without tops the member stands at its profile height', () => {
    const m = build(doc());
    expect(layers(m)).toHaveLength(2);
    for (const p of layers(m)) expect(maxY(p)).toBeCloseTo(1.0, 9);
  });

  test('a sloping top line clips each layer below it, ids unchanged', () => {
    const plain = build(doc());
    // y = 0.8 + 0.5 x: 0.75 at the left face (x = -0.1), 0.85 at the right face (x = 0.1)
    const m = build(doc(), new Map([['wall', { elementId: 'e', lines: [{ c0: 0.8, c1: 0.5 }] }]]));
    expect(layers(m).map((p) => p.id).sort()).toEqual(layers(plain).map((p) => p.id).sort());
    for (const p of layers(m)) {
      for (const q of p.points) expect(q.y).toBeLessThanOrEqual(0.8 + 0.5 * q.x + 1e-9);
    }
    const [outer, inner] = [byId(m, 0), byId(m, 1)];
    expect(maxY(outer)).toBeCloseTo(0.8, 9);    // x from -0.1 to 0: highest at x = 0
    expect(maxY(inner)).toBeCloseTo(0.85, 9);   // x from 0 to 0.1
  });

  test('a top above the profile height draws the member up to it', () => {
    const m = build(doc(), new Map([['wall', { elementId: 'e', lines: [{ c0: 2.4, c1: 0 }] }]]));
    for (const p of layers(m)) expect(maxY(p)).toBeCloseTo(2.4, 9);
    expect(m.bounds.max.y).toBeCloseTo(2.4, 9);
  });

  test('the lowest of several lines wins', () => {
    const m = build(doc(), new Map([['wall', { elementId: 'e', lines: [{ c0: 2.0, c1: 0 }, { c0: 0.6, c1: 0 }] }]]));
    for (const p of layers(m)) expect(maxY(p)).toBeCloseTo(0.6, 9);
  });

  test('a layer wholly above the top is dropped', () => {
    // the top falls steeply: below the base under the inner layer (x > 0)
    const m = build(doc(), new Map([['wall', { elementId: 'e', lines: [{ c0: -0.05, c1: -20 }] }]]));
    expect(layers(m).map((p) => p.id)).toEqual(['member:wall:layer:0']);
  });

  test('a plan detail is not changed by the tops', () => {
    const plain = build(doc('plan'));
    const m = build(doc('plan'), new Map([['wall', { elementId: 'e', heightM: 0.5 }]]));
    expect(m.primitives).toEqual(plain.primitives);
  });

  test('the DXF export takes the same tops', () => {
    const tops = new Map([['wall', { elementId: 'e', lines: [{ c0: 2.4, c1: 0 }] }]]);
    expect(detailToDxf(doc(), { profiles: { 'p-wall': PROFILE }, memberTops: tops })).toContain('\n2400\n');
    expect(detailToDxf(doc(), { profiles: { 'p-wall': PROFILE } })).not.toContain('\n2400\n');
  });
});

// The selected member's handles (#257)
const handlesOf = (m, kind) => m.handles.filter((h) => h.kind === kind);
const buildSel = (d, memberTops) => buildCanvasModel(d, { profiles: { 'p-wall': PROFILE }, selection: { type: 'member', role: 'wall' }, ...(memberTops ? { memberTops } : {}) });
/** What a layer-end drag to `point` stores (as canvasController does). */
const dragTo = (h, point) => (h.which === 'near' ? h.ref.run.base - runPositionFromPoint(h.ref.run, point) : runPositionFromPoint(h.ref.run, point) - h.ref.run.base);

describe('section handles against a wall top (#257)', () => {
  const level = (c0) => new Map([['wall', { elementId: 'e', lines: [{ c0, c1: 0 }] }]]);

  test('without tops the far handles sit at the profile height', () => {
    const m = buildSel(doc());
    const far = handlesOf(m, 'layer-end').filter((h) => h.which === 'far');
    expect(far).toHaveLength(2);
    for (const h of far) expect(h.y).toBeCloseTo(1.0, 9);
    for (const h of handlesOf(m, 'layer-start')) expect(h.y).toBeCloseTo(0.5, 9);
  });

  test('a raised top: the far handles sit at the top, the start handles half way up, the near handles at the base', () => {
    const m = buildSel(doc(), level(2.4));
    const ends = handlesOf(m, 'layer-end');
    expect(ends).toHaveLength(4);
    for (const h of ends) expect(h.y).toBeCloseTo(h.which === 'far' ? 2.4 : 0, 9);
    for (const h of handlesOf(m, 'layer-start')) expect(h.y).toBeCloseTo(1.2, 9);
    // the ids are the same as without tops
    expect(m.handles.map((h) => h.id)).toEqual(buildSel(doc()).handles.map((h) => h.id));
  });

  test('a raised top: dragging a far handle still edits far_m by the distance dragged', () => {
    const far = handlesOf(buildSel(doc(), level(2.4)), 'layer-end').filter((h) => h.which === 'far');
    for (const h of far) {
      expect(dragTo(h, { x: h.x, y: h.y })).toBeCloseTo(0, 9);
      expect(dragTo(h, { x: h.x, y: h.y - 0.3 })).toBeCloseTo(-0.3, 9);
    }
    const near = handlesOf(buildSel(doc(), level(2.4)), 'layer-end').find((h) => h.which === 'near');
    expect(dragTo(near, { x: near.x, y: -0.1 })).toBeCloseTo(0.1, 9);
  });

  test('a sloping top: each far handle sits on the line over its layer', () => {
    // y = 0.8 + 0.5 x; the layers' centres are at x = -0.05 and 0.05
    const m = buildSel(doc(), new Map([['wall', { elementId: 'e', lines: [{ c0: 0.8, c1: 0.5 }] }]]));
    const far = handlesOf(m, 'layer-end').filter((h) => h.which === 'far');
    expect(far.map((h) => h.x)).toEqual([expect.closeTo(-0.05, 9), expect.closeTo(0.05, 9)]);
    expect(far.map((h) => h.y)).toEqual([expect.closeTo(0.775, 9), expect.closeTo(0.825, 9)]);
    for (const h of far) expect(dragTo(h, { x: h.x, y: h.y })).toBeCloseTo(0, 9);
  });

  test('a layer stopped short of a raised top keeps its far handle at its drawn end, with its far_m', () => {
    const d = doc();
    d.members[0].layer_ends = [{ layer: 1, far_m: -0.5 }];
    const m = buildSel(d, level(2.4));
    const [outer, inner] = handlesOf(m, 'layer-end').filter((h) => h.which === 'far');
    const drawnTop = maxY(byId(m, 0));
    expect(drawnTop).toBeLessThan(2.4);
    expect(outer.y).toBeCloseTo(drawnTop, 9);
    expect(dragTo(outer, { x: outer.x, y: outer.y })).toBeCloseTo(-0.5, 9);
    expect(inner.y).toBeCloseTo(2.4, 9);
  });

  test('a plan detail keeps its handles', () => {
    const m = buildCanvasModel(doc('plan'), { profiles: { 'p-wall': PROFILE }, selection: { type: 'member', role: 'wall' }, memberTops: level(2.4) });
    expect(m.handles).toEqual(buildCanvasModel(doc('plan'), { profiles: { 'p-wall': PROFILE }, selection: { type: 'member', role: 'wall' } }).handles);
  });
});

describe('the editor bundle context resolves a bottom datum (#257)', () => {
  // Both ground-floor walls at the south-west corner get a level top 2.4 m above the storey; a section detail whose
  // datum is the bottom of the ground slab (0.15 m thick) is shown against that junction.
  const top = { type: 'plane', height_at_start_m: 2.4, height_at_end_m: 2.4 };
  const adapter = () => {
    const a = makeFsAdapter();
    const read = a.readJson;
    a.readJson = async (p) => {
      const d = await read(p);
      if (p === 'elements/element-wall-south-gf.json' || p === 'elements/element-wall-west-gf.json') d.top = top;
      if (p === 'junctions/junction-sw-corner.json') d.detail_id = 'detail-bottom';
      return d;
    };
    return a;
  };
  const detail = {
    id: 'detail-bottom', type: 'Detail', plane: 'section', datum: { kind: 'storey', reference: 'bottom' },
    members: [{ role: 'wall', kind: 'wall', profile_id: 'profile-cavity-250', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } }],
    geometry: { extrusion_m: 1, regions: [] },
  };

  test('the context carries the slabs', async () => {
    const ctx = await loadDetailContext(makeFsAdapter());
    expect(ctx.slabs.map((s) => s.id)).toEqual(['slab-gf']);
    expect(ctx.warnings).toEqual([]);
  });

  test('the walls\' tops are found, measured from the slab bottom, and the canvas draws to them', async () => {
    const ctx = await loadDetailContext(adapter());
    const junction = junctionForDetail(detail.id, ctx.junctions);
    expect(junction.id).toBe('junction-sw-corner');
    const r = memberTops(detail, junction, ctx);
    expect(r.warnings).toEqual([]);
    expect(r.tops.get('wall').lines[0].c0).toBeCloseTo(2.55, 9);
    // without the slabs (the context before #257) nothing can be placed
    const none = memberTops(detail, junction, { ...ctx, slabs: undefined });
    expect(none.tops.size).toBe(0);
    expect(none.warnings[0]).toMatch(/bottom/);

    const m = buildCanvasModel(detail, { profiles: ctx.profiles, memberTops: r.tops, selection: { type: 'member', role: 'wall' } });
    for (const p of layers(m)) expect(maxY(p)).toBeCloseTo(2.55, 9);
    for (const h of handlesOf(m, 'layer-end').filter((x) => x.which === 'far')) expect(h.y).toBeCloseTo(2.55, 9);
  });
});
