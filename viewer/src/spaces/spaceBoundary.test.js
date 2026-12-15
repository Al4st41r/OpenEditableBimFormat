import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { deriveSpaceBoundary, planPolyline, planarFaces, signedArea, pointInPolygon } from './spaceBoundary.js';

const FIXTURE = JSON.parse(readFileSync(new URL('../../../fixtures/spaces/space-boundary-cases.json', import.meta.url), 'utf8'));

const close = (actual, expected, relTol) => {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.max(relTol * Math.abs(expected), 1e-9));
};

describe('deriveSpaceBoundary: shared fixture cases (#302)', () => {
  for (const c of FIXTURE.cases) {
    test(c.name, () => {
      const r = deriveSpaceBoundary(c.walls, c.seed, { tol: FIXTURE.tolerance_m });
      expect(r.status).toBe(c.expect.status);
      if (c.expect.status !== 'ok') return;
      const relTol = c.rel_tol ?? 1e-6;
      close(r.net_area_m2, c.expect.net_area_m2, relTol);
      close(r.net_perimeter_m, c.expect.net_perimeter_m, relTol);
      if (c.expect.gross_area_m2 === null) expect(r.gross_area_m2).toBeNull();
      else close(r.gross_area_m2, c.expect.gross_area_m2, relTol);
      // the boundary runs anticlockwise round the seed and matches the stated area
      expect(signedArea(r.boundary)).toBeCloseTo(r.net_area_m2, 9);
      expect(pointInPolygon(c.seed, r.boundary)).toBe(true);
    });
  }
});

describe('deriveSpaceBoundary: details', () => {
  const box = FIXTURE.cases[0];

  test('the box boundary is four corners at the inner faces, without split points', () => {
    const r = deriveSpaceBoundary(box.walls, box.seed);
    expect(r.boundary).toHaveLength(4);
    const xs = r.boundary.map((p) => p.x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(0.145, 9);
    expect(xs[3]).toBeCloseTo(5.255, 9);
    expect(r.gross_boundary).toHaveLength(4);
  });

  test('walls given in any order and direction give the same net area', () => {
    const reversed = box.walls.slice().reverse().map((w) => ({
      ...w,
      left_m: w.right_m, right_m: w.left_m,
      segments: w.segments.slice().reverse().map((s) => ({ ...s, start: s.end, end: s.start })),
    }));
    expect(deriveSpaceBoundary(reversed, box.seed).net_area_m2).toBeCloseTo(41.9531, 6);
  });

  test('arcs are split at most 5 degrees per chord', () => {
    const pts = planPolyline([{ type: 'arc', start: { x: 1, y: 0 }, mid: { x: 0, y: 1 }, end: { x: -1, y: 0 } }]);
    expect(pts).toHaveLength(37);   // 180 degrees in 36 chords
  });

  test('planarFaces finds the two rooms of a divided square', () => {
    const P = (x, y) => ({ x, y });
    const faces = planarFaces([
      [P(0, 0), P(2, 0)], [P(2, 0), P(2, 1)], [P(2, 1), P(0, 1)], [P(0, 1), P(0, 0)], [P(1, -0.5), P(1, 1.5)],
    ], 0.01);
    expect(faces.map((f) => f.area).sort()).toEqual([1, 1]);
  });
});
