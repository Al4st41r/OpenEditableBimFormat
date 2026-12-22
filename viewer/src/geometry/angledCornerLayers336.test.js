/**
 * Corners between 30 and 150 degrees built like right-angle ones (#336): every layer of two cavity walls meets its own
 * layer, a plan detail drawn at the same angle is placed on the walls (its layer_ends, layer_bonds and bands as units),
 * and the quantities count each layer once. junctionBonds.js, cornerLayers.js and sweep.js together, on the terraced
 * house's cavity profile and its corner detail turned to other angles.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { junctionBonds, junctionCorner } from './junctionBonds.js';
import { BED_RECESS_M } from './courseBond.js';
import { cornerFrame } from '../detail/detailFrame.js';
import { computeQuantities } from '../quantities/quantities.js';
import { meshVolume } from '../quantities/meshVolume.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(EX, rel), 'utf8'));
const cavity = read('profiles/profile-cavity-250.json');
const DETAIL = read('details/detail-corner-cavity-butt.json');
const shapes = buildProfileShape(cavity);
const LENGTH = 2, HEIGHT = 2.7;
const xs = shapes.flatMap((s) => s.points.map((p) => p.x));
const OUTER = Math.min(...xs);                                       // profile x of the brick's outer face
const rad = (d) => (d * Math.PI) / 180;
const P = (x, y) => ({ x, y, z: 0 });

/** Two walls at J = (0, 0), `angle` degrees between them, their brick outside: A arrives, B leaves; or A is drawn from J. */
function corner(angle, rule = 'butt') {
  const b = { x: Math.cos(rad(angle - 180)), y: Math.sin(rad(angle - 180)) };
  const wall = (id, points) => ({ id, points, shapes, options: {}, profile: cavity });
  const walls = [wall('w-a', [P(-LENGTH, 0), P(0, 0)]), wall('w-b', [P(0, 0), P(LENGTH * b.x, LENGTH * b.y)])];
  const j = { id: 'j', type: 'Junction', elements: ['w-a', 'w-b'], rule, priority: ['w-a', 'w-b'], trim_planes: [], detail_id: DETAIL.id };
  // distance in from each wall's outer face
  const depth = (x, y) => [-y - OUTER, x * b.y - y * b.x - OUTER];
  return { b, walls, j, depth };
}

/** The house's corner detail with its butting member turned so that the two meet at `angle` degrees. */
function detailAt(angle, change = (m) => m) {
  const d = structuredClone(DETAIL);
  // the members are placed by the left face of the block (layer 3), 32 mm in from the wall's path
  const placed = (deg) => ({ offset_x_m: 0.032 * Math.sin(rad(deg)), offset_y_m: -0.032 * Math.cos(rad(deg)), rotation_deg: deg });
  d.members = d.members.map((m, i) => change({
    ...m,
    placement: placed(i ? 180 - angle : 0),
    layer_ends: m.layer_ends.map((e) => ({ ...e, near_m: Math.round((e.near_m - (i ? 0.145 : 0)) * 1000) / 1000 })),
  }, i));
  return d;
}

const sweepAll = (walls, bonds) => walls.map((w) => sweepProfile(w.points, w.shapes, { bonds: bonds.get(w.id) }));

/** The convex plan outline of a plain layer mesh. */
function hull(m) {
  const pts = [];
  for (let i = 0; i < m.vertices.length; i += 3) pts.push([m.vertices[i], m.vertices[i + 1]]);
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o, a, c) => (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0]);
  const half = (list) => {
    const h = [];
    for (const p of list) { while (h.length >= 2 && cross(h.at(-2), h.at(-1), p) <= 1e-12) h.pop(); h.push(p); }
    return h.slice(0, -1);
  };
  return [...half(pts), ...half([...pts].reverse())];
}
const inside = (h, x, y) => h.every((a, i) => { const c = h[(i + 1) % h.length]; return (c[0] - a[0]) * (y - a[1]) - (c[1] - a[1]) * (x - a[0]) > 0; });

/** Plan area of a layer [x0, x1] round the corner: each wall's strip up to the bisector. */
const planArea = ([x0, x1], angle) => 2 * (x1 - x0) * (LENGTH - ((x0 + x1) / 2) / Math.tan(rad(angle) / 2));
const rangeOf = (s) => { const v = s.points.map((p) => p.x); return [Math.min(...v), Math.max(...v)]; };
const vol = (m) => meshVolume(m, []);

for (const angle of [45, 60, 120, 135]) {
  describe(`a cavity wall corner of ${angle} degrees (#336)`, () => {
    for (const rule of ['butt', 'mitre']) {
      for (const swap of [false, true]) {
        test(`${rule}, the ${swap ? 'leaving' : 'arriving'} wall first: each point is in one layer, of the right material`, () => {
          const { walls, j, depth } = corner(angle, rule);
          if (swap) j.priority = ['w-b', 'w-a'];
          const bonds = junctionBonds(walls, [j]);
          const meshes = sweepAll(walls, bonds);
          expect(meshes[0].every((m) => m.cutEnds?.includes('end'))).toBe(true);
          expect(meshes[1].every((m) => m.cutEnds?.includes('start'))).toBe(true);
          const solids = meshes.flat().map((m) => ({ mat: m.materialId, h: hull(m) }));
          const problems = [];
          for (let x = -0.6013; x < 0.6; x += 0.0111) for (let y = -0.6017; y < 0.6; y += 0.0113) {
            const d = Math.min(...depth(x, y));
            const at = shapes.findIndex((s) => d > rangeOf(s)[0] - OUTER && d < rangeOf(s)[1] - OUTER);
            const got = solids.filter((s) => inside(s.h, x, y)).map((s) => s.mat);
            const want = at < 0 ? [] : [shapes[at].materialId];
            if (got.join() !== want.join()) problems.push({ x, y, want, got });
          }
          expect(problems.slice(0, 5)).toEqual([]);
        });
      }
    }

    test('the quantities count each layer once', () => {
      const { walls, j } = corner(angle);
      const line = ([a, b]) => ({ type: 'line', start: a, end: b });
      const { rows } = computeQuantities({
        elements: walls.map((w) => ({ id: w.id, path_id: `p-${w.id}`, profile_id: cavity.id })),
        paths: walls.map((w) => ({ id: `p-${w.id}`, type: 'Path', segments: [line(w.points)] })),
        profiles: [cavity], junctions: [{ ...j, detail_id: undefined }],
        materials: shapes.map((s) => ({ id: s.materialId, name: s.materialId })),
      });
      for (const s of shapes) expect(rows.find((r) => r.materialId === s.materialId).volumeM3).toBeCloseTo(planArea(rangeOf(s), angle) * HEIGHT, 5);
    });

    test('a detail drawn at this angle is placed on the walls; one drawn at a right angle is not', () => {
      const { walls, j, b } = corner(angle);
      const { walls: arms } = junctionCorner(walls[0], walls[1], j);
      const profiles = new Map([[cavity.id, cavity]]);
      const frame = cornerFrame(detailAt(angle), { walls: arms, profiles });
      expect(frame.u.x).toBeCloseTo(-1, 9);                         // the through member runs along the through wall
      expect(frame.u.y).toBeCloseTo(0, 9);
      const c = Math.cos(rad(angle)), s = -Math.sin(rad(angle));    // the butting member's arm in the drawing
      expect(c * frame.u.x + s * frame.v.x).toBeCloseTo(b.x, 9);
      expect(c * frame.u.y + s * frame.v.y).toBeCloseTo(b.y, 9);
      expect(cornerFrame(detailAt(90), { walls: arms, profiles })).toBeNull();
    });

    test('the detail gives the layer ends, square as it draws them, and its layer_bonds', () => {
      const { walls, j } = corner(angle);
      const plain = detailAt(angle, ({ layer_units, ...m }) => m);
      const ends = junctionBonds(walls, [j], { details: [plain] }).get('w-a').end.layerEnds;
      expect(ends.map((e) => [Math.round(e.at * 1000) / 1000, e.skew, e.source])).toEqual([-0.145, -0.043, 0.032, 0.145].map((v) => [v, 0, 'detail']));
      const butt = detailAt(angle, (m, i) => (i ? { ...m, layer_bonds: [{ layer: 1, corner_bond: 'butt' }] } : m));
      const bonds = junctionBonds(walls, [j], { details: [butt] });
      expect(bonds.get('w-a').end.buttLayers).toEqual([1]);
      expect(bonds.get('w-b').start.buttLayers).toEqual([1]);
      const [a, w] = sweepAll(walls, bonds);
      expect(a[0].bondedEnds).toBeUndefined();
      expect(w[0].bondedEnds).toBeUndefined();
      expect(bonds.get('w-a').end.layerEnds[0].source).toBe('detail');
    });

    test('a band the detail builds as units bonds at the corner, on a bed that covers the corner once', () => {
      const { walls, j } = corner(angle);
      const d = detailAt(angle, (m) => ({ ...m, layer_units: m.layer_units.map((u) => ({ ...u, joint_material_id: 'mat-mortar' })) }));
      const bonds = junctionBonds(walls, [j], { details: [d] });
      const [a, b] = sweepAll(walls, bonds);
      expect(a[0].bondedEnds).toEqual(['end']);
      expect(b[0].bondedEnds).toEqual(['start']);
      const [x0, x1] = rangeOf(shapes[0]);
      const bed = [x0 + BED_RECESS_M, x1 - BED_RECESS_M];
      expect(vol(a[0].bed) + vol(b[0].bed)).toBeCloseTo(planArea(bed, angle) * HEIGHT, 5);
      // 36 courses of 65 mm: the leaf less its vertical joints
      const units = vol(a[0]) + vol(b[0]), solid = planArea([x0, x1], angle) * 36 * 0.065;
      expect(units).toBeLessThan(solid * 0.97);
      expect(units).toBeGreaterThan(solid * 0.92);
    });
  });
}

test('at a right angle a bonded layer keeps the layer ends it had: no bisector', () => {
  const { walls, j } = corner(90);
  const bonds = junctionBonds(walls, [j], { details: [detailAt(90)] });
  expect(bonds.get('w-a').end.bandUnits[0]).toBeTruthy();
  for (const e of [...bonds.get('w-a').end.layerEnds, ...bonds.get('w-b').start.layerEnds]) expect(e).toMatchObject({ skew: 0, source: 'detail' });
});
