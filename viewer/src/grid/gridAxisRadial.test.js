import { describe, test, expect } from 'vitest';
import { intersectAxes, axesProblem, axisPolyline, sheetGeometry, describeAxis } from './gridAxis.js';
import { buildGridLineSegments } from '../loader/loadGrid.js';

const R = (id, angle_deg, origin) => ({ id, direction: 'radial', angle_deg, ...(origin ? { origin } : {}) });
const C = (id, radius_m, origin) => ({ id, direction: 'arc', radius_m, ...(origin ? { origin } : {}) });
const X = (id, offset_m) => ({ id, direction: 'x', offset_m });
const Y = (id, offset_m) => ({ id, direction: 'y', offset_m });
const near = (p, x, y) => { expect(p.x).toBeCloseTo(x, 6); expect(p.y).toBeCloseTo(y, 6); };

describe('intersectAxes (#389)', () => {
  test('a radial axis meets a concentric arc once, on its own side, in either order', () => {
    near(intersectAxes(R('R', 30), C('C', 10)), 8.660254, 5);
    near(intersectAxes(C('C', 10), R('R', 210)), -8.660254, -5);
    near(intersectAxes(R('R', 90, { x: 2, y: 3 }), C('C', 4, { x: 2, y: 3 })), 2, 7);
  });

  test('straight axes meet as endless lines, so a turned x/y grid keeps points behind an origin', () => {
    // axes y at x = 2 and x at y = 3, turned 30 degrees about (0, 0)
    const t = Math.PI / 6, turn = (x, y) => ({ x: x * Math.cos(t) - y * Math.sin(t), y: x * Math.sin(t) + y * Math.cos(t) });
    const p = turn(-2, 3);
    near(intersectAxes(R('1', 120, turn(-2, 0)), R('A', 30, turn(0, 3))), p.x, p.y);
  });

  test('a radial axis meets an x or y axis', () => near(intersectAxes(R('R', 45), Y('1', 4)), 4, 4));

  test('pairs that do not name one place say why', () => {
    expect(axesProblem(R('a', 30), R('b', 210, { x: 1, y: 0 }))).toMatch(/parallel/);
    expect(axesProblem(C('a', 3), C('b', 4))).toMatch(/both arcs/);
    expect(axesProblem(X('a', 0), C('b', 4))).toMatch(/two points/);
    expect(axesProblem(X('a', 9), C('b', 4))).toMatch(/do not intersect/);
    expect(axesProblem(R('a', 0, { x: 5, y: 0 }), C('b', 4))).toMatch(/do not intersect/);
    expect(axesProblem(X('a', 4), C('b', 4))).toBeNull();   // touches
    expect(axesProblem({ id: 'q', direction: 'spiral' }, X('a', 0))).toMatch(/not a usable/);
    expect(axesProblem(R('a', 0), C('b', '5'))).toMatch(/not a usable/);
    expect(axesProblem(R('a', 0, { x: 'q', y: 0 }), C('b', 5))).toMatch(/not a usable/);
  });
});

describe('axisPolyline (#389)', () => {
  test('a fan: radial axes run from the centre to the outer arc, arcs span the radial axes', () => {
    const fan = [R('1', 0), R('2', 45), R('3', 90), C('A', 5), C('B', 10)];
    const [a, b] = axisPolyline(fan[1], fan);
    near(a, 0, 0); near(b, 7.0710678, 7.0710678);
    const arc = axisPolyline(fan[3], fan);
    near(arc[0], 5, 0); near(arc.at(-1), 0, 5);
    for (const p of arc) expect(Math.hypot(p.x, p.y)).toBeCloseTo(5, 9);
  });

  test('a fan across 0 degrees stays on its side', () => {
    const fan = [R('1', -30), R('2', 30), C('A', 5)];
    expect(Math.min(...axisPolyline(fan[2], fan).map((p) => p.x))).toBeGreaterThan(4);
  });

  test('radial axes all round, or none, give the whole circle', () => {
    const round = [R('1', 0), R('2', 120), R('3', 240), C('A', 5)];
    for (const axes of [round, [round[3]]]) {
      const pts = axisPolyline(round[3], axes);
      near(pts[0], pts.at(-1).x, pts.at(-1).y);
      expect(Math.min(...pts.map((p) => p.x))).toBeCloseTo(-5, 1);
    }
  });

  test('a turned x/y grid outlines the same rectangle', () => {
    const axes = [R('1', 90), R('2', 90, { x: 5.4, y: 0 }), R('A', 0), R('B', 0, { x: 0, y: 8.5 })];
    const [a, b] = axisPolyline(axes[1], axes);
    near(a, 5.4, 0); near(b, 5.4, 8.5);
  });

  test('radial axes with nothing across them still have a length', () => {
    const [a, b] = axisPolyline(R('1', 0), []);
    near(a, 0, 0); near(b, 10, 0);
  });
});

test('the viewer draws every axis of a mixed grid as finite segments', () => {
  const { positions } = buildGridLineSegments({ axes: [R('1', 0), R('2', 90), C('A', 5), { id: 'bad', direction: 'spiral' }] });
  expect(positions.length).toBe((2 + 18) * 6);
  expect([...positions].every(Number.isFinite)).toBe(true);
});

test('sheetGeometry stands on z = 0', () => {
  const g = sheetGeometry([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], 8);
  g.computeBoundingBox();
  expect(g.boundingBox.min.z).toBe(0); expect(g.boundingBox.max.z).toBe(8);
  expect(g.index.count).toBe(12);
});

test('describeAxis', () => {
  const mm = (v) => `${v * 1000} mm`;
  expect([Y('1', 5.4), X('A', 1), R('R', 30), C('C', 6)].map((a) => describeAxis(a, mm))).toEqual(['x = 5400 mm', 'y = 1000 mm', '30°', 'r = 6000 mm']);
});
