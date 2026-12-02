import { describe, test, expect } from 'vitest';
import { buildCanvasModel } from './canvasModel.js';
import { detailToDxf } from './dxfExport.js';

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
    expect(layers(m).map((p) => p.id)).toEqual(layers(plain).map((p) => p.id));
    for (const p of layers(m)) {
      for (const q of p.points) expect(q.y).toBeLessThanOrEqual(0.8 + 0.5 * q.x + 1e-9);
    }
    const [outer, inner] = layers(m);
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
