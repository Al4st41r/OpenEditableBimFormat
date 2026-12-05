/**
 * profileHeightCaps (#268): non-convex boundaries are cut out of the cap strips, and a near-hairpin corner is still
 * mitred (the strips end on the mitre line instead of square).
 */
import { describe, test, expect } from 'vitest';
import { topPlanes, profileHeightCaps, insidePolygon } from './wallTop.js';
import { convexParts } from './convexParts.js';
import { convexParts as fromAxo } from '../detail-axo/detailAxo.js';

const wall = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }];
const level = (boundary) => ({ type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary });
const capsFor = (boundary, path = wall) => profileHeightCaps(topPlanes(level(boundary), path), path, 3, 0.2);
const grid = (x0, x1, y0, y1, step) => {
  const out = [];
  for (let x = x0; x <= x1 + 1e-9; x += step) for (let y = y0; y <= y1 + 1e-9; y += step) out.push([x, y]);
  return out;
};
const strictlyInside = (poly, x, y) => insidePolygon(poly, x, y);

describe('non-convex boundaries are cut out of the cap strips (#268)', () => {
  // a U opening upwards: arms x 3..4 and 6..7, base y -1..-0.5; the wall (y = 0) runs through both arms, not the base
  const U = [{ x: 3, y: -1 }, { x: 7, y: -1 }, { x: 7, y: 1 }, { x: 6, y: 1 }, { x: 6, y: -0.5 }, { x: 4, y: -0.5 }, { x: 4, y: 1 }, { x: 3, y: 1 }];
  // an L: x 4..7, y -1..1 less the quadrant x > 5.5, y > -0.1 (so the wall's strip meets its notch)
  const L = [{ x: 4, y: -1 }, { x: 7, y: -1 }, { x: 7, y: -0.1 }, { x: 5.5, y: -0.1 }, { x: 5.5, y: 1 }, { x: 4, y: 1 }];

  for (const [name, shape] of [['U', U], ['L', L]]) {
    test(`${name}: no cap overlaps the boundary, and the strip outside it is covered exactly once`, () => {
      const caps = capsFor(shape);
      const bnd = shape.map(p => [p.x, p.y]);
      for (const [x, y] of grid(0.013, 10.19, -0.197, 0.197, 0.0517)) {
        const inB = strictlyInside(bnd, x, y);
        const n = caps.filter(c => strictlyInside(c.boundary, x, y)).length;
        if (inB) expect(n, `(${x}, ${y}) inside the boundary`).toBe(0);
        else expect(n, `(${x}, ${y}) outside the boundary`).toBe(1);
      }
      // no cap polygon has area inside the boundary: sample each cap's own points
      for (const c of caps) {
        for (const [x, y] of grid(-1, 11, -0.3, 0.3, 0.0713)) {
          if (strictlyInside(c.boundary, x, y)) expect(strictlyInside(bnd, x, y)).toBe(false);
        }
      }
    });
  }

  test('a self-crossing boundary does not throw (convexParts may give null, then it is not taken out)', () => {
    const bow = [{ x: 3, y: -1 }, { x: 6, y: 1 }, { x: 6, y: -1 }, { x: 3, y: 1 }];
    expect(() => capsFor(bow)).not.toThrow();
  });

  test('convexParts is still exported from detailAxo', () => {
    expect(fromAxo).toBe(convexParts);
  });
});

describe('a convex boundary gives the same caps as before (#268)', () => {
  test('a box in the middle of the wall leaves two strips, the second running on past the end', () => {
    const caps = capsFor([{ x: 3, y: -1 }, { x: 6, y: -1 }, { x: 6, y: 1 }, { x: 3, y: 1 }]);
    expect(caps).toHaveLength(2);
    const ext = (c) => {
      const xs = c.boundary.map(p => p[0]), ys = c.boundary.map(p => p[1]);
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };
    expect(ext(caps[0]).map(v => +v.toFixed(9))).toEqual([-0.2, 3, -0.2, 0.2]);
    expect(ext(caps[1]).map(v => +v.toFixed(9))).toEqual([6, 10.2, -0.2, 0.2]);
    for (const c of caps) { expect(c.n).toEqual([0, 0, 1]); expect(c.point[2]).toBeCloseTo(3); }
  });

  test('a clockwise convex boundary gives the same caps as its counter-clockwise twin', () => {
    const ccwBox = [{ x: 3, y: -1 }, { x: 6, y: -1 }, { x: 6, y: 1 }, { x: 3, y: 1 }];
    const a = capsFor(ccwBox), b = capsFor([...ccwBox].reverse());
    expect(b.map(c => c.boundary)).toEqual(a.map(c => c.boundary));
  });
});

describe('a near-hairpin corner is mitred, not ended square (#268)', () => {
  const hairpin = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }];
  const away = [{ x: 1, y: -1 }, { x: 2, y: -1 }, { x: 2, y: 2 }, { x: 1, y: 2 }];
  const caps = capsFor(away, hairpin);
  const covering = (x, y) => caps.filter(c => insidePolygon(c.boundary, x, y));
  // mitre line through the vertex (10, 0)
  const d1 = [-10 / Math.hypot(10, 1), 1 / Math.hypot(10, 1)];
  const mx = -0 - d1[1], my = 1 + d1[0], ml = Math.hypot(mx, my);
  const side = (x, y) => (mx / ml) * y - (my / ml) * (x - 10);   // positive on the first leg's side

  test('the scale is large: the turn is about 174 degrees', () => {
    expect(2 / ml).toBeGreaterThan(10);
  });

  test('the wedge past the square end on the outer side is covered', () => {
    expect(side(10.5, -0.1)).toBeGreaterThan(0);
    expect(covering(10.5, -0.1)).toHaveLength(1);
    expect(covering(11, -0.15)).toHaveLength(1);
    expect(covering(10.2, -0.19)).toHaveLength(1);
  });

  test('every point of the wall near the corner is covered exactly once; the caps of the legs do not overlap', () => {
    const dist = (x, y, a, b) => {
      const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
      return { off: Math.abs((x - a.x) * dy - (y - a.y) * dx) / L, along: ((x - a.x) * dx + (y - a.y) * dy) / L };
    };
    let checked = 0;
    for (const [x, y] of grid(8, 14.5, -0.3, 0.3, 0.0297)) {
      const n = covering(x, y).length;
      expect(n, `(${x}, ${y})`).toBeLessThanOrEqual(1);
      const s = side(x, y);
      if (Math.abs(s) < 1e-6) continue;
      const l1 = dist(x, y, hairpin[0], hairpin[1]), l2 = dist(x, y, hairpin[1], hairpin[2]);
      const inWall = s > 0 ? (l1.off <= 0.19 && l1.along <= 10 + 1e-9) : (l2.off <= 0.19 && l2.along >= -1e-9);
      if (inWall && (s > 0 ? l1.along <= 10 : true)) { expect(n, `(${x}, ${y}) in the wall`).toBe(1); checked++; }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('an exact U-turn (#268)', () => {
  test('still returns caps without throwing', () => {
    const uturn = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
    const away = [{ x: 1, y: -1 }, { x: 2, y: -1 }, { x: 2, y: 1 }, { x: 1, y: 1 }];
    let caps;
    expect(() => { caps = capsFor(away, uturn); }).not.toThrow();
    expect(caps.length).toBeGreaterThan(0);
  });
});
