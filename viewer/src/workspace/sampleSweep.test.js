import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildSampleSweep, sampleSection, clampSampleLength, solidIdsOfLayer, layerOfSolid, createSampleLive,
  DEFAULT_SAMPLE_LENGTH_M, MAX_SAMPLE_LENGTH_M,
} from './sampleSweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { sweepProfile } from '../geometry/sweep.js';
import { buildMemberShapes } from '../detail-editor/memberShapes.js';

const example = (bundle, id) => JSON.parse(readFileSync(new URL(`../../../example/${bundle}/profiles/${id}.json`, import.meta.url), 'utf8'));
const cavity = () => example('terraced-house.oebf', 'profile-cavity-250');
const brick = () => example('terraced-house.oebf', 'profile-brick-leaf-coursed');
const floor = () => example('nmb-two-storey.oebf', 'profile-nmb-fl-01');

function range(mesh, axis) {
  const v = mesh.vertices, k = { x: 0, y: 1, z: 2 }[axis];
  let lo = Infinity, hi = -Infinity;
  for (let i = k; i < v.length; i += 3) { lo = Math.min(lo, v[i]); hi = Math.max(hi, v[i]); }
  return [lo, hi];
}

describe('sample length', () => {
  it('defaults to 1.2 m and stays within bounds', () => {
    expect(DEFAULT_SAMPLE_LENGTH_M).toBe(1.2);
    expect(clampSampleLength(undefined)).toBe(1.2);
    expect(clampSampleLength('abc')).toBe(1.2);
    expect(clampSampleLength(-1)).toBe(1.2);
    expect(clampSampleLength(0.01)).toBe(0.1);
    expect(clampSampleLength(500)).toBe(MAX_SAMPLE_LENGTH_M);
    expect(clampSampleLength('2.4')).toBe(2.4);
  });
});

describe('a wall profile', () => {
  it('is swept as the model editor sweeps an element: one solid per layer, the same meshes', () => {
    const p = cavity();
    const model = buildSampleSweep(p, { length: 1.5 });
    expect(model.kind).toBe('wall');
    expect(model.prisms.map((s) => s.id)).toEqual(['layer-0', 'layer-1', 'layer-2', 'layer-3']);
    expect(model.prisms.every((s) => s.kind === 'member')).toBe(true);
    const expected = sweepProfile([{ x: 0, y: 0, z: 0 }, { x: 1.5, y: 0, z: 0 }], buildProfileShape(p));
    model.prisms.forEach((s, i) => expect(Array.from(s.mesh.vertices)).toEqual(Array.from(expected[i].vertices)));
  });

  it('runs along x for the sample length, rises to 2.7 m without a height limit, and lies across y', () => {
    const model = buildSampleSweep(cavity());
    const m = model.prisms[0].mesh;
    expect(range(m, 'x')).toEqual([0, expect.closeTo(1.2, 6)]);
    expect(range(m, 'z')[1]).toBeCloseTo(2.7, 6);
    expect(model.bounds.max.y - model.bounds.min.y).toBeCloseTo(0.29, 5);
    expect(model.lines).toEqual([]);
  });

  it('rises to the height limit, outlined there, and draws the FFL', () => {
    const model = buildSampleSweep({ ...cavity(), height_limit_m: 2.4, ffl_m: 0.15 });
    expect(range(model.prisms[0].mesh, 'z')[1]).toBeCloseTo(2.4, 6);
    const limit = model.lines.filter((l) => l.kind === 'limit');
    expect(limit).toHaveLength(4);
    expect(limit.every((l) => l.a.z === 2.4 && l.b.z === 2.4)).toBe(true);
    expect(model.lines.filter((l) => l.kind === 'ffl').every((l) => l.a.z === 0.15)).toBe(true);
    expect(model.height).toBe(2.4);
  });

  it('lays a coursed region in courses along the sample, with the sweep\'s own coursing', () => {
    const one = buildSampleSweep(brick(), { length: 0.45 });
    const two = buildSampleSweep(brick(), { length: 0.9 });
    expect(one.prisms).toHaveLength(1);
    expect(one.prisms[0].kind).toBe('region');
    // a longer sample has more bricks in each course, so more triangles
    expect(two.prisms[0].mesh.indices.length).toBeGreaterThan(one.prisms[0].mesh.indices.length * 1.5);
    expect(range(one.prisms[0].mesh, 'z')[1]).toBeLessThanOrEqual(2.7 + 1e-6);
  });

  it('keeps the index of each layer in the list, skipping a region not yet drawn', () => {
    const p = cavity();
    p.assembly.splice(1, 0, { layer: 2, name: 'Half drawn', type: 'region', material_id: 'm', vertices: [{ x: 0, y: 0 }] });
    p.assembly.forEach((l, i) => { l.layer = i + 1; });
    const { shapes } = sampleSection(p);
    expect(shapes.map((s) => s.index)).toEqual([0, 2, 3, 4]);
  });
});

describe('a slab profile', () => {
  it('aligned to its top face is laid flat: bands stacked down from z = 0 across the plan width', () => {
    const p = floor();
    const model = buildSampleSweep(p);
    expect(model.kind).toBe('stacked-slab');
    const bands = p.assembly.filter((l) => l.type !== 'region' && l.thickness > 0);
    expect(model.prisms).toHaveLength(bands.length);
    expect(model.bounds.max.z).toBeCloseTo(0, 6);
    expect(model.bounds.min.z).toBeCloseTo(-p.height, 4);
    expect(model.bounds.max.y - model.bounds.min.y).toBeCloseTo(p.width, 6);
    expect(model.lines).toEqual([]);
    // the first layer is the top one
    expect(range(model.prisms[0].mesh, 'z')[1]).toBeCloseTo(0, 6);
  });

  it('aligned to its bottom face stacks up from z = 0, and draws a region in the face frame', () => {
    const p = { ...floor(), alignment: 'bottom-face' };
    p.assembly = [...p.assembly, { layer: p.assembly.length + 1, name: 'Joist', type: 'region', material_id: 'm', function: 'structure',
      vertices: [{ x: 0.1, y: 0.02 }, { x: 0.15, y: 0.02 }, { x: 0.15, y: 0.2 }, { x: 0.1, y: 0.2 }] }];
    const model = buildSampleSweep(p);
    expect(model.bounds.min.z).toBeCloseTo(0, 6);
    const joist = model.prisms.at(-1);
    expect(joist.kind).toBe('region');
    expect(joist.layer).toBe(p.assembly.length - 1);
    expect(range(joist.mesh, 'z')).toEqual([expect.closeTo(0.02, 6), expect.closeTo(0.2, 6)]);
  });

  it('sweeps a slab region as one continuous piece, as the detail section draws it (repeat fields not applied, #221)', () => {
    const p = floor();
    p.assembly = [...p.assembly, { layer: p.assembly.length + 1, name: 'Joist', type: 'region', material_id: 'm', function: 'structure',
      depth_m: 0.05, repeat_x_m: 0.4, vertices: [{ x: 0.1, y: 0 }, { x: 0.15, y: 0 }, { x: 0.15, y: 0.2 }, { x: 0.1, y: 0.2 }] }];
    const { shapes } = sampleSection(p);
    const joists = shapes.filter((s) => s.kind === 'region');
    expect(joists).toHaveLength(1);
    expect(joists[0].index).toBe(p.assembly.length - 1);
    const section = buildMemberShapes({ role: 'sample', placement: {} }, p, { plane: 'section' }).shapes.at(-1);
    expect(joists[0].points).toEqual(section.points);
    expect(Math.min(...joists[0].points.map((v) => v.y))).toBeCloseTo(-0.2, 9);
  });

  it('with its layers across x is swept as the model editor sweeps it, like a wall', () => {
    const p = { ...cavity(), profile_type: 'slab' };
    expect(buildSampleSweep(p).kind).toBe('slab');
    expect(buildSampleSweep(p).prisms).toHaveLength(4);
  });

  it('with no assembly cannot be swept', () => {
    expect(() => buildSampleSweep({ id: 'x' })).toThrow(/no assembly/);
  });
});

describe('selection between the layer list and the solids', () => {
  it('maps a layer to its solids and a solid to its layer', () => {
    const model = buildSampleSweep(cavity());
    expect(solidIdsOfLayer(model, 2)).toEqual(['layer-2']);
    expect(solidIdsOfLayer(model, null)).toEqual([]);
    expect(solidIdsOfLayer(null, 1)).toEqual([]);
    expect(layerOfSolid(model, 'layer-3')).toBe(3);
    expect(layerOfSolid(model, 'nope')).toBeNull();
    expect(layerOfSolid(model, null)).toBeNull();
  });
});

describe('the live sample', () => {
  it('rebuilds only when the profile or the length changes, and says whether it is the same profile', () => {
    let builds = 0;
    const live = createSampleLive({ build: (p, o) => { builds++; return buildSampleSweep(p, o); } });
    const p = cavity();
    let r = live.update(p, 1.2);
    expect(r).toMatchObject({ changed: true, sameProfile: false });
    r = live.update(structuredClone(p), 1.2);
    expect(r.changed).toBe(false);
    r = live.update(p, 2);
    expect(r).toMatchObject({ changed: true, sameProfile: true });
    p.assembly[0].thickness = 0.11;
    expect(live.update(p, 2).changed).toBe(true);
    expect(builds).toBe(3);
    expect(live.update(null, 2)).toMatchObject({ model: null, changed: true });
    live.reset();
    expect(live.current()).toBeNull();
  });

  it('keeps the last sample when an edit cannot be swept', () => {
    const live = createSampleLive();
    const good = live.update(cavity(), 1.2).model;
    const r = live.update({ id: 'profile-cavity-250' }, 1.2);
    expect(r.error).toMatch(/no assembly/);
    expect(r.model).toBe(good);
  });
});

describe('joints of a coursed layer', () => {
  it('are drawn as part of the layer prism, in the joint material', () => {
    const p = brick();
    const layer = p.assembly.find((l) => l.type === 'region');
    layer.joint_material_id = layer.joint_material_id ?? 'mortar';
    const model = buildSampleSweep(p, { length: 0.9 });
    expect(model.prisms).toHaveLength(1);
    expect(model.prisms[0].joints.materialId).toBe(layer.joint_material_id);
    expect(model.prisms[0].joints.mesh.indices.length).toBeGreaterThan(0);
    delete layer.joint_material_id;
    expect(buildSampleSweep(p, { length: 0.9 }).prisms[0].joints).toBeUndefined();
  });
});
