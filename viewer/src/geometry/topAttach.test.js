import { readFileSync } from 'node:fs';
import { describe, test, expect, vi } from 'vitest';
import { slabUnderside, elementUnderside, legUndersides, profileBottom, attachedUnderside, resolveTopAttach, withTopPlane } from './topAttach.js';
import { roofFaces, faceGradient } from './roofSlopes.js';
import { topPlanes, topZ, insidePolygon } from './wallTop.js';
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

const outlinePath = (pts) => ({ id: 'path-slab', type: 'Path', closed: true, segments: pts.map(([x, y], i) => line(P(x, y), P(...pts[(i + 1) % pts.length]))) });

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

  test('a path that bends in plan while it changes height, or a vertical one, has no single underside plane', () => {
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
    const upright = files({ 'paths/path-roof.json': { id: 'path-roof', type: 'Path', segments: [line(P(0, 0, 3), P(4, 0, 4)), line(P(4, 0, 4), P(4, 0, 5))] } });
    expect(await attachedUnderside(wallElement({ top_attach: 'element-roof' }), reader(upright))).toBeNull();
    const unsound = files({ 'slabs/slab-roof.json': { ...SLAB, edge_slopes_deg: [45, 45] }, 'paths/path-slab.json': outlinePath([[0, 0], [6, 0], [6, 4], [0, 4]]) });
    expect(await attachedUnderside(wallElement({ top_attach: 'slab-roof' }), reader(unsound))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(4);
    expect(warn.mock.calls[3][0]).toContain('edge_slopes_deg has 2 values for 4 boundary edges');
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

describe('undersides of several planes (#338)', () => {
  const at = (planes, x, y) => topZ(topPlanes(planes, []), x, y);

  test('a cranked rising path: one plane per leg, meeting square to the path where the slope changes', () => {
    const planes = legUndersides([P(0, 0, 3), P(4, 0, 5), P(8, 0, 5)], -0.1);
    expect(planes).toHaveLength(2);
    expect(at(planes, 2, 1)).toBeCloseTo(3.9);
    expect(at(planes, 4, -1)).toBeCloseTo(4.9);
    expect(at(planes, 6, 1)).toBeCloseTo(4.9);
    expect(at(planes, -1, 0)).toBeCloseTo(2.4);   // runs on past the end of the path
  });

  test('an L-bent rising path: each leg to its side of the mitre line, with no gap on it', () => {
    const planes = legUndersides([P(0, 0, 0), P(4, 0, 1), P(4, 4, 3)], 0);
    expect(planes).toHaveLength(2);
    expect(at(planes, 2, 0)).toBeCloseTo(0.5);
    expect(at(planes, 4, 2)).toBeCloseTo(2);
    expect(at(planes, 4.5, -0.5)).toBeCloseTo(0.75);   // on the mitre, outside the bend: the lower of 1.125 and 0.75
    expect(at(planes, 3.5, 0.5)).toBeCloseTo(0.875);   // and inside it, the lower of 0.875 and 1.25
  });

  test('legs in one line join into one; a vertical part, a turn straight back and no length give null', () => {
    expect(legUndersides([P(0, 0, 0), P(1, 0, 1), P(2, 0, 2), P(2, 0, 2)], 0)).toHaveLength(1);
    expect(legUndersides([P(0, 0, 0), P(4, 0, 1), P(4, 0, 3)], 0)).toBeNull();
    expect(legUndersides([P(0, 0, 0), P(4, 0, 1), P(0, 0, 2)], 0)).toBeNull();
    expect(legUndersides([P(1, 1, 0)], 0)).toBeNull();
  });

  /** The wall a-b swept under a slab with edge slopes, and the slab's underside at a plan point. */
  const under = async (outline, slopes, a, b) => {
    const slab = { ...SLAB, edge_slopes_deg: slopes };
    const slabPath = outlinePath(outline), pts = [P(...a), P(...b)];
    const f = files({ 'slabs/slab-roof.json': slab, 'paths/path-slab.json': slabPath });
    const el = await resolveTopAttach(wallElement({ top_attach: 'slab-roof' }), reader(f));
    const { faces } = roofFaces(slab, slabPath);
    const roof = (x, y) => Math.min(...faces.filter(({ poly }) => insidePolygon(poly.map(p => [p.x, p.y]), x, y))
      .map(({ poly: [o, ...rest] }) => { const g = faceGradient([o, ...rest]); return 2.95 + o.rise + g.x * (x - o.x) + g.y * (y - o.y); }));
    return { meshes: sweepProfile(pts, buildProfileShape(WALL_PROFILE), sweepOptionsFromElement(el)), roof, planes: el.top };
  };
  /** The mesh's vertices that are off the ground. */
  const tops = (meshes) => meshes.flatMap(m => Array.from({ length: m.vertices.length / 3 }, (_, i) => Array.from(m.vertices.slice(i * 3, i * 3 + 3)))).filter(v => v[2] > 0.01);

  test('a gable wall rises to the ridge between the two planes', async () => {
    const { meshes } = await under([[0, 0], [10, 0], [10, 6], [0, 6]], [45, null, 45, null], [0.1, 0], [0.1, 6]);
    expect(maxZ(meshes)).toBeCloseTo(5.95, 5);
    for (const [, y, z] of tops(meshes)) expect(z).toBeCloseTo(2.95 + Math.min(y, 6 - y), 5);
  });

  const L = [[0, 0], [12, 0], [12, 6], [6, 6], [6, 14], [0, 14]];
  test.each([['valley', [3.2, 3.2], [5.8, 5.8]], ['ridge', [3.5, 3], [8.5, 3]]])('an L plan: a wall exactly on a %s line is cut to the roof on both sides', async (_, a, b) => {
    const { meshes, roof, planes } = await under(L, [40, 40, 40, 40, 40, 40], a, b);
    expect(planes).toHaveLength(6);
    const top = tops(meshes);
    expect(top.length).toBeGreaterThan(0);
    for (const [x, y, z] of top) expect(z).toBeCloseTo(roof(x, y), 4);
    for (const t of [0, 0.3, 0.5, 1]) {   // on the line itself, where two faces share an edge
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      const eaves = _ === 'ridge' ? 3 : 6 - x;   // the ridge is 3 m in from the eaves; the valley rises from (6, 6)
      expect(at(planes, x, y)).toBeCloseTo(2.95 + eaves * Math.tan(40 * Math.PI / 180), 5);
    }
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

describe('an element on a rising arc (#371, fixtures/top-attach/rising-arc.json)', () => {
  test('gives the planes the Python twin gives', async () => {
    const c = JSON.parse(readFileSync(new URL('../../../fixtures/top-attach/rising-arc.json', import.meta.url), 'utf8'));
    const planes = await attachedUnderside(c.element, reader(c.files));
    expect(planes).toHaveLength(c.planes.length);
    planes.forEach((p, k) => {
      for (const key of ['point', 'normal']) for (const axis of 'xyz') expect(p[key][axis]).toBeCloseTo(c.planes[k][key][axis], 6);
      p.boundary.forEach((q, i) => { expect(q.x).toBeCloseTo(c.planes[k].boundary[i].x, 6); expect(q.y).toBeCloseTo(c.planes[k].boundary[i].y, 6); });
    });
  });
});
