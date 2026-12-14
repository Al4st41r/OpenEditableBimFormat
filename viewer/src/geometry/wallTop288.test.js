import { describe, test, expect } from 'vitest';
import { topPlanes, topZ } from './wallTop.js';

// #288: a top given as start and end heights on a path with no horizontal run (a post)
const post = [{ x: 1, y: 2, z: 0.5 }, { x: 1, y: 2, z: 3.5 }];

describe('start/end top on a path with no horizontal run (#288)', () => {
  test('gives a level plane at the start height', () => {
    const planes = topPlanes({ type: 'plane', height_at_start_m: 2.4, height_at_end_m: 2.4 }, post);
    expect(planes).toHaveLength(1);
    expect(planes[0].n).toEqual([0, 0, 1]);
    expect(topZ(planes, 1, 2)).toBeCloseTo(2.9);
    expect(topZ(planes, 1.2, 1.9)).toBeCloseTo(2.9);
  });

  test('the end height is not used', () => {
    const planes = topPlanes({ type: 'plane', height_at_start_m: 2.4, height_at_end_m: 7 }, post);
    expect(planes).toHaveLength(1);
    expect(topZ(planes, 1, 2)).toBeCloseTo(2.9);
  });

  test('keeps a boundary', () => {
    const boundary = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 3 }];
    const [p] = topPlanes({ type: 'plane', height_at_start_m: 1, height_at_end_m: 1, boundary }, post);
    expect(p.boundary).toEqual([[0, 0], [2, 0], [2, 3]]);
  });

  test('a path of one point is level at the start height too', () => {
    const planes = topPlanes({ type: 'plane', height_at_start_m: 1.5, height_at_end_m: 0 }, [post[0]]);
    expect(topZ(planes, 1, 2)).toBeCloseTo(2);
  });
});
