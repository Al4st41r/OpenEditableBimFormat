// A plan region is cut at the top of the wall it lies in (#266).
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildAxoModel } from './detailAxo.js';
import { drawRole } from '../detail-review/detailSvg.js';

// A wall 0.2 m thick along x, centred on y = 0: in plan its shapes run x -1.35..1.35 (the extrusion), y -0.1..0.1.
const wallProfile = {
  id: 'profile-wall', type: 'Profile', width: 0.2, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5,
  assembly: [
    { layer: 1, name: 'outer', material_id: 'mat-a', thickness: 0.1, function: 'finish' },
    { layer: 2, name: 'inner', material_id: 'mat-b', thickness: 0.1, function: 'structure' },
  ],
};
const profiles = new Map([[wallProfile.id, wallProfile]]);
const region = (mat, x0, x1, y0, y1) => ({
  material_id: mat,
  vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
});
const plan = (regions, members = [{ role: 'wall', kind: 'wall', profile_id: 'profile-wall', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } }]) => ({
  id: 'detail-p', type: 'Detail', plane: 'plan', cut_height_m: 1.0, members,
  datum: { kind: 'storey', reference: 'elevation' },
  geometry: { extrusion_m: 2.7, regions },
});
const regionsOf = (m) => m.prisms.filter((p) => p.kind === 'region');
const level = (h) => new Map([['wall', { elementId: 'e', heightM: h }]]);

describe('plan regions under a wall top (#266)', () => {
  test('a region inside a wall with a 2.4 m level top rises to 2.4', () => {
    const m = buildAxoModel(plan([region('mat-x', 0, 0.1, -0.05, 0.05)]), { profiles, memberTops: level(2.4) });
    const [r] = regionsOf(m);
    expect(r.w0).toBe(0);
    expect(r.w1).toBeCloseTo(2.4, 9);
    expect(r.topPlane).toBeUndefined();
    expect(m.warnings).toEqual([]);
  });

  test('a region outside every wall, or only touching a face, keeps the extrusion', () => {
    const m = buildAxoModel(plan([region('mat-x', 0, 0.1, 0.3, 0.4), region('mat-x', 0, 0.1, 0.1, 0.2)]), { profiles, memberTops: level(2.4) });
    expect(regionsOf(m).map((p) => p.w1)).toEqual([2.7, 2.7]);
  });

  test('a region straddling a wall face takes the top of the wall it reaches into', () => {
    const m = buildAxoModel(plan([region('mat-x', 0, 0.1, 0.05, 0.2)]), { profiles, memberTops: level(2.4) });
    expect(regionsOf(m)[0].w1).toBeCloseTo(2.4, 9);
  });

  test('the region takes the wall\'s own height, above the extrusion as the wall is (#257)', () => {
    const m = buildAxoModel(plan([region('mat-x', 0, 0.1, -0.05, 0.05)]), { profiles, memberTops: level(3.5) });
    const wall = m.prisms.find((p) => p.kind === 'member');
    expect(wall.w1).toBe(3.5);
    expect(regionsOf(m)[0].w1).toBe(3.5);
  });

  test('outside a bounded plane the region stands at the wall\'s profile height, as the wall, not at the extrusion (#257)', () => {
    // a bounded plane at 3.5 m over x < 0 only; the wall's profile height (3 m) is above the detail's box (2.7 m)
    const tall = new Map([['profile-wall', { ...wallProfile, height_limit_m: 3 }]]);
    const boundary = [{ x: -5, y: -1 }, { x: 0, y: -1 }, { x: 0, y: 1 }, { x: -5, y: 1 }];
    const tops = new Map([['wall', { heightM: 3.5, planes: [{ c0: 3.5, cx: 0, cy: 0, boundary }] }]]);
    const m = buildAxoModel(plan([region('mat-x', 0.2, 0.3, -0.05, 0.05)]), { profiles: tall, memberTops: tops });
    const walls = m.prisms.filter((p) => p.kind === 'member').map((p) => p.w1);
    expect(Math.min(...walls)).toBeCloseTo(3, 9);
    expect(Math.max(...walls)).toBeCloseTo(3.5, 9);
    expect(regionsOf(m)[0].w1).toBeCloseTo(3, 9);
  });

  test('a region over two walls takes the lower top', () => {
    const members = [
      { role: 'wall', kind: 'wall', profile_id: 'profile-wall', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } },
      { role: 'other', kind: 'wall', profile_id: 'profile-wall', placement: { offset_x_m: 0, offset_y_m: 0.2, rotation_deg: 0 } },
    ];
    const tops = new Map([['wall', { heightM: 2.4 }], ['other', { heightM: 2.0 }]]);
    const m = buildAxoModel(plan([region('mat-x', 0, 0.1, 0.05, 0.15)], members), { profiles, memberTops: tops });
    expect(regionsOf(m)[0].w1).toBeCloseTo(2.0, 9);
  });

  test('a top at or below the datum leaves the region out, with a warning', () => {
    const m = buildAxoModel(plan([region('mat-x', 0, 0.1, -0.05, 0.05)]), { profiles, memberTops: new Map([['wall', { heightM: 2, planes: [{ c0: -0.1, cx: 0, cy: 0 }] }]]) });
    expect(regionsOf(m)).toHaveLength(0);
    expect(m.warnings.some((w) => /Region 0/.test(w))).toBe(true);
  });

  test('without memberTops a region in a wall stops at the wall\'s profile height (user screenshot, #266)', () => {
    const d = plan([region('mat-x', 0, 0.1, -0.05, 0.05), region('mat-x', 0, 0.1, 0.3, 0.4)]);
    const a = buildAxoModel(d, { profiles });
    const b = buildAxoModel(d, { profiles, memberTops: new Map() });
    expect(b.prisms).toEqual(a.prisms);
    expect(regionsOf(a).map((r) => r.w1)).toEqual([2.5, 2.7]);   // inside the 2.5 m wall; outside it
    const wall = a.prisms.filter((p) => p.kind === 'member');
    for (const w of wall) expect(w.w1).toBeCloseTo(2.5, 9);
  });

  test('a section is unchanged', () => {
    const d = { ...plan([region('mat-x', 0, 0.1, -0.05, 0.05)]), plane: 'section' };
    const r = regionsOf(buildAxoModel(d, { profiles, memberTops: new Map([['wall', { lines: [{ c0: 0.02, c1: 0 }] }]]) }))[0];
    expect([r.w0, r.w1]).toEqual([-1.35, 1.35]);
  });
});

describe('plan regions under a sloping top (#266)', () => {
  // the top rises 0.5 m per metre along x, 2.0 m at x = 0
  const sloping = new Map([['wall', { heightM: 2.0, planes: [{ c0: 2.0, cx: 0.5, cy: 0 }] }]]);

  test('a region in the wall carries the wall\'s sloping top', () => {
    const m = buildAxoModel(plan([region('mat-x', -0.2, 0.2, -0.05, 0.05)]), { profiles, memberTops: sloping });
    const [r] = regionsOf(m);
    expect(r.topPlane).toEqual({ c0: 2.0, cx: 0.5, cy: 0 });
    expect(r.w1).toBeCloseTo(2.1, 9);
  });

  test('a ridge splits a region into pieces numbered as a member shape\'s are', () => {
    // two planes: rising along +x and along -x from 2.0 m at x = 0, the lower of them wins
    const ridge = new Map([['wall', { heightM: 2.0, planes: [{ c0: 2.0, cx: -0.5, cy: 0 }, { c0: 2.0, cx: 0.5, cy: 0 }] }]]);
    const m = buildAxoModel(plan([region('mat-x', -0.2, 0.2, -0.05, 0.05)]), { profiles, memberTops: ridge });
    const rs = regionsOf(m);
    expect(rs).toHaveLength(2);
    expect(rs.every((p) => p.regionIndex === 0 && p.w1 <= 2.0 + 1e-9 && p.topPlane)).toBe(true);
    expect(rs[1].id).toBe(`${rs[0].id}.1`);
    // the ids are unique across the model
    expect(new Set(m.prisms.map((p) => p.id)).size).toBe(m.prisms.length);
  });

  test('a sloping top that rises past the extrusion is followed above it, as the wall\'s is (#257)', () => {
    const steep = new Map([['wall', { heightM: 2.6, planes: [{ c0: 2.6, cx: 1, cy: 0 }] }]]);
    const m = buildAxoModel(plan([region('mat-x', -0.2, 0.2, -0.05, 0.05)]), { profiles, memberTops: steep });
    const rs = regionsOf(m);
    expect(rs).toHaveLength(1);
    expect(rs[0].topPlane).toEqual({ c0: 2.6, cx: 1, cy: 0 });
    expect(rs[0].w1).toBeCloseTo(2.8, 9);
    // the wall it lies in goes as high
    expect(Math.max(...m.prisms.filter((p) => p.kind === 'member').map((p) => p.w1))).toBeGreaterThanOrEqual(2.8 - 1e-9);
  });
});

describe('the 2D plan reads the region\'s cut top (#266)', () => {
  test('a region in a wall that stops below the cut height is seen, as its wall is', () => {
    const d = plan([region('mat-x', 0, 0.1, -0.05, 0.05)]);
    const before = buildAxoModel(d, { profiles });
    expect(drawRole(regionsOf(before)[0], 'plan', before.cutHeight)).toBe('cut');
    const m = buildAxoModel(d, { profiles, memberTops: level(0.9) });
    expect(drawRole(regionsOf(m)[0], 'plan', m.cutHeight)).toBe('seen');
    expect(drawRole(m.prisms.find((p) => p.kind === 'member'), 'plan', m.cutHeight)).toBe('seen');
  });
});

describe('the shipped corner plan (terraced-house)', () => {
  const th = new URL('../../../example/terraced-house.oebf/', import.meta.url);
  const read = (p) => JSON.parse(readFileSync(new URL(p, th), 'utf8'));
  const detail = read('details/detail-corner-cavity-butt.json');
  const exProfiles = new Map(detail.members.map((m) => [m.profile_id, read(`profiles/${m.profile_id}.json`)]));

  test('without memberTops every region rises the full extrusion, as before', () => {
    const m = buildAxoModel(detail, { profiles: exProfiles });
    const rs = regionsOf(m);
    expect(rs.length).toBe(detail.geometry.regions.length);
    for (const r of rs) expect([r.w0, r.w1]).toEqual([0, detail.geometry.extrusion_m]);
    expect(buildAxoModel(detail, { profiles: exProfiles, memberTops: new Map() }).prisms).toEqual(m.prisms);
  });

  test('a region drawn in the through-wall\'s cavity stops at a 2.4 m wall top; the closer beside it does not', () => {
    // the through-wall's cavity layer lies at y -0.032..0.043 for x > -0.043
    const d = { ...detail, geometry: { ...detail.geometry, regions: [...detail.geometry.regions, region('mat-cavity-barrier', 0.5, 0.6, -0.03, 0.04)] } };
    const m = buildAxoModel(d, { profiles: exProfiles, memberTops: new Map([['through-wall', { heightM: 2.4 }]]) });
    const rs = regionsOf(m);
    expect(rs.find((r) => r.regionIndex === 1).w1).toBeCloseTo(2.4, 9);
    expect(rs.find((r) => r.regionIndex === 0).w1).toBe(2.7);   // the closer lies beyond the through-wall's face
  });
});
