/**
 * Coursed layers at T junctions other than right angles, and at crosses of two centred members, in a plan detail (#335):
 * detailCornerBonds in cornerBond.js, the cut units of buildMemberShapes, the 2D plan (buildCanvasModel) and the
 * detail's 3D view (buildAxoModel).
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
const region = {
  ...leaf, id: 'p-region',
  assembly: [{
    layer: 1, name: 'Brick', material_id: 'mat-brick', function: 'structure', type: 'region',
    vertices: [{ x: 0, y: 0 }, { x: T, y: 0 }, { x: T, y: 0.065 }, { x: 0, y: 0.065 }],
    depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075, offset_x_m: 0.1125,
  }],
};
const profiles = Object.fromEntries([leaf, blockLeaf, cavity, region].map((p) => [p.id, p]));
const profileOf = (id) => profiles[id];

const units = (layer) => ({ layer, depth_m: 0.215, repeat_m: 0.225, height_m: 0.065, course_m: 0.075, bond: 'running', joint_material_id: 'mat-mortar' });
const member = (role, profile, extent, rotation_deg, extra = {}) => ({
  role, kind: 'wall', profile_id: profile.id, extent, placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg },
  ...(profile === region ? {} : { layer_units: profile === cavity ? [units(1), units(3)] : [units(1)] }), ...extra,
});
const detail = (...members) => ({
  id: 'detail-335', type: 'Detail', plane: 'plan', cut_height_m: 0.1, datum: { kind: 'storey', reference: 'elevation' },
  geometry: { extrusion_m: 2, regions: [] }, members,
});

const area = (poly) => Math.abs(poly.reduce((s, a, i) => { const b = poly[(i + 1) % poly.length]; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;
const ccw = (poly) => (poly.reduce((s, a, i) => { const b = poly[(i + 1) % poly.length]; return s + a.x * b.y - b.x * a.y; }, 0) < 0 ? [...poly].reverse() : poly);

/** The common part of two convex polygons (Sutherland-Hodgman). */
function common(a, b0) {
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
  return out.length >= 3 ? out : [];
}
const overlap = (a, b) => { const c = common(a, b); return c.length ? area(c) : 0; };

/** The strip a member's layer covers in plan, from local y -x1 to -x0, long enough either way. */
function strip(m, x0, x1) {
  const a = (m.placement.rotation_deg * Math.PI) / 180;
  const at = (x, y) => ({ x: Math.cos(a) * x - Math.sin(a) * y + m.placement.offset_x_m, y: Math.sin(a) * x + Math.cos(a) * y + m.placement.offset_y_m });
  return [at(-5, -x1), at(5, -x1), at(5, -x0), at(-5, -x0)];
}

/** Units of the 3D view of one material by course: Map course -> [{ role, points }]. */
function courses(d, material = 'mat-brick', ctx = {}) {
  const out = new Map();
  for (const p of buildAxoModel(d, { profiles, ...ctx }).prisms) {
    if (p.kind !== 'member' || p.course === undefined || p.materialId !== material) continue;
    if (!out.has(p.course)) out.set(p.course, []);
    out.get(p.course).push(p);
  }
  return out;
}
/** The units of the 2D plan of one material, drawn 2 m long (a unit that would run past a wall's end is left out). */
const planUnits = (d, material = 'mat-brick') => buildCanvasModel(d, { profiles, length: 2 }).primitives.filter((p) => p.ref?.role && p.materialId === material).map((p) => ({ role: p.ref.role, points: p.points }));

/** No two units overlap, and together they cover the crossing S, less at most `joints` joints across it. */
function checkCourse(list, S, sin, joints = 3) {
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) expect(overlap(list[i].points, list[j].points)).toBeLessThan(1e-9);
  const covered = list.reduce((n, u) => n + overlap(u.points, S), 0);
  expect(covered).toBeLessThan(area(S) + 1e-9);
  expect(covered).toBeGreaterThan(area(S) - (joints * JOINT * T) / sin);
}
const roleArea = (list, role, S) => list.filter((u) => u.role === role).reduce((n, u) => n + overlap(u.points, S), 0);

/** The least distance between the edges of two convex polygons that do not overlap. */
function clearance(a, b) {
  const seg = (p, u, v) => {
    const d = { x: v.x - u.x, y: v.y - u.y }, t = Math.max(0, Math.min(1, ((p.x - u.x) * d.x + (p.y - u.y) * d.y) / (d.x ** 2 + d.y ** 2)));
    return Math.hypot(p.x - u.x - t * d.x, p.y - u.y - t * d.y);
  };
  const from = (p, q) => Math.min(...p.flatMap((v) => q.map((u, i) => seg(v, u, q[(i + 1) % q.length]))));
  return Math.min(from(a, b), from(b, a));
}
/** The nearest units of two members are a joint apart. */
function jointBetween(list, r1, r2) {
  const a = list.filter((u) => u.role === r1), b = list.filter((u) => u.role === r2);
  return Math.min(...a.flatMap((u) => b.map((v) => clearance(u.points, v.points))));
}

describe('a T at an angle in a plan detail (#335)', () => {
  for (const [name, profile] of [['band units', leaf], ['region layer', region]]) {
    for (const angle of [60, 135, -60, -135]) {
      for (const extent of ['forward', 'backward']) {
        test(`${name}, ${angle} degrees, ${extent}: toothed on odd courses with cut units`, () => {
          const d = detail(member('through-wall', profile, 'centred', 0), member('butting-wall', profile, extent, extent === 'forward' ? angle : angle + 180));
          const bonds = detailCornerBonds(d, profileOf);
          expect(bonds.get('butting-wall').get(1)).toMatchObject({ tee: true, angled: true, partnerRole: 'through-wall' });
          expect(bonds.get('through-wall').get(1).gaps(0)).toEqual([]);
          expect(bonds.get('through-wall').get(1).gaps(1)).toHaveLength(1);

          const S = common(ccw(strip(d.members[0], 0, T)), strip(d.members[1], 0, T));
          const sin = Math.abs(Math.sin((angle * Math.PI) / 180));
          const all = courses(d);
          expect(all.size).toBeGreaterThan(20);
          for (const [c, list] of all) {
            checkCourse(list, S, sin);
            // the leaf that is not in the crossing on this course is wholly out of it
            expect(roleArea(list, c % 2 ? 'through-wall' : 'butting-wall', S)).toBeLessThan(1e-9);
            expect(jointBetween(list, 'through-wall', 'butting-wall')).toBeCloseTo(JOINT, 6);
          }
          for (const [cut, inside] of [[0.03, 'through-wall'], [0.1, 'butting-wall']]) {
            const list = planUnits({ ...d, cut_height_m: cut });
            checkCourse(list, S, sin);
            expect(roleArea(list, inside, S)).toBeGreaterThan(area(S) / 2);
          }
        });
      }
    }
  }

  test('the foot need not be at the through member\'s origin', () => {
    const d = detail(member('through-wall', leaf, 'centred', 0), member('butting-wall', leaf, 'forward', 60));
    d.members[1].placement.offset_x_m = 0.4;
    d.members[1].placement.offset_y_m = 0.004;                  // off the line, within TEE_TOLERANCE_M
    const S = common(ccw(strip(d.members[0], 0, T)), strip(d.members[1], 0, T));
    for (const [, list] of courses(d)) checkCourse(list, S, Math.sin(Math.PI / 3));
  });

  test('the butting bed stops on the through leaf\'s face, so no bed lies on another', () => {
    const d = detail(member('through-wall', leaf, 'centred', 0), member('butting-wall', leaf, 'forward', 60));
    const beds = buildAxoModel(d, { profiles }).prisms.filter((p) => p.materialId === 'mat-mortar');
    expect(beds).toHaveLength(2);
    expect(overlap(beds[0].points, beds[1].points)).toBeLessThan(1e-9);
    expect(clearance(beds[0].points, beds[1].points)).toBeLessThan(1e-9);
  });

  test('20 degrees, another material or a butt setting: not toothed', () => {
    const size = (b, extra = {}) => detailCornerBonds({ ...detail(member('through-wall', leaf, 'centred', 0), b), ...extra }, profileOf).size;
    expect(size(member('butting-wall', leaf, 'forward', 60))).toBe(2);
    expect(size(member('butting-wall', leaf, 'forward', 20))).toBe(0);
    expect(size(member('butting-wall', blockLeaf, 'forward', 60))).toBe(0);
    expect(size(member('butting-wall', leaf, 'forward', 60), { corner_bond: 'butt' })).toBe(0);
  });
});

describe('a cross of two centred members (#335)', () => {
  for (const [name, profile] of [['band units', leaf], ['region layer', region]]) {
    for (const angle of [90, 60, 135]) {
      test(`${name}, ${angle} degrees: the leaves take turns to run through`, () => {
        const d = detail(member('wall-a', profile, 'centred', 0), member('wall-b', profile, 'centred', angle));
        const S = common(ccw(strip(d.members[0], 0, T)), strip(d.members[1], 0, T));
        const sin = Math.sin((angle * Math.PI) / 180);
        const all = courses(d);
        expect(all.size).toBeGreaterThan(20);
        for (const [c, list] of all) {
          checkCourse(list, S, sin);
          expect(roleArea(list, c % 2 ? 'wall-a' : 'wall-b', S)).toBeLessThan(1e-9);
          expect(jointBetween(list, 'wall-a', 'wall-b')).toBeCloseTo(JOINT, 6);
        }
        for (const [cut, inside] of [[0.03, 'wall-a'], [0.1, 'wall-b']]) {
          const list = planUnits({ ...d, cut_height_m: cut });
          checkCourse(list, S, sin);
          expect(roleArea(list, inside, S)).toBeGreaterThan(area(S) / 2);
        }
      });
    }
  }

  test('the member whose role names the through wall runs through on the first course', () => {
    const d = detail(member('wall-a', leaf, 'centred', 0), member('through-wall', leaf, 'centred', 90));
    const bonds = detailCornerBonds(d, profileOf);
    expect(bonds.get('through-wall').get(1).gaps(0)).toEqual([]);
    expect(bonds.get('wall-a').get(1).gaps(0)).toHaveLength(1);
  });

  test('cavity walls: brick interlocks with brick and block with block; unlike layers meet straight', () => {
    for (const angle of [90, 60]) {
      const d = detail(member('wall-a', cavity, 'centred', 0), member('wall-b', cavity, 'centred', angle));
      const bonds = detailCornerBonds(d, profileOf);
      expect([...bonds.get('wall-a').keys()]).toEqual([1, 3]);
      expect(bonds.get('wall-a').get(1).partners.map((p) => p.layer)).toEqual([1]);
      expect(bonds.get('wall-b').get(1).partners.filter((p) => !p.unlike).map((p) => p.layer)).toEqual([1]);
      for (const [material, x0, x1] of [['mat-brick', 0, T], ['mat-block', 0.15, 0.25]]) {
        const S = common(ccw(strip(d.members[0], x0, x1)), strip(d.members[1], x0, x1));
        for (const [, list] of courses(d, material)) checkCourse(list, S, Math.sin((angle * Math.PI) / 180));
      }
    }
  });

  test('walls of different heights: above the lower wall the higher one runs through on every course', () => {
    for (const [low, high] of [['wall-a', 'wall-b'], ['wall-b', 'wall-a']]) {
      const d = detail(member('wall-a', leaf, 'centred', 0), member('wall-b', leaf, 'centred', 60));
      const S = common(ccw(strip(d.members[0], 0, T)), strip(d.members[1], 0, T));
      const all = courses(d, 'mat-brick', { memberTops: new Map([[low, { heightM: 0.3 }]]) });
      expect(all.get(3).some((u) => u.role === low)).toBe(true);
      for (const [c, list] of all) {
        checkCourse(list, S, Math.sin(Math.PI / 3));
        if (c >= 4) expect(list.every((u) => u.role === high)).toBe(true);
      }
      // the higher wall's bed stays whole over the crossing; the lower one's is cut there
      const bonds = detailCornerBonds(d, profileOf, { topOf: (m) => (m.role === low ? 0.3 : 2) });
      expect(bonds.get(high).get(1).bedGaps).toEqual([]);
      expect(bonds.get(low).get(1).bedGaps).toHaveLength(1);
    }
  });

  test('the joint material bed covers the crossing once', () => {
    for (const angle of [90, 60]) {
      const d = detail(member('wall-a', leaf, 'centred', 0), member('wall-b', leaf, 'centred', angle));
      const S = common(ccw(strip(d.members[0], 0, T)), strip(d.members[1], 0, T));
      const beds = buildAxoModel(d, { profiles }).prisms.filter((p) => p.materialId === 'mat-mortar');
      expect(beds.map((b) => b.role)).toEqual(['wall-a', 'wall-b', 'wall-b']);
      expect(beds.reduce((n, b) => n + overlap(b.points, S), 0)).toBeCloseTo(area(S), 9);
      expect(roleArea(beds, 'wall-b', S)).toBeLessThan(1e-9);
    }
    // a partner with no bed of its own does not take this one's place
    const d = detail(member('wall-a', leaf, 'centred', 0), member('wall-b', leaf, 'centred', 90));
    delete d.members[0].layer_units[0].joint_material_id;
    expect(detailCornerBonds(d, profileOf).get('wall-b').get(1).bedGaps).toEqual([]);
  });

  test('a cross and a T on one layer: its gaps add up, and the panel lists both pairs', () => {
    const d = detail(member('wall-a', leaf, 'centred', 0), member('wall-b', leaf, 'centred', 90), member('wall-c', leaf, 'forward', 60));
    d.members[2].placement.offset_x_m = 0.6;
    const a = detailCornerBonds(d, profileOf).get('wall-a').get(1);
    expect(a.partners.map((p) => p.role).sort()).toEqual(['wall-b', 'wall-c']);
    expect(a.gaps(0)).toEqual([]);
    expect(a.gaps(1)).toHaveLength(2);
    for (const k of [1, 2]) {
      const S = common(ccw(strip(d.members[0], 0, T)), strip(d.members[k], 0, T));
      for (const [, list] of courses(d)) checkCourse(list, S, Math.sin(Math.PI / 3));
    }
    const pm = buildPanelModel({ doc: d, selection: null, validation: [], dirty: false, canUndo: false, canRedo: false, profiles });
    expect(pm.header.bondPairs).toHaveLength(2);
    expect(pm.header.bondedPairs).toBe(2);
  });

  test('a butt setting or unlike materials: straight; 20 degrees or lines that do not cross within the walls: nothing', () => {
    const size = (b, extra = {}) => detailCornerBonds({ ...detail(member('wall-a', leaf, 'centred', 0), b), ...extra }, profileOf).size;
    expect(size(member('wall-b', leaf, 'centred', 60))).toBe(2);
    // straight: only the second wall's layer is cut (#366)
    expect(size(member('wall-b', leaf, 'centred', 60, { layer_bonds: [{ layer: 1, corner_bond: 'butt' }] }))).toBe(1);
    expect(size(member('wall-b', leaf, 'centred', 60), { corner_bond: 'butt' })).toBe(1);
    expect(size(member('wall-b', leaf, 'centred', 20))).toBe(0);
    expect(size(member('wall-b', blockLeaf, 'centred', 60))).toBe(1);
    const away = member('wall-b', leaf, 'centred', 90, { length_m: 1 });
    away.placement.offset_y_m = 0.8;
    expect(size(away)).toBe(0);
    away.length_m = 2;
    expect(size(away)).toBe(2);
  });
});
