/**
 * Layer ends and the plan detail's placement at corners of any angle between 30 and 150 degrees (#336):
 * cornerLayerEnds and detailPlanMap in cornerLayers.js, checked by plan arithmetic alone (no sweep).
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProfileShape } from '../loader/loadProfile.js';
import { cornerLayerEnds, detailLayerEnds, detailPlanMap } from './cornerLayers.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
const cavity = JSON.parse(fs.readFileSync(path.join(EX, 'profiles/profile-cavity-250.json'), 'utf8'));

const dot = (a, b) => a.x * b.x + a.y * b.y;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const dir = (deg) => ({ x: Math.cos((deg * Math.PI) / 180), y: Math.sin((deg * Math.PI) / 180) });

/** The binormal (tangent x Z) of a path that runs away from the corner along `arm`, or into it. */
const binormalOf = (arm, away) => (away ? { x: arm.y, y: -arm.x } : { x: -arm.y, y: arm.x });

/**
 * A wall at the corner, its layers given from the outside of the corner in: `outer` is the distance of the outer face
 * from the path (negative: outside), positive towards the other arm. The profile is turned round where the path's
 * binormal points away from the other arm, so the first layer is always on the outside.
 */
function wall(arm, other, away, outer, thicknesses) {
  const binormal = binormalOf(arm, away);
  const s = Math.sign(dot(binormal, other));
  let u = outer;
  const strips = thicknesses.map((t) => [u, (u += t)]);
  const shapes = strips.map(([a, b], i) => ({
    materialId: `m${i}`, layer: i + 1,
    points: [[a, 0], [b, 0], [b, 1], [a, 1]].map(([x, y]) => ({ x: x * s, y })),
  }));
  return { arm, binormal, shapes, strips, across: { x: binormal.x * s, y: binormal.y * s } };
}

const inLayer = (w, ends, i, p) => {
  const x = dot(p, w.binormal), xs = w.shapes[i].points.map((q) => q.x);
  return x > Math.min(...xs) && x < Math.max(...xs) && dot(p, w.arm) > ends[i].at + ends[i].skew * x;
};

/** Sample points round the corner that are in the wrong layers: each must be in one layer, of the L it lies in, or none outside. */
function problems(A, B, { a, b }) {
  const out = [];
  let hits = 0;
  for (let i = 0; i < 150; i++) {
    for (let j = 0; j < 150; j++) {
      const p = { x: -0.75 + (i + 0.3719) * 0.01, y: -0.75 + (j + 0.6131) * 0.01 };
      const u = dot(p, A.across), v = dot(p, B.across);
      const want = A.strips.flatMap(([a0, a1], k) => {
        const [b0, b1] = B.strips[k];
        return (u > a0 && u < a1 && v > b0) || (v > b0 && v < b1 && u > a0) ? [`m${k}`] : [];
      });
      const got = [[A, a], [B, b]].flatMap(([w, ends]) => w.shapes.filter((_, k) => inLayer(w, ends, k, p)).map((s) => s.materialId));
      if (want.length) hits++;
      if (want.length > 1 || got.join() !== want.join()) out.push({ p, want, got });
    }
  }
  expect(hits).toBeGreaterThan(500);
  return out;
}

const T = [0.102, 0.075, 0.1, 0.013];
const THIN = [0.09, 0.06, 0.12, 0.02];                             // the same layers, each of another thickness
const ANGLES = [30, 45, 60, 90, 120, 135, 150];

describe('cornerLayerEnds at any angle: each point is in one layer, of the right material (#336)', () => {
  for (const rule of ['butt', 'mitre']) {
    for (const angle of ANGLES) {
      test(`${rule} at ${angle} degrees, both turns, paths into and away from the corner, centred and offset`, () => {
        for (const turn of [1, -1]) {
          for (const [awayA, awayB] of [[true, true], [true, false], [false, true], [false, false]]) {
            for (const [outer, tB] of [[-0.145, T], [0, T], [-0.05, T], [-0.145, THIN]]) {
              const armA = dir(17), armB = dir(17 + turn * angle);
              const A = wall(armA, armB, awayA, outer, T), B = wall(armB, armA, awayB, outer, tB);
              const ends = cornerLayerEnds(A, B, rule);
              expect([...ends.a, ...ends.b].every((e) => e?.source === 'default')).toBe(true);
              expect(problems(A, B, ends).slice(0, 3)).toEqual([]);
            }
          }
        }
      });
    }
  }

  test('a right angle keeps the numbers from before: square cuts at the faces, and the diagonal on a mitre', () => {
    for (const [armA, armB] of [[{ x: 1, y: 0 }, { x: 0, y: 1 }], [{ x: 0, y: -1 }, { x: -1, y: 0 }], [{ x: -1, y: 0 }, { x: 0, y: 1 }]]) {
      for (const away of [true, false]) {
        const A = wall(armA, armB, away, -0.145, T), B = wall(armB, armA, away, -0.145, THIN);
        const butt = cornerLayerEnds(A, B, 'butt'), mitre = cornerLayerEnds(A, B, 'mitre');
        butt.a.forEach((e, i) => { expect(e.at).toBeCloseTo(B.strips[i][0], 12); expect(e.skew).toBe(0); });
        butt.b.forEach((e, i) => { expect(e.at).toBeCloseTo(A.strips[i][1], 12); expect(e.skew).toBe(0); });
        for (const [own, other, ends] of [[A, B, mitre.a], [B, A, mitre.b]]) {
          const k = dot(own.binormal, other.arm);
          ends.forEach((e, i) => {
            const [a0, a1] = own.strips[i], [b0, b1] = other.strips[i], r = (b1 - b0) / (a1 - a0);
            expect(e.at).toBeCloseTo(b0 - a0 * r, 12);
            expect(e.skew).toBeCloseTo(k * r, 12);
          });
        }
      }
    }
    // a path on the outer face: 0, not -0
    const A = wall({ x: 1, y: 0 }, { x: 0, y: 1 }, false, 0, T), B = wall({ x: 0, y: 1 }, { x: 1, y: 0 }, true, 0, T);
    expect(cornerLayerEnds(A, B, 'butt').a[0]).toEqual({ at: 0, skew: 0, source: 'default' });
  });

  test('a layer with no partner, or of no width, gets no end', () => {
    const armA = dir(0), armB = dir(60);
    const A = wall(armA, armB, true, -0.145, T), B = wall(armB, armA, true, -0.145, [0.102]);
    const flat = wall(armB, armA, true, -0.145, [0]);
    for (const rule of ['butt', 'mitre']) {
      expect(cornerLayerEnds(A, B, rule).a.map(Boolean)).toEqual([true, false, false, false]);
      expect(cornerLayerEnds(A, flat, rule).b).toEqual([null]);
    }
  });
});

const NEAR = [[0.2, 0.1, 0, -0.1], [0.15, 0.05, -0.05, -0.12]];
const profiles = new Map([[cavity.id, cavity]]);

/** A plan detail of two cavity walls that meet at `angle` at the origin, the brick on the outside. */
const detailAt = (angle, roles = ['through-wall', 'butting-wall']) => ({
  id: 'd', plane: 'plan',
  members: [[0, 'forward'], [180 - angle, 'backward']].map(([rotation_deg, extent], i) => ({
    role: roles[i], kind: 'wall', profile_id: cavity.id, extent,
    placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg },
    layer_ends: NEAR[i].map((near_m, k) => ({ layer: k + 1, near_m })),
  })),
});
/** Two cavity walls that meet at `angle`, turning either way, each path running so that its brick is on the outside. */
const wallsAt = (angle, turn = 1, base = 25) => {
  const arms = [dir(base), dir(base + turn * angle)];
  return arms.map((arm, i) => {
    const away = dot(binormalOf(arm, true), arms[1 - i]) > 0;
    return { arm, binormal: binormalOf(arm, away), shapes: buildProfileShape(cavity) };
  });
};
const apply = (map, v) => ({ x: map.x.x * v.x + map.y.x * v.y, y: map.x.y * v.x + map.y.y * v.y });
const expectNear = (v, w, digits = 9) => { expect(v.x).toBeCloseTo(w.x, digits); expect(v.y).toBeCloseTo(w.y, digits); };
const expectIsometry = (map) => {
  expect(dot(map.x, map.x)).toBeCloseTo(1, 12);
  expect(dot(map.y, map.y)).toBeCloseTo(1, 12);
  expect(dot(map.x, map.y)).toBeCloseTo(0, 12);
};

describe('detailPlanMap at any angle (#336)', () => {
  for (const angle of [30, 60, 90, 120, 150]) {
    for (const turn of [1, -1]) {
      test(`a ${angle} degree detail fits walls at ${angle} degrees, turn ${turn}`, () => {
        const detail = detailAt(angle), walls = wallsAt(angle, turn);
        const map = detailPlanMap(detail, walls, profiles);
        expect(map).not.toBeNull();
        expectIsometry(map);
        // the members' arms are at 0 and -angle in the detail: it is reflected when the walls turn the other way
        expect(cross(map.x, map.y)).toBeCloseTo(-turn, 12);
        expectNear(apply(map, dir(0)), walls[0].arm);
        expectNear(apply(map, dir(-angle)), walls[1].arm);
        expect(map.members.a).toBe(detail.members[0]);
        expect(map.members.b).toBe(detail.members[1]);
        for (const [ends, near] of [[map.ends.a, NEAR[0]], [map.ends.b, NEAR[1]]]) {
          expect([...ends.keys()]).toEqual([1, 2, 3, 4]);
          near.forEach((n, i) => {
            expect(ends.get(i + 1).at).toBeCloseTo(-n, 12);
            expect(ends.get(i + 1)).toMatchObject({ skew: 0, source: 'detail' });
          });
        }
        expect(detailLayerEnds(detail, walls, profiles)).toEqual(map.ends);
      });
    }
  }

  test('the member whose role names the through wall goes to the wall that runs through', () => {
    for (const turn of [1, -1]) {
      const detail = detailAt(120, ['butting-wall', 'through-wall']), walls = wallsAt(120, turn);
      const map = detailPlanMap(detail, walls, profiles);
      expect(map.members.a).toBe(detail.members[1]);
      expect(map.members.b).toBe(detail.members[0]);
      expectIsometry(map);
      expectNear(apply(map, dir(-120)), walls[0].arm);
      expectNear(apply(map, dir(0)), walls[1].arm);
      expect(map.ends.a.get(1).at).toBeCloseTo(-NEAR[1][0], 12);
    }
  });

  test('a small difference in angle is shared between the two arms', () => {
    const walls = wallsAt(121), map = detailPlanMap(detailAt(120), walls, profiles);
    expectIsometry(map);
    const off = [[dir(0), walls[0].arm], [dir(-120), walls[1].arm]].map(([v, w]) => (Math.acos(dot(apply(map, v), w)) * 180) / Math.PI);
    expect(off[0]).toBeCloseTo(0.5, 6);
    expect(off[1]).toBeCloseTo(0.5, 6);
  });

  test('null when the angles differ, or are outside 30 to 150 degrees', () => {
    expect(detailPlanMap(detailAt(120), wallsAt(90), profiles)).toBeNull();
    expect(detailPlanMap(detailAt(120), wallsAt(60), profiles)).toBeNull();
    expect(detailPlanMap(detailAt(90), wallsAt(120), profiles)).toBeNull();
    expect(detailPlanMap(detailAt(120), wallsAt(122), profiles)).toBeNull();
    for (const angle of [20, 160]) expect(detailPlanMap(detailAt(angle), wallsAt(angle), profiles)).toBeNull();
  });

  test('null when the layers do not lie where the walls\' layers do', () => {
    const shifted = detailAt(120);
    shifted.members[0].placement.offset_y_m = 0.05;
    expect(detailPlanMap(shifted, wallsAt(120), profiles)).toBeNull();
  });
});
