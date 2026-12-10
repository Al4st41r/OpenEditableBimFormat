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
    // members a and b, both on p1 and both running diagonally, along neither wall, so direction does not tell them apart
    const detail = makeDetail({ members: [
      { role: 'a', kind: 'wall', profile_id: 'p1', placement: { rotation_deg: 45 } },
      { role: 'b', kind: 'wall', profile_id: 'p1', placement: { rotation_deg: 45 } },
    ] });
    const agree = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p1', top: { type: 'plane', height_at_start_m: 2.4, height_at_end_m: 2.4 } } }));
    expect(agree.tops.get('a').heightM).toBeCloseTo(2.4, 9);
    expect(agree.tops.get('b').heightM).toBeCloseTo(2.4, 9);
    expect(agree.tops.get('a').planes).toBeUndefined();   // they agree at the junction only: drawn level
    expect(agree.warnings[0]).toMatch(/drawn level/);
    const differ = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p1' } }));
    expect(differ.tops.size).toBe(0);
    expect(differ.warnings[0]).toMatch(/tops differ/);
  });

  test('two walls of one profile are told apart by the way each member runs from the junction (#274)', () => {
    const detail = makeDetail();   // members a (along detail x) and b (turned 90 degrees), both on p1
    const level = (h) => ({ type: 'plane', height_at_start_m: h, height_at_end_m: h });
    // element-a runs east from the junction (detail +x), element-b north (detail +y)
    const r = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p1', top: level(2.4) } }));
    expect(r.warnings).toEqual([]);
    expect(r.tops.get('a').elementId).toBe('element-a');
    expect(r.tops.get('a').planes[0].cx).toBeCloseTo(0.5, 9);   // element-a's own sloping top, not drawn level
    expect(r.tops.get('b').elementId).toBe('element-b');
    expect(r.tops.get('b').heightM).toBeCloseTo(2.4, 9);
    // element-b has no top: member b keeps its profile height, member a still takes element-a's top
    const one = memberTops(detail, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: level(3) }, 'element-b': { profile_id: 'p1' } }));
    expect(one.warnings).toEqual([]);
    expect(one.tops.get('a').heightM).toBeCloseTo(3, 9);
    expect(one.tops.has('b')).toBe(false);
    // an arm that ends at the origin only matches a wall leaving the junction that way: 'backward' along x runs west,
    // where no wall goes, so the member is ambiguous again
    const back = makeDetail({ members: [{ role: 'a', kind: 'wall', profile_id: 'p1', placement: {}, extent: 'backward' }] });
    const none = memberTops(back, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: level(3) }, 'element-b': { profile_id: 'p1', top: level(2.4) } }));
    expect(none.tops.size).toBe(0);
    expect(none.warnings[0]).toMatch(/tops differ/);
  });

  test('plan: the mitres between the walls, in detail space, with each wall\'s top (#274)', () => {
    const level = (h) => ({ type: 'plane', height_at_start_m: h, height_at_end_m: h });
    const r = memberTops(makeDetail(), makeJunction(), {
      ...ctxWith({ 'element-a': { profile_id: 'p1', top: level(3) }, 'element-b': { profile_id: 'p2' } }),
      profiles: { p1: { height_limit_m: 2.5 }, p2: { height_limit_m: 2.2 } },
    });
    const { J, list, walls } = r.mitres;
    expect(J.x).toBeCloseTo(0, 9);
    expect(J.y).toBeCloseTo(0, 9);
    // an L of east and north arms: split on the line through the origin at 45 degrees
    expect(list.map((s) => s.wall).sort()).toEqual(['element-a', 'element-b']);
    expect(list.every((s) => s.d1 === null && Math.abs(Math.abs(s.d0.x) - Math.SQRT1_2) < 1e-9 && Math.abs(s.d0.x - s.d0.y) < 1e-9)).toBe(true);
    expect(walls['element-a'].heightM).toBeCloseTo(3, 9);
    expect(walls['element-a'].standing).toBe(2.5);
    // a wall with no top stands at its profile's height, as the model gives it
    expect(walls['element-b'].heightM).toBeCloseTo(2.2, 9);
    // a section detail is not split: its regions take the nearest wall's top, the walls' paths given for that (#278)
    const sec = memberTops(makeDetail({ plane: 'section' }), makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: level(3) } })).mitres;
    expect(sec.list).toEqual([]);
    expect(Object.keys(sec.paths).sort()).toEqual(['element-a', 'element-b']);
    expect(sec.walls['element-a'].lines[0].c0).toBeCloseTo(3, 9);
    expect(sec.walls['element-b']).toBeUndefined();   // no top and no profile height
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

  test('plan: the top replaces the profile height limit, above or below it, and may pass the extrusion (#257)', () => {
    const detail = makeDetail({ members: [member], geometry: { extrusion_m: 3, regions: [] } });
    expect(memberPrisms(buildAxoModel(detail, { profiles }))[0].w1).toBeCloseTo(2.5, 9);
    expect(memberPrisms(buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 0.8 }]]) }))[0].w1).toBeCloseTo(0.8, 9);
    expect(memberPrisms(buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 2.8 }]]) }))[0].w1).toBeCloseTo(2.8, 9);
    expect(memberPrisms(buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 9 }]]) }))[0].w1).toBeCloseTo(9, 9);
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

describe('plan: a top that varies along the member (#253)', () => {
  const wall = {
    id: 'p1', type: 'Profile', width: 0.2, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5,
    assembly: [{ layer: 1, name: 'leaf', material_id: 'mat-a', thickness: 0.2, function: 'structure' }],
  };
  const profiles = new Map([['p1', wall]]);
  const member = { role: 'a', kind: 'wall', profile_id: 'p1', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } };
  const memberPrisms = (m) => m.prisms.filter((p) => p.kind === 'member');
  // extrusion 4: the member runs x = -2..2 in detail space
  const detail = makeDetail({ members: [member], geometry: { extrusion_m: 4, regions: [] } });
  const at = (t, x, y) => t.c0 + t.cx * x + t.cy * y;
  const withPlanes = (planes, heightM = at(planes[0], 0, 0)) => new Map([['a', { heightM, planes }]]);

  test('memberTops gives each plane as a function of detail x and y', () => {
    const d = makeDetail({ members: [{ role: 'a', kind: 'wall', profile_id: 'p1', placement: {} }] });
    let r = memberTops(d, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: along }, 'element-b': { profile_id: 'p2' } }));
    const [p] = r.tops.get('a').planes;
    expect(p.c0).toBeCloseTo(2.4, 9);
    expect(p.cx).toBeCloseTo(0.5, 9);   // detail +x runs east, along element-a
    expect(p.cy).toBeCloseTo(0, 9);
    // falls 1 m per metre north; detail +y is north (left of travel)
    const across = { type: 'plane', point: { x: 2, y: 3, z: 5 }, normal: { x: 0, y: 1, z: 1 }, boundary: [{ x: 2, y: 3 }, { x: 4, y: 3 }, { x: 4, y: 5 }] };
    r = memberTops(d, makeJunction(), ctxWith({ 'element-a': { profile_id: 'p1', top: across }, 'element-b': { profile_id: 'p2' } }));
    const [q] = r.tops.get('a').planes;
    expect([q.c0, q.cx, q.cy].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([2, 0, -1]);
    expect(q.boundary.map((b) => [Math.round(b.x * 1e9) / 1e9, Math.round(b.y * 1e9) / 1e9])).toEqual([[0, 0], [2, 0], [2, 2]]);
  });

  test('a top sloping along the member gives one prism whose top differs by slope times length at its ends', () => {
    const plane = { c0: 2.4, cx: 0.5, cy: 0 };
    const m = buildAxoModel(detail, { profiles, memberTops: withPlanes([plane]) });
    const [p] = memberPrisms(m);
    expect(memberPrisms(m)).toHaveLength(1);
    expect(p.id).toBe('item-0');
    expect(p.topPlane).toEqual(plane);
    const xs = p.points.map((q) => q.x);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    expect(x1 - x0).toBeCloseTo(4, 9);
    expect(at(p.topPlane, x1, 0) - at(p.topPlane, x0, 0)).toBeCloseTo(0.5 * 4, 9);
    expect(p.w0).toBe(0);
    expect(p.w1).toBeCloseTo(at(plane, x1, 0), 9);
  });

  test('a ridge splits the member into two prisms, one under each plane', () => {
    const rise = { c0: 2, cx: 0.5, cy: 0 }, fall = { c0: 2, cx: -0.5, cy: 0 };
    const m = buildAxoModel(detail, { profiles, memberTops: withPlanes([rise, fall]) });
    const ps = memberPrisms(m);
    expect(ps).toHaveLength(2);
    expect(ps.map((p) => p.id)).toEqual(['item-0', 'item-0.1']);
    // the rising plane is the lower west of the ridge (x < 0)
    const west = ps.find((p) => p.topPlane.cx === 0.5);
    const east = ps.find((p) => p.topPlane.cx === -0.5);
    expect(Math.max(...west.points.map((q) => q.x))).toBeCloseTo(0, 9);
    expect(Math.min(...east.points.map((q) => q.x))).toBeCloseTo(0, 9);
    expect(west.w1).toBeCloseTo(2, 9);
    expect(east.w1).toBeCloseTo(2, 9);
  });

  test('a top sloping across the member but level along it', () => {
    const plane = { c0: 2, cx: 0, cy: 1 };
    const [p, ...rest] = memberPrisms(buildAxoModel(detail, { profiles, memberTops: withPlanes([plane]) }));
    expect(rest).toHaveLength(0);
    expect(p.topPlane).toEqual(plane);
    const ys = p.points.map((q) => q.y);
    expect(p.w1).toBeCloseTo(2 + Math.max(...ys), 9);
    const xs = p.points.map((q) => q.x);
    expect(at(p.topPlane, Math.min(...xs), ys[0])).toBeCloseTo(at(p.topPlane, Math.max(...xs), ys[0]), 9);
  });

  test('a level top gives the same prisms as a height alone; no top leaves the member as before', () => {
    const level = buildAxoModel(detail, { profiles, memberTops: withPlanes([{ c0: 1.7, cx: 0, cy: 0 }]) });
    const height = buildAxoModel(detail, { profiles, memberTops: new Map([['a', { heightM: 1.7 }]]) });
    expect(level.prisms).toEqual(height.prisms);
    const none = memberPrisms(buildAxoModel(detail, { profiles }));
    expect(none).toHaveLength(1);
    expect(none[0].topPlane).toBeUndefined();
    expect(none[0].w1).toBeCloseTo(2.5, 9);
  });

  test('a top that falls through the datum is cut there; one that rises past the extrusion is followed above it (#257)', () => {
    let ps = memberPrisms(buildAxoModel(detail, { profiles, memberTops: withPlanes([{ c0: 0, cx: 1, cy: 0 }]) }));
    expect(ps).toHaveLength(1);
    expect(Math.min(...ps[0].points.map((q) => q.x))).toBeCloseTo(0, 9);
    expect(ps[0].w1).toBeCloseTo(2, 9);
    ps = memberPrisms(buildAxoModel(detail, { profiles, memberTops: withPlanes([{ c0: 3, cx: 1, cy: 0 }]) }));
    expect(ps).toHaveLength(1);
    expect(ps[0].topPlane).toEqual({ c0: 3, cx: 1, cy: 0 });
    expect(ps[0].w1).toBeCloseTo(5, 9);   // the top at x = 2, above the extrusion (4)
    const gone = buildAxoModel(detail, { profiles, memberTops: withPlanes([{ c0: -3, cx: 0.5, cy: 0 }]) });
    expect(memberPrisms(gone)).toHaveLength(0);
    expect(gone.warnings.join()).toMatch(/at or below the datum/);
  });

  test('brick courses are laid to the highest point of the top and cut by it', () => {
    const coursed = { ...member, layer_units: [{ layer: 1, depth_m: 0.215, repeat_m: 0.225, course_m: 0.075, height_m: 0.065, material_id: 'mat-a' }] };
    const d = makeDetail({ members: [coursed], geometry: { extrusion_m: 4, regions: [] } });
    const plane = { c0: 1, cx: 0.25, cy: 0 };   // 0.5 at x = -2, 1.5 at x = 2
    const ps = memberPrisms(buildAxoModel(d, { profiles, memberTops: withPlanes([plane]) }));
    expect(Math.max(...ps.map((p) => p.w1))).toBeGreaterThan(1.4);
    for (const p of ps) {
      for (const q of p.points) expect(p.w0).toBeLessThanOrEqual(at(plane, q.x, q.y) + 1e-9);
      if (p.topPlane) expect(p.w1).toBeCloseTo(Math.max(...p.points.map((q) => at(plane, q.x, q.y))), 9);
    }
    // no course stands at the low end above the top there
    const lowEnd = ps.filter((p) => Math.max(...p.points.map((q) => q.x)) < -1.8);
    expect(Math.max(...lowEnd.map((p) => p.w1))).toBeLessThanOrEqual(at(plane, -1.8, 0) + 1e-9);
  });

  test('a bounded plane cuts only inside its boundary', () => {
    const bounded = { c0: 1, cx: 0, cy: 0, boundary: [{ x: 0, y: -1 }, { x: 3, y: -1 }, { x: 3, y: 1 }, { x: 0, y: 1 }] };
    const ps = memberPrisms(buildAxoModel(detail, { profiles, memberTops: withPlanes([bounded], 2.5) }));
    const east = ps.filter((p) => Math.min(...p.points.map((q) => q.x)) > -1e-9);
    const west = ps.filter((p) => Math.max(...p.points.map((q) => q.x)) < 1e-9);
    expect(east.length + west.length).toBe(ps.length);
    expect(Math.max(...east.map((p) => p.w1))).toBeCloseTo(1, 9);
    expect(Math.max(...west.map((p) => p.w1))).toBeCloseTo(2.5, 9);   // the profile's height where no plane applies
  });

  test('a bounded plane above the profile height raises the member inside its boundary (#253)', () => {
    const bounded = { c0: 2.8, cx: 0, cy: 0, boundary: [{ x: 0, y: -1 }, { x: 3, y: -1 }, { x: 3, y: 1 }, { x: 0, y: 1 }] };
    const ps = memberPrisms(buildAxoModel(detail, { profiles, memberTops: withPlanes([bounded], 2.5) }));
    const east = ps.filter((p) => Math.min(...p.points.map((q) => q.x)) > -1e-9);
    const west = ps.filter((p) => Math.max(...p.points.map((q) => q.x)) < 1e-9);
    expect(east.length + west.length).toBe(ps.length);
    expect(Math.max(...east.map((p) => p.w1))).toBeCloseTo(2.8, 9);
    expect(Math.max(...west.map((p) => p.w1))).toBeCloseTo(2.5, 9);
  });
});
