import { describe, it, expect } from 'vitest';
import { objectPlacement } from './loadObject.js';

const symbol = { parameters: { width_m: 0.9, depth_m: 0.045, height_m: 2.1 } };
const path = { id: 'p', segments: [{ type: 'line', start: { x: 5.4, y: 0, z: 0 }, end: { x: 0, y: 0, z: 0 } }] };
const opening = { path_position: 2.25, width_m: 0.9, sill_height_m: 0.1 };

describe('objectPlacement', () => {
  it('centres an object on its opening and rests it on the sill', () => {
    const p = objectPlacement({ path_position: 0 }, symbol, path, opening);
    expect(p.x).toBeCloseTo(2.7);
    expect(p.z).toBeCloseTo(0.1);
    expect(p).toMatchObject({ width: 0.9, depth: 0.045, height: 2.1 });
    expect(Math.abs(p.angle)).toBeCloseTo(Math.PI);   // the wall runs west
  });
  it('without an opening, path_position is the centre', () => {
    expect(objectPlacement({ path_position: 1 }, symbol, path).x).toBeCloseTo(4.4);
  });
  it('lets parameter_overrides change the size', () => {
    expect(objectPlacement({ path_position: 1, parameter_overrides: { width_m: 1.2 } }, symbol, path).width).toBe(1.2);
  });
  it('is no wider than the opening it fills', () => {
    expect(objectPlacement({ parameter_overrides: { width_m: 2 } }, symbol, path, opening).width).toBe(0.9);
  });
});

import { loadObjectPlacement, colourLookup, buildObjectGroup } from './loadObject.js';

describe('arrays of objects', () => {
  const tie = { geometry_definition: 'parts', parts: [{ shape: 'cylinder', axis: 'y', radius_m: 0.002, length_m: 0.2, offset_m: { x: 0, y: 0, z: 0 } }] };
  const east = { id: 'p', segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 0 } }] };

  it('lays instances out along the wall and up it, the first at the object position', () => {
    const p = objectPlacement({ path_position: 0.45, base_height_m: 0.3, array: { count_along: 3, spacing_along_m: 0.9, count_up: 2, spacing_up_m: 0.45 } }, tie, east);
    expect(p.instances).toHaveLength(6);
    expect(p.instances.map((i) => [Math.round(i.x * 100) / 100, Math.round(i.z * 100) / 100])).toEqual([
      [0.45, 0.3], [1.35, 0.3], [2.25, 0.3], [0.45, 0.75], [1.35, 0.75], [2.25, 0.75]]);
  });
  it('an object with no array is one instance, on its base height', () => {
    const p = objectPlacement({ path_position: 1, base_height_m: 0.5 }, tie, east);
    expect(p.instances).toHaveLength(1);
    expect(p.z).toBeCloseTo(0.5);
  });
  it('an opening sets the height and centres the object, so base_height_m is ignored', () => {
    const p = objectPlacement({ path_position: 9, base_height_m: 5 }, { parameters: { width_m: 0.9, depth_m: 0.1, height_m: 2 } }, east, { path_position: 2, width_m: 1, sill_height_m: 0.2 });
    expect(p.x).toBeCloseTo(2.5); expect(p.z).toBeCloseTo(0.2);
  });
  it('is capped so a mistyped count cannot freeze the page', () => {
    const p = objectPlacement({ path_position: 0, array: { count_along: 5000, count_up: 5000 } }, tie, east);
    expect(p.instances.length).toBeLessThanOrEqual(500);
  });
  it('the size is the extent of all the parts', () => {
    const p = objectPlacement({ path_position: 0 }, tie, east);
    expect(p.depth).toBeCloseTo(0.2);
  });
  it('builds one instanced mesh per part, with the instance count', () => {
    const p = objectPlacement({ path_position: 0.45, array: { count_along: 4, spacing_along_m: 1 } }, tie, east);
    const g = buildObjectGroup(p, 'o', symbolParts_(tie));
    const mesh = g.children.find((c) => c.isInstancedMesh);
    expect(mesh.count).toBe(4);
    expect(g.userData.objectId).toBe('o');
  });
  it('reads the symbol, path and opening through readJson, and looks colours up', () => {
    const files = { 'symbols/s.json': tie, 'paths/p.json': east };
    const r = loadObjectPlacement({ symbol_id: 's', path_id: 'p', path_position: 1 }, (rel) => files[rel]);
    expect(r.parts).toHaveLength(1);
    expect(colourLookup([{ id: 'm', colour_hex: '#fff' }])('m')).toBe('#fff');
    expect(colourLookup([])('x')).toBeUndefined();
  });
  it('an object inside a wall is depth-tested and marked for X-ray; one in an opening is not marked (#172)', () => {
    const inWall = buildObjectGroup(objectPlacement({ path_position: 0.45 }, tie, east), 'o', symbolParts_(tie));
    for (const c of inWall.children) {
      expect(c.material.depthTest).toBe(true);
      expect(c.userData.xrayable).toBe(true);
    }
    expect(inWall.children.find((c) => c.isInstancedMesh).material.transparent).toBe(false);
    const inOpening = buildObjectGroup(objectPlacement({}, symbol, path, opening), 'd', symbolParts_(symbol));
    for (const c of inOpening.children) expect(c.userData.xrayable).toBe(false);
  });
});
import { symbolParts as symbolParts_ } from './symbolParts.js';

import * as THREE from 'three';
import { opacityLookup } from './loadObject.js';
import { applyRenderMode, applyXray, XRAY_OPACITY } from '../scene/renderMode.js';

describe('a door, window or tie takes its material\'s opacity (#272)', () => {
  const tie = { geometry_definition: 'parts', parts: [{ shape: 'cylinder', axis: 'y', radius_m: 0.002, length_m: 0.2, material_id: 'steel', offset_m: { x: 0, y: 0, z: 0 } }] };
  const door = { parameters: { width_m: 0.9, depth_m: 0.045, height_m: 2.1, material: 'glass' } };
  const east = { id: 'p', segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 0 } }] };
  const build = (sym, mat, opacity, inOpening = null) => {
    const mats = [{ id: mat, colour_hex: '#aabbcc', opacity }];
    return buildObjectGroup(objectPlacement({ path_position: 1 }, sym, east, inOpening), 'o',
      symbolParts_(sym), colourLookup(mats), opacityLookup(mats));
  };
  const faces = (g) => g.children.find((c) => c.isInstancedMesh);
  const outline = (g) => g.children.find((c) => c.name === 'object-edges');
  const hole = { path_position: 0.55, width_m: 0.9, sill_height_m: 0 };

  it('opacityLookup gives the library opacity by id, 1 for none or a missing material', () => {
    const of = opacityLookup([{ id: 'a', opacity: 0.15 }, { id: 'b', opacity: 0 }, { id: 'c' }]);
    expect(of('a')).toBe(0.15);
    expect(of('b')).toBe(0);
    expect(of('c')).toBe(1);
    expect(of('x')).toBe(1);
  });

  for (const [what, sym, mat, inOpening] of [['a door in an opening', door, 'glass', hole], ['a tie', tie, 'steel', null]]) {
    it(`${what} at 0.15 is see-through and writes no depth`, () => {
      const m = faces(build(sym, mat, 0.15, inOpening)).material;
      expect(m.opacity).toBeCloseTo(0.15);
      expect(m.transparent).toBe(true);
      expect(m.depthWrite).toBe(false);
      expect(m.color.getHexString()).toBe('aabbcc');
    });
    it(`${what} at 0 draws no faces but keeps its outline in every mode, and can still be picked`, () => {
      const g = build(sym, mat, 0, inOpening);
      expect(faces(g).material.opacity).toBe(0);
      expect(faces(g).material.transparent).toBe(true);
      for (const mode of ['solid', 'lines', 'solid+edges']) {
        applyRenderMode(g, mode);
        expect(outline(g).visible).toBe(true);
        expect(faces(g).visible).toBe(true);
      }
      g.updateMatrixWorld(true);
      const ray = new THREE.Raycaster(new THREE.Vector3(1, -5, inOpening ? 1 : 0), new THREE.Vector3(0, 1, 0));
      expect(ray.intersectObject(faces(g)).length).toBeGreaterThan(0);
    });
    it(`${what} with no opacity stays solid`, () => {
      const m = faces(build(sym, mat, undefined, inOpening)).material;
      expect(m.opacity).toBe(1);
      expect(m.transparent).toBe(false);
    });
  }

  it('X-ray on then off gives a tie back its own opacity, not 1', () => {
    const g = build(tie, 'steel', 0.15);
    const m = faces(g).material;
    applyXray(g, true);
    expect(m.opacity).toBeCloseTo(Math.min(XRAY_OPACITY, 0.15));
    applyXray(g, false);
    expect(m.opacity).toBeCloseTo(0.15);
    expect(m.transparent).toBe(true);
    const solid = build(tie, 'steel', undefined);
    applyXray(solid, true);
    expect(faces(solid).material.opacity).toBeCloseTo(XRAY_OPACITY);
    applyXray(solid, false);
    expect(faces(solid).material.opacity).toBe(1);
    expect(faces(solid).material.transparent).toBe(false);
  });
});
