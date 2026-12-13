/**
 * The joints of a coursed region layer with a joint material, drawn in the building 3D view (sweep.js jointShape): one
 * mesh in the joint material, the core of the courses set back from the faces, carried as the units' `bed`.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { sweepProfile, meshesWithBeds, jointShape, JOINT_RECESS_M } from './sweep.js';
import { topPlanes, topZ } from './wallTop.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { plainShapes } from '../scene/coursing.js';
import { buildThreeMesh } from '../scene/buildMesh.js';
import { applyRenderMode } from '../scene/renderMode.js';
import { cutOpenings } from './openingCut.js';

const TH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf/profiles');
const brick = JSON.parse(fs.readFileSync(path.join(TH, 'profile-brick-leaf-coursed.json'), 'utf8'));
const mortared = (h) => ({ ...brick, height_limit_m: h, assembly: brick.assembly.map((l) => ({ ...l, joint_material_id: 'mat-mortar' })) });
const P = (x, y, z = 0) => ({ x, y, z });
const verts = (m) => {
  const out = [];
  for (let i = 0; i < m.vertices.length; i += 3) out.push([m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]]);
  return out;
};
const range = (m, axis) => {
  const v = verts(m).map((p) => p[axis]);
  return [Math.min(...v), Math.max(...v)];
};

describe('jointShape', () => {
  test('the unit section\'s bounding rectangle over the courses\' full height, set back from each face', () => {
    const [s] = buildProfileShape(mortared(0.3));   // 4 courses: 0 to 3 x 0.075 + 0.065
    const j = jointShape(s);
    expect(j).toMatchObject({ materialId: 'mat-mortar', function: 'finish', layer: 1, width: 0 });
    const xs = j.points.map((p) => p.x), ys = j.points.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(JOINT_RECESS_M, 9);
    expect(Math.max(...xs)).toBeCloseTo(0.102 - JOINT_RECESS_M, 9);
    expect(Math.min(...ys)).toBeCloseTo(0, 9);
    expect(Math.max(...ys)).toBeCloseTo(3 * 0.075 + 0.065, 9);
  });

  test('none without a joint material, without courses, or for a band built as units (it has its own bed)', () => {
    const [s] = buildProfileShape(mortared(0.3));
    expect(jointShape(buildProfileShape({ ...brick, height_limit_m: 0.3 })[0])).toBeNull();
    expect(jointShape({ ...s, repeat: undefined })).toBeNull();
    expect(jointShape({ ...s, bed: { points: [] } })).toBeNull();
  });
});

describe('sweepProfile draws the joints (3D view)', () => {
  const run = [P(0, 0), P(0.9, 0)];

  test('the units\' mesh carries the joints as its bed: one mesh per shape still', () => {
    const shapes = buildProfileShape(mortared(0.3));
    const meshes = sweepProfile(run, shapes);
    expect(meshes).toHaveLength(shapes.length);
    const [m] = meshes;
    expect(m.materialId).toBe('mat-brick-common');
    expect(m.bed).toMatchObject({ materialId: 'mat-mortar', joints: true, layer: 1, function: 'finish' });
    // recessed from both faces (the path runs along x, the profile's x across it in y)
    const [y0, y1] = range(m.bed, 1), [u0, u1] = range(m, 1);
    expect(y0).toBeCloseTo(u0 + JOINT_RECESS_M, 6);
    expect(y1).toBeCloseTo(u1 - JOINT_RECESS_M, 6);
    // the full length and height of the courses
    expect(range(m.bed, 0)).toEqual(range(m, 0).map((v) => expect.closeTo(v, 6)));
    expect(range(m.bed, 2)).toEqual(range(m, 2).map((v) => expect.closeTo(v, 6)));
  });

  test('meshesWithBeds draws it as a mesh of its own after its units', () => {
    const flat = meshesWithBeds(sweepProfile(run, buildProfileShape(mortared(0.3))));
    expect(flat.map((m) => m.materialId)).toEqual(['mat-brick-common', 'mat-mortar']);
    expect(flat[0].bed).toBeUndefined();
    expect(flat[1].joints).toBe(true);
  });

  test('no joints for the quantities (joints: false), with no joint material, or with coursing off', () => {
    expect(sweepProfile(run, buildProfileShape(mortared(0.3)), { joints: false })[0].bed).toBeUndefined();
    expect(sweepProfile(run, buildProfileShape({ ...brick, height_limit_m: 0.3 }))[0].bed).toBeUndefined();
    expect(sweepProfile(run, plainShapes(buildProfileShape(mortared(0.3))))[0].bed).toBeUndefined();
  });

  test('no joints when the layer is swept whole (fixed mode), as there are no joints to show', () => {
    expect(sweepProfile(run, buildProfileShape(mortared(0.3)), { sweepMode: 'fixed' })[0].bed).toBeUndefined();
  });

  test('a sloping top cuts the joints to the slope as it cuts the courses (#253)', () => {
    const short = [P(0, 0), P(4, 0)];
    const gable = [{ type: 'plane', height_at_start_m: 2, height_at_end_m: 8 }, { type: 'plane', height_at_start_m: 8, height_at_end_m: 2 }];
    const [m] = sweepProfile(short, buildProfileShape(mortared(2.4)), { top: gable });
    const planes = topPlanes(gable, short);
    for (const [x, y, z] of verts(m.bed)) expect(z).toBeLessThanOrEqual(topZ(planes, x, y) + 1e-5);
    expect(range(m.bed, 2)[1]).toBeCloseTo(5, 3);           // up to the ridge, as the courses are
    // a top under the profile height
    const [low] = sweepProfile(short, buildProfileShape(mortared(2.4)), { top: { type: 'plane', height_at_start_m: 1, height_at_end_m: 1 } });
    expect(range(low.bed, 2)[1]).toBeCloseTo(1, 5);
  });
});

describe('the joint mesh in the scene', () => {
  const swept = () => meshesWithBeds(sweepProfile([P(0, 0), P(3, 0)], buildProfileShape(mortared(2.4))));
  const toThree = (m) => buildThreeMesh({ ...m, colour: '#888888', elementId: 'wall', description: '' });

  test('picked as its element, tagged with its layer, drawn behind the units\' faces with no outline', () => {
    const [units, joints] = swept().map(toThree);
    expect(joints.userData).toMatchObject({ elementId: 'wall', joints: true, layer: 1 });
    expect(units.userData.joints).toBeUndefined();
    expect(joints.material.polygonOffsetUnits).toBeGreaterThan(units.material.polygonOffsetUnits);
    const group = new THREE.Group();
    group.add(units, joints);
    applyRenderMode(group, 'lines');
    expect(joints.getObjectByName('edges').visible).toBe(false);
    expect(units.getObjectByName('edges').visible).toBe(true);
  });

  test('an opening cuts the joints as it cuts the units', () => {
    const [units, joints] = swept().map(toThree);
    const root = new THREE.Group();
    root.add(units, joints);
    const pathData = { id: 'p', segments: [{ type: 'line', start: P(0, 0), end: P(3, 0) }] };
    const opening = { id: 'o', host_element_id: 'wall', path_id: 'p', path_position: 1, width_m: 0.9, height_m: 1.2, sill_height_m: 0.6 };
    expect(cutOpenings(root, [{ opening, pathData }])).toBe(2);
    root.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(1.45, -5, 1.2), new THREE.Vector3(0, 1, 0));
    expect(ray.intersectObject(joints, false)).toHaveLength(0);
    const beside = new THREE.Raycaster(new THREE.Vector3(0.5, -5, 1.2), new THREE.Vector3(0, 1, 0));
    expect(beside.intersectObject(joints, false).length).toBeGreaterThan(0);
  });
});
