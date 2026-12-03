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

import { buildAxoModel } from './detailAxo.js';
test('meshes of a member under an L-shaped sloping bounded top, above extrusion_m, hold the exact volume (#257)', () => {
  const p1 = { id: 'p1', type: 'Profile', width: 0.2, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5, assembly: [{ layer: 1, name: 'leaf', material_id: 'mat-a', thickness: 0.2, function: 'structure' }] };
  const d = { id: 'd', type: 'Detail', plane: 'plan', datum: {}, geometry: { extrusion_m: 4, regions: [] }, members: [{ role: 'a', kind: 'wall', profile_id: 'p1', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } }] };
  const L = [{ x: 0, y: -1 }, { x: 3, y: -1 }, { x: 3, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 0 }];
  // extrusion_m 4: the member runs x = -2..2; the plane is 4 at x = 0 and 5 at x = 2, above the detail's box
  const plane = { c0: 4, cx: 0.5, cy: 0, boundary: L };
  const model = buildAxoModel(d, { profiles: new Map([['p1', p1]]), memberTops: new Map([['a', { heightM: 4, planes: [plane] }]]) });
  const volume = (g) => {
    const pos = g.attributes.position, idx = g.index;
    const n = idx ? idx.count : pos.count;
    const v = (i) => { const k = idx ? idx.getX(i) : i; return [pos.getX(k), pos.getY(k), pos.getZ(k)]; };
    let s = 0;
    for (let i = 0; i < n; i += 3) {
      const [a, b, c] = [v(i), v(i + 1), v(i + 2)];
      s += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
    return s;
  };
  // inside the L: (4 + 0.5x) over x 0..2, y -0.1..0 (0.9) and x 1..2, y 0..0.1 (0.475); outside: 0.5 m2 at 2.5 m
  const total = model.prisms.reduce((s, p) => s + volume(prismGeometry('plan', p)), 0);
  expect(total).toBeCloseTo(0.9 + 0.475 + 1.25, 5);
  // the highest point is the plane at x = 2, above extrusion_m; outside the L the member stands at 2.5
  expect(Math.max(...model.prisms.map((p) => p.w1))).toBeCloseTo(5, 9);
  expect(model.prisms.filter((p) => !p.topPlane).every((p) => Math.abs(p.w1 - 2.5) < 1e-12)).toBe(true);
});
