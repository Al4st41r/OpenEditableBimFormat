/**
 * Coursed layers of a plan detail bonded at the corner (#267): cornerBond.js, its use in memberShapes.js (2D plan and
 * 3D courses), the corner_bond setting, and the model's junction bonds honouring a detail's butt.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detailCornerBonds, cornerBondOf, coursedLayers } from './cornerBond.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { buildCanvasModel } from './canvasModel.js';
import { buildPanelModel } from './panelModel.js';
import { setCornerBond, setPlane, setLayerCornerBond } from './detailDocument.js';
import { validateDetail } from './detailValidate.js';
import { serializeDetail } from './detailSerializer.js';
import { junctionBonds } from '../geometry/junctionBonds.js';
import { sweepProfile, sweepOptionsFromElement } from '../geometry/sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { parsePath } from '../loader/loadPath.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EX = path.resolve(HERE, '../../../example/terraced-house.oebf');
const read = (rel, root = EX) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const detail = () => read('details/detail-corner-cavity-butt.json');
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

// The brick leaves' corner square in the example: the through wall's leaf y 0.043..0.145, the butting wall's x -0.145..-0.043
const S = { x0: -0.145, x1: -0.043, y0: 0.043, y1: 0.145 };

/** The brick units (layer 1) of the 3D model by course: { course -> { role -> boxes } }. */
function bricksByCourse(model) {
  const out = new Map();
  for (const p of model.prisms) {
    if (p.kind !== 'member' || p.layer !== 0 || p.course === undefined) continue;
    if (!out.has(p.course)) out.set(p.course, { 'through-wall': [], 'butting-wall': [] });
    out.get(p.course)[p.role].push(box(p.points));
  }
  return out;
}

describe('which layers bond at the corner (#267)', () => {
  test('the example corner: the two brick leaves bond, the through wall runs through on the first course', () => {
    const bonds = detailCornerBonds(detail(), profileOf);
    expect([...bonds.keys()].sort()).toEqual(['butting-wall', 'through-wall']);
    const t = bonds.get('through-wall').get(1), b = bonds.get('butting-wall').get(1);
    expect(t.partnerRole).toBe('butting-wall');
    expect([t.through(0), t.through(1), b.through(0), b.through(1)]).toEqual([true, false, false, true]);
    expect(t.square[0]).toBeCloseTo(-0.145, 9);
    expect(t.square[1]).toBeCloseTo(-0.043, 9);
    // through: to the outer face of the other leaf; stop: a joint (10 mm) short of its inner face
    expect(t.end(0)).toBeCloseTo(-0.145, 9);
    expect(t.end(1)).toBeCloseTo(-0.033, 9);
  });

  test('butt, a section, a centred member, a different material or course height, or no units: nothing bonds', () => {
    expect(detailCornerBonds({ ...detail(), corner_bond: 'butt' }, profileOf).size).toBe(0);
    expect(detailCornerBonds({ ...detail(), plane: 'section' }, profileOf).size).toBe(0);
    const centred = detail(); centred.members[0].extent = 'centred';
    expect(detailCornerBonds(centred, profileOf).size).toBe(0);
    const material = detail(); material.members[0].layer_units[0].material_id = 'mat-other-brick';
    expect(detailCornerBonds(material, profileOf).size).toBe(0);
    const course = detail(); course.members[0].layer_units[0].course_m = 0.0825;
    expect(detailCornerBonds(course, profileOf).size).toBe(0);
    const plain = detail(); delete plain.members[0].layer_units;
    expect(detailCornerBonds(plain, profileOf).size).toBe(0);
  });

  test('two leaves that do not meet (one stopped well short of the corner) do not bond', () => {
    const d = detail();
    d.members[1].layer_ends.find((e) => e.layer === 1).near_m = -0.5;
    expect(detailCornerBonds(d, profileOf).size).toBe(0);
  });

  test('two members at a nearly straight angle do not bond (other angles from 30 to 150 degrees do, #290)', () => {
    const d = detail();
    d.members[1].placement.rotation_deg = 10;   // the butting wall arrives from 190 degrees: a corner of 170 degrees
    expect(detailCornerBonds(d, profileOf).size).toBe(0);
  });

  test('cornerBondOf defaults to bonded', () => {
    expect(cornerBondOf({})).toBe('bonded');
    expect(cornerBondOf({ corner_bond: 'butt' })).toBe('butt');
  });

  test('a coursed profile region layer is a coursed layer too', () => {
    const layers = coursedLayers({ role: 'a', placement: {} }, coursedBrick);
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ key: 1, depth: 0.215, pitch: 0.225, course: 0.075, base: 0 });
  });
});

describe('the corner in 3D: alternate courses interlock (#267)', () => {
  const model = buildAxoModel(detail(), { profiles });
  const courses = bricksByCourse(model);

  test('the wall is built in courses on both leaves', () => {
    expect(courses.size).toBeGreaterThan(30);
  });

  test('on every course the corner square is covered exactly once: no gap, no double-counted volume', () => {
    for (const [, byRole] of courses) {
      const all = [...byRole['through-wall'], ...byRole['butting-wall']];
      const covered = all.reduce((n, b) => n + overlap(b, S), 0);
      expect(covered).toBeCloseTo(area(S), 9);
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlap(all[i], all[j])).toBeLessThan(1e-12);
    }
  });

  test('the leaf that covers the corner alternates course by course, starting with the through wall', () => {
    for (const [c, byRole] of courses) {
      const owner = byRole['through-wall'].some((b) => overlap(b, S) > 1e-9) ? 'through-wall' : 'butting-wall';
      expect(owner).toBe(c % 2 === 0 ? 'through-wall' : 'butting-wall');
    }
  });

  test('the leaf that stops is a joint short of the other, and the corner unit is a whole brick', () => {
    const c0 = courses.get(0), c1 = courses.get(1);
    const corner = c0['through-wall'].find((b) => overlap(b, S) > 1e-9);
    expect(corner.x1 - corner.x0).toBeCloseTo(0.215, 9);
    expect(Math.max(...c0['butting-wall'].map((b) => b.y1))).toBeCloseTo(0.033, 9);
    expect(Math.min(...c1['through-wall'].map((b) => b.x0))).toBeCloseTo(-0.033, 9);
    // the perpends of the two courses are staggered by the leaf plus a joint: a half bond for 215 mm bricks
    const firstJoint = (list) => Math.min(...list.filter((b) => b.x0 > -0.15).map((b) => b.x1));
    expect(firstJoint(c1['through-wall']) - firstJoint(c0['through-wall'])).toBeCloseTo(0.112, 9);
  });

  test('a joint material bed covers the corner once, under the through wall', () => {
    const d = detail();
    for (const m of d.members) m.layer_units[0].joint_material_id = 'mat-mortar';
    const beds = buildAxoModel(d, { profiles }).prisms.filter((p) => p.materialId === 'mat-mortar').map((p) => box(p.points));
    expect(beds).toHaveLength(2);
    expect(beds.reduce((n, b) => n + overlap(b, S), 0)).toBeCloseTo(area(S), 9);
    expect(overlap(beds[0], beds[1])).toBeLessThan(1e-12);
  });

  test('butt: every course of each leaf ends straight at its own layer end, as before', () => {
    const butt = bricksByCourse(buildAxoModel({ ...detail(), corner_bond: 'butt' }, { profiles }));
    const ends = (role, key) => new Set([...butt.values()].map((byRole) => Math.round(Math.max(...byRole[role].map((b) => b[key])) * 1e6)));
    const starts = (role, key) => new Set([...butt.values()].map((byRole) => Math.round(Math.min(...byRole[role].map((b) => b[key])) * 1e6)));
    expect([...starts('through-wall', 'x0')]).toEqual([-145000]);   // the through leaf runs on to the outer face on every course
    expect([...ends('butting-wall', 'y1')]).toEqual([43000]);        // the butting leaf stops at its inner face on every course
  });

  test('two leaves drawn from a coursed profile region layer bond the same way', () => {
    const d = detail();
    for (const m of d.members) { m.profile_id = coursedBrick.id; delete m.layer_units; delete m.layer_ends; delete m.insertion; }
    // the brick leaves' faces on the axes: through wall along +x with its leaf y 0..0.102; butting wall down -y, leaf x 0..0.102
    d.reference_lines = [];
    d.members[0].placement = { offset_x_m: 0, offset_y_m: 0.102, rotation_deg: 0 };
    d.members[1].placement = { offset_x_m: 0, offset_y_m: 0, rotation_deg: 90 };
    const bonds = detailCornerBonds(d, profileOf);
    expect(bonds.get('through-wall')?.get(1)).toBeTruthy();
    const sq = { x0: 0, x1: 0.102, y0: 0, y1: 0.102 };
    const byCourse = bricksByCourse(buildAxoModel(d, { profiles }));
    expect(byCourse.size).toBeGreaterThan(10);
    for (const [c, byRole] of byCourse) {
      const all = [...byRole['through-wall'], ...byRole['butting-wall']];
      expect(all.reduce((n, b) => n + overlap(b, sq), 0)).toBeCloseTo(area(sq), 9);
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlap(all[i], all[j])).toBeLessThan(1e-12);
      expect(byRole['through-wall'].some((b) => overlap(b, sq) > 1e-9)).toBe(c % 2 === 0);
    }
  });
});

describe('the corner in the 2D plan (#267)', () => {
  const unitsOf = (model, role) => model.primitives.filter((p) => p.ref?.role === role && p.ref.layer === 0).map((p) => box(p.points));

  test('the plan shows the course the cut passes through: at 1 m (course 13, odd) the butting wall runs through', () => {
    const model = buildCanvasModel(detail(), { profiles });
    expect(unitsOf(model, 'butting-wall').some((b) => overlap(b, S) > 1e-9)).toBe(true);
    expect(unitsOf(model, 'through-wall').some((b) => overlap(b, S) > 1e-9)).toBe(false);
  });

  test('a cut in an even course, or no cut height, shows the through wall running through', () => {
    for (const d of [{ ...detail(), cut_height_m: 0.95 }, (({ cut_height_m, ...rest }) => rest)(detail())]) {
      const model = buildCanvasModel(d, { profiles });
      expect(unitsOf(model, 'through-wall').some((b) => overlap(b, S) > 1e-9)).toBe(true);
      expect(unitsOf(model, 'butting-wall').some((b) => overlap(b, S) > 1e-9)).toBe(false);
    }
  });

  test('the first unit\'s handles sit on the first unit as drawn', () => {
    const model = buildCanvasModel(detail(), { profiles, selection: { type: 'member', role: 'butting-wall' } });
    const depth = model.handles.find((h) => h.id === 'member:butting-wall:layer:1:unit-depth');
    // course 13: the butting wall runs through, its first unit from y = 0.145 down to 0.145 - 0.215
    expect(depth.y).toBeCloseTo(0.145 - 0.215, 9);
  });
});

describe('the corner_bond setting (#267)', () => {
  test('setCornerBond stores butt and clears back to the default; a section drops it', () => {
    const d = setCornerBond(detail(), 'butt');
    expect(d.corner_bond).toBe('butt');
    expect(setCornerBond(d, 'bonded').corner_bond).toBeUndefined();
    expect(setPlane(d, 'section').corner_bond).toBeUndefined();
    expect(() => setCornerBond({ ...detail(), plane: 'section' }, 'butt')).toThrow();
    expect(() => setCornerBond(detail(), 'flemish')).toThrow();
  });

  test('it is validated and serialised', () => {
    expect(validateDetail({ ...detail(), corner_bond: 'butt' }).filter((m) => m.path === 'corner_bond')).toEqual([]);
    expect(validateDetail({ ...detail(), corner_bond: 'english' }).some((m) => m.path === 'corner_bond')).toBe(true);
    expect(validateDetail({ ...detail(), plane: 'section', corner_bond: 'butt' }).some((m) => m.path === 'corner_bond')).toBe(true);
    expect(serializeDetail({ ...detail(), corner_bond: 'butt' }).corner_bond).toBe('butt');
  });

  test('the panel says how many pairs of layers meet at the corner', () => {
    const pm = buildPanelModel({ doc: detail(), selection: null, validation: [], dirty: false, canUndo: false, canRedo: false, profiles });
    expect(pm.header.corner_bond).toBe('bonded');
    expect(pm.header.bondedPairs).toBe(1);
  });

  test('the panel lists each pair with each layer\'s own bond, and counts bonded and straight pairs (#273)', () => {
    const pm = buildPanelModel({ doc: detail(), selection: null, validation: [], dirty: false, canUndo: false, canRedo: false, profiles });
    expect(pm.header.bondPairs).toHaveLength(1);
    const [pair] = pm.header.bondPairs;
    expect(pair).toMatchObject({ bonds: true, a: { corner_bond: 'bonded' }, b: { corner_bond: 'bonded' } });
    const d = setLayerCornerBond(detail(), pair.a.role, pair.a.layer, 'butt');
    const pm2 = buildPanelModel({ doc: d, selection: null, validation: [], dirty: false, canUndo: false, canRedo: false, profiles });
    expect(pm2.header.bondPairs[0]).toMatchObject({ bonds: false, a: { corner_bond: 'butt' }, b: { corner_bond: 'bonded' } });
    expect(pm2.header.straightPairs).toBe(1);
    expect(pm2.header.bondedPairs).toBe(0);
  });
});

describe('a junction whose detail is a butt is not bonded in the model (#267)', () => {
  const FX = path.resolve(HERE, '../../tests/fixtures/coursed-house.oebf');
  const fx = (rel) => read(rel, FX);
  const shapes = buildProfileShape(fx('profiles/profile-cavity-250-coursed.json'));
  const items = ['element-wall-north-gf', 'element-wall-east-gf'].map((id) => {
    const element = fx(`elements/${id}.json`);
    return { id, points: parsePath(fx(`paths/${element.path_id}.json`)).points, shapes, options: sweepOptionsFromElement(element) };
  });
  const ne = { ...fx('junctions/junction-ne-corner.json'), detail_id: 'detail-x', trim_method: undefined };
  const sweepNorth = (bonds) => sweepProfile(items[0].points, shapes, { ...items[0].options, bonds: bonds.get(items[0].id) });
  const brickOf = (meshes) => meshes.find((m) => m.bondedEnds?.includes('end')) ?? null;

  test('bonded (the default) bonds the brick leaf at the corner; butt leaves it unbonded', () => {
    const bonded = junctionBonds(items, [ne], { details: [{ id: 'detail-x', type: 'Detail', plane: 'plan', members: [] }] });
    expect(bonded.get(items[0].id).end.courseBond).toBeUndefined();
    expect(brickOf(sweepNorth(bonded))).not.toBeNull();
    const butt = junctionBonds(items, [ne], { details: [{ id: 'detail-x', type: 'Detail', plane: 'plan', members: [], corner_bond: 'butt' }] });
    expect(butt.get(items[0].id).end.courseBond).toBe(false);
    expect(brickOf(sweepNorth(butt))).toBeNull();
  });
});

describe('layer_bonds (#273)', () => {
  const doc = () => ({ ...detail(), members: detail().members.map((m) => ({ ...m })) });
  const role = () => doc().members[0].role;

  test('setLayerCornerBond stores, replaces and removes an entry, and the array when empty', () => {
    let d = setLayerCornerBond(doc(), role(), 2, 'butt');
    expect(d.members[0].layer_bonds).toEqual([{ layer: 2, corner_bond: 'butt' }]);
    d = setLayerCornerBond(d, role(), 1, 'bonded');
    expect(d.members[0].layer_bonds).toEqual([{ layer: 1, corner_bond: 'bonded' }, { layer: 2, corner_bond: 'butt' }]);
    d = setLayerCornerBond(d, role(), 2, 'bonded');
    expect(d.members[0].layer_bonds[1]).toEqual({ layer: 2, corner_bond: 'bonded' });
    for (const empty of [null, undefined, '']) d = setLayerCornerBond(d, role(), 2, empty);
    d = setLayerCornerBond(d, role(), 1, null);
    expect(d.members[0].layer_bonds).toBeUndefined();
  });

  test('setLayerCornerBond refuses a bad value, a bad layer, an unknown member and a section', () => {
    expect(() => setLayerCornerBond(doc(), role(), 2, 'flemish')).toThrow(/bonded or butt/);
    expect(() => setLayerCornerBond(doc(), role(), 0, 'butt')).toThrow(/from 1/);
    expect(() => setLayerCornerBond(doc(), 'nope', 1, 'butt')).toThrow(/No member/);
    expect(() => setLayerCornerBond({ ...doc(), plane: 'section' }, role(), 1, 'butt')).toThrow(/plan/);
  });

  test('a section drops the members\' layer_bonds; the serialiser keeps them', () => {
    const d = setLayerCornerBond(doc(), role(), 2, 'butt');
    expect(serializeDetail(d).members[0].layer_bonds).toEqual([{ layer: 2, corner_bond: 'butt' }]);
    expect(setPlane(d, 'section').members.every((m) => m.layer_bonds === undefined)).toBe(true);
  });

  test('the validator accepts layer_bonds and rejects bad entries, duplicates and sections', () => {
    const bad = (lb, over = {}) => { const d = { ...doc(), ...over }; d.members = d.members.map((m, i) => (i ? m : { ...m, layer_bonds: lb })); return validateDetail(d, {}).filter((p) => p.path.includes('layer_bonds')); };
    expect(bad([{ layer: 2, corner_bond: 'butt' }])).toEqual([]);
    expect(bad([{ layer: 2, corner_bond: 'x' }]).map((p) => p.path)).toContain('members[0].layer_bonds[0].corner_bond');
    expect(bad([{ layer: 0, corner_bond: 'butt' }])).toHaveLength(1);
    expect(bad([{ layer: 1, corner_bond: 'butt' }, { layer: 1, corner_bond: 'bonded' }]).some((p) => /twice/.test(p.message))).toBe(true);
    expect(bad([{ layer: 1, corner_bond: 'butt', extra: 1 }])).toHaveLength(1);
    expect(bad('x')).toHaveLength(1);
    expect(bad([{ layer: 1, corner_bond: 'butt' }], { plane: 'section' }).some((p) => p.code === 'layer-bonds-plane' || /plan/.test(p.message))).toBe(true);
  });
});
