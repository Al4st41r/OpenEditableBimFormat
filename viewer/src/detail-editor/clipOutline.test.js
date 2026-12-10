import { describe, test, expect } from 'vitest';
import { clipOutline, isWholeRing } from './clipOutline.js';

const rect = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

describe('clipOutline', () => {
  test('a rectangle crossed by a wall gives two open pieces with nothing inside the wall', () => {
    const lines = clipOutline(rect(0, 0, 4, 1), [rect(1.5, -1, 2.5, 2)]);
    expect(lines).toHaveLength(2);
    for (const pt of lines.flat()) expect(pt.x > 1.5 + 1e-9 && pt.x < 2.5 - 1e-9).toBe(false);
    expect(Math.min(...lines.flat().map((p) => p.x))).toBe(0);
    expect(Math.max(...lines.flat().map((p) => p.x))).toBe(4);
  });

  test('no overlap keeps the whole closed ring', () => {
    const poly = rect(0, 0, 4, 1);
    const lines = clipOutline(poly, [rect(10, 10, 11, 11)]);
    expect(isWholeRing(lines)).toBe(true);
    expect(lines[0][0]).toEqual(lines[0][4]);
  });

  test('a cutter that only shares an edge clips nothing', () => {
    const poly = rect(0, 0, 4, 1);
    expect(isWholeRing(clipOutline(poly, [rect(4, 0, 5, 1)]))).toBe(true);
  });

  test('a non-convex cutter drops only the parts inside its arms', () => {
    // U shape open upwards: arms x 1..2 and 3..4, base y -1..0
    const u = [{ x: 1, y: -1 }, { x: 4, y: -1 }, { x: 4, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 1, y: 2 }];
    const lines = clipOutline(rect(0, 0.5, 5, 1.5), [u]);
    const inside = (p) => (p.x > 1 + 1e-9 && p.x < 2 - 1e-9) || (p.x > 3 + 1e-9 && p.x < 4 - 1e-9);
    expect(lines.flat().some(inside)).toBe(false);
    // the gap between the arms (x 2..3) is outside the cutter, so its edge pieces survive
    expect(lines.some((l) => l.some((p) => p.x === 2.5) || (Math.min(...l.map((p) => p.x)) <= 2 && Math.max(...l.map((p) => p.x)) >= 3))).toBe(true);
  });
});
