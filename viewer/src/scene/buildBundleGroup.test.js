import { describe, test, expect } from 'vitest';
import * as THREE from 'three';
import { placeGroup, disposeGroup } from './buildBundleGroup.js';

// 90 degrees about Z, then 10 m east
const MATRIX = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1];

function scene() {
  const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), -2);   // keeps x > 2
  const other = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const planes = [plane, other];
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const group = new THREE.Group();
  const a = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ clippingPlanes: planes }));
  a.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({ clippingPlanes: planes })));
  // a second mesh sharing one plane, in its own array, and a mesh with array materials
  const b = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ clippingPlanes: [plane] }));
  const shared = new THREE.MeshBasicMaterial();
  const c = new THREE.Mesh(geometry, [shared, shared]);
  group.add(a, b, c);
  return { group, plane, other, geometry };
}

describe('placeGroup', () => {
  test('sets the matrix and moves each distinct clipping plane once, leaving geometry alone', () => {
    const { group, plane, other, geometry } = scene();
    const before = Array.from(geometry.attributes.position.array);
    placeGroup(group, MATRIX);
    expect(group.matrixAutoUpdate).toBe(false);
    expect(group.matrix.elements).toEqual(MATRIX);
    expect(group.children[0].matrixWorld.elements).toEqual(MATRIX);
    // local x > 2 is world y > 2; local y > 0 is world x < 10
    expect(plane.normal.toArray().map((v) => Math.round(v))).toEqual([0, 1, 0]);
    expect(plane.constant).toBeCloseTo(-2);
    expect(other.normal.toArray().map((v) => Math.round(v))).toEqual([-1, 0, 0]);
    expect(other.constant).toBeCloseTo(10);
    expect(Array.from(geometry.attributes.position.array)).toEqual(before);
  });

  test('disposeGroup frees shared and array materials', () => {
    expect(() => disposeGroup(scene().group)).not.toThrow();
  });
});
