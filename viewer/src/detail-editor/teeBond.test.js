/**
 * T junctions of coursed layers in a plan detail (#201): detailCornerBonds in cornerBond.js finds the T, and
 * buildMemberShapes toothes the butting layer into the through layer, in the 2D plan (buildCanvasModel) and the
 * detail's 3D view (buildAxoModel).
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detailCornerBonds, TEE_TOLERANCE_M } from './cornerBond.js';
import { buildMemberShapes } from './memberShapes.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { buildCanvasModel } from './canvasModel.js';
import { buildPanelModel } from './panelModel.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EX = path.resolve(HERE, '../../../example/terraced-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(EX, rel), 'utf8'));
const cavity = read('profiles/profile-cavity-250.json');
const coursedBrick = read('profiles/profile-brick-leaf-coursed.json');
const profiles = { [cavity.id]: cavity, [coursedBrick.id]: coursedBrick };
const profileOf = (id) => profiles[id];

const box = (pts) => {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);

const brick = () => ({ layer: 1, depth_m: 0.215, repeat_m: 0.225, height_m: 0.065, course_m: 0.075, bond: 'running' });

/**
 * A plan T of two cavity walls with their brick leaves drawn as units. The through wall is centred on the origin along
 * +x, its brick leaf at y 0.043..0.145. The butting wall runs from the origin along +y (forward, rotation 90), its brick
 * leaf at x -0.145..-0.043, so it meets the through wall's brick leaf on its +y face.
 */
const teeDetail = () => ({
  $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/detail.schema.json', id: 'detail-tee-test', type: 'Detail', plane: 'plan', cut_height_m: 1.0,
  datum: { kind: 'storey', reference: 'elevation' }, view_direction: 'along_path',
  geometry: { extrusion_m: 2.7, regions: [] },
  members: [
    { role: 'through-wall', kind: 'wall', profile_id: cavity.id, placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 }, extent: 'centred', layer_units: [brick()] },
    { role: 'butting-wall', kind: 'wall', profile_id: cavity.id, placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 90 }, extent: 'forward', layer_units: [brick()] },
  ],
});

// the through wall's brick leaf under the butting wall's brick leaf: the footprint that is toothed
const F = { x0: -0.145, x1: -0.043, y0: 0.043, y1: 0.145 };

/** The brick units (layer 1) of the 3D model by course: { course -> { role -> boxes } }. */
function bricksByCourse(model) {
  const out = new Map();
  for (const p of model.prisms) {
    if (p.kind !== 'member' || p.layer !== 0 || p.course === undefined || p.materialId !== 'mat-brick-common') continue;
    if (!out.has(p.course)) out.set(p.course, {});
    (out.get(p.course)[p.role] ??= []).push(box(p.points));
  }
  return out;
}

describe('finding a T (#201)', () => {
  test('the butting brick leaf toothes into the through brick leaf: stops a joint short on even courses, runs to the far face on odd', () => {
    const bonds = detailCornerBonds(teeDetail(), profileOf);
    const b = bonds.get('butting-wall').get(1), t = bonds.get('through-wall').get(1);
    expect(b.tee).toBe(true);
    expect(b.partnerRole).toBe('through-wall');
    expect([b.through(0), b.through(1), b.through(2), b.through(3)]).toEqual([false, true, false, true]);
    expect(b.end(0)).toBeCloseTo(0.155, 9);    // a joint beyond the near face (y 0.145)
    expect(b.end(1)).toBeCloseTo(0.043, 9);    // the far face
    expect(b.square[0]).toBeCloseTo(0.043, 9);
    expect(b.square[1]).toBeCloseTo(0.145, 9);
    expect(t.tee).toBe(true);
    expect(t.partnerRole).toBe('butting-wall');
    expect(t.gaps(0)).toEqual([]);
    expect(t.gaps(2)).toEqual([]);
    const [g] = t.gaps(1);
    expect(g[0]).toBeCloseTo(-0.155, 9);       // the butting leaf's footprint, a joint clear either side
    expect(g[1]).toBeCloseTo(-0.033, 9);
  });

  test('a butt setting, on the detail or on either layer, disables the T', () => {
    expect(detailCornerBonds({ ...teeDetail(), corner_bond: 'butt' }, profileOf).size).toBe(0);
    for (const k of [0, 1]) {
      const d = teeDetail();
      d.members[k].layer_bonds = [{ layer: 1, corner_bond: 'butt' }];
      expect(detailCornerBonds(d, profileOf).size).toBe(0);
      const all = detailCornerBonds(d, profileOf, { ignoreSettings: true });
      expect(all.get('butting-wall').get(1).setting).toBe('butt');
    }
  });

  test('a different material, a different course height, a section, or a foot off the line: no T', () => {
    const material = teeDetail(); material.members[1].layer_units[0].material_id = 'mat-other-brick';
    expect(detailCornerBonds(material, profileOf).size).toBe(0);
    const course = teeDetail(); course.members[1].layer_units[0].course_m = 0.0825;
    expect(detailCornerBonds(course, profileOf).size).toBe(0);
    expect(detailCornerBonds({ ...teeDetail(), plane: 'section' }, profileOf).size).toBe(0);
    const off = teeDetail(); off.members[1].placement.offset_y_m = TEE_TOLERANCE_M + 0.005;
    expect(detailCornerBonds(off, profileOf).size).toBe(0);
    const near = teeDetail(); near.members[1].placement.offset_y_m = TEE_TOLERANCE_M - 0.005;
    expect(detailCornerBonds(near, profileOf).size).toBe(2);
    const angled = teeDetail(); angled.members[1].placement.rotation_deg = 20;   // sharper than 30 degrees (#335)
    expect(detailCornerBonds(angled, profileOf).size).toBe(0);
  });

  test('the panel lists the T\'s pair of layers, bonded or butt', () => {
    const pm = (doc) => buildPanelModel({ doc, selection: null, validation: [], dirty: false, canUndo: false, canRedo: false, profiles });
    expect(pm(teeDetail()).header.bondPairs).toEqual([expect.objectContaining({ bonds: true })]);
    const d = teeDetail(); d.members[1].layer_bonds = [{ layer: 1, corner_bond: 'butt' }];
    expect(pm(d).header.bondPairs).toEqual([expect.objectContaining({ bonds: false })]);
  });

  test('a butting layer stopped well short of the through wall is not toothed', () => {
    const d = teeDetail();
    d.members[1].layer_ends = [{ layer: 1, near_m: -0.5 }];
    expect(detailCornerBonds(d, profileOf).size).toBe(0);
  });

  test('two butting walls, one each side: the through layer\'s gaps accumulate', () => {
    const d = teeDetail();
    // the second runs from (0.6, 0) along -y; its brick leaf at x 0.643..0.745 meets the through brick leaf through the block
    d.members.push({ role: 'other-wall', kind: 'wall', profile_id: cavity.id, placement: { offset_x_m: 0.6, offset_y_m: 0, rotation_deg: -90 }, extent: 'forward', layer_units: [brick()] });
    const bonds = detailCornerBonds(d, profileOf);
    const t = bonds.get('through-wall').get(1);
    expect(t.partners.map((p) => p.role)).toEqual(['butting-wall', 'other-wall']);
    const gaps = t.gaps(1).sort((p, q) => p[0] - q[0]);
    expect(gaps).toHaveLength(2);
    expect(gaps[1][0]).toBeCloseTo(0.633, 9);
    expect(gaps[1][1]).toBeCloseTo(0.755, 9);
    const o = bonds.get('other-wall').get(1);
    expect(o.end(0)).toBeCloseTo(-0.033, 9);   // v along -y: a joint beyond the near face at y 0.043
    expect(o.end(1)).toBeCloseTo(-0.145, 9);   // the far face at y 0.145
  });

  test('walls of different heights: the butting leaf runs in above the through wall, the through leaf runs on above the butting wall', () => {
    const lowThrough = detailCornerBonds(teeDetail(), profileOf, { topOf: (m) => (m.role === 'through-wall' ? 0.3 : 2.7) });
    const b = lowThrough.get('butting-wall').get(1);
    expect(b.partnerCourses).toBe(4);
    expect([b.through(2), b.through(4), b.through(6)]).toEqual([false, true, true]);
    expect(b.end(6)).toBeCloseTo(0.043, 9);
    const lowButt = detailCornerBonds(teeDetail(), profileOf, { topOf: (m) => (m.role === 'butting-wall' ? 0.3 : 2.7) });
    const t = lowButt.get('through-wall').get(1);
    expect(t.gaps(3)).toHaveLength(1);
    expect(t.gaps(5)).toEqual([]);
  });
});

describe('the T in 3D (#201)', () => {
  const courses = bricksByCourse(buildAxoModel(teeDetail(), { profiles }));
  const alone = bricksByCourse(buildAxoModel({ ...teeDetail(), members: teeDetail().members.slice(0, 1) }, { profiles }));

  test('every course: the toothed footprint is covered exactly once, and no two units overlap', () => {
    expect(courses.size).toBeGreaterThan(30);
    for (const [, byRole] of courses) {
      const all = [...byRole['through-wall'], ...byRole['butting-wall']];
      expect(all.reduce((n, b) => n + overlap(b, F), 0)).toBeCloseTo(area(F), 9);
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlap(all[i], all[j])).toBeLessThan(1e-12);
    }
  });

  test('even courses: the butting leaf stops a joint short of the through leaf, which is laid as if alone', () => {
    const c0 = courses.get(0);
    expect(Math.min(...c0['butting-wall'].map((b) => b.y0))).toBeCloseTo(0.155, 9);
    for (const c of [0, 2, 12]) expect(courses.get(c)['through-wall']).toEqual(alone.get(c)['through-wall']);
  });

  test('course 1: the butting leaf runs to the far face and the through leaf is cut round it, a joint clear, with closers', () => {
    const c1 = courses.get(1);
    expect(Math.min(...c1['butting-wall'].map((b) => b.y0))).toBeCloseTo(0.043, 9);
    const t = c1['through-wall'];
    expect(t.every((b) => b.x1 <= -0.155 + 1e-9 || b.x0 >= -0.033 - 1e-9)).toBe(true);
    expect(t.some((b) => Math.abs(b.x1 + 0.155) < 1e-9)).toBe(true);
    expect(t.some((b) => Math.abs(b.x0 + 0.033) < 1e-9)).toBe(true);
  });

  test('the through leaf\'s joint material bed stays whole', () => {
    const d = teeDetail();
    for (const m of d.members) m.layer_units[0].joint_material_id = 'mat-mortar';
    const beds = buildAxoModel(d, { profiles }).prisms.filter((p) => p.materialId === 'mat-mortar' && p.role === 'through-wall').map((p) => box(p.points));
    expect(beds).toHaveLength(1);
    expect(beds[0].x0).toBeCloseTo(-1.35, 9);
    expect(beds[0].x1).toBeCloseTo(1.35, 9);
  });

  test('butt: the through leaf is laid as if alone and the butting leaf keeps its own end on every course', () => {
    const butt = bricksByCourse(buildAxoModel({ ...teeDetail(), corner_bond: 'butt' }, { profiles }));
    for (const [c, byRole] of butt) {
      expect(byRole['through-wall']).toEqual(alone.get(c)['through-wall']);
      expect(Math.min(...byRole['butting-wall'].map((b) => b.y0))).toBeCloseTo(0, 9);
    }
  });
});

describe('the T in the 2D plan (#201)', () => {
  const unitsOf = (model, role) => model.primitives.filter((p) => p.ref?.role === role && p.ref.layer === 0 && p.materialId !== 'mat-mortar').map((p) => box(p.points));

  test('a cut in an odd course (1 m, course 13): the butting leaf runs in and the through leaf is cut round it', () => {
    const model = buildCanvasModel(teeDetail(), { profiles });
    const t = unitsOf(model, 'through-wall');
    expect(t.some((b) => overlap(b, F) > 1e-9)).toBe(false);
    expect(t.some((b) => Math.abs(b.x1 + 0.155) < 1e-9)).toBe(true);
    expect(t.some((b) => Math.abs(b.x0 + 0.033) < 1e-9)).toBe(true);
    expect(unitsOf(model, 'butting-wall').some((b) => overlap(b, F) > 1e-9)).toBe(true);
  });

  test('a cut in an even course (0.95 m, course 12): the through leaf runs on and the butting leaf stops short', () => {
    const model = buildCanvasModel({ ...teeDetail(), cut_height_m: 0.95 }, { profiles });
    const alone = buildCanvasModel({ ...teeDetail(), cut_height_m: 0.95, members: teeDetail().members.slice(0, 1) }, { profiles });
    expect(unitsOf(model, 'through-wall')).toEqual(unitsOf(alone, 'through-wall'));
    expect(unitsOf(model, 'butting-wall').some((b) => overlap(b, F) > 1e-9)).toBe(false);
  });
});

describe('a T of coursed profile region layers (#201)', () => {
  /** Single brick leaves on the axes: through wall centred along +x, leaf y -0.102..0; butting wall along +y, leaf x 0..0.102. */
  const regionTee = () => {
    const d = teeDetail();
    for (const m of d.members) { m.profile_id = coursedBrick.id; delete m.layer_units; }
    return d;
  };
  const G = { x0: 0, x1: 0.102, y0: -0.102, y1: 0 };

  test('the bonds: the butting end and the through gap', () => {
    const bonds = detailCornerBonds(regionTee(), profileOf);
    const b = bonds.get('butting-wall').get(1), t = bonds.get('through-wall').get(1);
    expect(b.end(0)).toBeCloseTo(0.01, 9);
    expect(b.end(1)).toBeCloseTo(-0.102, 9);
    const [g] = t.gaps(1);
    expect(g[0]).toBeCloseTo(-0.01, 9);
    expect(g[1]).toBeCloseTo(0.112, 9);
  });

  test('buildMemberShapes cuts the through layer round the gap on a toothed course, and marks the closers', () => {
    const d = regionTee();
    const bonds = detailCornerBonds(d, profileOf);
    const opts = { plane: 'plan', length: 2, cornerBonds: bonds.get('through-wall') };
    const odd = buildMemberShapes(d.members[0], coursedBrick, { ...opts, cutHeightM: 0.1 }).shapes.map((s) => ({ ...box(s.points), bonded: s.bonded }));
    expect(odd.some((b) => overlap(b, G) > 1e-9)).toBe(false);
    expect(odd.filter((b) => b.bonded === 'closer').map((b) => Math.round((b.x1 > 0 ? b.x0 : b.x1) * 1e6)).sort((p, q) => p - q)).toEqual([-10000, 112000]);
    const even = buildMemberShapes(d.members[0], coursedBrick, { ...opts, cutHeightM: 0.03 }).shapes.map((s) => box(s.points));
    expect(even.reduce((n, b) => n + overlap(b, G), 0)).toBeCloseTo(area(G), 9);
  });

  test('3D: each course covers the footprint once', () => {
    const courses = bricksByCourse(buildAxoModel(regionTee(), { profiles }));
    expect(courses.size).toBeGreaterThan(10);
    for (const [c, byRole] of courses) {
      const all = [...byRole['through-wall'], ...byRole['butting-wall']];
      expect(all.reduce((n, b) => n + overlap(b, G), 0)).toBeCloseTo(area(G), 9);
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlap(all[i], all[j])).toBeLessThan(1e-12);
      expect(byRole['butting-wall'].some((b) => overlap(b, G) > 1e-9)).toBe(c % 2 === 1);
    }
  });
});
