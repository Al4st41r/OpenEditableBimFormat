import { describe, test, expect } from 'vitest';
import shared from '../../../fixtures/grid/axis-intersections.json';
import { intersectAxes, axesProblem } from './gridAxis.js';

describe('shared axis cases, as ifc-tools/src/oebf/grid_axis.py (#389)', () => {
  test.each(shared.cases)('$name', ({ a, b, point, problem }) => {
    if (point) {
      const p = intersectAxes(a, b);
      expect(p.x).toBeCloseTo(point[0], 8);
      expect(p.y).toBeCloseTo(point[1], 8);
      expect(axesProblem(a, b)).toBeNull();
    } else {
      expect(axesProblem(a, b)).toContain(problem);
    }
  });
});
