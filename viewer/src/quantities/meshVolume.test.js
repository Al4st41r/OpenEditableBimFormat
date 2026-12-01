import { describe, it, expect } from 'vitest';
import { meshVolume, openingBoxPlanes, openingVolume } from './meshVolume.js';

/** A closed box mesh, x0..x1 by y0..y1 by z0..z1, faces wound outwards, with its own vertices per face. */
function box([x0, y0, z0], [x1, y1, z1]) {
  const quads = [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],   // bottom
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],   // top
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],   // y0
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],   // y1
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],   // x0
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],   // x1
  ];
  const vertices = [], indices = [];
  for (const q of quads) {
    const b = vertices.length / 3;
    for (const p of q) vertices.push(...p);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) };
}

describe('meshVolume', () => {
  const m = box([10, 20, 5], [12, 23, 9]);   // 2 x 3 x 4, away from the origin
  it('is the volume of a closed mesh', () => {
    expect(meshVolume(m)).toBeCloseTo(24, 9);
  });
  it('clips to the kept side of vertical planes, with no caps to build', () => {
    expect(meshVolume(m, [{ normal: [1, 0, 0], origin: [11.5, 0, 0] }])).toBeCloseTo(6, 9);
    const diag = [Math.SQRT1_2, Math.SQRT1_2, 0];
    expect(meshVolume(box([0, 0, 0], [1, 1, 1]), [{ normal: diag, origin: [0.5, 0.5, 0] }])).toBeCloseTo(0.5, 9);
  });
  it('clips below a level', () => {
    expect(meshVolume(m, [], 6)).toBeCloseTo(6, 9);
    expect(meshVolume(m, [], 100)).toBeCloseTo(24, 9);
    expect(meshVolume(m, [], 0)).toBeCloseTo(0, 9);
  });
  it('cuts a plane that is not vertical with its cap', () => {
    const n = [0, Math.SQRT1_2, Math.SQRT1_2];   // keep y + z >= 1 in a unit cube: half of it
    expect(meshVolume(box([0, 0, 0], [1, 1, 1]), [{ normal: n, origin: [0, 0.5, 0.5] }])).toBeCloseTo(0.5, 6);
  });
});

describe('openings', () => {
  const path = { id: 'p', type: 'Path', segments: [{ type: 'line', start: { x: 0, y: 0, z: 1 }, end: { x: 4, y: 0, z: 1 } }] };
  it('places the box along the path from the sill up, and measures the part of a mesh inside it', () => {
    const box3 = openingBoxPlanes({ path_position: 1, width_m: 1, height_m: 2, sill_height_m: 0.5 }, path);
    expect(box3.z0).toBeCloseTo(1.5, 9);
    expect(box3.z1).toBeCloseTo(3.5, 9);
    const wall = box([0, -0.1, 1], [4, 0.1, 4]);
    expect(openingVolume(wall, [], box3)).toBeCloseTo(1 * 2 * 0.2, 6);
  });
  it('gives no box for an opening that starts past the end of its path', () => {
    expect(openingBoxPlanes({ path_position: 4, width_m: 1, height_m: 1 }, path)).toBeNull();
  });
});
