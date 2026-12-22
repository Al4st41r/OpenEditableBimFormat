import { describe, test, expect, vi } from 'vitest';
import { slabUnderside, elementUnderside, profileBottom, attachedUnderside, resolveTopAttach, withTopPlane } from './topAttach.js';
import { topPlanes, topZ } from './wallTop.js';
import { sweepProfile, sweepOptionsFromElement } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { parsePath } from '../loader/loadPath.js';
import { loadBundle } from '../loader/loadBundle.js';

const line = (a, b) => ({ type: 'line', start: a, end: b });
const P = (x, y, z = 0) => ({ x, y, z });

const WALL_PROFILE = {
  $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json', id: 'profile-wall', type: 'Profile', width: 0.2, height_limit_m: 2.7,
  origin: { x: 0.1, y: 0 }, alignment: 'center',
  assembly: [{ layer: 1, name: 'Block', material_id: 'mat-block', thickness: 0.2, function: 'structure' }],
};
const ROOF_PROFILE = { ...WALL_PROFILE, id: 'profile-roof', width: 4, origin: { x: 2, y: 0 }, height_limit_m: 0.2,
  assembly: [{ layer: 1, name: 'Joist zone', material_id: 'mat-block', thickness: 4, function: 'structure' }] };

const wallElement = (extra = {}) => ({
  $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json', id: 'element-wall', type: 'Element', ifc_type: 'IfcWall',
  path_id: 'path-wall', profile_id: 'profile-wall', sweep_mode: 'perpendicular', cap_start: 'flat', cap_end: 'flat',
  parent_group_id: 'storey-gf', ...extra,
});

const SLAB = { $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/slab.schema.json', id: 'slab-roof', type: 'Slab', ifc_type: 'IfcRoof',
  boundary_path_id: 'path-slab', thickness_m: 0.25, material_id: 'mat-block', elevation_m: 3.2, parent_group_id: 'storey-gf' };

/** A roof element over x = 0..6, its path running north (+y) and rising 0.5 m per metre, its underside at the path. */
const ROOF = { ...wallElement(), id: 'element-roof', ifc_type: 'IfcRoof', path_id: 'path-roof', profile_id: 'profile-roof' };

const files = (extra = {}) => ({
  'paths/path-wall.json': { id: 'path-wall', type: 'Path', closed: false, segments: [line(P(0, 0), P(6, 0))] },
  'paths/path-roof.json': { id: 'path-roof', type: 'Path', closed: false, segments: [line(P(3, -1, 2.5), P(3, 3, 4.5))] },
  'profiles/profile-wall.json': WALL_PROFILE,
  'profiles/profile-roof.json': ROOF_PROFILE,
  'slabs/slab-roof.json': SLAB,
  'elements/element-roof.json': ROOF,
  ...extra,
});
const reader = (f) => (rel) => { if (!(rel in f)) throw new Error(`missing ${rel}`); return structuredClone(f[rel]); };

const maxZ = (meshes) => Math.max(...meshes.flatMap(m => Array.from(m.vertices).filter((_, i) => i % 3 === 2)));

describe('undersides (#305)', () => {
  test('a slab is level at elevation_m - thickness_m', () => {
    const u = slabUnderside(SLAB);
    expect(u).toEqual({ type: 'plane', point: { x: 0, y: 0, z: 2.95 }, normal: { x: 0, y: 0, z: 1 } });
    expect(slabUnderside({ thickness_m: 0.3 }).point.z).toBeCloseTo(-0.3);   // elevation_m defaults to 0
  });

  test('a level element is level at its path height plus the lowest profile y, in any plan shape', () => {
    const pts = [P(0, 0, 3), P(4, 0, 3), P(4, 4, 3)];
    expect(elementUnderside(pts, 0).point.z).toBeCloseTo(3);
    expect(elementUnderside(pts, -0.1).point.z).toBeCloseTo(2.9);
    expect(elementUnderside(pts, 0).normal).toEqual({ x: 0, y: 0, z: 1 });
  });

  test('a straight sloping element gives a plane rising along the path and level across it', () => {
    const [p] = topPlanes(elementUnderside([P(3, -1, 2.5), P(3, 1, 3.5), P(3, 3, 4.5)], 0), []);
    expect(topZ([p], 3, -1)).toBeCloseTo(2.5);
    expect(topZ([p], 0, 3)).toBeCloseTo(4.5);   // level across the path
    expect(topZ([p], 6, 0)).toBeCloseTo(3.0);
  });

  test('a path that bends in plan while it changes height, or a vertical one, has no single underside', () => {
    expect(elementUnderside([P(0, 0, 0), P(4, 0, 1), P(4, 4, 2)], 0)).toBeNull();
    expect(elementUnderside([P(0, 0, 0), P(4, 0, 1), P(8, 0, 1)], 0)).toBeNull();   // two slopes
    expect(elementUnderside([P(1, 1, 0), P(1, 1, 3)], 0)).toBeNull();
  });

  test('the lowest profile y counts a region below the bands', () => {
    expect(profileBottom(WALL_PROFILE)).toBe(0);
    const withRegion = { ...WALL_PROFILE, assembly: [...WALL_PROFILE.assembly,
      { layer: 2, type: 'region', material_id: 'mat-block', function: 'structure', vertices: [{ x: 0, y: -0.15 }, { x: 0.2, y: -0.15 }, { x: 0.2, y: 0 }] }] };
    expect(profileBottom(withRegion)).toBeCloseTo(-0.15);
  });
});

describe('attachedUnderside and resolveTopAttach (#305)', () => {
  test('an id is read as a slab first, then as an element', async () => {
    expect((await attachedUnderside(wallElement({ top_attach: 'slab-roof' }), reader(files()))).point.z).toBeCloseTo(2.95);
    const roof = await attachedUnderside(wallElement({ top_attach: 'element-roof' }), reader(files()));
    expect(topZ(topPlanes(roof, []), 0, 1)).toBeCloseTo(3.5);
  });

  test('an async reader works as a sync one does', async () => {
    const r = reader(files());
    expect((await attachedUnderside(wallElement({ top_attach: 'slab-roof' }), async (rel) => r(rel))).point.z).toBeCloseTo(2.95);
  });

  test('a missing, self or unsupported target gives no plane and a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await attachedUnderside(wallElement({ top_attach: 'slab-gone' }), reader(files()))).toBeNull();
    expect(await attachedUnderside(wallElement({ top_attach: 'element-wall' }), reader(files()))).toBeNull();
    const bent = files({ 'paths/path-roof.json': { id: 'path-roof', type: 'Path', segments: [line(P(0, 0, 3), P(4, 0, 4)), line(P(4, 0, 4), P(4, 4, 5))] } });
    expect(await attachedUnderside(wallElement({ top_attach: 'element-roof' }), reader(bent))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  test('resolveTopAttach adds the underside to the element\'s own top; the input is not changed', async () => {
    expect(await resolveTopAttach(wallElement(), reader(files()))).toEqual(wallElement());
    const own = { type: 'plane', height_at_start_m: 2, height_at_end_m: 2 };
    const el = wallElement({ top: own, top_attach: 'slab-roof' });
    const resolved = await resolveTopAttach(el, reader(files()));
    expect(el.top).toBe(own);
    expect(resolved.top).toHaveLength(2);
    expect(resolved.top[0]).toEqual(own);
    expect(resolved.top_attach).toBe('slab-roof');
    expect(withTopPlane(undefined, own)).toBe(own);
    expect(withTopPlane([own], null)).toEqual([own]);
  });

  test('the swept wall stops at the slab underside, and follows a sloping roof element', async () => {
    const shapes = buildProfileShape(WALL_PROFILE);
    const pts = parsePath(files()['paths/path-wall.json']).points;
    const flat = await resolveTopAttach(wallElement({ top_attach: 'slab-roof' }), reader(files()));
    expect(maxZ(sweepProfile(pts, shapes, sweepOptionsFromElement(flat)))).toBeCloseTo(2.95);   // raised above 2.7
    // the wall runs east at y = 0: under the roof element the top is 3.0 everywhere along it
    const sloped = await resolveTopAttach(wallElement({ top_attach: 'element-roof' }), reader(files()));
    expect(maxZ(sweepProfile(pts, shapes, sweepOptionsFromElement(sloped)))).toBeCloseTo(3.05);   // the far face at y = 0.1
  });

  test('a wall running up the slope follows it', async () => {
    const f = files({ 'paths/path-wall.json': { id: 'path-wall', type: 'Path', segments: [line(P(1, -1), P(1, 3))] } });
    const el = await resolveTopAttach(wallElement({ top_attach: 'element-roof' }), reader(f));
    const meshes = sweepProfile(parsePath(f['paths/path-wall.json']).points, buildProfileShape(WALL_PROFILE), sweepOptionsFromElement(el));
    expect(maxZ(meshes)).toBeCloseTo(4.5);
  });
});

describe('loadBundle with top_attach (#305)', () => {
  test('the loaded wall is cut to the attached slab underside', async () => {
    const f = files({
      'manifest.json': { format: 'oebf', format_version: '0.1.0' },
      'model.json': { elements: ['element-wall'], slabs: [], junctions: [] },
      'materials/library.json': { materials: [{ id: 'mat-block', name: 'Block', colour_hex: '#999999' }] },
      'elements/element-wall.json': wallElement({ top_attach: 'slab-roof' }),
    });
    const { meshes } = await loadBundle(null, { readJson: reader(f), courses: false });
    const wall = meshes.filter(m => m.elementId === 'element-wall');
    expect(wall.length).toBeGreaterThan(0);
    expect(maxZ(wall)).toBeCloseTo(2.95);
  });
});
