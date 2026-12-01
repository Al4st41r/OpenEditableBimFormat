import { describe, test, expect } from 'vitest';
import { junctionForDetail, memberTops, clipBelowLine, topsKey } from './memberTops.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { drawRole } from '../detail-review/detailSvg.js';
import { GRID, MODEL, makeDetail, makeJunction } from './fixtures.js';

// Junction at grid (2, 3) on storey-ff (z = 3). element-a runs east from it, element-b north; both stand at z = 3.
const paths = {
  'element-a': [{ x: 2, y: 3, z: 3 }, { x: 8, y: 3, z: 3 }],
  'element-b': [{ x: 2, y: 3, z: 3 }, { x: 2, y: 7, z: 3 }],
};
const along = { type: 'plane', height_at_start_m: 2.4, height_at_end_m: 5.4 };   // rises 0.5 m per metre east
const ctxWith = (elements) => ({ elements, elementPaths: paths, grids: [GRID], model: MODEL });

describe('junctionForDetail', () => {
  const js = [makeJunction('j1'), makeJunction('j2'), makeJunction('j3', { detail_id: 'other' })];
  test('the chosen junction when it uses the detail', () => {
    expect(junctionForDetail('detail-box', js, 'j2').id).toBe('j2');
  });
  test('the only junction that uses the detail when none is chosen', () => {
    expect(junctionForDetail('other', js).id).toBe('j3');
    expect(junctionForDetail('other', js, 'j1').id).toBe('j3');
  });
  test('none when several use it and none is chosen', () => {
    expect(junctionForDetail('detail-box', js)).toBeNull();
    expect(junctionForDetail('detail-box', undefined)).toBeNull();
  });
});

describe('memberTops', () => {
  test('nothing without a junction or without a top', () => {
    const detail = makeDetail();
    expect(memberTops(detail, null, {}).tops.size).toBe(0);
    const r = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1' }, 'element-b': { profile_id: 'p1' } }));
    expect(r.tops.size).toBe(0);
    expect(r.warnings).toEqual([]);
  });

  test('plan: the height of the top above the datum at the junction', () => {
    const detail = makeDetail({ members: [
      { role: 'a', kind: 'wall', profile_id: 'p1', placement: {} },
      { role: 'b', kind: 'wall', profile_id: 'p2', placement: {} },
    ] });
    const r = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p2' } }));
    expect(r.tops.get('a').heightM).toBeCloseTo(2.4, 9);
    expect(r.tops.get('a').elementId).toBe('element-a');
    expect(r.tops.has('b')).toBe(false);   // element-b has no top
    expect(r.junctionId).toBe('junction-1');
  });

  test('plan: the lowest of several planes wins', () => {
    const detail = makeDetail({ members: [{ role: 'a', kind: 'wall', profile_id: 'p1', placement: {} }] });
    const top = [along, { type: 'plane', point: { x: 0, y: 0, z: 4.9 }, normal: { x: 0, y: 0, z: 1 } }];
    const r = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top }, 'element-b': { profile_id: 'p2' } }));
    expect(r.tops.get('a').heightM).toBeCloseTo(1.9, 9);
  });

  test('section: a top level across the wall is a level line; one sloping across it is a sloping line', () => {
    const detail = makeDetail({ plane: 'section', members: [{ role: 'a', kind: 'wall', profile_id: 'p1', placement: {} }] });
    let r = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p2' } }));
    expect(r.tops.get('a').lines).toHaveLength(1);
    expect(r.tops.get('a').lines[0].c0).toBeCloseTo(2.4, 9);
    expect(r.tops.get('a').lines[0].c1).toBeCloseTo(0, 9);
    // falls 1 m per metre north: detail +x is to the right of travel (south), so the line rises to +x
    const across = { type: 'plane', point: { x: 2, y: 3, z: 5 }, normal: { x: 0, y: 1, z: 1 } };
    r = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: across }, 'element-b': { profile_id: 'p2' } }));
    expect(r.tops.get('a').lines[0].c0).toBeCloseTo(2, 9);
    expect(r.tops.get('a').lines[0].c1).toBeCloseTo(1, 9);
  });

  test('a member that could be either of two walls takes their top only when the tops agree', () => {
    const detail = makeDetail();   // members a and b, both on p1
    const agree = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p1', top: { type: 'plane', height_at_start_m: 2.4, height_at_end_m: 2.4 } } }));
    expect(agree.tops.get('a').heightM).toBeCloseTo(2.4, 9);
    expect(agree.tops.get('b').heightM).toBeCloseTo(2.4, 9);
    const differ = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p1' } }));
    expect(differ.tops.size).toBe(0);
    expect(differ.warnings[0]).toMatch(/tops differ/);
  });

  test('a junction that cannot be placed gives no tops and a warning', () => {
    const r = memberTops(makeDetail(), makeJunction('j', { location: undefined }), ctxWith({ 'element-a': { profile_id: 'p1', top: along } }));
    expect(r.tops.size).toBe(0);
    expect(r.warnings[0]).toMatch(/no location/);
  });

  test('levels from the detail editor context stand in for model.json', () => {
    const detail = makeDetail({ members: [{ role: 'a', kind: 'wall', profile_id: 'p1', placement: {} }] });
    const r = memberTops(detail, makeJunction(), {
      elements: { 'element-a': { profile_id: 'p1', top: along } }, elementPaths: new Map(Object.entries(paths)), grids: [GRID],
      levels: [{ id: 'storey-ff', elevation: 3 }],
    });
    expect(r.tops.get('a').heightM).toBeCloseTo(2.4, 9);
  });
});

describe('clipBelowLine', () => {
  const sq = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 2 }, { x: 0, y: 2 }];
  test('keeps the part below a sloping line', () => {
    const out = clipBelowLine(sq, { c0: 1, c1: 0.5 });
    const ys = (x) => out.filter((p) => Math.abs(p.x - x) < 1e-12).map((p) => p.y).sort();
    expect(ys(0)).toEqual([0, 1]);
    expect(ys(1)).toEqual([0, 1.5]);
  });
  test('whole when below, nothing when above', () => {
    expect(clipBelowLine(sq, { c0: 5, c1: 0 })).toHaveLength(4);
    expect(clipBelowLine(sq, { c0: -1, c1: 0 })).toEqual([]);
  });
});

test('topsKey is stable in member order and empty without tops', () => {
  expect(topsKey(null)).toBe('');
  expect(topsKey(new Map())).toBe('');
  expect(topsKey(new Map([['b', { heightM: 1 }], ['a', { heightM: 2 }]]))).toBe(topsKey(new Map([['a', { heightM: 2 }], ['b', { heightM: 1 }]])));
});

describe('buildAxoModel draws a wall to its top (#222)', () => {
  const wall = {
    id: 'p1', type: 'Profile', width: 0.2, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5,
    assembly: [{ layer: 1, name: 'leaf', material_id: 'mat-a', thickness: 0.2, function: 'structure' }],
  };
  const profiles = new Map([['p1', wall]]);
  const member = { role: 'a', kind: 'wall', profile_id: 'p1', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } };
  const memberPrisms = (m) => m.prisms.filter((p) => p.kind === 'member');

  test('plan: the top replaces the profile height limit, above or below it, within the extrusion', () => {
    const detail = makeDetail({ members: [member], geometry: { extrusion_m: 3, regions: [] } });
    expect(memberPrisms(buildAxoModel(detail, { profiles }))[0].w1).toBeCloseTo(2.5, 9);
    expect(memberPrisms(buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 0.8 }]]) }))[0].w1).toBeCloseTo(0.8, 9);
    expect(memberPrisms(buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 2.8 }]]) }))[0].w1).toBeCloseTo(2.8, 9);
    expect(memberPrisms(buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 9 }]]) }))[0].w1).toBeCloseTo(3, 9);
  });

  test('plan: a wall whose top is below the cut height is seen, not cut', () => {
    const detail = makeDetail({ members: [member], cut_height_m: 1, geometry: { extrusion_m: 3, regions: [] } });
    const cut = buildAxoModel(detail, { profiles });
    expect(drawRole(memberPrisms(cut)[0], 'plan', cut.cutHeight)).toBe('cut');
    const low = buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 0.8 }]]) });
    expect(drawRole(memberPrisms(low)[0], 'plan', low.cutHeight)).toBe('seen');
  });

  test('plan: a top at or below the datum leaves the member out with a warning', () => {
    const detail = makeDetail({ members: [member], geometry: { extrusion_m: 3, regions: [] } });
    const m = buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: -0.1 }]]) });
    expect(memberPrisms(m)).toHaveLength(0);
    expect(m.warnings.join()).toMatch(/at or below the datum/);
  });

  test('plan: brick courses stop at the top', () => {
    const coursed = { ...member, layer_units: [{ layer: 1, depth_m: 0.215, repeat_m: 0.225, course_m: 0.075, height_m: 0.065, material_id: 'mat-a' }] };
    const detail = makeDetail({ members: [coursed], geometry: { extrusion_m: 3, regions: [] } });
    const m = buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 0.5 }]]) });
    expect(memberPrisms(m).length).toBeGreaterThan(0);
    const w1 = Math.max(...memberPrisms(m).map((p) => p.w1));
    expect(w1).toBeLessThanOrEqual(0.5 + 1e-9);
    expect(w1).toBeGreaterThan(0.4);
    expect(Math.max(...memberPrisms(buildAxoModel(detail, { profiles })).map((p) => p.w1))).toBeGreaterThan(2);
  });

  test('section: the wall is cut along the top line, which may slope across it', () => {
    const detail = makeDetail({ plane: 'section', members: [member], geometry: { extrusion_m: 1, regions: [{ material_id: 'mat-a', vertices: [{ x: -0.5, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 3 }, { x: -0.5, y: 3 }] }] } });
    const before = memberPrisms(buildAxoModel(detail, { profiles }))[0];
    expect(Math.max(...before.points.map((p) => p.y))).toBeCloseTo(3.15, 9);
    const m = buildAxoModel(detail, { profiles, memberTops: new Map([['a', { lines: [{ c0: 2, c1: 1 }] }]]) });
    const pts = memberPrisms(m)[0].points;
    const topAt = (x) => Math.max(...pts.filter((p) => Math.abs(p.x - x) < 1e-9).map((p) => p.y));
    expect(topAt(-0.1)).toBeCloseTo(1.9, 9);
    expect(topAt(0.1)).toBeCloseTo(2.1, 9);
  });

  test('section: a wall wholly above the top is left out', () => {
    const detail = makeDetail({ plane: 'section', members: [member], geometry: { extrusion_m: 1, regions: [] } });
    const m = buildAxoModel(detail, { profiles, memberTops: new Map([['a', { lines: [{ c0: -5, c1: 0 }] }]]) });
    expect(memberPrisms(m)).toHaveLength(0);
  });
});
