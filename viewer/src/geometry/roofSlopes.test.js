/**
 * roofSlopes.test.js — roof slabs with one slope per edge (#338): the cases shared with ifc-tools
 * (fixtures/roof-slopes/cases.json), and seeded random outlines whose faces must tile the outline and agree with the
 * underside planes a wall top is cut to.
 */
import { describe, test, expect } from 'vitest';
import { roofFaces, roofUnderside, faceGradient, hasEdgeSlopes } from './roofSlopes.js';
import { topPlanes, topZ, insidePolygon } from './wallTop.js';
import SHARED from '../../../fixtures/roof-slopes/cases.json';

const pathOf = (outline) => ({ type: 'Path', closed: true, segments: outline.map(([x, y], i) => {
  const [qx, qy] = outline[(i + 1) % outline.length];
  return { type: 'line', start: { x, y, z: 0 }, end: { x: qx, y: qy, z: 0 } };
}) });
const slabOf = (edge_slopes_deg) => ({ id: 'slab-roof', elevation_m: 3, thickness_m: 0.2, edge_slopes_deg });
const area = (pts) => pts.reduce((s, [x, y], i) => { const [u, v] = pts[(i + 1) % pts.length]; return s + x * v - y * u; }, 0) / 2;

/** Every number of `got` within 1e-5 of the one in `want`, and everything else the same. */
function near(got, want, at = '') {
  if (typeof want === 'number') {
    if (!(Math.abs(got - want) <= 1e-5)) throw new Error(`${at}: ${got} is not ${want}`);
  } else if (want && typeof want === 'object') {
    expect(Object.keys(got ?? {}).sort(), at).toEqual(Object.keys(want).sort());
    for (const k of Object.keys(want)) near(got[k], want[k], `${at}/${k}`);
  } else expect(got, at).toBe(want);
}

describe('the cases shared with ifc-tools', () => {
  test.each(SHARED.cases.map((c) => [c.name, c]))('%s', (_, { outline, edge_slopes_deg, expected }) => {
    const slab = slabOf(edge_slopes_deg), path = pathOf(outline);
    if (expected.error) {
      expect(roofFaces(slab, path)).toEqual({ error: expected.error });
      expect(roofUnderside(slab, path)).toEqual({ error: expected.error });
      return;
    }
    near({ ...roofFaces(slab, path), underside: roofUnderside(slab, path).planes }, expected);
  });
});

test('hasEdgeSlopes, and a boundary that cannot carry slopes', () => {
  expect(hasEdgeSlopes(slabOf([45, null, 45, null]))).toBe(true);
  expect(hasEdgeSlopes({ thickness_m: 0.2 })).toBe(false);
  const path = pathOf([[0, 0], [10, 0], [10, 6], [0, 6]]);
  expect(roofFaces(slabOf([45, null, 45, 90]), path).error).toMatch(/between 0 and 90/);
  expect(roofFaces(slabOf([45, null, 45, null]), null).error).toMatch(/fewer than three edges/);
  path.segments[0].type = 'arc';
  expect(roofFaces(slabOf([45, null, 45, null]), path).error).toMatch(/not a line/);
  expect(roofFaces(slabOf([45, 45, 45, 45]), pathOf([[0, 0], [4, 4], [4, 0], [0, 4]])).error).toMatch(/crosses itself/);
});

describe('random outlines', () => {
  let seed;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const whole = (n) => Math.floor(rnd() * n);
  /** 3 to 10 corners round a centre, at uneven distances: convex and re-entrant. */
  const star = () => {
    const n = 3 + whole(8);
    return Array.from({ length: n }, (_, i) => { const t = (i + rnd() * 0.7) * 2 * Math.PI / n, r = 3 + rnd() * 7; return [r * Math.cos(t), r * Math.sin(t)]; });
  };
  /** 2 to 4 wings side by side on one line, on whole metres, so events coincide: L, T and U plans. */
  const wings = () => {
    const n = 2 + whole(3), xs = [0], hs = [];
    for (let i = 0; i < n; i++) { xs.push(xs[i] + 2 + whole(5)); let h; do h = 4 + whole(8); while (h === hs[i - 1]); hs.push(h); }
    const out = [[0, 0], [xs[n], 0]];
    for (let i = n - 1; i >= 0; i--) out.push([xs[i + 1], hs[i]], [xs[i], hs[i]]);
    return out;
  };
  const same = () => { const s = 15 + rnd() * 50; return () => s; };
  const mixed = () => () => 15 + rnd() * 50;
  const gables = () => { const s = 15 + rnd() * 50; return () => (rnd() < 0.3 ? null : s); };

  test.each([['star', star, 'one slope', same, 100], ['star', star, 'mixed slopes', mixed, 100], ['star', star, 'gables', gables, 50],
    ['wings', wings, 'one slope', same, 100], ['wings', wings, 'mixed slopes', mixed, 60], ['wings', wings, 'gables', gables, 25]])(
    '%s, %s, %s: the faces tile the outline and the underside planes match them', (_a, shape, _b, slopes, least) => {
      seed = 338;
      let good = 0;
      for (let k = 0; k < 100; k++) {
        let outline = shape();
        if (rnd() < 0.5) outline = outline.reverse();
        const slab = slabOf(outline.map(slopes())), path = pathOf(outline);
        const roof = roofFaces(slab, path);
        const name = JSON.stringify({ outline, slopes: slab.edge_slopes_deg });
        if (roof.error) {   // only for a combination that is documented as not supported
          expect(roof.error, name).toMatch(/one straight line|re-entrant corner|no edge has a slope/);
          continue;
        }
        good++;
        const polys = roof.faces.map((f) => f.poly.map((p) => [p.x, p.y]));
        expect(Math.abs(polys.reduce((s, p) => s + area(p), 0) - Math.abs(area(outline))), name).toBeLessThan(1e-4);
        const planes = topPlanes(roofUnderside(slab, path).planes, []);
        const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
        for (let q = 0; q < 25; q++) {
          const x = Math.min(...xs) + rnd() * (Math.max(...xs) - Math.min(...xs)), y = Math.min(...ys) + rnd() * (Math.max(...ys) - Math.min(...ys));
          const over = roof.faces.filter((_, i) => insidePolygon(polys[i], x, y));
          const inside = insidePolygon(outline, x, y);
          if (over.length !== (inside ? 1 : 0)) throw new Error(`${over.length} faces at ${x}, ${y} of ${name}`);
          if (!inside) continue;
          const o = over[0].poly[0], g = faceGradient(over[0].poly);
          const z = 2.8 + o.rise + g.x * (x - o.x) + g.y * (y - o.y);
          if (!(Math.abs(topZ(planes, x, y) - z) < 1e-4)) throw new Error(`underside ${topZ(planes, x, y)} is not ${z} at ${x}, ${y} of ${name}`);
        }
      }
      expect(good).toBeGreaterThanOrEqual(least);
    });
});
