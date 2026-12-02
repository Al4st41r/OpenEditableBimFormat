import { test, expect } from 'vitest';
import { prismGeometry } from './axoScene.js';

test('prismGeometry puts a plan prism\'s top cap on its topPlane (#253)', () => {
  const prism = { points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 0.2 }, { x: 0, y: 0.2 }], w0: 0, w1: 2, topPlane: { c0: 1, cx: 0.5, cy: 0 } };
  const pos = prismGeometry('plan', prism).attributes.position;
  let top0 = -Infinity, top2 = -Infinity, min = Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    min = Math.min(min, z);
    if (Math.abs(x) < 1e-6) top0 = Math.max(top0, z);
    if (Math.abs(x - 2) < 1e-6) top2 = Math.max(top2, z);
  }
  expect(min).toBeCloseTo(0, 6);
  expect(top0).toBeCloseTo(1, 5);
  expect(top2).toBeCloseTo(2, 5);
  // without a topPlane the top is level at w1
  const flat = prismGeometry('plan', { ...prism, topPlane: undefined }).attributes.position;
  let maxAt0 = -Infinity;
  for (let i = 0; i < flat.count; i++) if (Math.abs(flat.getX(i)) < 1e-6) maxAt0 = Math.max(maxAt0, flat.getZ(i));
  expect(maxAt0).toBeCloseTo(2, 5);
});
