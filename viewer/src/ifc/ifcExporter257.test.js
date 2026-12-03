/**
 * ifcExporter257.test.js — sloping wall tops, gaps left after #253 (#257), in the viewer's IFC export and import (as
 * ifc-tools tests/test_wall_top_257.py): a wall of coursed regions only is written as a wall of its courses, its top
 * clipped as a wall with bands is; a bounded clip on a middle piece of a wall of several pieces is read back; the
 * profile-height clips follow a sloping path, so a raised wall comes back as its own JSON.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportBundleToIfc, wallLayers } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
import { topPlanes, topZ } from '../geometry/wallTop.js';

const TH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf/profiles');
const BRICK = JSON.parse(fs.readFileSync(path.join(TH, 'profile-brick-leaf-coursed.json'), 'utf8'));   // 0.102 m, left face on the path

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async readJson(p) {
      if (!store.has(p)) throw new Error(`Missing: ${p}`);
      return JSON.parse(store.get(p));
    },
    async writeJson(p, data) { store.set(p, JSON.stringify(data)); },
    async writeRaw(p, text) { store.set(p, text); },
  };
}

const p = (x, y, z = 0) => ({ x, y, z });
const LAYERS = [
  { layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.1, function: 'finish' },
  { layer: 2, name: 'Block', material_id: 'mat-block', thickness: 0.2, function: 'structure' },
];
const LINE = [{ type: 'line', start: p(0, 0), end: p(10, 0) }];
const BOX = [{ x: -1, y: -1 }, { x: 4, y: -1 }, { x: 4, y: 1 }, { x: -1, y: 1 }];
const HIGH = { type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary: BOX };

function bundle(segments, { top, profile } = {}) {
  return memoryAdapter({
    'manifest.json': { project_name: 'Tops' },
    'model.json': { elements: ['w1'], slabs: [] },
    'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }, { id: 'mat-block', name: 'Block' }, { id: 'mat-brick-common', name: 'Common brick' }] },
    'elements/w1.json': { id: 'w1', type: 'Element', description: 'W', ifc_type: 'IfcWall', path_id: 'p1', profile_id: 'pr1', cap_start: 'flat', cap_end: 'flat', ...(top ? { top } : {}) },
    'paths/p1.json': { id: 'p1', type: 'Path', closed: false, segments },
    'profiles/pr1.json': profile ?? { id: 'pr1', type: 'Profile', width: 0.3, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5, assembly: LAYERS },
  });
}
const coursed = { id: 'pr1', type: 'Profile', width: BRICK.width, origin: BRICK.origin, height_limit_m: 2.5, assembly: BRICK.assembly };

async function roundTrip(adapter) {
  const text = await exportBundleToIfc(adapter);
  const back = memoryAdapter();
  const { elementIds } = await importIfcText(text, back);
  expect(elementIds).toHaveLength(1);
  const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
  return { text, element, profile: JSON.parse(back.store.get(`profiles/${element.profile_id}.json`)) };
}

describe('a wall of coursed regions only (#257)', () => {
  it('wallLayers: one layer per coursed region across the wall, a gap as a layer of no material', () => {
    const { layers, originX } = wallLayers(BRICK);
    expect(layers.map(l => [l.material_id, l.thickness])).toEqual([['mat-brick-common', expect.closeTo(0.102, 12)]]);
    expect(originX).toBe(0);
    const unit = (x0, x1, mat) => ({ type: 'region', material_id: mat, name: mat, repeat_y_m: 0.075,
      vertices: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 0.065 }, { x: x0, y: 0.065 }] });
    const dpc = { type: 'region', material_id: 'mat-dpc', vertices: [{ x: 0, y: 0.15 }, { x: 0.1, y: 0.15 }, { x: 0, y: 0.16 }] };
    const two = wallLayers({ origin: { x: 0.25 }, assembly: [unit(0.15, 0.25, 'a'), unit(0.15, 0.2, 'b'), unit(0.3, 0.4, 'c'), dpc] });
    expect(two.layers.map(l => [l.material_id, Math.round(l.thickness * 1e9) / 1e9])).toEqual([['a', 0.1], ['mat-unset', 0.05], ['c', 0.1]]);
    expect(two.originX).toBeCloseTo(0.1, 12);
    expect(wallLayers({ assembly: [dpc] })).toEqual({ layers: [], originX: null });
    // a wall with bands keeps them, its region layers left out
    expect(wallLayers({ origin: { x: 0.1 }, assembly: [...LAYERS, dpc] }).layers).toEqual(LAYERS);
  });

  it('is written as a wall of its courses: one layer as wide as the leaf, its body 0.102 m thick', async () => {
    const text = await exportBundleToIfc(bundle(LINE, { profile: coursed }));
    expect(text).toMatch(/IFCMATERIALLAYER\(#\d+,0\.102,/);
    expect(text).toMatch(/IFCRECTANGLEPROFILEDEF\([^)]*,0\.102,2\.5\)/);
    expect(text).not.toMatch(/NaN/);
  });

  it('is cut by a sloping top, and raised by a bounded plane comes back as its own JSON', async () => {
    const sloped = await exportBundleToIfc(bundle(LINE, { profile: coursed, top: { type: 'plane', height_at_start_m: 2, height_at_end_m: 4 } }));
    expect(sloped).toMatch(/IFCHALFSPACESOLID/);
    const { text, element, profile } = await roundTrip(bundle(LINE, { profile: coursed, top: HIGH }));
    expect(text.match(/IFCPOLYGONALBOUNDEDHALFSPACE/g)).toHaveLength(2);
    expect(element.top).toEqual(HIGH);
    expect(profile.height_limit_m).toBeCloseTo(2.5, 9);
    expect(profile.assembly.map(l => l.thickness)).toEqual([expect.closeTo(0.102, 9)]);
  });
});

describe('a bounded clip on a middle piece of a wall of several pieces is read back (#257)', () => {
  // a U whose legs rise, so each leg is its own solid and carries its own copy of the clips
  const U = [{ type: 'line', start: p(0, 0, 0), end: p(4, 0, 0.2) },
    { type: 'line', start: p(4, 0, 0.2), end: p(4, 6, 0.5) },
    { type: 'line', start: p(4, 6, 0.5), end: p(0, 6, 0.7) }];
  const MIDDLE = [{ x: 3, y: 1 }, { x: 5, y: 1 }, { x: 5, y: 5 }, { x: 3, y: 5 }];   // over the middle leg only
  const ends = [p(0, 0, 0), p(0, 6, 0.7)];

  for (const z of [1.5, 4]) {   // under the profile height (#222), and raising the wall (#253)
    it(`a plane at ${z} m over the middle leg comes back with its boundary, the profile height kept`, async () => {
      const top = { type: 'plane', point: { x: 4, y: 3, z }, normal: { x: 0, y: 0, z: 1 }, boundary: MIDDLE };
      const { element, profile } = await roundTrip(bundle(U, { top }));
      expect(profile.height_limit_m).toBeCloseTo(2.5, 9);
      expect(Array.isArray(element.top)).toBe(false);
      expect(element.top.boundary).toEqual(MIDDLE);
      const planes = topPlanes(element.top, ends);
      expect(topZ(planes, 4, 3)).toBeCloseTo(topZ(topPlanes(top, ends), 4, 3), 6);
      expect(topZ(planes, 2, 0)).toBe(Infinity);
    });
  }
});
