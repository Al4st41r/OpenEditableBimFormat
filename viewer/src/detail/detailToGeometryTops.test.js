import { describe, test, expect } from 'vitest';
import { detailToGeometry } from './detailToGeometry.js';
import { makeDetail, makeJunction, ctx, assertValidGeometry } from './fixtures.js';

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
