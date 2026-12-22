import { describe, test, expect, vi } from 'vitest';

vi.mock('./loadPath.js', () => ({
  parsePath: (pathData) => {
    const pts = [pathData.segments[0].start];
    for (const seg of pathData.segments) pts.push(seg.end);
    return { points: pts };
  },
}));

import { buildOpeningOutline, isSlabOpening, openingPathId, slabFaces, slabOpeningPolygon } from './loadOpening.js';

// South wall: runs west from (5.4,0,0) to (0,0,0)
const southWallPath = {
  id: 'path-wall-south-gf', type: 'Path', closed: false,
  segments: [{ type: 'line', start: { x: 5.4, y: 0, z: 0 }, end: { x: 0, y: 0, z: 0 } }],
};

const doorOpening = {
  id: 'opening-door-south-gf', type: 'Opening',
  host_element_id: 'element-wall-south-gf',
  path_id: 'path-wall-south-gf',
  path_position: 2.25, width_m: 0.9, height_m: 2.1, sill_height_m: 0,
};

describe('buildOpeningOutline', () => {
  test('returns Float32Array', () => {
    const { positions } = buildOpeningOutline(doorOpening, southWallPath);
    expect(positions).toBeInstanceOf(Float32Array);
  });

  test('produces 24 floats — 4 segments × 2 points × 3 components', () => {
    const { positions } = buildOpeningOutline(doorOpening, southWallPath);
    expect(positions.length).toBe(24);
  });

  test('bottom-left x is at path_position from start', () => {
    const { positions } = buildOpeningOutline(doorOpening, southWallPath);
    // Wall runs west: start x = 5.4 - path_position = 5.4 - 2.25 = 3.15
    expect(positions[0]).toBeCloseTo(3.15);
    expect(positions[1]).toBeCloseTo(0);   // y unchanged
    expect(positions[2]).toBeCloseTo(0);   // z = sill 0
  });

  test('bottom-right x is at path_position + width_m', () => {
    const { positions } = buildOpeningOutline(doorOpening, southWallPath);
    // x = 5.4 - 2.25 - 0.9 = 2.25
    expect(positions[3]).toBeCloseTo(2.25);
    expect(positions[5]).toBeCloseTo(0);   // z = sill 0
  });

  test('top corners reach sill_height_m + height_m', () => {
    const { positions } = buildOpeningOutline(doorOpening, southWallPath);
    // top-right z = positions[11] (segment 2, point 2, z)
    expect(positions[11]).toBeCloseTo(2.1);
    // top-left z = positions[17]
    expect(positions[17]).toBeCloseTo(2.1);
  });

  test('sill_height_m offsets bottom and top z', () => {
    const windowOpening = { ...doorOpening, sill_height_m: 0.9, height_m: 0.9 };
    const { positions } = buildOpeningOutline(windowOpening, southWallPath);
    expect(positions[2]).toBeCloseTo(0.9);   // bottom z
    expect(positions[11]).toBeCloseTo(1.8);  // top z = 0.9 + 0.9
  });

  test('returns correct openingId', () => {
    const { openingId } = buildOpeningOutline(doorOpening, southWallPath);
    expect(openingId).toBe('opening-door-south-gf');
  });

  test('multi-segment path: position spanning segment boundary', () => {
    const lPath = {
      id: 'l-path', type: 'Path', closed: false,
      segments: [
        { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 3, y: 0, z: 0 } },
        { type: 'line', start: { x: 3, y: 0, z: 0 }, end: { x: 3, y: 3, z: 0 } },
      ],
    };
    const opening = {
      id: 'o1', type: 'Opening', host_element_id: 'e1', path_id: 'l-path',
      path_position: 2.5, width_m: 1.0, height_m: 2.0, sill_height_m: 0,
    };
    const { positions } = buildOpeningOutline(opening, lPath);
    // Start: 2.5m along path — on first segment, x=2.5, y=0
    expect(positions[0]).toBeCloseTo(2.5);
    expect(positions[1]).toBeCloseTo(0);
    // End: 3.5m along path — 0.5m into second segment, x=3, y=0.5
    expect(positions[3]).toBeCloseTo(3);
    expect(positions[4]).toBeCloseTo(0.5);
  });

  test('with the wall faces, draws the rectangle on both faces, joined at the corners (#153)', () => {
    const { positions } = buildOpeningOutline(doorOpening, southWallPath, { near: -0.145, far: 0.145 });
    expect(positions.length).toBe(12 * 6);
    const ys = new Set(); for (let i = 1; i < positions.length; i += 3) ys.add(Math.round(positions[i] * 1000));
    expect([...ys].sort((a, b) => a - b)).toEqual([-145, 145]);
    // the path runs west, so its left-hand normal points south: near (-0.145) is the north face
    expect(positions[1]).toBeCloseTo(0.145);
    // x and z are those of the plain outline
    const plain = buildOpeningOutline(doorOpening, southWallPath).positions;
    expect(positions[0]).toBeCloseTo(plain[0]);
    expect(positions[2]).toBeCloseTo(plain[2]);
  });
});

describe('slab openings (#258)', () => {
  const square = {
    id: 'path-hole', type: 'Path', closed: true,
    segments: [[1, 1], [2, 1], [2, 2], [1, 2]].map(([x, y], i, a) => ({ type: 'line', start: { x, y, z: 0.5 }, end: { x: a[(i + 1) % 4][0], y: a[(i + 1) % 4][1], z: 0.5 } })),
  };
  const hole = { id: 'opening-hole', type: 'Opening', host_element_id: 'slab-a', boundary_path_id: 'path-hole' };
  const segs = (positions) => Array.from({ length: positions.length / 6 }, (_, i) => [...positions.slice(i * 6, i * 6 + 6)]);

  test('isSlabOpening and openingPathId tell the two kinds apart', () => {
    expect(isSlabOpening(hole)).toBe(true);
    expect(isSlabOpening(doorOpening)).toBe(false);
    expect(openingPathId(hole)).toBe('path-hole');
    expect(openingPathId(doorOpening)).toBe('path-wall-south-gf');
  });

  test('the outline polygon drops the closing point', () => {
    expect(slabOpeningPolygon(square)).toEqual([{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }, { x: 1, y: 2 }]);
  });

  test('without faces: one loop of the outline at the path z', () => {
    const { positions, openingId } = buildOpeningOutline(hole, square);
    expect(openingId).toBe('opening-hole');
    expect(positions.length).toBe(4 * 6);
    expect([...positions].filter((_, i) => i % 3 === 2).every((z) => Math.abs(z - 0.5) < 1e-6)).toBe(true);
  });

  test('with the slab faces: the outline at top and bottom, joined at each corner', () => {
    const { positions } = buildOpeningOutline(hole, square, { top: 3, bottom: 2.75 });
    const s = segs(positions);
    expect(s).toHaveLength(12);
    expect(s.filter(([, , za, , , zb]) => za === 3 && zb === 3)).toHaveLength(4);
    expect(s.filter(([, , za, , , zb]) => Math.abs(za - 2.75) < 1e-6 && Math.abs(zb - 2.75) < 1e-6)).toHaveLength(4);
    const joins = s.filter(([xa, ya, za, xb, yb, zb]) => xa === xb && ya === yb && za !== zb);
    expect(joins.map(([x, y]) => [x, y])).toEqual([[1, 1], [2, 1], [2, 2], [1, 2]]);
  });

  test('slabFaces: top at elevation_m (default 0), bottom thickness_m below', () => {
    expect(slabFaces({ elevation_m: 3, thickness_m: 0.25 })).toEqual({ top: 3, bottom: 2.75 });
    expect(slabFaces({ thickness_m: 0.15 })).toEqual({ top: 0, bottom: -0.15 });
    // a roof with edge slopes (#338) spans from its ridge to its lowest underside
    const at = (x, y) => ({ x, y, z: 0 }), ring = [at(0, 0), at(10, 0), at(10, 6), at(0, 6)];
    const path = { type: 'Path', closed: true, segments: ring.map((p, i) => ({ type: 'line', start: p, end: ring[(i + 1) % 4] })) };
    const roof = slabFaces({ elevation_m: 3, thickness_m: 0.25, edge_slopes_deg: [45, null, 45, null] }, path);
    expect(roof.top).toBeCloseTo(6, 9);
    expect(roof.bottom).toBeCloseTo(2.75, 9);
    expect(slabFaces({ elevation_m: 3, thickness_m: 0.25, edge_slopes_deg: [45] }, path)).toEqual({ top: 3, bottom: 2.75 });   // drawn flat
    expect(slabFaces({})).toBeNull();
    expect(slabFaces(undefined)).toBeNull();
  });
});
