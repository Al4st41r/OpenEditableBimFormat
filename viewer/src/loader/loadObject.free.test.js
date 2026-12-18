import { describe, it, expect } from 'vitest';
import { objectPlacement, loadObjectPlacement, isFreeObject, buildObjectGroup } from './loadObject.js';
import { symbolParts } from './symbolParts.js';
import * as THREE from 'three';

// A free-standing object (#316): position and rotation_deg instead of a host wall and path
const box = { parameters: { width_m: 1.2, depth_m: 0.6, height_m: 0.9 } };

describe('free-standing objects (#316)', () => {
  it('stands at its position with no path', () => {
    const p = objectPlacement({ position: { x: 3, y: 4, z: 2.7 } }, box, null);
    expect(p).toMatchObject({ x: 3, y: 4, z: 2.7, angle: 0, width: 1.2, depth: 0.6, height: 0.9, inOpening: false });
    expect(p.instances).toHaveLength(1);
  });
  it('turns by rotation_deg, anticlockwise from above', () => {
    const p = objectPlacement({ position: { x: 0, y: 0, z: 0 }, rotation_deg: 90 }, box);
    expect(p.angle).toBeCloseTo(Math.PI / 2);
  });
  it('repeats an array along the turned width and up Z', () => {
    const p = objectPlacement({ position: { x: 1, y: 2, z: 0.5 }, rotation_deg: 90,
      array: { count_along: 3, spacing_along_m: 2, count_up: 2, spacing_up_m: 1 } }, box);
    expect(p.instances).toHaveLength(6);
    const r = (v) => Math.round(v * 1000) / 1000;
    expect(p.instances.map((i) => [r(i.x), r(i.y), r(i.z)])).toEqual([
      [1, 2, 0.5], [1, 4, 0.5], [1, 6, 0.5], [1, 2, 1.5], [1, 4, 1.5], [1, 6, 1.5]]);
  });
  it('ignores base_height_m and opening_id on a free object', () => {
    const p = objectPlacement({ position: { x: 0, y: 0, z: 1 }, base_height_m: 5 }, box, null, null);
    expect(p.z).toBe(1);
  });
  it('the symbol width runs along +X at rotation 0 and along +Y at 90', () => {
    const parts = symbolParts(box, {});
    const extentX = (deg) => {
      const g = buildObjectGroup(objectPlacement({ position: { x: 0, y: 0, z: 0 }, rotation_deg: deg }, box), 'o', parts);
      const mesh = g.children.find((c) => c.isInstancedMesh);
      const m = new THREE.Matrix4(); mesh.getMatrixAt(0, m);
      const geo = mesh.geometry.clone().applyMatrix4(m); geo.computeBoundingBox();
      const b = geo.boundingBox; return [b.max.x - b.min.x, b.max.y - b.min.y];
    };
    expect(extentX(0)[0]).toBeCloseTo(1.2); expect(extentX(0)[1]).toBeCloseTo(0.6);
    expect(extentX(90)[0]).toBeCloseTo(0.6); expect(extentX(90)[1]).toBeCloseTo(1.2);
  });
  it('loadObjectPlacement reads only the symbol', () => {
    const read = [];
    const { placement } = loadObjectPlacement({ symbol_id: 's', position: { x: 1, y: 1, z: 0 } }, (rel) => { read.push(rel); return box; });
    expect(read).toEqual(['symbols/s.json']);
    expect(placement.x).toBe(1);
  });
  it('isFreeObject tells a free object from a hosted one', () => {
    expect(isFreeObject({ position: { x: 0, y: 0, z: 0 } })).toBe(true);
    expect(isFreeObject({ host_element_id: 'w', path_id: 'p', path_position: 1 })).toBe(false);
  });
});
