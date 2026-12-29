/**
 * Crossing coursed layers that cannot interlock, in a plan detail (#366): different materials or courses, or a 'butt'
 * setting. The first member's layer runs through whole and the second's units are cut round it (cornerBond.js), in the
 * detail's 3D view (buildAxoModel) and the 2D plan (buildCanvasModel). The panel lists only the pairs that can bond.
 */
import { describe, test, expect } from 'vitest';
import { detailCornerBonds } from './cornerBond.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { buildCanvasModel } from './canvasModel.js';
import { buildPanelModel } from './panelModel.js';

const T = 0.1, JOINT = 0.01;
const band = (id, layers) => ({
  id, width: layers.reduce((n, [, t]) => n + t, 0), origin: { x: 0, y: 0 }, alignment: 'left-face', profile_type: 'wall',
  assembly: layers.map(([material_id, thickness], i) => ({ layer: i + 1, name: material_id, material_id, thickness, function: 'structure' })),
});
const leaf = band('p-leaf', [['mat-brick', T]]);
const blockLeaf = band('p-block', [['mat-block', T]]);
const cavity = band('p-cavity', [['mat-brick', T], ['mat-air', 0.05], ['mat-block', T]]);
const brickRegion = (id, material_id, up) => ({
  ...leaf, id,
  assembly: [{
    layer: 1, name: material_id, material_id, function: 'structure', type: 'region',
    vertices: [{ x: 0, y: 0 }, { x: T, y: 0 }, { x: T, y: up - JOINT }, { x: 0, y: up - JOINT }],
    depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: up, offset_x_m: 0.1125,
  }],
});
const regionBrick = brickRegion('p-region-brick', 'mat-brick', 0.075);
const regionBlock = brickRegion('p-region-block', 'mat-block', 0.225);
const profiles = Object.fromEntries([leaf, blockLeaf, cavity, regionBrick, regionBlock].map((p) => [p.id, p]));
const profileOf = (id) => profiles[id];

const units = (layer, height = 0.065) => ({ layer, depth_m: 0.215, repeat_m: 0.225, height_m: height, course_m: height + JOINT, bond: 'running', joint_material_id: 'mat-mortar' });
const member = (role, profile, rotation_deg, extra = {}) => ({
  role, kind: 'wall', profile_id: profile.id, extent: 'centred', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg },
  ...(profile === regionBrick || profile === regionBlock ? {} : { layer_units: profile === cavity ? [units(1), units(3)] : [units(1)] }), ...extra,
});
const detail = (...members) => ({
  id: 'detail-366', type: 'Detail', plane: 'plan', cut_height_m: 0.1, datum: { kind: 'storey', reference: 'elevation' },
  geometry: { extrusion_m: 1.5, regions: [] }, members,
});

const signed = (poly) => poly.reduce((s, a, i) => { const b = poly[(i + 1) % poly.length]; return s + a.x * b.y - b.x * a.y; }, 0) / 2;
const ccw = (poly) => (signed(poly) < 0 ? [...poly].reverse() : poly);

/** The common area of two convex polygons (Sutherland-Hodgman). */
function overlap(a, b0) {
  const b = ccw(b0);
  let out = a;
  for (let i = 0; i < b.length && out.length; i++) {
    const p = b[i], q = b[(i + 1) % b.length];
    const side = (v) => (q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x);
    const next = [];
    out.forEach((u, k) => {
      const w = out[(k + 1) % out.length], su = side(u), sw = side(w);
      if (su >= 0) next.push(u);
      if ((su >= 0) !== (sw >= 0)) { const t = su / (su - sw); next.push({ x: u.x + (w.x - u.x) * t, y: u.y + (w.y - u.y) * t }); }
    });
    out = next;
  }
  return out.length >= 3 ? Math.abs(signed(out)) : 0;
}

/** The least distance between the edges of two convex polygons that do not overlap. */
function clearance(a, b) {
  const seg = (p, u, v) => {
    const d = { x: v.x - u.x, y: v.y - u.y }, t = Math.max(0, Math.min(1, ((p.x - u.x) * d.x + (p.y - u.y) * d.y) / (d.x ** 2 + d.y ** 2)));
    return Math.hypot(p.x - u.x - t * d.x, p.y - u.y - t * d.y);
  };
  const from = (p, q) => Math.min(...p.flatMap((v) => q.map((u, i) => seg(v, u, q[(i + 1) % q.length]))));
  return Math.min(from(a, b), from(b, a));
}

const MORTAR = 'mat-mortar';
const axo = (d, ctx = {}) => buildAxoModel(d, { profiles, ...ctx }).prisms.filter((p) => p.kind === 'member');
/** The coursed units of the 3D view (not the beds, nor the cavity). */
const coursed = (d, ctx) => axo(d, ctx).filter((p) => p.course !== undefined);
const planUnits = (d) => buildCanvasModel(d, { profiles, length: 2 }).primitives
  .filter((p) => p.ref?.unit !== undefined).map((p) => ({ role: p.ref.role, layer: p.ref.layer, materialId: p.materialId, points: p.points }));
const sameHeight = (u, v) => u.w0 === undefined || (u.w0 < v.w1 - 1e-6 && v.w0 < u.w1 - 1e-6);

/** No unit of wall-a shares any space with one of wall-b; returns the least distance between them (where near). */
function apart(list) {
  const a = list.filter((u) => u.role === 'wall-a'), b = list.filter((u) => u.role === 'wall-b');
  expect(a.length).toBeGreaterThan(0);
  expect(b.length).toBeGreaterThan(0);
  let least = Infinity;
  for (const u of a) for (const v of b) {
    if (!sameHeight(u, v)) continue;
    expect(overlap(u.points, v.points)).toBeLessThan(1e-9);
    least = Math.min(least, clearance(u.points, v.points));
  }
  return least;
}
/** The units of a member as built alone: what runs through whole is the same with the other wall there. */
const whole = (list, role) => list.filter((u) => u.role === role).map((u) => ({ layer: u.layer, course: u.course, points: u.points }));

describe('cavity walls crossing (#366)', () => {
  for (const angle of [90, 60, 135]) {
    const d = () => detail(member('wall-a', cavity, 0), member('wall-b', cavity, angle));

    test(`${angle} degrees, 3D: no unit of one wall lies in a unit of the other`, () => {
      const list = coursed(d());
      expect(new Set(list.map((u) => u.course)).size).toBeGreaterThan(15);
      expect(apart(list)).toBeCloseTo(JOINT, 6);
      // the first wall's brick over the second's block, and its block over the second's brick, are a joint apart
      for (const [a, b] of [['mat-brick', 'mat-block'], ['mat-block', 'mat-brick']]) {
        const pick = list.filter((u) => u.materialId === (u.role === 'wall-a' ? a : b));
        expect(apart(pick)).toBeCloseTo(JOINT, 6);
      }
    });

    test(`${angle} degrees, 2D plan: the same on either course`, () => {
      for (const cut of [0.03, 0.1]) expect(apart(planUnits({ ...d(), cut_height_m: cut }))).toBeCloseTo(JOINT, 6);
    });
  }

  test('a butt setting: the first wall runs through whole on every course', () => {
    for (const angle of [90, 60]) {
      const d = { ...detail(member('wall-a', cavity, 0), member('wall-b', cavity, angle)), corner_bond: 'butt' };
      const list = coursed(d);
      apart(list);
      expect(whole(list, 'wall-a')).toEqual(whole(coursed(detail(d.members[0])), 'wall-a'));
      expect(detailCornerBonds(d, profileOf).has('wall-a')).toBe(false);
    }
  });

  test('a layer\'s butt setting straightens its own like pair only', () => {
    const d = detail(member('wall-a', cavity, 0), member('wall-b', cavity, 90, { layer_bonds: [{ layer: 1, corner_bond: 'butt' }] }));
    apart(coursed(d));
    const bonds = detailCornerBonds(d, profileOf);
    expect(bonds.get('wall-a').has(1)).toBe(false);
    expect(bonds.get('wall-a').get(3).gaps(1)).toHaveLength(1);
    for (const c of [0, 1]) expect(bonds.get('wall-b').get(1).gaps(c)).toHaveLength(2);
  });

  test('the role that names the through wall is the one left whole', () => {
    const d = detail(member('wall-a', leaf, 0), member('through-wall', blockLeaf, 90));
    const bonds = detailCornerBonds(d, profileOf);
    expect(bonds.has('through-wall')).toBe(false);
    for (const c of [0, 1, 2]) expect(bonds.get('wall-a').get(1).gaps(c)).toHaveLength(1);
    expect(bonds.get('wall-a').get(1)).toMatchObject({ partnerRole: 'through-wall', setting: 'butt' });
  });

  test('a partner a layer can bond with leads, whichever crossing comes first', () => {
    for (const [p, q] of [[leaf, blockLeaf], [blockLeaf, leaf]]) {
      const d = detail(member('wall-a', p, 0), member('wall-b', q, 0), member('wall-c', leaf, 90));
      d.members[1].placement.offset_y_m = 0.4;
      const b = detailCornerBonds(d, profileOf).get('wall-c').get(1);
      const like = p === leaf ? 'wall-a' : 'wall-b';
      expect(b).toMatchObject({ partnerRole: like, setting: 'bonded' });
      expect(b.partners.filter((x) => x.unlike).map((x) => x.setting)).toEqual(['butt']);
    }
  });
});

describe('different heights and course heights (#366)', () => {
  for (const low of ['wall-a', 'wall-b']) {
    test(`${low} lower: the second wall runs on above the first`, () => {
      const d = detail(member('wall-a', leaf, 0), member('wall-b', blockLeaf, 60));
      const ctx = { memberTops: new Map([[low, { heightM: 0.3 }]]) };
      const list = coursed(d, ctx);
      apart(list);
      expect(whole(list, 'wall-a')).toEqual(whole(coursed(detail(d.members[0]), ctx), 'wall-a'));
      const alone = whole(coursed(detail(d.members[1]), ctx), 'wall-b');
      const b = whole(list, 'wall-b');
      for (const c of [0, 3, 6]) {
        const at = (l) => l.filter((u) => u.course === c);
        if (!at(alone).length) continue;
        // above the first wall's four courses the second's are as built without it
        if (low === 'wall-a' && c >= 4) expect(at(b)).toEqual(at(alone));
        else expect(at(b)).not.toEqual(at(alone));
      }
    });
  }

  for (const [name, a, b] of [
    ['band units', member('wall-a', leaf, 0), member('wall-b', leaf, 90, { layer_units: [units(1, 0.215)] })],
    ['band units, the taller courses first', member('wall-a', leaf, 0, { layer_units: [units(1, 0.215)] }), member('wall-b', leaf, 90)],
    ['region layers', member('wall-a', regionBrick, 0), member('wall-b', regionBlock, 90)],
    ['region layers, the taller courses first', member('wall-a', regionBlock, 0), member('wall-b', regionBrick, 135)],
  ]) {
    test(`${name}: straight, no unit in another`, () => {
      const d = detail(a, b);
      const list = coursed(d);
      apart(list);
      expect(whole(list, 'wall-a')).toEqual(whole(coursed(detail(a)), 'wall-a'));
      for (const cut of [0.03, 0.1, 0.5]) apart(planUnits({ ...d, cut_height_m: cut }));
    });
  }

  test('a course of the second wall wholly above the first is not cut', () => {
    const d = detail(member('wall-a', leaf, 0), member('wall-b', leaf, 90, { layer_units: [units(1, 0.215)] }));
    const b = detailCornerBonds(d, profileOf, { topOf: (m) => (m.role === 'wall-a' ? 0.3 : 1.5) }).get('wall-b').get(1);
    expect(b.gaps(1)).toHaveLength(1);        // 0.225 to 0.44 stands beside the first wall, which ends at 0.29
    expect(b.gaps(2)).toEqual([]);
  });
});

describe('beds of joint material at a straight crossing (#366)', () => {
  const S = [{ x: 0, y: -T }, { x: T, y: -T }, { x: T, y: 0 }, { x: 0, y: 0 }];
  for (const [name, heights, cutRole] of [
    ['equal heights', {}, 'wall-b'],
    ['the second lower', { 'wall-b': 0.3 }, 'wall-b'],
    ['the second higher', { 'wall-a': 0.3 }, 'wall-a'],
  ]) {
    test(`${name}: the crossing is bedded once`, () => {
      const d = detail(member('wall-a', leaf, 0), member('wall-b', blockLeaf, 90));
      const ctx = { memberTops: new Map(Object.entries(heights).map(([r, h]) => [r, { heightM: h }])) };
      const beds = axo(d, ctx).filter((p) => p.materialId === MORTAR);
      expect(beds).toHaveLength(3);
      expect(beds.filter((b) => b.role === cutRole)).toHaveLength(2);
      expect(beds.reduce((n, b) => n + overlap(b.points, S), 0)).toBeCloseTo(T * T, 9);
      expect(beds.filter((b) => b.role === cutRole).reduce((n, b) => n + overlap(b.points, S), 0)).toBeLessThan(1e-9);
    });
  }

  test('cavity walls: no bed lies on another', () => {
    for (const angle of [90, 60]) {
      const beds = axo(detail(member('wall-a', cavity, 0), member('wall-b', cavity, angle))).filter((p) => p.materialId === MORTAR);
      for (const a of beds.filter((b) => b.role === 'wall-a')) {
        for (const b of beds.filter((x) => x.role === 'wall-b')) expect(overlap(a.points, b.points)).toBeLessThan(1e-9);
      }
    }
  });
});

describe('the panel at a cross (#366)', () => {
  const panel = (d) => buildPanelModel({ doc: d, selection: null, validation: [], dirty: false, canUndo: false, canRedo: false, profiles }).header;

  test('only pairs that can bond are listed, bonded or butt', () => {
    const d = detail(member('wall-a', cavity, 0), member('wall-b', cavity, 90));
    for (const [setting, bonded] of [['bonded', 2], ['butt', 0]]) {
      const hd = panel({ ...d, corner_bond: setting });
      expect(hd.bondPairs.map((p) => [p.a.layer, p.b.layer])).toEqual([[1, 1], [3, 3]]);
      expect(hd.bondedPairs).toBe(bonded);
    }
    const bonds = detailCornerBonds({ ...d, corner_bond: 'butt' }, profileOf, { ignoreSettings: true });
    expect(bonds.get('wall-a').get(1)).toMatchObject({ setting: 'butt' });
  });

  test('unlike leaves alone give no pairs', () => {
    expect(panel(detail(member('wall-a', leaf, 0), member('wall-b', blockLeaf, 90))).bondPairs).toEqual([]);
  });
});
