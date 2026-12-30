/**
 * roofParts395.test.js — a body of level and tilted solids read as several slabs, a panel extruded square to its slope,
 * and plan outlines that overlap (#395). The cases are shared with ifc-tools/tests/test_tilted_bodies_395.py.
 */

import { describe, it, expect } from 'vitest';
import { readRoofParts, readSquareRoof, panelOnSlab, ringsOverlap } from './roofRead.js';
import CASES from '../../../fixtures/roof-slopes/read-parts.json';

function expectPart(got, want) {
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3;
  expect(got.outline).toHaveLength(want.outline.length);
  const k = got.outline.findIndex(p => near(p, want.outline[0]));   // it may start at another corner
  expect(k).toBeGreaterThanOrEqual(0);
  expect(got.edge_slopes_deg === null).toBe(want.edge_slopes_deg === null);
  want.outline.forEach((p, i) => {
    const at = (k + i) % got.outline.length;
    expect(near(got.outline[at], p)).toBe(true);
    const slope = want.edge_slopes_deg?.[i] ?? null;
    if (slope === null) expect(got.edge_slopes_deg?.[at] ?? null).toBeNull();
    else expect(Math.abs(got.edge_slopes_deg[at] - slope)).toBeLessThanOrEqual(1e-3);
  });
  expect(Math.abs(got.thickness - want.thickness)).toBeLessThanOrEqual(1e-3);
  expect(Math.abs(got.elevation - want.elevation)).toBeLessThanOrEqual(1e-3);
  expect(got.solids).toEqual(want.solids);
}

describe('readRoofParts', () => {
  it.each(CASES.parts.map(c => [c.name, c]))('%s', (_, c) => {
    const got = readRoofParts(c.solids);
    if (!c.expected) { expect(got).toBeNull(); return; }
    expect(got).toHaveLength(c.expected.length);
    c.expected.forEach((want, i) => expectPart(got[i], want));
  });

  const [south, north] = CASES.parts[0].solids;
  const box = (z) => ({ base: [[10, 0, z], [14, 0, z], [14, 6, z], [10, 6, z]], run: [0, 0, -0.2] });

  it('reads level bands with a gap between them as two slabs', () => {
    const got = readRoofParts([south, north, box(3), box(2)]);
    expect(got.map(p => [p.elevation, p.solids])).toEqual([[3, [0, 1]], [3, [2]], [2, [3]]]);
  });

  it('writes a level outline anticlockwise, without corners in a line', () => {
    const level = { base: [[10, 0, 3], [10, 6, 3], [14, 6, 3], [14, 0, 3], [12, 0, 3]], run: [0, 0, -0.2] };
    expectPart(readRoofParts([south, north, level])[1], {
      outline: [[10, 0], [14, 0], [14, 6], [10, 6]], edge_slopes_deg: null, thickness: 0.2, elevation: 3, solids: [2],
    });
  });

  it('a panel run square to its slope beside a level solid is no one slab; a section swept along a slope may be', () => {
    const solid = (name) => CASES.square.find(c => c.name.includes(name)).solid;
    expect(panelOnSlab([box(3), solid('drawn on top')])).toBe(true);
    expect(panelOnSlab([box(3), solid('swept')])).toBe(false);
    expect(panelOnSlab([solid('drawn on top')])).toBe(false);
  });
});

describe('readSquareRoof', () => {
  it.each(CASES.square.map(c => [c.name, c]))('%s', (_, c) => {
    const got = readSquareRoof(c.solid);
    if (c.expected) expectPart(got, c.expected); else expect(got).toBeNull();
  });
});

describe('ringsOverlap', () => {
  const square = [[0, 0], [4, 0], [4, 4], [0, 4]];
  const u = [[0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [2, 2], [2, 6], [0, 6]];
  it.each([
    ['crossing at a corner', square, [[3, 3], [5, 3], [5, 5], [3, 5]], true],
    ['wound the other way', square, [[3, 5], [5, 5], [5, 3], [3, 3]], true],
    ['one inside the other', square, [[1, 1], [2, 1], [2, 2], [1, 2]], true],
    ['the same', square, square, true],
    ['the same, wound the other way', square, [...square].reverse(), true],
    ['across, no corner in the other', square, [[-1, 1], [5, 1], [5, 2], [-1, 2]], true],
    ['half of it, edges shared', square, [[0, 0], [2, 0], [2, 4], [0, 4]], true],
    ['an edge shared', square, [[4, 0], [8, 0], [8, 4], [4, 4]], false],
    ['as near as rounding leaves it', square, [[3.9999, 0], [8, 0], [8, 4], [3.9999, 4]], false],
    ['a corner shared', square, [[4, 4], [6, 4], [6, 6], [4, 6]], false],
    ['a corner on an edge', square, [[4, 1], [5, 0], [5, 2]], false],
    ['apart', square, [[9, 0], [10, 0], [10, 1]], false],
    ['in the mouth of a U', u, [[2.5, 3], [3.5, 3], [3.5, 5], [2.5, 5]], false],
    ['through the base of a U', u, [[2.5, 1], [3.5, 1], [3.5, 5], [2.5, 5]], true],
    ['filling the mouth of a U', u, [[2, 2], [4, 2], [4, 6], [2, 6]], false],
    ['a small hole over the edge', square, [[3.95, 1], [4.05, 1], [4.05, 1.1], [3.95, 1.1]], true],
  ])('%s', (_, a, b, want) => {
    expect(ringsOverlap(a, b)).toBe(want);
    expect(ringsOverlap(b, a)).toBe(want);
  });
});
