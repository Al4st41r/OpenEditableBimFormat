/**
 * Coursed layers of a plan detail bonded at a corner other than a right angle (#290): detailCornerBonds in
 * cornerBond.js, the cut corner units of buildMemberShapes (2D plan and 3D courses) and the 3D view (buildAxoModel).
 * Even courses lap (one leaf runs through to the other's outer face, the other stops a joint short of the first's
 * inner face); odd courses are cut on the corner's bisector, half a joint either side.
 */
import { describe, test, expect } from 'vitest';
import { detailCornerBonds } from './cornerBond.js';
import { buildMemberShapes } from './memberShapes.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';

const T = 0.1025, JOINT = 0.01;
// a brick leaf as a band drawn as units, with a bed of mortar
const bandProfile = {
  id: 'p-band', width: T, origin: { x: 0, y: 0 }, alignment: 'left-face', profile_type: 'wall',
  assembly: [{ layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: T, function: 'finish' }],
};
const bandUnits = [{ layer: 1, depth_m: 0.215, repeat_m: 0.225, height_m: 0.065, course_m: 0.075, joint_material_id: 'mat-mortar' }];
// a brick leaf as a profile region that repeats along and up the wall
const regionProfile = {
  id: 'p-region', width: T, origin: { x: 0, y: 0 }, alignment: 'left-face', profile_type: 'wall',
  assembly: [{
    layer: 1, name: 'Brick', material_id: 'mat-brick', function: 'finish', type: 'region',
    vertices: [{ x: 0, y: 0 }, { x: T, y: 0 }, { x: T, y: 0.065 }, { x: 0, y: 0.065 }],
    depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075, offset_x_m: 0.1125,
  }],
};
// the band with its origin on its other face, so a member leaving J the other way round keeps its leaf outside
const bandProfileR = { ...bandProfile, id: 'p-band-r', origin: { x: T, y: 0 } };
const profiles = { [bandProfile.id]: bandProfile, [bandProfileR.id]: bandProfileR, [regionProfile.id]: regionProfile };
const profileOf = (id) => profiles[id];

/**
 * An L corner at J (the origin) between wall A, leaving J along 0 degrees, and wall B, along `angle` degrees away from
 * J. Both leaves lie outside the corner. B arrives at J (backward), or with `forward` leaves it, on the band profile
 * with its origin on the other face so its leaf still lies outside.
 */
function corner(angle, profileId, { forward = false } = {}) {
  const units = profileId === bandProfile.id ? { layer_units: bandUnits } : {};
  const b = forward
    ? { extent: 'forward', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: angle } }
    : { extent: 'backward', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: angle + 180 } };
  return {
    id: 'detail-angled', plane: 'plan', cut_height_m: 0.1, geometry: { extrusion_m: 0.3, regions: [] },
    members: [
      { role: 'wall-a', kind: 'wall', profile_id: profileId, extent: 'forward', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 }, ...units },
      { role: 'wall-b', kind: 'wall', profile_id: forward ? bandProfileR.id : profileId, ...b, ...units },
    ],
  };
}

const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const offLine = (p, dir) => Math.abs(p.x * dir.y - p.y * dir.x);   // distance from the line through J along dir

/** The two points of a cell nearest J along an arm: its corner end. */
const cornerEnd = (points, dir) => [...points].sort((p, q) => dot(p, dir) - dot(q, dir)).slice(0, 2);

/** The shapes of a member as the 2D plan (or with `extra`, the 3D courses) builds them. */
function shapesOf(d, role, extra = {}) {
  const bonds = detailCornerBonds(d, profileOf);
  const m = d.members.find((x) => x.role === role);
  return buildMemberShapes(m, profileOf(m.profile_id), { plane: 'plan', length: 0.6, cornerBonds: bonds.get(role), cutHeightM: d.cut_height_m, ...extra }).shapes;
}

const variants = [
  ['band drawn as units', bandProfile.id, {}],
  ['region layer that repeats', regionProfile.id, {}],
  ['band, B leaving J (forward)', bandProfile.id, { forward: true }],
];

for (const angle of [135, 60]) {
  describe(`a ${angle} degree corner (#290)`, () => {
    const armA = deg(0), armB = deg(angle), bis = deg(angle / 2);
    const acrossB = { x: -armB.y, y: armB.x };   // a normal to B's line

    for (const [name, profileId, opts] of variants) {
      test(`${name}: both leaves bond; course 0 laps, course 1 is cut on the bisector`, () => {
        const d = corner(angle, profileId, opts);
        const bonds = detailCornerBonds(d, profileOf);
        const a = bonds.get('wall-a')?.get(1), b = bonds.get('wall-b')?.get(1);
        expect(a).toBeTruthy();
        expect(b).toBeTruthy();
        expect(a.angled).toBe(true);
        expect([0, 1, 2, 3].map((c) => a.how(c))).toEqual(['through', 'mitre', 'through', 'mitre']);
        expect([0, 1, 2, 3].map((c) => b.how(c))).toEqual(['stop', 'mitre', 'stop', 'mitre']);
        expect(a.through(0)).toBe(true);
        expect(a.through(1)).toBe(false);
        expect(a.endLine(1).slope).not.toBe(0);
      });

      test(`${name}: the corner units of course 1 are cut half a joint off the bisector`, () => {
        const d = corner(angle, profileId, opts);
        for (const [role, arm] of [['wall-a', armA], ['wall-b', armB]]) {
          const units = shapesOf(d, role).filter((s) => !s.bed);
          expect(units.every((s) => s.bonded === 'mitre')).toBe(true);
          const first = units.find((s) => s.cut);
          expect(first).toBeTruthy();
          expect(units.filter((s) => s.cut)).toHaveLength(1);
          for (const p of cornerEnd(first.points, arm)) expect(offLine(p, bis)).toBeCloseTo(JOINT / 2, 9);
          // the units of the two leaves do not overlap: each corner end is on its own side of the bisector
          const sideOf = (p) => Math.sign(p.x * bis.y - p.y * bis.x);
          const sides = new Set(first.points.map(sideOf));
          expect(sides.size).toBe(1);
        }
      });

      test(`${name}: on course 0, A runs through to B's outer face and B stops a joint short of A's inner face`, () => {
        const d = { ...corner(angle, profileId, opts), cut_height_m: 0.03 };
        const a = shapesOf(d, 'wall-a').filter((s) => !s.bed);
        const b = shapesOf(d, 'wall-b').filter((s) => !s.bed);
        expect(a.every((s) => s.bonded === 'through')).toBe(true);
        expect(b.every((s) => s.bonded === 'stop')).toBe(true);
        // A's corner end lies along B's outer face, T from B's line on the outside
        const outer = -Math.sign(dot(armA, acrossB));
        for (const p of cornerEnd(a.find((s) => s.cut).points, armA)) expect(dot(p, acrossB)).toBeCloseTo(outer * T, 9);
        // B's corner end lies a joint (square to A's face) inside A's inner face (y = 0), on the corner's side
        for (const p of cornerEnd(b.find((s) => s.cut).points, armB)) expect(p.y).toBeCloseTo(JOINT, 9);
      });
    }

    test('the bed of mortar under each leaf ends on the bisector', () => {
      const d = corner(angle, bandProfile.id);
      for (const [role, arm] of [['wall-a', armA], ['wall-b', armB]]) {
        const bed = shapesOf(d, role).find((s) => s.bed);
        expect(bed).toBeTruthy();
        for (const p of cornerEnd(bed.points, arm)) expect(offLine(p, bis)).toBeLessThan(1e-9);
      }
    });

    test('3D courses: every course has one cut corner unit per leaf, mitred on odd courses', () => {
      for (const profileId of [bandProfile.id, regionProfile.id]) {
        const d = corner(angle, profileId);
        for (const role of ['wall-a', 'wall-b']) {
          const shapes = shapesOf(d, role, { courses: true, wallTop: 0.3, cutHeightM: undefined }).filter((s) => !s.bed);
          const courses = [...new Set(shapes.map((s) => s.course))].sort();
          expect(courses).toEqual([0, 1, 2, 3]);
          for (const c of courses) {
            const cut = shapes.filter((s) => s.course === c && s.cut);
            expect(cut).toHaveLength(1);
            expect(cut[0].bonded).toBe(c % 2 ? 'mitre' : role === 'wall-a' ? 'through' : 'stop');
          }
        }
      }
    });

    test('3D view: the corner prisms of an odd course are slanted on the bisector', () => {
      for (const profileId of [bandProfile.id, regionProfile.id]) {
        const model = buildAxoModel(corner(angle, profileId), { profiles });
        for (const [role, arm] of [['wall-a', armA], ['wall-b', armB]]) {
          const prisms = model.prisms.filter((p) => p.role === role && p.course === 1 && p.materialId === 'mat-brick');
          expect(prisms.length).toBeGreaterThan(1);
          // the corner prism: the one reaching nearest J along the arm
          const near = (p) => Math.min(...p.points.map((q) => dot(q, arm)));
          const first = prisms.reduce((best, p) => (near(p) < near(best) ? p : best));
          expect(first.w0).toBeCloseTo(0.075, 9);
          for (const p of cornerEnd(first.points, arm)) expect(offLine(p, bis)).toBeCloseTo(JOINT / 2, 9);
        }
      }
    });
  });
}

describe('corners that are not bonded or are right angles (#290)', () => {
  test('a 170 degree corner is not bonded', () => {
    for (const profileId of [bandProfile.id, regionProfile.id]) {
      expect(detailCornerBonds(corner(170, profileId), profileOf).size).toBe(0);
    }
  });

  test('a right angle still alternates through and stop, square, with no cut units', () => {
    for (const profileId of [bandProfile.id, regionProfile.id]) {
      const d = corner(90, profileId);
      const a = detailCornerBonds(d, profileOf).get('wall-a').get(1);
      expect(a.angled).toBeUndefined();
      expect([0, 1].map((c) => a.how(c))).toEqual(['through', 'stop']);
      expect(a.endLine(1)).toEqual({ v: a.end(1), slope: 0 });
      for (const role of ['wall-a', 'wall-b']) {
        const shapes = shapesOf(d, role, { courses: true, wallTop: 0.3, cutHeightM: undefined });
        expect(shapes.some((s) => s.cut)).toBe(false);
        expect(shapes.some((s) => s.bonded === 'mitre')).toBe(false);
      }
    }
  });
});
