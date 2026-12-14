import { describe, test, expect } from 'vitest';
import { cornerEnd, cornerEndLine, cornerCourse, endAt, isBondableAngle } from './courseBond.js';

const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });
// an arm leaving J along dir; its binormal is (path tangent) x Z with the path running towards J, so tangent = -dir
const arm = (d, range = [-0.05, 0.05], joint = 0.01) => {
  const dir = deg(d);
  const t = { x: -dir.x, y: -dir.y };
  return { dir, binormal: { x: t.y, y: -t.x }, range, joint };
};
// the plan point of an arm at distance v along it and x across it
const at = (a, v, x) => ({ x: a.dir.x * v + a.binormal.x * x, y: a.dir.y * v + a.binormal.y * x });
// partner face coordinate of a plan point
const across = (p, b) => p.x * b.binormal.x + p.y * b.binormal.y;

describe('isBondableAngle (#290)', () => {
  test('right, obtuse and acute corners bond; nearly straight and very sharp ones do not', () => {
    expect(isBondableAngle(deg(0), deg(90))).toBe(true);
    expect(isBondableAngle(deg(0), deg(135))).toBe(true);
    expect(isBondableAngle(deg(0), deg(45))).toBe(true);
    expect(isBondableAngle(deg(0), deg(170))).toBe(false);
    expect(isBondableAngle(deg(0), deg(15))).toBe(false);
  });
});

describe('cornerCourse (#290)', () => {
  test('a right angle alternates through and stop', () => {
    expect([0, 1, 2, 3].map((r) => cornerCourse(r, true, true))).toEqual(['through', 'stop', 'through', 'stop']);
    expect([0, 1, 2, 3].map((r) => cornerCourse(r, false, true))).toEqual(['stop', 'through', 'stop', 'through']);
  });
  test('another angle laps on even courses and is cut on the bisector on odd ones', () => {
    expect([0, 1, 2, 3].map((r) => cornerCourse(r, true, false))).toEqual(['through', 'mitre', 'through', 'mitre']);
    expect([0, 1, 2, 3].map((r) => cornerCourse(r, false, false))).toEqual(['stop', 'mitre', 'stop', 'mitre']);
  });
});

describe('cornerEndLine (#290)', () => {
  test('at a right angle it is cornerEnd, square', () => {
    const A = arm(0), B = arm(90);
    for (const how of ['through', 'stop']) {
      const line = cornerEndLine(A, B, how);
      expect(line.slope).toBe(0);
      expect(line.v).toBeCloseTo(cornerEnd(A, B, how === 'through'), 12);
    }
  });

  for (const angle of [60, 135]) {
    test(`at ${angle} degrees a lapped end lies on the partner's faces`, () => {
      const A = arm(0), B = arm(angle);
      const through = cornerEndLine(A, B, 'through'), stop = cornerEndLine({ ...A, joint: 0 }, B, 'stop');
      const faces = [];
      for (const x of A.range) faces.push(across(at(A, endAt(through, x), x), B), across(at(A, endAt(stop, x), x), B));
      // each end lies on one partner face along its whole width; the through end on the outer one, the stop on the other
      expect(faces[0]).toBeCloseTo(faces[2], 9);
      expect(faces[1]).toBeCloseTo(faces[3], 9);
      expect(B.range.some((f) => Math.abs(f - faces[0]) < 1e-9)).toBe(true);
      expect(B.range.some((f) => Math.abs(f - faces[1]) < 1e-9)).toBe(true);
      expect(faces[0]).not.toBeCloseTo(faces[1], 6);
    });

    test(`at ${angle} degrees the mitre ends of both arms are one line, the bisector, a joint apart`, () => {
      const A = arm(0, [-0.05, 0.05], 0), B = arm(angle, [-0.05, 0.05], 0);
      const la = cornerEndLine(A, B, 'mitre'), lb = cornerEndLine(B, A, 'mitre');
      const bis = deg(angle / 2);
      for (const x of A.range) {
        const p = at(A, endAt(la, x), x);
        expect(Math.abs(p.x * bis.y - p.y * bis.x)).toBeLessThan(1e-9);   // on the bisector through J
      }
      for (const x of B.range) {
        const p = at(B, endAt(lb, x), x);
        expect(Math.abs(p.x * bis.y - p.y * bis.x)).toBeLessThan(1e-9);
      }
      // with a joint, each end is half a joint off the bisector
      const lj = cornerEndLine({ ...A, joint: 0.01 }, B, 'mitre');
      const p = at(A, endAt(lj, 0.03), 0.03);
      expect(Math.abs(p.x * bis.y - p.y * bis.x)).toBeCloseTo(0.005, 9);
    });
  }
});
