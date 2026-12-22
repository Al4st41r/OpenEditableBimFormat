import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  FRAME_LIMITS, DEFAULT_FRAME_PARAMS, uniformBays, normaliseFrameParams, axisIds, frameLevels, frameBoxes,
  uniquePrefix, buildFrame,
} from './frameGenerator.js';
import { resolveLocation } from '../detail/locationResolver.js';

const schemaDir = new URL('../../../spec/schema/', import.meta.url);
const required = (kind) => JSON.parse(readFileSync(fileURLToPath(new URL(`${kind}.schema.json`, schemaDir)), 'utf8')).required;
const ID = /^[a-z0-9][a-z0-9-]*$/;

describe('normaliseFrameParams', () => {
  test('empty input gives the defaults', () => {
    expect(normaliseFrameParams()).toEqual(DEFAULT_FRAME_PARAMS);
    expect(normaliseFrameParams({})).toEqual(DEFAULT_FRAME_PARAMS);
  });

  test('returns a new object', () => {
    const p = normaliseFrameParams(DEFAULT_FRAME_PARAMS);
    p.baysX.push(1);
    expect(DEFAULT_FRAME_PARAMS.baysX).toHaveLength(3);
  });

  test('clamps counts and sizes to the limits', () => {
    const p = normaliseFrameParams({
      baysX: uniformBays(30, 100), baysY: [0.1], storeyHeights: uniformBays(25, 50),
      column: { width_m: 5, depth_m: 0.001 }, beam: { depth_m: -1 },
    });
    expect(p.baysX).toHaveLength(FRAME_LIMITS.maxBays);
    expect(p.baysX.every((b) => b === FRAME_LIMITS.maxSpacing)).toBe(true);
    expect(p.baysY).toEqual([FRAME_LIMITS.minSpacing]);
    expect(p.storeyHeights).toHaveLength(FRAME_LIMITS.maxStoreys);
    expect(p.storeyHeights[0]).toBe(FRAME_LIMITS.maxHeight);
    expect(p.column.width_m).toBe(FRAME_LIMITS.maxSize);
    expect(p.column.depth_m).toBe(FRAME_LIMITS.minSize);
    expect(p.beam.depth_m).toBe(FRAME_LIMITS.minSize);
  });

  test('bad numbers fall back to the defaults and strings are coerced', () => {
    const p = normaliseFrameParams({
      baysX: ['abc', '4.5', null], baysY: 'nonsense', storeyHeights: [NaN, Infinity],
      origin: { x: '2', y: undefined }, column: { width_m: 'x' }, junctions: 'yes', prefix: 'My Frame!',
    });
    expect(p.baysX).toEqual([6, 4.5, 6]);
    expect(p.baysY).toEqual([6, 6]);
    expect(p.storeyHeights).toEqual([3.5, 3.5]);
    expect(p.origin).toEqual({ x: 2, y: 0 });
    expect(p.column.width_m).toBe(0.3);
    expect(p.junctions).toBe(true);
    expect(p.prefix).toBe('my-frame');
    expect(() => normaliseFrameParams(null)).not.toThrow();
    expect(normaliseFrameParams({ prefix: '!!!' }).prefix).toBe('frame');
  });

  test('rounds to 1 mm', () => {
    const p = normaliseFrameParams({ baysX: [6.00049], column: { width_m: 0.30071 } });
    expect(p.baysX).toEqual([6]);
    expect(p.column.width_m).toBe(0.301);
  });

  test('any roof type becomes flat', () => {
    expect(normaliseFrameParams({ roof: { type: 'pitched' } }).roof.type).toBe('flat');
  });

  test('a storey is raised so its columns keep some height under the slab and beams', () => {
    const p = normaliseFrameParams({ storeyHeights: [2, 2], floor: { thickness_m: 1 }, beam: { depth_m: 1 }, roof: { thickness_m: 2 } });
    expect(p.storeyHeights).toEqual([2.5, 3.5]);
  });
});

describe('axisIds', () => {
  test('numbers and letters', () => {
    expect(axisIds(3, 2)).toEqual({ numbers: ['1', '2', '3', '4'], letters: ['A', 'B', 'C'] });
  });

  test('letters skip I and O and wrap to AA after Z', () => {
    const { letters } = axisIds(1, 25);
    expect(letters).not.toContain('I');
    expect(letters).not.toContain('O');
    expect(letters.slice(6, 9)).toEqual(['G', 'H', 'J']);
    expect(letters[23]).toBe('Z');
    expect(letters[24]).toBe('AA');
    expect(letters[25]).toBe('AB');
  });
});

describe('frameLevels', () => {
  test('cumulative heights with the roof last', () => {
    expect(frameLevels({ storeyHeights: [4, 3.2, 3] })).toEqual([
      { index: 0, z_m: 0, isRoof: false }, { index: 1, z_m: 4, isRoof: false },
      { index: 2, z_m: 7.2, isRoof: false }, { index: 3, z_m: 10.2, isRoof: true },
    ]);
  });
});

describe('buildFrame with the defaults', () => {
  const f = buildFrame(DEFAULT_FRAME_PARAMS);

  test('counts', () => {
    expect(f.summary).toEqual({ columns: 24, beams: 34, slabs: 3, junctions: 24, storeys: 3 });
    expect(f.elements.filter((e) => e.ifc_type === 'IfcColumn')).toHaveLength(24);
    expect(f.elements.filter((e) => e.ifc_type === 'IfcBeam')).toHaveLength(34);
    expect(f.slabs).toHaveLength(3);
    expect(f.slabs.filter((s) => s.ifc_type === 'IfcRoof')).toHaveLength(1);
    expect(f.junctions).toHaveLength(24);
    expect(f.paths).toHaveLength(24 + 34 + 3);
    expect(f.profiles).toHaveLength(2);
  });

  test('grid axes, offsets and directions', () => {
    const num = f.grid.axes.filter((a) => a.direction === 'y');
    const let_ = f.grid.axes.filter((a) => a.direction === 'x');
    expect(num.map((a) => [a.id, a.offset_m])).toEqual([['1', 0], ['2', 6], ['3', 12], ['4', 18]]);
    expect(let_.map((a) => [a.id, a.offset_m])).toEqual([['A', 0], ['B', 6], ['C', 12]]);
    expect(f.grid.elevations.map((e) => [e.id, e.z_m])).toEqual([['storey-frame-l0', 0], ['storey-frame-l1', 3.5], ['storey-frame-roof', 7]]);
  });

  test('origin shifts the axes', () => {
    const g = buildFrame({ origin: { x: 10, y: -5 } }).grid;
    expect(g.axes.find((a) => a.id === '1').offset_m).toBe(10);
    expect(g.axes.find((a) => a.id === 'C').offset_m).toBe(7);
  });

  test('ids follow the pattern, every entity has $schema, id and type, and required fields are present', () => {
    const byKind = [
      ['grid', [f.grid]], ['group', [f.frameGroup, ...f.files.filter((x) => x.path.startsWith('groups/')).map((x) => x.data)]],
      ['profile', f.profiles], ['path', f.paths], ['element', f.elements], ['slab', f.slabs], ['junction', f.junctions],
    ];
    for (const [kind, list] of byKind) {
      const req = required(kind);
      for (const e of list) {
        expect(e.$schema).toBe(`https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/${kind}.schema.json`);
        expect(e.id).toMatch(ID);
        expect(typeof e.type).toBe('string');
        for (const k of req) expect(e, `${e.id} lacks ${k}`).toHaveProperty([k]);
      }
    }
  });

  test('files list every entity once, with the SVGs as text', () => {
    const json = f.files.filter((x) => x.data);
    expect(json).toHaveLength(1 + 1 + 3 + 2 + f.paths.length + f.elements.length + f.slabs.length + f.junctions.length);
    for (const x of json) expect(x.path).toBe(`${x.path.split('/')[0]}/${x.data.id}.json`);
    const svgs = f.files.filter((x) => x.text);
    expect(svgs.map((x) => x.path)).toEqual(f.profiles.map((p) => p.svg_file));
    expect(svgs[0].text).toContain('<svg');
    const order = f.files.map((x) => x.path.split('/')[0]);
    expect(order.indexOf('elements')).toBeGreaterThan(order.lastIndexOf('paths'));
    expect(f.files.at(-1).path).toBe('groups/group-frame.json');
  });

  test('model ids', () => {
    expect(f.modelIds.storeys).toEqual(['storey-frame-l0', 'storey-frame-l1', 'storey-frame-roof']);
    expect(f.modelIds.groups).toEqual(['group-frame']);
    expect(f.modelIds.grids).toEqual(['grid-frame']);
    expect(f.modelIds.elements).toHaveLength(58);
    expect(f.frameGroup.children).toHaveLength(58 + 3);
    expect(f.frameGroup.properties.generator).toEqual({ kind: 'grid-frame', version: 1, params: normaliseFrameParams(DEFAULT_FRAME_PARAMS) });
  });

  test('a column: path, profile, top and storey', () => {
    const e = f.elements.find((x) => x.id === 'element-frame-col-1a-l0');
    const path = f.paths.find((x) => x.id === e.path_id);
    expect(path.segments[0]).toEqual({ type: 'line', start: { x: -0.15, y: 0, z: 0 }, end: { x: 0.15, y: 0, z: 0 } });
    expect(path.tags).toEqual(['frame', 'column']);
    expect(e.top).toEqual({ type: 'plane', height_at_start_m: 2.9, height_at_end_m: 2.9 });   // 3.5 - 0.2 - 0.4
    expect(e.parent_group_id).toBe('storey-frame-l0');
    expect(e.properties).toEqual({ load_bearing: true });
    const prof = f.profiles.find((x) => x.id === 'profile-frame-column');
    expect(prof).toMatchObject({ profile_type: 'wall', width: 0.3, origin: { x: 0.15, y: 0 }, alignment: 'center', height_limit_m: 2.9 });
  });
});

describe('geometry with unequal storeys', () => {
  const params = { baysX: [5], baysY: [4], storeyHeights: [4, 3], floor: { thickness_m: 0.25 }, roof: { thickness_m: 0.3 }, beam: { depth_m: 0.5 } };
  const f = buildFrame(params);
  const el = (id) => f.elements.find((x) => x.id === id);
  const path = (id) => f.paths.find((x) => x.id === el(id).path_id);

  test('column heights stop under the beams above', () => {
    expect(el('element-frame-col-1a-l0').top.height_at_start_m).toBe(3.25);   // 4 - 0.25 - 0.5
    expect(el('element-frame-col-2b-l1').top.height_at_start_m).toBe(2.2);    // 3 - 0.3 - 0.5
    expect(path('element-frame-col-2b-l1').segments[0].start.z).toBe(4);
    expect(f.profiles[0].height_limit_m).toBe(3.25);
  });

  test('beam bottoms and ends', () => {
    const a = path('element-frame-beam-a-1-2-l1').segments[0];
    expect(a.start).toEqual({ x: 0, y: 0, z: 3.25 });
    expect(a.end).toEqual({ x: 5, y: 0, z: 3.25 });
    const n = path('element-frame-beam-2-a-b-l2').segments[0];
    expect(n.start).toEqual({ x: 5, y: 0, z: 6.2 });
    expect(n.end).toEqual({ x: 5, y: 4, z: 6.2 });
    expect(el('element-frame-beam-a-1-2-l1').ifc_type).toBe('IfcBeam');
    expect(el('element-frame-beam-a-1-2-l1').parent_group_id).toBe('storey-frame-l1');
    expect(f.profiles[1]).toMatchObject({ width: 0.2, height_limit_m: 0.5 });
  });

  test('slab elevations, thickness and boundary with the overhang', () => {
    const s1 = f.slabs.find((s) => s.id === 'slab-frame-l1');
    expect(s1).toMatchObject({ elevation_m: 4, thickness_m: 0.25, ifc_type: 'IfcSlab', function: 'structure', parent_group_id: 'storey-frame-l1' });
    const roof = f.slabs.find((s) => s.id === 'slab-frame-roof');
    expect(roof).toMatchObject({ elevation_m: 7, thickness_m: 0.3, ifc_type: 'IfcRoof', parent_group_id: 'storey-frame-roof' });
    const b = f.paths.find((p) => p.id === s1.boundary_path_id);
    expect(b.closed).toBe(true);
    expect(b.segments.map((s) => s.start)).toEqual([
      { x: -0.15, y: -0.15, z: 4 }, { x: 5.15, y: -0.15, z: 4 }, { x: 5.15, y: 4.15, z: 4 }, { x: -0.15, y: 4.15, z: 4 },
    ]);
  });

  test('no ground slab when ground_slab is false', () => {
    const g = buildFrame({ ...params, floor: { ...params.floor, ground_slab: false } });
    expect(g.slabs.map((s) => s.id)).toEqual(['slab-frame-l1', 'slab-frame-roof']);
  });

  test('junction elements, location and offset resolve to the column top', () => {
    const j = f.junctions.find((x) => x.id === 'junction-frame-1a-l1');
    expect(j.elements).toEqual(['element-frame-col-1a-l0', 'element-frame-beam-a-1-2-l1', 'element-frame-beam-1-a-b-l1']);
    expect(j.priority).toEqual(['element-frame-col-1a-l0']);
    expect(j).toMatchObject({ rule: 'butt', trim_method: 'none' });
    expect(j.location).toEqual({ grid_id: 'grid-frame', axes: ['1', 'A'], level_id: 'storey-frame-l1', level_offset_m: -0.75 });
    const model = { hierarchy: { type: 'Project', children: f.storeys.map((s) => ({ type: 'Storey', id: s.id, elevation: s.z_m, children: [] })) } };
    const p = resolveLocation(j.location, { model, grids: [f.grid] });
    expect(p.x).toBeCloseTo(0); expect(p.y).toBeCloseTo(0); expect(p.z).toBeCloseTo(3.25);
    const roofJ = f.junctions.find((x) => x.id === 'junction-frame-2b-l2');
    expect(resolveLocation(roofJ.location, { model, grids: [f.grid] }).z).toBeCloseTo(6.2);
    expect(roofJ.description).toBe('Column 2B to beams, Roof');
  });

  test('junctions can be turned off', () => {
    expect(buildFrame({ ...params, junctions: false }).junctions).toEqual([]);
  });
});

describe('storeys', () => {
  test('reuses an existing storey within 1 mm and writes groups only for new ones', () => {
    const f = buildFrame(DEFAULT_FRAME_PARAMS, { existingStoreys: [{ id: 'storey-gf', name: 'Ground', z_m: 0.0004 }, { id: 'storey-x', z_m: 3.6 }] });
    expect(f.storeys).toEqual([
      { id: 'storey-gf', name: 'Ground', z_m: 0.0004, isNew: false },
      { id: 'storey-frame-l1', name: 'Level 1', z_m: 3.5, isNew: true },
      { id: 'storey-frame-roof', name: 'Roof', z_m: 7, isNew: true },
    ]);
    expect(f.modelIds.storeys).toEqual(['storey-frame-l1', 'storey-frame-roof']);
    expect(f.files.filter((x) => x.data?.ifc_type === 'IfcBuildingStorey').map((x) => x.path)).toEqual(['groups/storey-frame-l1.json', 'groups/storey-frame-roof.json']);
    expect(f.elements.find((e) => e.id === 'element-frame-col-1a-l0').parent_group_id).toBe('storey-gf');
    expect(f.slabs.find((s) => s.id === 'slab-frame-l0').parent_group_id).toBe('storey-gf');
    expect(f.grid.elevations[0]).toEqual({ id: 'storey-gf', z_m: 0, description: 'Ground' });
    expect(f.summary.storeys).toBe(2);
  });
});

describe('collisions and prefixes', () => {
  test('throws when an id is already in the bundle', () => {
    expect(() => buildFrame(DEFAULT_FRAME_PARAMS, { existingIds: ['element-frame-col-1a-l0'] })).toThrow(/element-frame-col-1a-l0/);
    expect(() => buildFrame(DEFAULT_FRAME_PARAMS, { existingIds: new Set(['grid-frame']) })).toThrow(/another prefix/);
    expect(() => buildFrame(DEFAULT_FRAME_PARAMS, { existingIds: ['element-wall-1'] })).not.toThrow();
  });

  test('uniquePrefix', () => {
    expect(uniquePrefix('frame', [])).toBe('frame');
    expect(uniquePrefix('frame', ['grid-frame'])).toBe('frame-2');
    expect(uniquePrefix('frame', ['group-frame', 'grid-frame-2'])).toBe('frame-3');
    expect(uniquePrefix('frame', ['junction-frame-1a-l1'])).toBe('frame-2');
    expect(uniquePrefix('frame', ['element-frame-2-col-1a-l0'])).toBe('frame');   // another frame's ids do not count
    const ids = buildFrame({ prefix: 'frame' }).modelIds;
    const p = uniquePrefix('frame', [...ids.elements, ...ids.grids]);
    expect(p).toBe('frame-2');
    expect(() => buildFrame({ prefix: p }, { existingIds: [...ids.elements, ...ids.grids, ...ids.paths] })).not.toThrow();
  });
});

describe('frameBoxes', () => {
  test('one box per column, beam and slab', () => {
    const f = buildFrame(DEFAULT_FRAME_PARAMS);
    const boxes = frameBoxes(DEFAULT_FRAME_PARAMS);
    expect(boxes).toHaveLength(f.summary.columns + f.summary.beams + f.summary.slabs);
    expect(boxes.filter((b) => b.kind === 'roof')).toHaveLength(1);
  });

  test('boxes match the written geometry', () => {
    const boxes = frameBoxes({ baysX: [5], baysY: [4], storeyHeights: [4] });
    const col = boxes.find((b) => b.kind === 'column');
    expect(col).toEqual({ kind: 'column', min: { x: -0.15, y: -0.15, z: 0 }, max: { x: 0.15, y: 0.15, z: 3.35 } });   // 4 - 0.25 - 0.4
    const beam = boxes.find((b) => b.kind === 'beam');
    expect(beam).toEqual({ kind: 'beam', min: { x: 0, y: -0.1, z: 3.35 }, max: { x: 5, y: 0.1, z: 3.75 } });
    const roof = boxes.find((b) => b.kind === 'roof');
    expect(roof).toEqual({ kind: 'roof', min: { x: -0.15, y: -0.15, z: 3.75 }, max: { x: 5.15, y: 4.15, z: 4 } });
  });
});
