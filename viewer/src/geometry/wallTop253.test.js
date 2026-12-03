/**
 * Sloping wall tops, remaining gaps (#253): a profile of coursed regions only is raised to a top above its height, and
 * a bounded plane raises the wall inside its boundary while the wall keeps its profile height outside it.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { topPlanes, topZ, clampMeshToTop, pathHeightAt, profileHeightCaps, insidePolygon, topToJson } from './wallTop.js';
import { sweepProfile } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';

const TH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf/profiles');
const brick = JSON.parse(fs.readFileSync(path.join(TH, 'profile-brick-leaf-coursed.json'), 'utf8'));

const wall = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }];
const band = (x0, x1, h) => ({ materialId: 'm', width: x1 - x0, points: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: h }, { x: x0, y: h }] });
const verts = (mesh) => {
  const out = [];
  for (let i = 0; i < mesh.vertices.length; i += 3) out.push([mesh.vertices[i], mesh.vertices[i + 1], mesh.vertices[i + 2]]);
  return out;
};
const zMax = (mesh) => Math.max(...verts(mesh).map(v => v[2]));
const box = [{ x: -1, y: -1 }, { x: 4, y: -1 }, { x: 4, y: 1 }, { x: -1, y: 1 }];

describe('a profile of coursed regions only (#253)', () => {
  const short = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
  const gable = [
    { type: 'plane', height_at_start_m: 2, height_at_end_m: 8 },
    { type: 'plane', height_at_start_m: 8, height_at_end_m: 2 },
  ];

  test('a gable above the profile height gets courses up to the top, the top course cut to the slope', () => {
    const shapes = buildProfileShape(brick, 2.4);
    const [plain] = sweepProfile(short, shapes);
    expect(zMax(plain)).toBeLessThanOrEqual(2.4 + 1e-6);
    const [m] = sweepProfile(short, shapes, { top: gable });
    expect(zMax(m)).toBeCloseTo(5, 4);                    // the ridge, at x = 2
    for (const [x, y, z] of verts(m)) expect(z).toBeLessThanOrEqual(topZ(topPlanes(gable, short), x, y) + 1e-5);
    // near the ridge the courses reach well above the profile height
    const nearRidge = verts(m).filter(([x]) => Math.abs(x - 2) < 0.3).map(v => v[2]);
    expect(Math.max(...nearRidge)).toBeGreaterThan(4.6);
  });

  test('a top under the profile height cuts the courses down as before', () => {
    const shapes = buildProfileShape(brick, 2.4);
    const [m] = sweepProfile(short, shapes, { top: { type: 'plane', height_at_start_m: 1, height_at_end_m: 1 } });
    expect(zMax(m)).toBeCloseTo(1, 5);
  });
});

describe('a bounded plane raises the wall inside its boundary (#253)', () => {
  const high = { type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary: box };

  test('inside the boundary the wall reaches the plane; outside it keeps its profile height', () => {
    const [m] = sweepProfile(wall, [band(-0.1, 0.1, 3)], { top: high });
    expect(zMax(m)).toBeCloseTo(5, 5);
    for (const [x, , z] of verts(m)) {
      if (z < 1e-9) continue;
      if (x < 3.999 + 1e-6) expect(z).toBeCloseTo(5, 5);
      else if (x > 4.001 - 1e-6) expect(z).toBeCloseTo(3, 5);
    }
  });

  test('a sloping bounded plane on a raised path: outside the boundary the wall stands its profile height above the path', () => {
    const raised = wall.map(p => ({ ...p, z: 1 }));
    const top = { type: 'plane', height_at_start_m: 4, height_at_end_m: 6, boundary: box };
    const [m] = sweepProfile(raised, [band(-0.1, 0.1, 3)], { top });
    for (const [x, , z] of verts(m)) {
      if (z < 1 + 1e-9) continue;
      if (x < 3.999 + 1e-6) expect(z).toBeCloseTo(1 + 4 + 0.2 * x, 4);
      else if (x > 4.001 - 1e-6) expect(z).toBeCloseTo(4, 5);
    }
  });

  test('a bounded plane under the profile height still only cuts down', () => {
    const [m] = sweepProfile(wall, [band(-0.1, 0.1, 3)], { top: { ...high, height_at_start_m: 2, height_at_end_m: 2 } });
    expect(zMax(m)).toBeCloseTo(3, 5);
  });

  test('with an unbounded plane as well the lowest plane wins everywhere, as before', () => {
    const top = [{ type: 'plane', height_at_start_m: 4, height_at_end_m: 4 }, high];
    const [m] = sweepProfile(wall, [band(-0.1, 0.1, 3)], { top });
    for (const [, , z] of verts(m)) if (z > 1e-9) expect(z).toBeCloseTo(4, 5);
  });

  test('clampMeshToTop moves a vertex no plane covers only when given a fallback', () => {
    const [m] = sweepProfile(wall, [band(-0.1, 0.1, 6)]);
    const planes = topPlanes(high, wall);
    expect(zMax(clampMeshToTop(m, planes))).toBeCloseTo(6, 5);
    const held = clampMeshToTop(m, planes, pathHeightAt(wall, 3));
    for (const [x, , z] of verts(held)) if (x > 5 && z > 1e-9) expect(z).toBeCloseTo(3, 5);
  });

  test('pathHeightAt reads the nearest leg in plan', () => {
    const at = pathHeightAt([{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 2 }, { x: 10, y: 10, z: 2 }], 1);
    expect(at(5, 0.2)).toBeCloseTo(2);
    expect(at(9.8, 5)).toBeCloseTo(3);
  });
});

describe('profileHeightCaps (#253): clips at the profile height outside every boundary, for IFC', () => {
  test('a strip over the part of the wall outside the boundary, running on past the path end', () => {
    const caps = profileHeightCaps(topPlanes({ type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary: box }, wall), wall, 3, 0.2);
    expect(caps).toHaveLength(1);
    const [cap] = caps;
    expect(cap.n).toEqual([0, 0, 1]);
    expect(cap.point[2]).toBeCloseTo(3);
    const xs = cap.boundary.map(p => p[0]), ys = cap.boundary.map(p => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(4);
    expect(Math.max(...xs)).toBeCloseTo(10.2);
    expect(Math.min(...ys)).toBeCloseTo(-0.2);
    expect(Math.max(...ys)).toBeCloseTo(0.2);
  });

  test('the strip ends on a slanting boundary edge, so the two meet across the wall without a gap', () => {
    const slant = [{ x: -1, y: -1 }, { x: 5, y: -1 }, { x: 3, y: 1 }, { x: -1, y: 1 }];   // crosses y = 0 at x = 4
    const [cap] = profileHeightCaps(topPlanes({ type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary: slant }, wall), wall, 3, 0.2);
    const near = cap.boundary.filter(([x]) => x < 6);
    expect(near.map(([x, y]) => [x, y]).sort((a, b) => a[1] - b[1])).toEqual([
      [expect.closeTo(4.2, 9), expect.closeTo(-0.2, 9)], [expect.closeTo(3.8, 9), expect.closeTo(0.2, 9)]]);
  });

  test('a boundary in the middle of the wall leaves a strip either side; a corner is mitred', () => {
    const mid = [{ x: 3, y: -1 }, { x: 6, y: -1 }, { x: 6, y: 1 }, { x: 3, y: 1 }];
    const caps = profileHeightCaps(topPlanes({ type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary: mid }, wall), wall, 3, 0.2);
    expect(caps).toHaveLength(2);
    const corner = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 0 }];
    // one per leg and stretch outside the boundary (#257): x 0..3 and 6..10 on the first leg, then the second leg
    const turned = profileHeightCaps(topPlanes({ type: 'plane', point: { x: 0, y: 0, z: 5 }, normal: { x: 0, y: 0, z: 1 }, boundary: mid }, corner), corner, 3, 0.2);
    expect(turned).toHaveLength(3);
    const covering = (x, y) => turned.filter(c => insidePolygon(c.boundary, x, y));
    // the outer corner of the wall is covered, by one strip only: the two meet on the mitre
    for (const [x, y] of [[10.15, -0.1], [10.1, -0.15], [9.9, 0.1], [10, 5]]) expect(covering(x, y)).toHaveLength(1);
    expect(covering(10.15, -0.1)[0]).toBe(turned[2]);
    expect(covering(10.1, -0.15)[0]).toBe(turned[1]);
    expect(covering(4.5, 0)).toHaveLength(0);
  });

  test('none with an unbounded plane, or with no planes', () => {
    const planes = topPlanes([{ type: 'plane', height_at_start_m: 5, height_at_end_m: 5 }, { type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary: box }], wall);
    expect(profileHeightCaps(planes, wall, 3, 0.2)).toEqual([]);
    expect(profileHeightCaps([], wall, 3, 0.2)).toEqual([]);
  });
});

describe('profileHeightCaps (#257): no overlap at a corner or a closing vertex; along a sloping path', () => {
  const high = (boundary) => ({ type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary });
  const capsOf = (top, pts) => profileHeightCaps(topPlanes(top, pts), pts, 2.5, 0.2);
  const covering = (caps, x, y) => caps.filter(c => insidePolygon(c.boundary, x, y));

  test('a boundary that starts within half a strip of a corner is kept out of both strips', () => {
    const corner = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 0 }];
    const near = [{ x: 8, y: 0.1 }, { x: 12, y: 0.1 }, { x: 12, y: 5 }, { x: 8, y: 5 }];   // 0.1 m up the second leg
    const caps = capsOf(high(near), corner);
    for (const [x, y] of [[9.9, 0.15], [10.1, 0.15], [9.85, 0.18], [8.5, 0.15]]) expect(covering(caps, x, y)).toHaveLength(0);
    for (const [x, y] of [[10.1, 0.05], [9.9, 0.05], [10.15, -0.15], [8.5, -0.1], [10, 7]]) expect(covering(caps, x, y)).toHaveLength(1);
  });

  test('a closed path wholly outside every boundary: the strips meet on the mitres, the closing corner too', () => {
    const square = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]].map(([x, y]) => ({ x, y, z: 0 }));
    const caps = capsOf(high([{ x: 20, y: 20 }, { x: 21, y: 20 }, { x: 21, y: 21 }]), square);
    expect(caps).toHaveLength(4);
    for (const [x, y] of [[-0.1, -0.05], [-0.05, -0.1], [0.15, 0.05], [0.05, 0.15], [4.1, 4.05], [3.9, -0.1], [2, 0], [0, 2]]) {
      expect(covering(caps, x, y)).toHaveLength(1);
    }
  });

  test('on a sloping path each strip runs the profile height above its leg', () => {
    const rising = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 1 }];
    const [cap] = capsOf(high(box), rising);
    const z = (x, y) => cap.point[2] - (cap.n[0] * (x - cap.point[0]) + cap.n[1] * (y - cap.point[1])) / cap.n[2];
    expect(z(8, 0)).toBeCloseTo(0.8 + 2.5, 9);
    expect(z(4.5, 0.1)).toBeCloseTo(0.45 + 2.5, 9);
  });
});

describe('topToJson precision (#253)', () => {
  test('keeps nine decimals of a shallow normal', () => {
    const l = Math.hypot(0.0001234567891, 1);
    const n = [0, 0.0001234567891 / l, 1 / l];
    const out = topToJson([{ point: [0, 0, 3], n }], [0, 0, 0], [10, 0, 0], true);
    expect(Math.abs(out.normal.y - n[1])).toBeLessThan(1e-9);
    expect(out.normal.y).not.toBe(Math.round(n[1] * 1e6) / 1e6);
    expect(Object.is(out.normal.x, -0)).toBe(false);
  });
});
