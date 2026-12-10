// #279: a member's own length_m, and layer_ends on a face-aligned slab in a section
import { describe, test, expect } from 'vitest';
import { buildMemberShapes } from './memberShapes.js';
import { validateDetail } from './detailValidate.js';
import { serializeDetail } from './detailSerializer.js';
import * as D from './detailDocument.js';
import { makeDetail } from '../detail/fixtures.js';

const slab = {
  id: 'p-floor', profile_type: 'slab', alignment: 'top-face', width: 1, origin: { x: 0.5, y: 0 },
  assembly: [
    { layer: 1, material_id: 'm-finish', thickness: 0.02 },
    { layer: 2, material_id: 'm-clt', thickness: 0.14 },
    { layer: 3, material_id: 'm-lining', thickness: 0.015 },
  ],
};
const wall = { id: 'p-wall', profile_type: 'wall', alignment: 'center', width: 0.2, origin: { x: 0.1, y: 0 }, assembly: [{ layer: 1, material_id: 'm-block', thickness: 0.2 }] };
const xs = (shape) => shape.points.map((p) => p.x);
const span = (shape) => [Math.min(...xs(shape)), Math.max(...xs(shape))].map((v) => +v.toFixed(6));
const floor = (extra) => ({ role: 'floor', kind: 'slab', profile_id: 'p-floor', placement: { offset_x_m: 0.3, offset_y_m: 0, rotation_deg: 0 }, ...extra });

describe('length_m on a face-aligned slab in a section (#279)', () => {
  test('without it the strip is the profile width about its origin, as before', () => {
    const { shapes } = buildMemberShapes(floor(), slab, { plane: 'section' });
    for (const s of shapes) expect(span(s)).toEqual([-0.2, 0.8]);
  });

  test('forward runs the strip length_m from the insertion point', () => {
    const { shapes } = buildMemberShapes(floor({ extent: 'forward', length_m: 0.6 }), slab, { plane: 'section' });
    expect(shapes).toHaveLength(3);
    for (const s of shapes) expect(span(s)).toEqual([0.3, 0.9]);
  });

  test('backward arrives at the insertion point; centred sits about it', () => {
    for (const s of buildMemberShapes(floor({ extent: 'backward', length_m: 0.6 }), slab, { plane: 'section' }).shapes) expect(span(s)).toEqual([-0.3, 0.3]);
    for (const s of buildMemberShapes(floor({ length_m: 0.6 }), slab, { plane: 'section' }).shapes) expect(span(s)).toEqual([0, 0.6]);
  });

  test('layer_ends trims a band at its near end (a lining stopping at a beam) and its far end', () => {
    const m = floor({ extent: 'forward', length_m: 0.6, layer_ends: [{ layer: 3, near_m: -0.2 }, { layer: 1, far_m: -0.1 }] });
    const byKey = new Map(buildMemberShapes(m, slab, { plane: 'section' }).shapes.map((s) => [s.key, span(s)]));
    expect(byKey.get(1)).toEqual([0.3, 0.8]);
    expect(byKey.get(2)).toEqual([0.3, 0.9]);
    expect(byKey.get(3)).toEqual([0.5, 0.9]);
  });

  test('on a backward strip the near end is the insertion point', () => {
    const m = floor({ extent: 'backward', length_m: 0.6, layer_ends: [{ layer: 3, near_m: -0.2 }] });
    const s = buildMemberShapes(m, slab, { plane: 'section' }).shapes.find((x) => x.key === 3);
    expect(span(s)).toEqual([-0.3, 0.1]);
  });

  test('a wall in a section ignores length_m; in a plan it sets the run', () => {
    const w = { role: 'wall', kind: 'wall', profile_id: 'p-wall', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 }, length_m: 2 };
    const sec = buildMemberShapes(w, wall, { plane: 'section' });
    expect(sec.bounds.max.y - sec.bounds.min.y).toBeCloseTo(2.7);
    const plan = buildMemberShapes({ ...w, extent: 'forward' }, wall, { plane: 'plan', length: 0.6 });
    expect(plan.bounds.max.x - plan.bounds.min.x).toBeCloseTo(2);
  });
});

describe('length_m in the detail document (#279)', () => {
  test('the validator accepts a positive length and rejects others', () => {
    const ok = makeDetail();
    ok.members[0].length_m = 0.6;
    expect(validateDetail(ok).filter((e) => e.path?.includes('length_m'))).toEqual([]);
    for (const bad of [0, -1, 'x']) {
      const d = makeDetail();
      d.members[0].length_m = bad;
      expect(validateDetail(d).some((e) => e.path === 'members[0].length_m')).toBe(true);
    }
  });

  test('setMemberLength sets and clears it, and the serialiser writes it after extent', () => {
    const d0 = makeDetail();
    const role = d0.members[0].role;
    const d1 = D.setMemberLength(D.setMemberExtent(d0, role, 'forward'), role, 0.617);
    expect(d1.members[0].length_m).toBe(0.617);
    const keys = Object.keys(serializeDetail(d1).members[0]);
    expect(keys.indexOf('length_m')).toBe(keys.indexOf('extent') + 1);
    expect(D.setMemberLength(d1, role, null).members[0].length_m).toBeUndefined();
    expect(() => D.setMemberLength(d0, role, 0)).toThrow();
  });
});
