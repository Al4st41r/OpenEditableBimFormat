/**
 * Corner bonds, follow-up to #267 (#273): each layer's own setting (a member's layer_bonds) and members of different
 * heights in a plan detail (detailCornerBonds in cornerBond.js, buildAxoModel, buildCanvasModel).
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detailCornerBonds, layerCornerBond, coursesUnder, plainMemberTop, coursedLayers } from './cornerBond.js';
import { buildAxoModel, cornerTop } from '../detail-axo/detailAxo.js';
import { buildCanvasModel } from './canvasModel.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EX = path.resolve(HERE, '../../../example/terraced-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(EX, rel), 'utf8'));
const detail = () => read('details/detail-corner-cavity-butt.json');
const cavity = read('profiles/profile-cavity-250.json');
const profiles = { [cavity.id]: cavity };
const profileOf = (id) => profiles[id];

const box = (pts) => {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
// the brick leaves' corner square in the example (as in cornerBond.test.js)
const S = { x0: -0.145, x1: -0.043, y0: 0.043, y1: 0.145 };

function bricksByCourse(model) {
  const out = new Map();
  for (const p of model.prisms) {
    if (p.kind !== 'member' || p.layer !== 0 || p.course === undefined) continue;
    if (!out.has(p.course)) out.set(p.course, { 'through-wall': [], 'butting-wall': [] });
    out.get(p.course)[p.role].push(box(p.points));
  }
  return out;
}

describe('each layer\'s own corner bond (#273)', () => {
  test('layerCornerBond: the member\'s entry for the layer, else the detail\'s setting', () => {
    const d = detail();
    const [t] = d.members;
    expect(layerCornerBond(d, t, 1)).toBe('bonded');
    t.layer_bonds = [{ layer: 1, corner_bond: 'butt' }];
    expect(layerCornerBond(d, t, 1)).toBe('butt');
    expect(layerCornerBond(d, t, 3)).toBe('bonded');
    expect(layerCornerBond({ ...d, corner_bond: 'butt' }, t, 3)).toBe('butt');
    expect(layerCornerBond({ ...d, corner_bond: 'butt' }, { layer_bonds: [{ layer: 3, corner_bond: 'bonded' }] }, 3)).toBe('bonded');
  });

  test('one layer of the pair set to butt: the pair does not bond', () => {
    for (const k of [0, 1]) {
      const d = detail();
      d.members[k].layer_bonds = [{ layer: 1, corner_bond: 'butt' }];
      expect(detailCornerBonds(d, profileOf).size).toBe(0);
    }
  });

  test('a butt detail whose two brick layers are both set to bonded bonds them', () => {
    const d = { ...detail(), corner_bond: 'butt' };
    d.members[0].layer_bonds = [{ layer: 1, corner_bond: 'bonded' }];
    expect(detailCornerBonds(d, profileOf).size).toBe(0);         // the other layer still takes the detail's butt
    d.members[1].layer_bonds = [{ layer: 1, corner_bond: 'bonded' }];
    const bonds = detailCornerBonds(d, profileOf);
    expect(bonds.get('through-wall').get(1).setting).toBe('bonded');
    expect(bonds.get('butting-wall').get(1).through(1)).toBe(true);
  });

  test('ignoreSettings lists every pair that meets, with the setting it would have', () => {
    const d = detail();
    d.members[1].layer_bonds = [{ layer: 1, corner_bond: 'butt' }];
    const bonds = detailCornerBonds(d, profileOf, { ignoreSettings: true });
    expect(bonds.get('through-wall').get(1).setting).toBe('butt');
    expect(bonds.get('butting-wall').get(1).partnerRole).toBe('through-wall');
  });

  test('3D: a butt layer ends straight on every course while the detail stays bonded', () => {
    const d = detail();
    d.members[0].layer_bonds = [{ layer: 1, corner_bond: 'butt' }];
    const courses = bricksByCourse(buildAxoModel(d, { profiles }));
    const ends = new Set([...courses.values()].map((c) => Math.min(...c['through-wall'].map((b) => b.x0)).toFixed(6)));
    expect(ends.size).toBe(1);
  });
});

describe('members of different heights (#273)', () => {
  const tops = new Map([['through-wall', { heightM: 2.0 }], ['butting-wall', { heightM: 1.0 }]]);
  // the butting wall's bricks: 65 mm units in 75 mm courses under 1.0 m: courses 0..12
  const lowCourses = 13;

  test('coursesUnder counts the courses whose whole unit stands under the top', () => {
    const [brick] = coursedLayers(detail().members[0], cavity);
    expect(coursesUnder(brick, 1.0)).toBe(lowCourses);
    expect(coursesUnder(brick, 0.01)).toBe(1);
    expect(coursesUnder(brick, undefined)).toBe(Infinity);
  });

  test('plainMemberTop: the element\'s top, else the profile height within extrusion_m', () => {
    const d = detail();
    expect(plainMemberTop(d, cavity, { heightM: 1.2 })).toBe(1.2);
    expect(plainMemberTop(d, { ...cavity, height_limit_m: 1.5 }, null)).toBe(1.5);
    expect(plainMemberTop(d, { ...cavity, height_limit_m: 5 }, null)).toBe(d.geometry.extrusion_m);
    expect(plainMemberTop({}, {}, null)).toBe(Infinity);
  });

  test('cornerTop: the lowest plane that applies at the member\'s insertion point', () => {
    const d = detail();
    const m = { placement: { offset_x_m: 1, offset_y_m: 0 } };
    expect(cornerTop(d, m, cavity, { planes: [{ c0: 1, cx: 0.5, cy: 0 }, { c0: 3, cx: 0, cy: 0 }] })).toBeCloseTo(1.5, 9);
    const away = [{ x: 5, y: 5 }, { x: 6, y: 5 }, { x: 6, y: 6 }, { x: 5, y: 6 }];
    expect(cornerTop(d, m, { ...cavity, height_limit_m: 2.2 }, { planes: [{ c0: 0.5, cx: 0, cy: 0, boundary: away }] })).toBe(2.2);
  });

  test('above the lower wall\'s last course the higher wall runs through on every course', () => {
    const bonds = detailCornerBonds(detail(), profileOf, { topOf: (m) => tops.get(m.role).heightM });
    const t = bonds.get('through-wall').get(1);
    expect(t.partnerCourses).toBe(lowCourses);
    expect([11, 12, 13, 14, 15].map((c) => t.through(c))).toEqual([false, true, true, true, true]);
    expect(t.end(14)).toBeCloseTo(-0.145, 9);
  });

  test('3D: the corner square is covered once on every course, by the higher wall above the lower one', () => {
    const courses = bricksByCourse(buildAxoModel(detail(), { profiles, memberTops: tops }));
    expect(Math.max(...courses.keys())).toBeGreaterThan(lowCourses + 5);
    for (const [c, byRole] of courses) {
      if (c >= lowCourses) expect(byRole['butting-wall']).toEqual([]);
      const all = [...byRole['through-wall'], ...byRole['butting-wall']];
      expect(all.reduce((n, b) => n + overlap(b, S), 0)).toBeCloseTo(area(S), 9);
      if (c >= lowCourses) expect(byRole['through-wall'].some((b) => overlap(b, S) > 1e-9)).toBe(true);
    }
  });

  test('2D: a cut above the lower wall shows the higher wall running through', () => {
    const d = { ...detail(), cut_height_m: 1.5 };   // course 20, even: through-wall anyway; 1.55 is course 20 too
    const odd = { ...detail(), cut_height_m: 1.6 }; // course 21, odd: the butting wall would run through, but it is not there
    for (const doc of [d, odd]) {
      const model = buildCanvasModel(doc, { profiles, memberTops: tops });
      const bricks = model.primitives.filter((p) => p.ref?.role === 'through-wall' && p.ref.layer === 0 && p.ref.unit !== undefined).map((p) => box(p.points));
      expect(bricks.some((b) => overlap(b, S) > 1e-9)).toBe(true);
    }
    // without the tops the odd course is the butting wall's to cover
    const plain = buildCanvasModel(odd, { profiles });
    const bricks = plain.primitives.filter((p) => p.ref?.role === 'through-wall' && p.ref.layer === 0 && p.ref.unit !== undefined).map((p) => box(p.points));
    expect(bricks.some((b) => overlap(b, S) > 1e-9)).toBe(false);
  });
});
