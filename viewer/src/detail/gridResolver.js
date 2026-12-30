/**
 * gridResolver.js
 *
 * Resolve the intersection of two grid axes to a plan point (metres).
 *
 * Axis convention (OEBF-GUIDE.md, "Axis direction convention"):
 *   direction 'y' - axis runs north-south, positioned at x = offset_m
 *   direction 'x' - axis runs east-west,   positioned at y = offset_m
 *
 * Radial and arc axes: see intersectAxes. The convention lives in grid/gridAxis.js and is shared with the renderers (#102).
 */

import { intersectAxes } from '../grid/gridAxis.js';

/**
 * @param {{ id: string, axes: Array }} grid - parsed OEBF grid entity
 * @param {string[]} axisIds - exactly two axis ids
 * @returns {{ x: number, y: number }}
 * @throws {Error} unknown id, wrong count, axes that do not meet at one point
 */
export function resolveGridPoint(grid, axisIds) {
  if (!Array.isArray(axisIds) || axisIds.length !== 2) {
    throw new Error(`A grid location needs exactly two axes, got ${axisIds?.length ?? 0}`);
  }
  if (axisIds[0] === axisIds[1]) {
    throw new Error(`Axis "${axisIds[0]}" given twice; a point needs two different axes`);
  }

  const [a, b] = axisIds.map((id) => {
    const axis = (grid?.axes ?? []).find((x) => x.id === id);
    if (!axis) throw new Error(`Axis "${id}" not found in grid "${grid?.id}"`);
    return axis;
  });
  return intersectAxes(a, b);
}
