/** solidCsg.test.js — the BSP boolean the IFC importer cuts bodies with (#372). */

import { describe, it, expect } from 'vitest';
import { subtract, intersect, union, signedVolume, triangleHeight } from './solidCsg.js';

/** A box from `lo` to `hi` as six quads wound outwards. */
function box([x0, y0, z0], [x1, y1, z1]) {
  const p = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  return [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]].map(f => f.map(i => p[i]));
}
const inwards = (polys) => polys.map(p => [...p].reverse());
const moved = (polys, d) => polys.map(poly => poly.map(p => p.map((v, k) => v + d[k])));

/** A closed upright drum of `n` sides. */
function drum(n, r, z0, z1) {
  const at = (i, z) => [r * Math.cos(2 * Math.PI * i / n), r * Math.sin(2 * Math.PI * i / n), z];
  const ring = Array.from({ length: n }, (_, i) => i);
  return [ring.map(i => at(i, z1)), ring.map(i => at(-i, z0)), ...ring.map(i => [at(i, z0), at(i + 1, z0), at(i + 1, z1), at(i, z1)])];
}
const drumVolume = (n, r, h) => n / 2 * r * r * Math.sin(2 * Math.PI / n) * h;

const A = box([0, 0, 0], [4, 4, 4]);
const volumes = (a, b) => [subtract, intersect, union].map(op => signedVolume(op(a, b)));
const expectVolumes = (a, b, expected, digits = 6) => volumes(a, b).forEach((v, i) => expect(v).toBeCloseTo(expected[i], digits));

describe('solidCsg', () => {
  it.each([
    ['overlapping', box([2, 2, 2], [6, 6, 6]), [56, 8, 120]],
    ['flush with the floor and ceiling', box([1, 1, 0], [6, 6, 4]), [28, 36, 128]],
    ['flush on three sides, inside', box([0, 0, 0], [2, 2, 2]), [56, 8, 64]],
    ['side by side, sharing a face', box([4, 0, 0], [6, 4, 4]), [64, 0, 96]],
    ['apart', box([10, 0, 0], [11, 1, 1]), [64, 0, 65]],
    ['contained', box([1, 1, 1], [2, 2, 2]), [63, 1, 64]],
    ['the same', A, [0, 64, 64]],
  ])('cuts, meets and joins a box %s', (_, b, expected) => {
    expectVolumes(A, b, expected);
    expectVolumes(A, inwards(b), expected);
    expectVolumes(inwards(A), b, expected);
  });

  it('subtracting a containing solid leaves nothing', () => {
    expect(subtract(A, box([-1, -1, -1], [5, 5, 5]))).toEqual([]);
  });

  it('keeps its precision at national grid coordinates', () => {
    const d = [531234.567, 6181234.321, 12.345];
    expectVolumes(moved(A, d), moved(box([1, 1, 0], [6, 6, 4]), d), [28, 36, 128], 5);
  });

  it('gives triangles with area, their corners shared', () => {
    const out = subtract(A, box([1, 1, 0], [6, 6, 4]));
    expect(out.every(t => t.length === 3 && triangleHeight(t) > 1e-6)).toBe(true);
    expect(new Set(out.flat().map(p => p.join())).size).toBeLessThanOrEqual(16);
  });

  it('cuts by curved bodies with thousands of faces', () => {
    const n = 2000;
    const v = drumVolume(n, 1, 4);
    expectVolumes(box([-2, -2, 0], [2, 2, 4]), drum(n, 1, 0, 4), [64 - v, v, 64], 4);
  });

  it('throws a RangeError above its work limit, not a stack overflow', () => {
    expect(() => subtract(box([-2, -2, 0], [2, 2, 4]), drum(20000, 1, 1, 5))).toThrow(RangeError);
  });

  it('takes empty solids', () => {
    expect(volumes(A, []).map(v => Math.round(v))).toEqual([64, 0, 64]);
    expect(volumes([], A).map(v => Math.round(v))).toEqual([0, 0, 64]);
  });
});
