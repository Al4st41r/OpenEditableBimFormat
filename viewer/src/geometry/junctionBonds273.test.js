/**
 * Corner bond per layer and bands built as units in the model (#273): junctionBonds.js (buttLayers, bandUnits),
 * cornerLayers.js (detailPlanMap members), courseBond.js (bandUnits) and sweep.js (bondedShapes, the bed), checked on
 * the terraced house, whose corner detail draws the brick leaf (layer 1) as units in courses.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile, sweepOptionsFromElement, bondedShapes, meshesWithBeds } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { parsePath } from '../loader/loadPath.js';
import { junctionBonds, buttLayers } from './junctionBonds.js';
import { detailPlanMap } from './cornerLayers.js';
import { bandUnits, courseRows, BED_RECESS_M } from './courseBond.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/coursed-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(EX, rel), 'utf8'));
const cavity = read('profiles/profile-cavity-250.json');
const DETAIL = read('details/detail-corner-cavity-butt.json');
const CORNERS = ['ne', 'nw', 'se', 'sw'].map((c) => read(`junctions/junction-${c}-corner.json`));
const NORTH = 'element-wall-north-gf', EAST = 'element-wall-east-gf', SOUTH = 'element-wall-south-gf';

const wallOf = (c, height) => {
  const id = `element-wall-${c}-gf`;
  const element = read(`elements/${id}.json`);
  return { id, points: parsePath(read(`paths/${element.path_id}.json`)).points, shapes: buildProfileShape(cavity, height), options: sweepOptionsFromElement(element), profile: cavity };
};
const WALLS = ['north', 'east', 'south', 'west'].map((c) => wallOf(c));

/** The detail with each member changed by `fn(member, index)`, and the detail's own fields by `top`. */
const detailWith = (fn, top = {}) => ({ ...structuredClone(DETAIL), ...top, members: structuredClone(DETAIL).members.map(fn) });

function sweepAll(walls, junctions, details) {
  const bonds = junctionBonds(walls, junctions, { details });
  const meshes = new Map(walls.map((w) => [w.id, sweepProfile(w.points, w.shapes, { ...w.options, bonds: bonds.get(w.id) })]));
  return { bonds, meshes };
}

const PIECE = 24;                                   // vertices of one unit (a box) as sweep.js lays it
function boxes(m, rowPitch = 0.075) {
  const out = [];
  for (let u = 0; u < m.vertices.length / 3; u += PIECE) {
    const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
    for (let i = u; i < u + PIECE; i++) {
      const [x, y, z] = [m.vertices[3 * i], m.vertices[3 * i + 1], m.vertices[3 * i + 2]];
      b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
      b.z0 = Math.min(b.z0, z); b.z1 = Math.max(b.z1, z);
    }
    b.row = Math.round(b.z0 / rowPitch);
    out.push(b);
  }
  return out;
}
const overlapArea = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
const S = { x0: 5.443, x1: 5.545, y0: 8.543, y1: 8.645 };     // the brick leaves' corner square at NE

function extent(m) {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (let i = 0; i < m.vertices.length; i += 3) {
    b.x0 = Math.min(b.x0, m.vertices[i]); b.x1 = Math.max(b.x1, m.vertices[i]);
    b.y0 = Math.min(b.y0, m.vertices[i + 1]); b.y1 = Math.max(b.y1, m.vertices[i + 1]);
    b.z0 = Math.min(b.z0, m.vertices[i + 2]); b.z1 = Math.max(b.z1, m.vertices[i + 2]);
  }
  return b;
}

/** Signed volume of a closed mesh. */
function volume(m) {
  let v = 0;
  const p = (i) => [m.vertices[3 * i], m.vertices[3 * i + 1], m.vertices[3 * i + 2]];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(m.indices[t]), p(m.indices[t + 1]), p(m.indices[t + 2])];
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return Math.abs(v);
}

describe('bandUnits: a band layer as units in courses (#273)', () => {
  const band = buildProfileShape(cavity)[0];
  const unit = DETAIL.members[0].layer_units[0];

  test('the unit is the band\'s thickness, height_m tall on the band\'s bottom; courses up to the band\'s top', () => {
    const c = bandUnits(band, unit);
    expect(c.points.map((p) => p.x).sort()).toEqual(band.points.map((p) => p.x).sort());
    expect(Math.min(...c.points.map((p) => p.y))).toBe(0);
    expect(Math.max(...c.points.map((p) => p.y))).toBeCloseTo(0.065, 9);
    expect(c.repeat).toEqual({ alongRun: true, up: true, depth: 0.215, pitchRun: 0.225, pitchUp: 0.075, stagger: 0.1125, rise: 0 });
    expect(c.rowTop).toBe(2.7);
    expect(courseRows(c)).toHaveLength(36);                     // as the detail's 3D view: floor((2.7 - 0.065) / 0.075) + 1
    expect(c.materialId).toBe(band.materialId);
    expect(c.layer).toBe(1);
    expect(c.bed).toBeUndefined();
  });

  test('material_id and joint_material_id: units of their own material, in a recessed bed of the joint material', () => {
    const c = bandUnits(band, { ...unit, material_id: 'mat-brick-facing', joint_material_id: 'mat-mortar' });
    expect(c.materialId).toBe('mat-brick-facing');
    expect(c.jointMaterialId).toBe('mat-mortar');
    expect(c.bed.materialId).toBe('mat-mortar');
    const xs = c.bed.points.map((p) => p.x), bx = band.points.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(Math.min(...bx) + BED_RECESS_M, 9);
    expect(Math.max(...xs)).toBeCloseTo(Math.max(...bx) - BED_RECESS_M, 9);
    expect(Math.max(...c.bed.points.map((p) => p.y))).toBe(2.7);
  });

  test('no units for a unit without height_m or course_m, or a shape that is not a band', () => {
    expect(bandUnits(band, { ...unit, course_m: undefined })).toBeNull();
    expect(bandUnits(band, { ...unit, height_m: undefined })).toBeNull();
    expect(bandUnits({ ...band, width: 0 }, unit)).toBeNull();
    expect(bandUnits(bandUnits(band, unit), unit)).toBeNull();
  });
});

describe('detailPlanMap says which member went to which wall (#273)', () => {
  test('members.a is the member mapped onto walls[0] (the through wall), members.b onto walls[1]', () => {
    const A = { arm: { x: 0, y: -1 }, binormal: { x: -1, y: 0 }, shapes: WALLS[1].shapes };   // east wall at NE, runs through
    const B = { arm: { x: -1, y: 0 }, binormal: { x: 0, y: -1 }, shapes: WALLS[0].shapes };   // north wall at NE
    const map = detailPlanMap(DETAIL, [A, B], new Map([[cavity.id, cavity]]));
    expect(map.members.a.role).toBe('through-wall');
    expect(map.members.b.role).toBe('butting-wall');
    expect(map.members.a).toBe(DETAIL.members[0]);             // the member as in detail.members, with its layer_units
  });
});

describe('a band drawn as units by the corner detail is built as units in the model, bonded at the corner (#273)', () => {
  const { bonds, meshes } = sweepAll(WALLS, CORNERS, [DETAIL]);

  test('each wall\'s bonds carry the detail\'s layer_units entry for the brick leaf, and the partner\'s shapes as swept', () => {
    for (const w of WALLS) {
      for (const end of ['start', 'end']) {
        const b = bonds.get(w.id)[end];
        expect(b.bandUnits.map((u) => (u ? u.layer : null))).toEqual([1, null, null, null]);
        expect(b.shapes[0].repeat?.pitchUp).toBe(0.075);
        expect(b.shapes[1].repeat).toBeUndefined();
        expect(b.buttLayers).toBeUndefined();
        expect(b.courseBond).toBeUndefined();
      }
    }
  });

  test('without the detail the brick leaf stays a band', () => {
    const plain = junctionBonds(WALLS, CORNERS);
    expect(plain.get(EAST).start.bandUnits).toBeUndefined();
    const m = sweepProfile(WALLS[1].points, WALLS[1].shapes, { ...WALLS[1].options, bonds: plain.get(EAST) });
    expect(m[0].bondedEnds).toBeUndefined();
    expect(m[0].indices.length).toBeLessThan(200);
  });

  test('a detail that does not fit the corner builds no units', () => {
    const shifted = structuredClone(DETAIL);
    shifted.members[0].placement.offset_y_m = 0.05;
    expect(junctionBonds(WALLS, CORNERS, { details: [shifted] }).get(EAST).start.bandUnits).toBeUndefined();
  });

  test('at NE the brick units of the two walls interlock: no overlap, the corner square covered on all 36 courses', () => {
    const north = meshes.get(NORTH)[0], east = meshes.get(EAST)[0];
    expect(north.bondedEnds.sort()).toEqual(['end', 'start']);
    expect(east.bondedEnds.sort()).toEqual(['end', 'start']);
    const all = [...boxes(north), ...boxes(east)];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      if (all[i].row === all[j].row) expect(overlapArea(all[i], all[j])).toBeLessThan(1e-9);
    }
    expect(Math.max(...all.map((b) => b.row))).toBe(35);
    for (let r = 0; r < 36; r++) {
      const covered = all.filter((b) => b.row === r).reduce((a, b) => a + overlapArea(b, S), 0);
      expect(covered).toBeCloseTo(area(S), 6);
    }
    // the east wall has priority, so it runs through on the first course
    const r0 = boxes(east).filter((b) => b.row === 0).find((b) => overlapArea(b, S) > 1e-9);
    expect(r0.y1).toBeCloseTo(8.645, 6);
    // the other layers are still cut at the detail's layer ends
    expect(meshes.get(EAST)[1].cutEnds.sort()).toEqual(['end', 'start']);
  });

  test('the units hold less than the band by the joints: a sensible volume', () => {
    const band = sweepProfile(WALLS[1].points, WALLS[1].shapes, { ...WALLS[1].options, bonds: junctionBonds(WALLS, CORNERS, { details: [{ ...DETAIL, members: DETAIL.members.map(({ layer_units, ...m }) => m) }] }).get(EAST) })[0];
    const ratio = volume(meshes.get(EAST)[0]) / volume(band);
    expect(ratio).toBeGreaterThan(0.75);                        // 215 x 65 units at 225 x 75: about 0.83 of the band
    expect(ratio).toBeLessThan(0.9);
  });

  test('meshesWithBeds draws the bed as a mesh of its own, after its units, so the loaders and the editor show it', () => {
    const d = detailWith((m) => ({ ...m, layer_units: m.layer_units.map((u) => ({ ...u, material_id: 'mat-brick-facing', joint_material_id: 'mat-mortar' })) }));
    const east = sweepAll(WALLS, CORNERS, [d]).meshes.get(EAST);
    const flat = meshesWithBeds(east);
    expect(flat).toHaveLength(5);
    expect(flat[0].materialId).toBe('mat-brick-facing');
    expect(flat[0].bed).toBeUndefined();
    expect(flat[1].materialId).toBe('mat-mortar');
    expect(flat[1].vertices).toBe(east[0].bed.vertices);
    expect(flat.slice(2)).toEqual(east.slice(1));
    // nothing to draw: the same array back
    const plain = sweepAll(WALLS, CORNERS, []).meshes.get(EAST);
    expect(meshesWithBeds(plain)).toBe(plain);
  });

  test('material_id and joint_material_id: the units in their own material, the bed as the mesh\'s bed, cut at the layer end', () => {
    const d = detailWith((m) => ({ ...m, layer_units: m.layer_units.map((u) => ({ ...u, material_id: 'mat-brick-facing', joint_material_id: 'mat-mortar' })) }));
    const { meshes: ms } = sweepAll(WALLS, CORNERS, [d]);
    const east = ms.get(EAST);
    expect(east).toHaveLength(4);                               // one mesh per layer still
    expect(east[0].materialId).toBe('mat-brick-facing');
    expect(east[0].bondedEnds.sort()).toEqual(['end', 'start']);
    expect(east[0].bed.materialId).toBe('mat-mortar');
    expect(east[0].bed.cutEnds.sort()).toEqual(['end', 'start']);
    const e = extent(east[0].bed);
    expect(e.x1).toBeCloseTo(5.545 - BED_RECESS_M, 5);         // set back from the outer face
    expect(e.y1).toBeCloseTo(8.645, 5);                         // the through wall's bed covers the corner square
    expect(e.z1).toBeCloseTo(2.7, 5);
    // the partner wall pairs with the units by their material, so the bond holds
    expect(ms.get(NORTH)[0].bondedEnds.sort()).toEqual(['end', 'start']);
    expect(extent(ms.get(NORTH)[0].bed).x1).toBeCloseTo(5.443, 5);   // the butting wall's bed stops at the inner edge of S
  });

  test('bondedShapes applies the units to a band only, so a jointCells sweep of the same shapes is not undone', () => {
    const b = bonds.get(EAST);
    const shapes = bondedShapes(WALLS[1].shapes, b);
    expect(shapes[0].fromBand).toBe(true);
    expect(shapes.slice(1)).toEqual(WALLS[1].shapes.slice(1));
    const already = [{ ...shapes[0], materialId: 'mat-mortar' }, ...shapes.slice(1)];
    expect(bondedShapes(already, b)[0]).toBe(already[0]);
    expect(bondedShapes(WALLS[1].shapes, undefined)).toBe(WALLS[1].shapes);
  });

  test('a wall with two such corners takes its units from the first junction that gives it any', () => {
    const long = detailWith((m) => ({ ...m, layer_units: m.layer_units.map((u) => ({ ...u, depth_m: 0.44, repeat_m: 0.45 })) }), { id: 'detail-long' });
    const corners = CORNERS.map((j) => (j.id === 'junction-se-corner' ? { ...j, detail_id: 'detail-long' } : j));
    const b = junctionBonds(WALLS, corners, { details: [DETAIL, long] });
    // east is in NE (first) and SE: NE's units at both its ends; south is in SE (first) and SW
    expect(b.get(EAST).start.bandUnits[0].depth_m).toBe(0.215);
    expect(b.get(EAST).end.bandUnits[0].depth_m).toBe(0.215);
    expect(b.get(SOUTH).start.bandUnits[0].depth_m).toBe(0.44);
    expect(b.get(SOUTH).end.bandUnits[0].depth_m).toBe(0.44);
    // and the partner sees the wall's units as they are swept
    expect(b.get(SOUTH).start.shapes[0].repeat.depth).toBe(0.215);
    expect(b.get(EAST).end.shapes[0].repeat.depth).toBe(0.44);
  });
});

describe('corner bond per layer (#273)', () => {
  const butt = (bonds, id, end) => bonds.get(id)[end].buttLayers ?? [];

  test('a detail whose corner_bond is butt, and that fits: every coursed layer is listed as butt and cut straight', () => {
    const { bonds, meshes } = sweepAll(WALLS, CORNERS, [{ ...DETAIL, corner_bond: 'butt' }]);
    expect(butt(bonds, EAST, 'start')).toEqual([1]);
    expect(butt(bonds, NORTH, 'end')).toEqual([1]);
    expect(bonds.get(EAST).start.courseBond).toBeUndefined();
    const east = meshes.get(EAST)[0];
    expect(east.bondedEnds).toBeUndefined();
    expect(east.cutEnds.sort()).toEqual(['end', 'start']);
    expect(extent(east).y1).toBeCloseTo(8.645, 5);              // cut at its layer end (near_m 0.145 past J): over the corner square
  });

  test('one member\'s layer_bonds sets its layer butt: the partner layer of the other wall is butt too', () => {
    const d = detailWith((m, i) => (i === 0 ? { ...m, layer_bonds: [{ layer: 1, corner_bond: 'butt' }] } : m));
    const { bonds, meshes } = sweepAll(WALLS, CORNERS, [d]);
    expect(butt(bonds, EAST, 'start')).toEqual([1]);
    expect(butt(bonds, NORTH, 'end')).toEqual([1]);
    expect(meshes.get(EAST)[0].bondedEnds).toBeUndefined();
    expect(meshes.get(NORTH)[0].bondedEnds).toBeUndefined();
  });

  test('layer_bonds bonded on both members overrides a butt detail; on one only, the pair stays butt', () => {
    const both = detailWith((m) => ({ ...m, layer_bonds: [{ layer: 1, corner_bond: 'bonded' }] }), { corner_bond: 'butt' });
    const r1 = sweepAll(WALLS, CORNERS, [both]);
    expect(butt(r1.bonds, EAST, 'start')).toEqual([]);
    expect(r1.meshes.get(EAST)[0].bondedEnds.sort()).toEqual(['end', 'start']);
    const one = detailWith((m, i) => (i === 1 ? { ...m, layer_bonds: [{ layer: 1, corner_bond: 'bonded' }] } : m), { corner_bond: 'butt' });
    const r2 = sweepAll(WALLS, CORNERS, [one]);
    expect(butt(r2.bonds, EAST, 'start')).toEqual([1]);
    expect(butt(r2.bonds, NORTH, 'end')).toEqual([1]);
  });

  test('the brick leaf bonds while the block leaf butts', () => {
    const d = detailWith((m) => ({
      ...m,
      layer_units: [...m.layer_units, { layer: 3, depth_m: 0.44, repeat_m: 0.45, height_m: 0.215, course_m: 0.225 }],
      layer_bonds: [{ layer: 3, corner_bond: 'butt' }],
    }));
    const { bonds, meshes } = sweepAll(WALLS, CORNERS, [d]);
    expect(butt(bonds, EAST, 'start')).toEqual([3]);
    const east = meshes.get(EAST);
    expect(east[0].bondedEnds.sort()).toEqual(['end', 'start']);
    expect(east[2].bondedEnds).toBeUndefined();
    expect(east[2].cutEnds.sort()).toEqual(['end', 'start']);
    expect(boxes(east[2], 0.225).length).toBeGreaterThan(10);  // the block leaf is in units too
  });

  test('a butt detail that does not fit the corner falls back to the whole junction: courseBond false', () => {
    const shifted = structuredClone({ ...DETAIL, corner_bond: 'butt' });
    shifted.members[0].placement.offset_y_m = 0.05;
    const b = junctionBonds(WALLS, CORNERS, { details: [shifted] });
    expect(b.get(EAST).start.courseBond).toBe(false);
    expect(b.get(EAST).start.buttLayers).toBeUndefined();
    const bonded = junctionBonds(WALLS, CORNERS, { details: [{ ...shifted, corner_bond: 'bonded' }] });
    expect(bonded.get(EAST).start.courseBond).toBeUndefined();
  });

  test('buttLayers on coursed region layers: a butt layer takes its partner with it, either way round', () => {
    const coursed = JSON.parse(fs.readFileSync(path.join(FX, 'profiles/profile-cavity-250-coursed.json'), 'utf8'));
    const shapes = buildProfileShape(coursed);                  // brick (1) and block (3) repeat; PIR and plaster do not
    const member = (bonds) => ({ layer_bonds: bonds });
    expect(buttLayers({}, shapes, member([]), shapes, member([]))).toEqual([[], []]);
    expect(buttLayers({}, shapes, member([{ layer: 3, corner_bond: 'butt' }]), shapes, member([]))).toEqual([[3], [3]]);
    expect(buttLayers({}, shapes, member([]), shapes, member([{ layer: 1, corner_bond: 'butt' }]))).toEqual([[1], [1]]);
    expect(buttLayers({ corner_bond: 'butt' }, shapes, member([{ layer: 1, corner_bond: 'bonded' }]), shapes, member([{ layer: 1, corner_bond: 'bonded' }]))).toEqual([[3], [3]]);
  });
});

describe('walls of different heights: the courses count up each wall\'s own height (#273)', () => {
  // the north wall 1.5 m tall, the east wall 2.7 m: rowTop of a band built as units is its wall's height
  const walls = [wallOf('north', 1.5), wallOf('east', 2.7), wallOf('south', 2.7), wallOf('west', 1.5)];
  const { bonds, meshes } = sweepAll(walls, CORNERS, [DETAIL]);

  test('rowTop is each wall\'s height, so the partner rows are counted right', () => {
    expect(bonds.get(EAST).start.shapes[0].rowTop).toBe(1.5);   // the north wall's units, as the east wall sees them
    expect(courseRows(bonds.get(EAST).start.shapes[0])).toHaveLength(20);
    expect(bonds.get(NORTH).end.shapes[0].rowTop).toBe(2.7);
    expect(courseRows(bonds.get(NORTH).end.shapes[0])).toHaveLength(36);
  });

  test('up to the lower wall\'s last course the leaves interlock; above it the taller leaf runs on to J', () => {
    const north = boxes(meshes.get(NORTH)[0]), east = boxes(meshes.get(EAST)[0]);
    expect(Math.max(...north.map((b) => b.row))).toBe(19);
    expect(Math.max(...east.map((b) => b.row))).toBe(35);
    const all = [...north, ...east];
    for (let r = 0; r < 20; r++) {
      const row = all.filter((b) => b.row === r);
      for (let i = 0; i < row.length; i++) for (let j = i + 1; j < row.length; j++) expect(overlapArea(row[i], row[j])).toBeLessThan(1e-9);
      expect(row.reduce((a, b) => a + overlapArea(b, S), 0)).toBeCloseTo(area(S), 6);
    }
    for (let r = 20; r < 36; r++) {
      const top = Math.max(...east.filter((b) => b.row === r).map((b) => b.y1));
      expect(top).toBeCloseTo(8.5, 6);                          // the path end J: no partner course to bond with
    }
  });
});
