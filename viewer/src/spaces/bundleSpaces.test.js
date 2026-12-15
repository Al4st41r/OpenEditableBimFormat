import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { deriveSpaces, readSpaceInputs, wallFaceOffsets, modelStoreys, storeyWalls, isBoundingWall } from './bundleSpaces.js';

const TH = new URL('../../../example/terraced-house.oebf/', import.meta.url);
const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, TH), 'utf8'));

describe('deriveSpaces on the terraced house (#302)', () => {
  test('the living room: net 41.9531 m2 inside the wall faces, gross 45.9 m2 to the wall paths', async () => {
    const inputs = await readSpaceInputs(readJson);
    expect(inputs.spaces.map((s) => s.id)).toEqual(['space-living-gf']);
    const [r] = deriveSpaces(inputs);
    expect(r.status).toBe('ok');
    expect(r.space.name).toBe('Living Room');
    expect(r.net_area_m2).toBeCloseTo(41.9531, 4);
    expect(r.gross_area_m2).toBeCloseTo(45.9, 6);
    expect(r.net_perimeter_m).toBeCloseTo(26.64, 6);
    expect(r.boundary).toHaveLength(4);
    expect(r.storey_id).toBe('storey-gf');
    expect(r.storey_name).toBe('Ground Floor');
    expect(r.elevation_m).toBe(0);
    expect(r.height_m).toBe(2.7);
  });

  test('a space on a storey that does not exist is not enclosed', async () => {
    const inputs = await readSpaceInputs(readJson);
    const [r] = deriveSpaces({ ...inputs, spaces: [{ ...inputs.spaces[0], storey_id: 'storey-none' }] });
    expect(r.status).toBe('not-enclosed');
    expect(r.elevation_m).toBeNull();
    expect(r.net_area_m2).toBeNull();
  });

  test('a seed moved into the south wall is reported', async () => {
    const inputs = await readSpaceInputs(readJson);
    const [r] = deriveSpaces({ ...inputs, spaces: [{ ...inputs.spaces[0], seed: { x: 2, y: 0.05 } }] });
    expect(r.status).toBe('seed-in-wall');
  });
});

describe('wallFaceOffsets', () => {
  test('the band layers set the width; origin.x is the left face', () => {
    const cavity = wallFaceOffsets(readJson('profiles/profile-cavity-250.json'));
    expect(cavity.left_m).toBe(0.145);
    expect(cavity.right_m).toBeCloseTo(0.145, 12);
    const off = wallFaceOffsets({ assembly: [{ thickness: 0.1 }, { thickness: 0.2 }], origin: { x: 0 } });
    expect(off.left_m).toBe(0);
    expect(off.right_m).toBeCloseTo(0.3, 12);
  });

  test('origin.x defaults to half the width; a profile with no bands uses its width', () => {
    expect(wallFaceOffsets({ assembly: [{ type: 'region', vertices: [] }], width: 0.2 })).toEqual({ left_m: 0.1, right_m: 0.1 });
  });
});

describe('storeys and walls', () => {
  test('storey heights run to the next storey; storey groups are included', () => {
    const model = { hierarchy: { type: 'Project', children: [
      { type: 'Storey', id: 's1', elevation: 3, children: ['w2'] },
      { type: 'Storey', id: 's0', elevation: 0, children: [] },
    ] }, storeys: ['s2'] };
    const storeys = modelStoreys(model, [{ id: 's2', ifc_type: 'IfcBuildingStorey', z_m: 6.5, name: 'Second' }]);
    expect(storeys.map((s) => [s.id, s.height])).toEqual([['s0', 3], ['s1', 3.5], ['s2', 2.7]]);
    expect(storeys[1].members.has('w2')).toBe(true);
  });

  test('walls on the storey by parent_group_id or by the hierarchy; other elements are left out', () => {
    const seg = [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 1, y: 0, z: 0 } }];
    const paths = new Map([['p', { segments: seg }]]);
    const profiles = new Map([['pr', { assembly: [{ thickness: 0.2 }], origin: { x: 0.1 } }]]);
    const elements = [
      { id: 'w1', ifc_type: 'IfcWall', parent_group_id: 's0', path_id: 'p', profile_id: 'pr' },
      { id: 'w2', ifc_type: 'IfcWallStandardCase', path_id: 'p', profile_id: 'pr' },
      { id: 'b1', ifc_type: 'IfcBeam', parent_group_id: 's0', path_id: 'p', profile_id: 'pr' },
      { id: 'w3', ifc_type: 'IfcCurtainWall', parent_group_id: 's1', path_id: 'p', profile_id: 'pr' },
    ];
    const walls = storeyWalls({ elements, paths, profiles }, { id: 's0', members: new Set(['w2']) });
    expect(walls.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(isBoundingWall({ ifc_type: 'IfcCurtainWall' })).toBe(true);
    expect(isBoundingWall({ ifc_type: 'IfcColumn' })).toBe(false);
  });
});
