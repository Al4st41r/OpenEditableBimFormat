import { describe, test, expect } from 'vitest';
import { detailToGeometry } from './detailToGeometry.js';
import { makeDetail, makeJunction, assertValidGeometry, rect } from './fixtures.js';

// The junction is at (0, 0, 0): grid axes '1' (x = 0) and 'A' (y = 0), storey 'storey-gf' at 0 m. Both paths start at
// the junction: element-a runs east, element-b north (an L), unless a test gives element-a running through (a T).
// element-a's top is level at 3 m, element-b's at 2 m; the plan detail's frame is the world's (u east, v north).
const GRID0 = { id: 'grid-t', axes: [{ id: '1', direction: 'y', offset_m: 0 }, { id: 'A', direction: 'x', offset_m: 0 }] };
const MODEL0 = {
  hierarchy: { type: 'Project', id: 'p', children: [{ type: 'Storey', id: 'storey-gf', elevation: 0, children: [] }] },
};
const level = (h) => ({ type: 'plane', height_at_start_m: h, height_at_end_m: h });
const L = [[{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }], [{ x: 0, y: 0, z: 0 }, { x: 0, y: 5, z: 0 }]];
const T = [[{ x: -5, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }], [{ x: 0, y: 0, z: 0 }, { x: 0, y: 5, z: 0 }]];
const ctx0 = (paths = L, tops = { a: level(3), b: level(2) }) => ({
  model: MODEL0, grids: [GRID0],
  elementPaths: new Map([['element-a', paths[0]], ['element-b', paths[1]]]),
  elements: new Map([
    ['element-a', { id: 'element-a', profile_id: 'p1', top: tops.a }],
    ['element-b', { id: 'element-b', profile_id: 'p1', top: tops.b }],
  ]),
});
const junction = (extra) => makeJunction('junction-1', { location: { grid_id: 'grid-t', axes: ['1', 'A'], level_id: 'storey-gf' }, ...extra });
const planDetail = (regions) => makeDetail({ geometry: { extrusion_m: 2.7, regions } });

/** The solids of a geometry: its vertices grouped by the faces that join them. */
function solids(g) {
  const parent = g.vertices.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const f of g.faces) for (const i of f.indices) parent[find(i)] = find(f.indices[0]);
  const groups = new Map();
  g.vertices.forEach((v, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(v); });
  return [...groups.values()];
}
const topOf = (vs) => vs.filter((v) => v.z > 1e-9);
/** The plan area of the faces at z = 0 (the solids' bottoms). */
function planArea(g) {
  let a = 0;
  for (const f of g.faces) {
    const p = f.indices.map((i) => g.vertices[i]);
    if (!p.every((v) => Math.abs(v.z) < 1e-12)) continue;
    for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; a += (q.x * r.y - r.x * q.y) / 2; }
  }
  return Math.abs(a);
}

describe('placed detail split on the mitre between walls (#268)', () => {
  test('L corner: a region over both walls is split on the mitre, each part taking its own wall\'s top', () => {
    const { geometry, warnings } = detailToGeometry(planDetail([{ material_id: 'mat-a', vertices: rect(-0.1, -0.2, 0.3, 0.4) }]), junction(), ctx0());
    expect(warnings).toEqual([]);
    expect(assertValidGeometry(geometry)).toEqual([]);
    const parts = solids(geometry);
    expect(parts).toHaveLength(2);
    const heights = parts.map((s) => [...new Set(topOf(s).map((v) => v.z.toFixed(9)))]).sort();
    expect(heights).toEqual([['2.000000000'], ['3.000000000']]);
    for (const s of parts) {
      const z = topOf(s)[0].z;
      // element-a's part lies at or below the mitre y = x, element-b's at or above it
      for (const v of s) expect(z === 3 ? v.y - v.x : v.x - v.y).toBeLessThanOrEqual(1e-9);
      // the split: two top vertices on the mitre through J = (0, 0)
      expect(topOf(s).filter((v) => Math.abs(v.y - v.x) < 1e-9)).toHaveLength(2);
    }
    expect(planArea(geometry)).toBeCloseTo(0.4 * 0.6, 12);
  });

  test('a course of bricks round the corner: the brick across the mitre gives two pieces, the others one each', () => {
    const regions = [
      { material_id: 'mat-a', vertices: rect(-0.1, -0.1, 0.1, 0.1), repeat_x_m: 0.25, count_x: 3 },   // the first brick straddles
      { material_id: 'mat-a', vertices: rect(-0.1, 0.15, 0.1, 0.35), repeat_y_m: 0.25, count_y: 2 },  // along element-b
    ];
    const { geometry, warnings } = detailToGeometry(planDetail(regions), junction(), ctx0());
    expect(warnings).toEqual([]);
    expect(assertValidGeometry(geometry)).toEqual([]);
    const parts = solids(geometry);
    expect(parts).toHaveLength(6);
    const centre = (s) => { const b = s.filter((v) => Math.abs(v.z) < 1e-12); return { x: b.reduce((t, v) => t + v.x, 0) / b.length, y: b.reduce((t, v) => t + v.y, 0) / b.length }; };
    for (const s of parts) {
      const z = new Set(topOf(s).map((v) => v.z.toFixed(9)));
      expect(z.size).toBe(1);
      const c = centre(s);
      expect([...z][0]).toBe(c.y < c.x ? '3.000000000' : '2.000000000');
    }
    // the corner brick's two pieces lie within it, on either side of the mitre
    const corner = parts.filter((s) => s.every((v) => Math.abs(v.x) <= 0.1 + 1e-9 && Math.abs(v.y) <= 0.1 + 1e-9));
    expect(corner).toHaveLength(2);
    expect(planArea(geometry)).toBeCloseTo(5 * 0.04, 12);
  });

  test('a unit inside one wall\'s sector is unchanged from the nearest-centroid rule', () => {
    const detail = planDetail([{ material_id: 'mat-a', vertices: rect(-0.1, 0.15, 0.1, 0.35) }]);
    const split = detailToGeometry(detail, junction(), ctx0());
    // one element with a path and a top: matched by the old rule alone
    const old = detailToGeometry(detail, junction({ elements: ['element-b'] }), ctx0());
    expect(split).toEqual(old);
    for (const v of topOf(split.geometry.vertices)) expect(v.z).toBeCloseTo(2, 12);
  });

  test('T junction: a region over it is split three ways, the through wall\'s top either side, the other\'s between', () => {
    const { geometry, warnings } = detailToGeometry(planDetail([{ material_id: 'mat-a', vertices: rect(-0.3, -0.2, 0.3, 0.4) }]), junction(), ctx0(T));
    expect(warnings).toEqual([]);
    expect(assertValidGeometry(geometry)).toEqual([]);
    const parts = solids(geometry);
    expect(parts).toHaveLength(3);
    const byTop = (h) => parts.filter((s) => topOf(s).every((v) => Math.abs(v.z - h) < 1e-9));
    expect(byTop(3)).toHaveLength(2);
    expect(byTop(2)).toHaveLength(1);
    // element-b's sector lies between the mitres y = x and y = -x, north of J
    for (const v of byTop(2)[0]) expect(v.y).toBeGreaterThanOrEqual(Math.abs(v.x) - 1e-9);
    const sides = byTop(3).map((s) => Math.sign(s.reduce((t, v) => t + v.x, 0))).sort();
    expect(sides).toEqual([-1, 1]);
    for (const s of byTop(3)) for (const v of s) expect(v.y).toBeLessThanOrEqual(Math.abs(v.x) + 1e-9);
    expect(planArea(geometry)).toBeCloseTo(0.6 * 0.6, 12);
  });

  test('a section detail keeps the nearest-centroid rule', () => {
    // section region z 0.2..0.5, at y -0.1..-0.3 along element-a (x -1.35..1.35): nearest element-a
    const section = makeDetail({ plane: 'section' });
    const tops = { a: level(0.4), b: level(0.3) };
    const both = detailToGeometry(section, junction(), ctx0(L, tops));
    expect(both).toEqual(detailToGeometry(section, junction({ elements: ['element-a'] }), ctx0(L, tops)));
    expect(Math.max(...both.geometry.vertices.map((v) => v.z))).toBeCloseTo(0.4, 12);
  });
});
