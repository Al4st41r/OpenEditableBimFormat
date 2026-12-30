/**
 * loadGrid.js
 *
 * Converts an OEBF Grid entity into line segment data suitable for
 * THREE.LineSegments. One line per axis (a run of short ones for an arc),
 * spanning the full extent of crossing axes. Grid lines lie in the XY plane (Z=0). Direction convention:
 * see grid/gridAxis.js.
 */

import { axisPolyline, isDrawable } from '../grid/gridAxis.js';

const ORDER = ['y', 'x', 'radial', 'arc'];   // north-south axes first, then east-west

/**
 * Build line segment positions from an OEBF grid entity.
 *
 * @param {object} gridDef - parsed OEBF grid JSON
 * @returns {{ positions: Float32Array }}
 */
export function buildGridLineSegments(gridDef) {
  const axes = (gridDef.axes ?? []).filter(isDrawable);
  const pts = [];
  for (const direction of ORDER) {
    for (const axis of axes.filter((a) => a.direction === direction)) {
      const line = axisPolyline(axis, axes);
      for (let i = 1; i < line.length; i++) pts.push(line[i - 1].x, line[i - 1].y, 0, line[i].x, line[i].y, 0);
    }
  }
  return { positions: new Float32Array(pts) };
}
