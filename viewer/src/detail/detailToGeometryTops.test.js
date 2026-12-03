import { describe, test, expect } from 'vitest';
import { detailToGeometry } from './detailToGeometry.js';
import { makeDetail, makeJunction, ctx, assertValidGeometry, rect } from './fixtures.js';

// The junction is at (2, 3), storey z = 3. element-a runs east from it, element-b north.
// The plan region rect(0.1, 0.2, 0.3, 0.5) sits at x 2.1..2.3, y 3.2..3.5, nearest element-b; it is extruded 2.7 up.
const withTops = (tops) => ({
  ...ctx(),
  elements: new Map([
    ['element-a', { id: 'element-a', profile_id: 'p1', ...(tops.a ? { top: tops.a } : {}) }],
    ['element-b', { id: 'element-b', profile_id: 'p1', ...(tops.b ? { top: tops.b } : {}) }],
  ]),
});
const zs = (g) => g.vertices.map((v) => v.z);

describe('detail regions against the walls\' tops (#253)', () => {
  test('no element with a top: the output is unchanged', () => {
    const plain = detailToGeometry(makeDetail(), makeJunction(), ctx());
    expect(detailToGeometry(makeDetail(), makeJunction(), withTops({}))).toEqual(plain);
    const section = makeDetail({ plane: 'section' });
    expect(detailToGeometry(section, makeJunction(), withTops({}))).toEqual(detailToGeometry(section, makeJunction(), ctx()));
  });

  test('plan: the top face follows a sloping top of the nearest wall', () => {
    // element-b's top rises from 4 m at (2, 3) to 8 m at (2, 7): z = 4 + (y - 3)
    const { geometry, warnings } = detailToGeometry(makeDetail(), makeJunction(), withTops({ b: { type: 'plane', height_at_start_m: 4, height_at_end_m: 8 } }));
    expect(assertValidGeometry(geometry)).toEqual([]);
    expect(warnings).toEqual([]);
    const top = geometry.vertices.slice(4);
    for (const v of top) expect(v.z).toBeCloseTo(4 + (v.y - 3), 9);
    expect(new Set(top.map((v) => v.z.toFixed(6))).size).toBe(2);   // varies across the region
    for (const v of geometry.vertices.slice(0, 4)) expect(v.z).toBeCloseTo(3, 9);
  });

  test('plan: a top on a wall further away is not used', () => {
    const plain = detailToGeometry(makeDetail(), makeJunction(), ctx());
    expect(detailToGeometry(makeDetail(), makeJunction(), withTops({ a: { type: 'plane', height_at_start_m: 4, height_at_end_m: 4 } }))).toEqual(plain);
  });

  test('plan: a top at or below the region\'s base leaves it out with a warning', () => {
    const r = detailToGeometry(makeDetail(), makeJunction(), withTops({ b: { type: 'plane', height_at_start_m: 2, height_at_end_m: 2 } }));
    expect(r.geometry).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/top/);
  });

  test('section: vertices above the top are brought down onto it, none raised', () => {
    // section region: z 3.2..3.5 along element-a; element-a's top level at 3.4
    const section = makeDetail({ plane: 'section' });
    const plain = detailToGeometry(section, makeJunction(), ctx()).geometry;
    const { geometry } = detailToGeometry(section, makeJunction(), withTops({ a: { type: 'plane', height_at_start_m: 3.4, height_at_end_m: 3.4 } }));
    expect(assertValidGeometry(geometry)).toEqual([]);
    expect(Math.max(...zs(geometry))).toBeCloseTo(3.4, 9);
    expect(Math.min(...zs(geometry))).toBeCloseTo(3.2, 9);
    geometry.vertices.forEach((v, i) => expect(v.z).toBeLessThanOrEqual(plain.vertices[i].z + 1e-12));
    // a top above the region changes nothing
    const high = detailToGeometry(section, makeJunction(), withTops({ a: { type: 'plane', height_at_start_m: 9, height_at_end_m: 9 } }));
    expect(high.geometry).toEqual(plain);
  });
});

describe('detail regions against the walls\' tops: exact pieces, units matched one by one (#257)', () => {
  // the region rect(0.1, 0.2, 0.3, 0.5) is at x 2.1..2.3, y 3.2..3.5; its base is at z = 3, nearest element-b
  const n = (dy, dz) => { const k = Math.hypot(dy, dz); return { x: 0, y: dy / k, z: dz / k }; };
  const topOf = (g) => g.vertices.filter((v) => v.z > 3 + 1e-9);

  test('a ridge across the region splits it where the other plane becomes the lowest: the top follows both exactly', () => {
    // rising 1 in 1 northwards from 4 m at y = 3, falling 1 in 1 from 4.7 m: the ridge is at y = 3.35, 4.35 m
    const ridge = [
      { type: 'plane', point: { x: 2, y: 3, z: 4 }, normal: n(-1, 1) },
      { type: 'plane', point: { x: 2, y: 3, z: 4.7 }, normal: n(1, 1) },
    ];
    const { geometry, warnings } = detailToGeometry(makeDetail(), makeJunction(), withTops({ b: ridge }));
    expect(warnings).toEqual([]);
    expect(assertValidGeometry(geometry)).toEqual([]);
    const lowest = (v) => Math.min(4 + (v.y - 3), 4.7 - (v.y - 3));
    for (const v of topOf(geometry)) expect(v.z).toBeCloseTo(lowest(v), 9);
    expect(Math.max(...zs(geometry))).toBeCloseTo(4.35, 9);   // the ridge itself is a vertex
    // every face is planar
    for (const f of geometry.faces) {
      const [a, b, c, ...rest] = f.indices.map((i) => geometry.vertices[i]);
      const e1 = [b.x - a.x, b.y - a.y, b.z - a.z], e2 = [c.x - a.x, c.y - a.y, c.z - a.z];
      const nn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      for (const d of rest) expect(Math.abs(nn[0] * (d.x - a.x) + nn[1] * (d.y - a.y) + nn[2] * (d.z - a.z))).toBeLessThan(1e-12);
    }
  });

  test('a bounded plane over part of the region applies inside its boundary only, cut exactly there', () => {
    const top = { type: 'plane', point: { x: 2, y: 3, z: 5 }, normal: { x: 0, y: 0, z: 1 }, boundary: [{ x: 1, y: 2 }, { x: 2.2, y: 2 }, { x: 2.2, y: 5 }, { x: 1, y: 5 }] };
    const { geometry, warnings } = detailToGeometry(makeDetail(), makeJunction(), withTops({ b: top }));
    expect(warnings).toEqual([]);
    expect(assertValidGeometry(geometry)).toEqual([]);
    for (const v of topOf(geometry)) {
      if (v.x < 2.2 - 1e-9) expect(v.z).toBeCloseTo(5, 9);
      else if (v.x > 2.2 + 1e-9) expect(v.z).toBeCloseTo(3 + 2.7, 9);   // no plane: extrusion_m
    }
    expect(new Set(topOf(geometry).map((v) => v.z.toFixed(6)))).toEqual(new Set(['5.000000', '5.700000']));
  });

  test('the part of the region where the top falls to its base is left out, with a warning', () => {
    // 2.65 m at y = 3, rising 1 in 1: at the base (3 m) at y = 3.35
    const { geometry, warnings } = detailToGeometry(makeDetail(), makeJunction(), withTops({ b: { type: 'plane', point: { x: 2, y: 3, z: 2.65 }, normal: n(-1, 1) } }));
    expect(assertValidGeometry(geometry)).toEqual([]);
    expect(Math.min(...geometry.vertices.map((v) => v.y))).toBeCloseTo(3.35, 9);
    expect(warnings.join(' ')).toMatch(/part of the region/);
  });

  test('a repeating region is matched unit by unit: units nearer the other wall take its top', () => {
    // five units up x 2.3..2.4, y 3.05..3.95 (the region's centroid is nearer element-b, x = 2): the two lowest are
    // nearer element-a (y = 3)
    const units = makeDetail({ geometry: { extrusion_m: 2.7, regions: [{ material_id: 'mat-a', vertices: rect(0.3, 0.05, 0.4, 0.15), repeat_y_m: 0.2, count_y: 5 }] } });
    const tops = { a: { type: 'plane', height_at_start_m: 4, height_at_end_m: 4 }, b: { type: 'plane', height_at_start_m: 5, height_at_end_m: 5 } };
    const { geometry, warnings } = detailToGeometry(units, makeJunction(), withTops(tops));
    expect(warnings).toEqual([]);
    expect(assertValidGeometry(geometry)).toEqual([]);
    for (const v of topOf(geometry)) expect(v.z).toBeCloseTo(v.y < 3.4 ? 4 : 5, 9);
  });
});
