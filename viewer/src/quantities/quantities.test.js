import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { materialFactors, computeQuantities, readQuantityInputs, unitRunLength, polygonArea, partVolume, overlapArea } from './quantities.js';
import { MemoryAdapter } from '../editor/storageAdapter.js';
import { createNodeFolderAdapter } from '../mcp/nodeFolderAdapter.js';

const line = (a, b) => ({ type: 'line', start: { z: 0, ...a }, end: { z: 0, ...b } });
const straight = (id, L) => ({ id, type: 'Path', segments: [line({ x: 0, y: 0 }, { x: L, y: 0 })] });
const loop = (id, pts) => ({ id, type: 'Path', closed: true, segments: pts.map((p, i) => line(p, pts[(i + 1) % pts.length])) });
const band = (material_id, thickness) => ({ material_id, thickness, function: 'structure' });
const profile = (id, layers, extra = {}) => ({ id, type: 'Profile', width: layers.reduce((s, l) => s + (l.thickness ?? 0), 0), origin: { x: 0, y: 0 }, assembly: layers, ...extra });

const MATERIALS = [
  { id: 'mat-conc', name: 'Concrete', category: 'concrete', properties: { density_kg_m3: 2400, embodied_carbon_kgco2e_m3: 300 } },
  { id: 'mat-steel', name: 'Steel', category: 'metal', properties: { carbon: { factor: 2, unit: 'kgCO2e/kg', density_kg_m3: 7850 } } },
  { id: 'mat-timber', name: 'Timber', category: 'timber', properties: { density_kg_m3: 500, carbon: { factor: 0.3, unit: 'kgCO2e/kg', density_kg_m3: 450, biogenic_factor: -1.6, biogenic_unit: 'kgCO2e/kg' } } },
  { id: 'mat-membrane', name: 'Membrane', category: 'membrane', properties: { carbon: { factor: 1.2, unit: 'kgCO2e/m2' } } },
  { id: 'mat-air', name: 'Air', category: 'air' },
  { id: 'mat-brick', name: 'Brick', category: 'masonry', properties: { density_kg_m3: 1800, embodied_carbon_kgco2e_m3: 430 } },
];

describe('materialFactors', () => {
  it('prefers properties.density_kg_m3 and the hand-entered per-m3 carbon', () => {
    expect(materialFactors(MATERIALS[0])).toEqual({ densityKgM3: 2400, carbonKgM3: 300, biogenicKgM3: null });
  });
  it('turns a per-kg factor into per m3 with the snapshot density', () => {
    expect(materialFactors(MATERIALS[1])).toEqual({ densityKgM3: 7850, carbonKgM3: 15700, biogenicKgM3: null });
  });
  it('uses the resolved density (properties first) for per-kg carbon and biogenic', () => {
    const f = materialFactors(MATERIALS[2]);
    expect(f.densityKgM3).toBe(500);
    expect(f.carbonKgM3).toBeCloseTo(150, 9);
    expect(f.biogenicKgM3).toBeCloseTo(-800, 9);
  });
  it('gives null carbon for a per-m2 factor and for no factor', () => {
    expect(materialFactors(MATERIALS[3])).toEqual({ densityKgM3: null, carbonKgM3: null, biogenicKgM3: null });
    expect(materialFactors(undefined)).toEqual({ densityKgM3: null, carbonKgM3: null, biogenicKgM3: null });
  });
  it('gives null for a per-kg factor without a density', () => {
    expect(materialFactors({ properties: { carbon: { factor: 2, unit: 'kgCO2e/kg' } } }).carbonKgM3).toBeNull();
  });
  it('treats air as massless and carbon free', () => {
    expect(materialFactors(MATERIALS[4])).toEqual({ densityKgM3: 0, carbonKgM3: 0, biogenicKgM3: 0 });
  });
  it('takes a per-m3 snapshot factor as it is', () => {
    expect(materialFactors({ properties: { carbon: { factor: 250, unit: 'kgCO2e/m3', biogenic_factor: -10 } } }))
      .toEqual({ densityKgM3: null, carbonKgM3: 250, biogenicKgM3: -10 });
  });
});

describe('helpers', () => {
  it('polygonArea is the shoelace area, either winding', () => {
    expect(polygonArea([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 3 }, { x: 0, y: 3 }])).toBe(6);
    expect(polygonArea([{ x: 0, y: 3 }, { x: 2, y: 3 }, { x: 2, y: 0 }, { x: 0, y: 0 }])).toBe(6);
  });
  it('unitRunLength counts the units of a course, cut at the ends', () => {
    const rep = { alongRun: true, depth: 0.215, pitchRun: 0.225 };
    expect(unitRunLength(rep, 1, 0)).toBeCloseTo(0.215 * 4 + 0.1, 9);
    expect(unitRunLength(rep, 1, 0.1125)).toBeCloseTo(0.1025 + 0.215 * 3 + 0.2125, 9);
    expect(unitRunLength({ alongRun: false }, 3)).toBe(3);
  });
  it('partVolume: box and cylinder', () => {
    expect(partVolume({ shape: 'box', size_m: { x: 0.1, y: 0.2, z: 0.5 } })).toBeCloseTo(0.01, 12);
    expect(partVolume({ shape: 'cylinder', radius_m: 0.1, length_m: 2 })).toBeCloseTo(Math.PI * 0.02, 12);
    expect(partVolume({ shape: 'sphere' })).toBeNull();
  });
});

describe('computeQuantities', () => {
  it('sweeps band layers: area x length, face area per band, trimmed by the offsets', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      elements: [{ id: 'e1', path_id: 'p1', profile_id: 'pr1', start_offset: 0.5, end_offset: 0.5 }],
      paths: [straight('p1', 5)],
      profiles: new Map([['pr1', profile('pr1', [band('mat-conc', 0.2), band('mat-air', 0.05)], { height_limit_m: 3 })]]),
    });
    const conc = r.rows.find((x) => x.materialId === 'mat-conc');
    expect(conc.volumeM3).toBeCloseTo(0.2 * 3 * 4, 6);    // measured on the Float32 mesh
    expect(conc.areaM2).toBeCloseTo(12, 6);
    expect(conc.massKg).toBeCloseTo(2.4 * 2400, 3);
    expect(conc.carbonKg).toBeCloseTo(2.4 * 300, 3);
    const air = r.rows.find((x) => x.materialId === 'mat-air');
    expect(air).toMatchObject({ massKg: 0, carbonKg: 0 });
    expect(r.totals.carbonKg).toBeCloseTo(720, 3);
    expect(r.missing).toEqual({ density: [], carbon: [], library: [] });
    expect(r.rows[0].materialId).toBe('mat-conc');
  });

  it('counts only the units of a coursed layer, row by row with the stagger', () => {
    const coursed = profile('pc', [{ type: 'region', material_id: 'mat-brick', function: 'finish',
      vertices: [{ x: 0, y: 0 }, { x: 0.102, y: 0 }, { x: 0.102, y: 0.065 }, { x: 0, y: 0.065 }],
      depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075, offset_x_m: 0.1125 }], { width: 0.102, height_limit_m: 0.15 });
    const r = computeQuantities({ materials: MATERIALS, elements: [{ id: 'e', path_id: 'p', profile_id: 'pc' }], paths: [straight('p', 1)], profiles: [coursed] });
    // two rows (0.065 and 0.14 fit under 0.15), each with 0.96 m of units
    expect(r.rows[0].volumeM3).toBeCloseTo(0.102 * 0.065 * 1.92, 7);
    expect(r.rows[0].areaM2).toBeNull();
  });

  it('integrates band layers under a sloping top', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      elements: [{ id: 'e', path_id: 'p', profile_id: 'pr', top: { type: 'plane', height_at_start_m: 2, height_at_end_m: 4 } }],
      paths: [straight('p', 4)],
      profiles: [profile('pr', [band('mat-conc', 0.1)])],
    });
    expect(r.rows[0].areaM2).toBeCloseTo(12, 6);
    expect(r.rows[0].volumeM3).toBeCloseTo(1.2, 6);
  });

  it('counts a bounded top only inside its boundary, the profile height elsewhere (#222)', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      elements: [{ id: 'e', path_id: 'p', profile_id: 'pr', top: { type: 'plane', height_at_start_m: 2, height_at_end_m: 2,
        boundary: [{ x: -1, y: -1 }, { x: 2, y: -1 }, { x: 2, y: 1 }, { x: -1, y: 1 }] } }],
      paths: [straight('p', 4)],
      profiles: [profile('pr', [band('mat-conc', 0.1)], { height_limit_m: 3 })],
    });
    expect(r.rows[0].areaM2).toBeCloseTo(2 * 2 + 2 * 3, 2);   // the 2 mm step at the boundary edge counts half
  });

  it('counts a coursed layer under a sloping top as the 3D view cuts it (#235)', () => {
    const coursed = (h) => profile('pc', [{ type: 'region', material_id: 'mat-brick', vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 0.065 }, { x: 0, y: 0.065 }], depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075 }], { width: 0.1, height_limit_m: h });
    const run = (h, top) => computeQuantities({ materials: MATERIALS, elements: [{ id: 'e', path_id: 'p', profile_id: 'pc', ...(top ? { top } : {}) }], paths: [straight('p', 2)], profiles: [coursed(h)] });
    // a profile as tall as the top's high end, cut down to the slope (a coursed-only profile is not raised to it, #253)
    const r = run(3, { type: 'plane', height_at_start_m: 2, height_at_end_m: 3 });
    expect(r.skipped).toEqual([]);
    const v = r.rows[0].volumeM3;
    // between the wall level at 2 m and level at 3 m, and close to the mean height of 2.5 m
    expect(v).toBeGreaterThan(run(2).rows[0].volumeM3);
    expect(v).toBeLessThan(run(3).rows[0].volumeM3);
    expect(v / run(2.5).rows[0].volumeM3).toBeCloseTo(1, 1);
  });

  it('slabs: plan area x thickness, and the plan area', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      slabs: [{ id: 's', boundary_path_id: 'b', thickness_m: 0.15, material_id: 'mat-conc' }],
      paths: [loop('b', [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 3 }, { x: 0, y: 3 }])],   // L shape, 10 m2
    });
    expect(r.rows[0].areaM2).toBeCloseTo(10, 9);
    expect(r.rows[0].volumeM3).toBeCloseTo(1.5, 9);
  });

  it('arrays: instance count x symbol parts; objects: parts x count_along x count_up', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      arrays: [{ id: 'a', source_id: 'post', path_id: 'p', mode: 'spacing', spacing: 1, start_offset: 0, end_offset: 0 }],
      objects: [{ id: 'o', symbol_id: 'tie', array: { count_along: 3, count_up: 2 } }],
      paths: [straight('p', 4)],
      symbols: [
        { id: 'post', geometry_definition: 'box', parameters: { width_m: 0.1, depth_m: 0.1, height_m: 1, material: 'mat-timber' } },
        { id: 'tie', geometry_definition: 'parts', parts: [{ shape: 'cylinder', axis: 'y', radius_m: 0.01, length_m: 0.2, material_id: 'mat-steel' }] },
      ],
    });
    const timber = r.rows.find((x) => x.materialId === 'mat-timber');
    expect(timber.volumeM3).toBeCloseTo(5 * 0.01, 12);          // 5 posts at 1 m along 4 m
    expect(timber.biogenicKg).toBeCloseTo(0.05 * -800, 9);
    const steel = r.rows.find((x) => x.materialId === 'mat-steel');
    expect(steel.volumeM3).toBeCloseTo(6 * Math.PI * 0.0001 * 0.2, 12);
    expect(r.totals.biogenicKg).toBeCloseTo(-40, 9);
  });

  it('lists materials lacking density or carbon, and ones not in the library', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      elements: [{ id: 'e', path_id: 'p', profile_id: 'pr' }],
      paths: [straight('p', 1)],
      profiles: [profile('pr', [band('mat-membrane', 0.001), band('mat-ghost', 0.1)])],
    });
    expect(r.missing.density.sort()).toEqual(['mat-ghost', 'mat-membrane']);
    expect(r.missing.carbon.sort()).toEqual(['mat-ghost', 'mat-membrane']);
    expect(r.missing.library).toEqual(['mat-ghost']);
    expect(r.rows[0].materialId).toBe('mat-ghost');             // no carbon: sorted by volume
  });

  it('skips entities with missing references and never throws', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      elements: [{ id: 'e1', path_id: 'nope', profile_id: 'pr' }, { id: 'e2', path_id: 'p', profile_id: 'nope' }, { id: 'e3', path_id: 'p', profile_id: 'bad' }],
      slabs: [{ id: 's', boundary_path_id: 'nope', thickness_m: 0.1, material_id: 'mat-conc' }],
      arrays: [{ id: 'a', source_id: 'object-x', path_id: 'p', mode: 'count', count: 2 }],
      objects: [{ id: 'o', symbol_id: 'nope' }],
      paths: [straight('p', 1)],
      profiles: [{ id: 'bad' }],
      skipped: [{ id: 'given', reason: 'not found' }],
    });
    expect(r.rows).toEqual([]);
    expect(r.skipped.map((s) => s.id)).toEqual(['given', 'e1', 'e2', 'e3', 's', 'a', 'o']);
    expect(r.totals).toEqual({ volumeM3: 0, massKg: 0, carbonKg: 0, biogenicKg: 0 });
  });
});

describe('readQuantityInputs', () => {
  it('reads model.json lists and the files they name through the adapter', async () => {
    const files = new Map(Object.entries({
      'model.json': { elements: ['e1', 'e-missing'], slabs: ['s1'], arrays: [], objects: [] },
      'materials/library.json': { materials: MATERIALS },
      'elements/e1.json': { id: 'e1', path_id: 'p1', profile_id: 'pr1' },
      'slabs/s1.json': { id: 's1', boundary_path_id: 'b1', thickness_m: 0.2, material_id: 'mat-conc' },
      'paths/p1.json': straight('p1', 2),
      'paths/b1.json': loop('b1', [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]),
      'profiles/pr1.json': profile('pr1', [band('mat-conc', 0.1)], { height_limit_m: 1 }),
    }).map(([k, v]) => [k, JSON.stringify(v)]));
    const input = await readQuantityInputs(new MemoryAdapter(files, 'test'));
    expect(input.elements.map((e) => e.id)).toEqual(['e1']);
    expect(input.paths.get('p1')).toBeTruthy();
    expect(input.skipped).toEqual([{ id: 'e-missing', reason: 'elements/e-missing.json not found' }]);
    const r = computeQuantities(input);
    expect(r.rows[0].volumeM3).toBeCloseTo(0.1 * 1 * 2 + 0.2, 6);
    expect(r.skipped).toHaveLength(1);
  });

  it('reads an empty adapter without throwing', async () => {
    const input = await readQuantityInputs(new MemoryAdapter(new Map(), 'empty'));
    expect(computeQuantities(input).rows).toEqual([]);
  });

  it('gives finite, positive totals for the terraced-house example, with every referenced material in rows', async () => {
    const root = fileURLToPath(new URL('../../../example/terraced-house.oebf/', import.meta.url));
    const files = new Map();
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.json')) files.set(relative(root, p).split('\\').join('/'), readFileSync(p, 'utf8'));
      }
    };
    walk(root);
    const input = await readQuantityInputs(new MemoryAdapter(files, 'terraced-house'));
    const r = computeQuantities(input);
    for (const k of ['volumeM3', 'massKg', 'carbonKg']) {
      expect(Number.isFinite(r.totals[k]), k).toBe(true);
      expect(r.totals[k], k).toBeGreaterThan(0);
    }
    expect(r.skipped).toEqual([]);
    const referenced = new Set();
    for (const e of input.elements) for (const l of input.profiles.get(e.profile_id).assembly) referenced.add(l.material_id);
    for (const s of input.slabs) referenced.add(s.material_id);
    const ids = new Set(r.rows.map((x) => x.materialId));
    for (const m of referenced) expect(ids.has(m), m).toBe(true);
    expect(ids.has('mat-stainless-steel')).toBe(true);          // the wall ties (an object)
    expect(ids.has('mat-timber-treated')).toBe(true);           // the fence posts (an array)
  });
});

describe('computeQuantities: a slab with a stacked profile (#221)', () => {
  it('counts each band over the outline and each region piece by section area times length', () => {
    const path = { id: 'p', segments: [[0, 0], [2, 0], [2, 1], [0, 1]].map(([x, y], i, a) => {
      const [x2, y2] = a[(i + 1) % 4];
      return { type: 'line', start: { x, y, z: 0 }, end: { x: x2, y: y2, z: 0 } };
    }), closed: true };
    const profile = { id: 'pr', profile_type: 'slab', alignment: 'top-face', width: 1, assembly: [
      { layer: 1, material_id: 'mat-a', thickness: 0.1 },
      { type: 'region', layer: 2, material_id: 'mat-b', vertices: [{ x: 0.4, y: 0 }, { x: 0.6, y: 0 }, { x: 0.6, y: 0.1 }, { x: 0.4, y: 0.1 }] },
    ] };
    const slab = { id: 's', thickness_m: 0.1, material_id: 'mat-a', profile_id: 'pr', boundary_path_id: 'p', elevation_m: 0 };
    const q = computeQuantities({ materials: [{ id: 'mat-a' }, { id: 'mat-b' }], slabs: [slab], paths: [path], profiles: [profile] });
    const vol = (id) => q.rows.find((r) => r.materialId === id)?.volumeM3;
    expect(vol('mat-a')).toBeCloseTo(2 * 1 * 0.1);
    // two strips (x 0 and 1), each 0.2 x 0.1 section by 1 m
    expect(vol('mat-b')).toBeCloseTo(2 * 0.02 * 1);
  });
});

describe('computeQuantities: openings, junctions and joints (#235)', () => {
  const wall = (extra = {}) => ({ id: 'w', path_id: 'p', profile_id: 'pr', ...extra });
  const conc = (r) => r.rows.find((x) => x.materialId === 'mat-conc');

  it('takes each opening out of every layer of its host, and its face area out of the bands', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      elements: [wall()],
      openings: [{ id: 'o', host_element_id: 'w', path_id: 'p', path_position: 1, width_m: 1, height_m: 2, sill_height_m: 0.5 }],
      paths: [straight('p', 4)],
      profiles: [profile('pr', [band('mat-conc', 0.2), band('mat-brick', 0.1)], { height_limit_m: 3 })],
    });
    expect(conc(r).volumeM3).toBeCloseTo(0.2 * (12 - 2), 6);
    expect(conc(r).areaM2).toBeCloseTo(10, 6);
    expect(r.rows.find((x) => x.materialId === 'mat-brick').volumeM3).toBeCloseTo(0.1 * 10, 6);
  });

  it('clips an opening to the wall and leaves out one past the end of its path or on a wall not counted', () => {
    const r = computeQuantities({
      materials: MATERIALS,
      elements: [wall()],
      openings: [
        { id: 'o-head', host_element_id: 'w', path_id: 'p', path_position: 0, width_m: 1, height_m: 5, sill_height_m: 2 },   // 1 m of it in the wall
        { id: 'o-past', host_element_id: 'w', path_id: 'p', path_position: 4, width_m: 1, height_m: 1 },
        { id: 'o-other', host_element_id: 'nope', path_id: 'p', path_position: 1, width_m: 1, height_m: 1 },
      ],
      paths: [straight('p', 4)],
      profiles: [profile('pr', [band('mat-conc', 0.2)], { height_limit_m: 3 })],
    });
    expect(conc(r).volumeM3).toBeCloseTo(0.2 * (12 - 1), 6);
    expect(r.skipped.map((s) => s.id).sort()).toEqual(['o-other', 'o-past']);
  });

  it('trims a wall by its junction trim planes', () => {
    const j = { id: 'j', type: 'Junction', elements: ['w', 'x'], rule: 'butt', priority: ['x', 'w'],
      trim_planes: [{ element_id: 'w', at_end: 'start', plane_normal: { x: 1, y: 0, z: 0 }, plane_origin: { x: 1, y: 0, z: 0 } }] };
    const r = computeQuantities({ materials: MATERIALS, elements: [wall()], junctions: [j], paths: [straight('p', 4)], profiles: [profile('pr', [band('mat-conc', 0.2)], { height_limit_m: 3 })] });
    expect(conc(r).volumeM3).toBeCloseTo(0.2 * 3 * 3, 6);
  });

  it('counts the corner of two walls once: the L in plan, whichever wall runs through', () => {
    const paths = [straight('pa', 4), { id: 'pb', type: 'Path', segments: [line({ x: 0, y: 0 }, { x: 0, y: 3 })] }];
    const pr = profile('pr', [band('mat-conc', 0.2)], { height_limit_m: 1, origin: { x: 0.1, y: 0 } });   // centred on the path
    for (const rule of ['butt', 'mitre']) {
      for (const first of ['a', 'b']) {
        const j = { id: 'j', type: 'Junction', elements: ['a', 'b'], rule, priority: first === 'a' ? ['a', 'b'] : ['b', 'a'] };
        const r = computeQuantities({ materials: MATERIALS, elements: [{ id: 'a', path_id: 'pa', profile_id: 'pr' }, { id: 'b', path_id: 'pb', profile_id: 'pr' }], junctions: [j], paths, profiles: [pr] });
        // the L: 4.1 x 0.2 along a and 0.2 x 2.9 along b, 1 m high
        expect(conc(r).volumeM3, `${rule} ${first}`).toBeCloseTo(4.1 * 0.2 + 0.2 * 2.9, 6);
      }
    }
  });

  it('counts the mortar in the joints of a coursed layer with a joint material', () => {
    const coursed = (joint) => profile('pc', [{ type: 'region', material_id: 'mat-brick', function: 'finish', ...(joint ? { joint_material_id: joint } : {}),
      vertices: [{ x: 0, y: 0 }, { x: 0.102, y: 0 }, { x: 0.102, y: 0.065 }, { x: 0, y: 0.065 }],
      depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075, offset_x_m: 0.1125 }], { width: 0.102, height_limit_m: 0.15 });
    const run = (joint) => computeQuantities({ materials: MATERIALS, elements: [{ id: 'e', path_id: 'p', profile_id: 'pc' }], paths: [straight('p', 1)], profiles: [coursed(joint)] });
    const r = run('mat-conc');
    const units = 0.102 * 0.065 * 1.92;
    expect(r.rows.find((x) => x.materialId === 'mat-brick').volumeM3).toBeCloseTo(units, 7);
    // two courses, each 0.075 high (the bed under it included) along the whole metre, less the units
    expect(conc(r).volumeM3).toBeCloseTo(2 * 0.102 * 0.075 * 1 - units, 7);
    const bare = run(null);
    expect(conc(bare)).toBeUndefined();
    expect(bare.notes.some((n) => n.includes('joints between the units are not counted'))).toBe(true);
  });

  it('measures a fixed sweep as drawn, without an approximation note', () => {
    const r = computeQuantities({ materials: MATERIALS, elements: [wall({ sweep_mode: 'fixed' })], paths: [straight('p', 4)], profiles: [profile('pr', [band('mat-conc', 0.2)], { height_limit_m: 3 })] });
    expect(conc(r).volumeM3).toBeCloseTo(2.4, 6);
    expect(r.notes).toEqual([]);
  });
});

describe('computeQuantities: overlaps of walls and slabs (#254)', () => {
  const pr = profile('pr', [band('mat-conc', 0.2)], { height_limit_m: 1, origin: { x: 0.1, y: 0 } });   // centred on the path
  const seg = (id, a, b) => ({ id, type: 'Path', segments: [line(a, b)] });
  const paths = [seg('pa', { x: 0, y: 0 }, { x: 4, y: 0 }), seg('pcross', { x: 2, y: -2 }, { x: 2, y: 2 }), seg('ptee', { x: 2, y: 0 }, { x: 2, y: 3 }), seg('pon', { x: 4, y: 0 }, { x: 6, y: 0 })];
  const wall = (id, path_id) => ({ id, path_id, profile_id: 'pr' });
  const conc = (r) => r.rows.find((x) => x.materialId === 'mat-conc')?.volumeM3;
  const run = (elements, extra = {}) => computeQuantities({ materials: MATERIALS, elements, paths, profiles: [pr], ...extra });

  it('counts walls that cross without a junction once, taking the overlap out of the later one', () => {
    const r = run([wall('a', 'pa'), wall('b', 'pcross')]);
    expect(conc(r)).toBeCloseTo(4 * 0.2 + 4 * 0.2 - 0.2 * 0.2, 6);
    expect(r.overlaps).toHaveLength(1);
    expect(r.overlaps[0]).toMatchObject({ from: 'b', by: 'a', kind: 'crossing' });
    expect(r.overlaps[0].volumeM3).toBeCloseTo(0.04, 6);
  });

  it('at a T without a junction, the wall that ends in the other gives way, in either order', () => {
    for (const elements of [[wall('a', 'pa'), wall('b', 'ptee')], [wall('b', 'ptee'), wall('a', 'pa')]]) {
      const r = run(elements);
      expect(conc(r)).toBeCloseTo(4 * 0.2 + 3 * 0.2 - 0.2 * 0.1, 6);
      expect(r.overlaps.map((o) => o.from)).toEqual(['b']);
    }
  });

  it('reports nothing for walls that only touch end to end', () => {
    const r = run([wall('a', 'pa'), wall('c', 'pon')]);
    expect(conc(r)).toBeCloseTo(6 * 0.2, 6);
    expect(r.overlaps).toEqual([]);
  });

  it('takes the overlap at a CSG junction out of the walls not in its priority', () => {
    for (const priority of [['a'], ['b']]) {
      const j = { id: 'j-csg', type: 'Junction', elements: ['a', 'b'], rule: 'butt', priority, trim_method: 'csg', trim_planes: [] };
      const r = run([wall('a', 'pa'), wall('b', 'pcross')], { junctions: [j] });
      expect(conc(r)).toBeCloseTo(1.56, 6);
      expect(r.overlaps).toHaveLength(1);
      expect(r.overlaps[0]).toMatchObject({ from: priority[0] === 'a' ? 'b' : 'a', by: priority[0], kind: 'csg', junctionId: 'j-csg' });
      expect(r.notes).toEqual([]);
    }
  });

  it('leaves walls at a junction that is not CSG to their trim planes and bonds', () => {
    const j = { id: 'j', type: 'Junction', elements: ['a', 'b'], rule: 'butt', priority: ['a', 'b'] };
    const r = run([wall('a', 'pa'), wall('b', 'pcross')], { junctions: [j] });
    expect(r.overlaps).toEqual([]);
  });

  it('takes a wall that passes through a slab out of the slab, an L-shaped one included', () => {
    const slabPath = loop('ps', [{ x: 0, y: -1 }, { x: 5, y: -1 }, { x: 5, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 3 }, { x: 0, y: 3 }]);
    const slab = { id: 's', thickness_m: 0.2, material_id: 'mat-steel', boundary_path_id: 'ps', elevation_m: 0.5 };
    const r = run([wall('a', 'pa'), wall('b', 'ptee')], { slabs: [slab], paths: [...paths, slabPath] });
    const steel = r.rows.find((x) => x.materialId === 'mat-steel');
    // in the slab: a, 4 x 0.2 in plan; b past a's half, 0.2 x 0.9 to y = 1, then 0.1 x 2 in the L's arm (x 1.9 to 2)
    const inSlab = (4 * 0.2 + 0.2 * 0.9 + 0.1 * 2) * 0.2;
    expect(steel.volumeM3).toBeCloseTo(14 * 0.2 - inSlab, 6);
    expect(steel.areaM2).toBeCloseTo(14, 9);
    expect(conc(r)).toBeCloseTo(4 * 0.2 + 3 * 0.2 - 0.02, 6);
    const fromSlab = r.overlaps.filter((o) => o.kind === 'slab');
    expect(fromSlab.map((o) => o.by).sort()).toEqual(['a', 'b']);
  });

  it('leaves a wall that stands on a slab alone', () => {
    const slab = { id: 's', thickness_m: 0.2, material_id: 'mat-steel', boundary_path_id: 'ps', elevation_m: 0 };
    const r = run([wall('a', 'pa')], { slabs: [slab], paths: [...paths, loop('ps', [{ x: -1, y: -1 }, { x: 5, y: -1 }, { x: 5, y: 1 }, { x: -1, y: 1 }])] });
    expect(r.rows.find((x) => x.materialId === 'mat-steel').volumeM3).toBeCloseTo(12 * 0.2, 9);
    expect(r.overlaps).toEqual([]);
  });

  it('takes a wall out of each band of a stacked slab it passes through', () => {
    const slabPath = loop('ps', [{ x: -1, y: -1 }, { x: 5, y: -1 }, { x: 5, y: 1 }, { x: -1, y: 1 }]);
    const slabProfile = { id: 'sp', profile_type: 'slab', alignment: 'top-face', width: 1, assembly: [
      { layer: 1, material_id: 'mat-timber', thickness: 0.05 }, { layer: 2, material_id: 'mat-steel', thickness: 0.15 },
    ] };
    const slab = { id: 's', thickness_m: 0.2, material_id: 'mat-steel', profile_id: 'sp', boundary_path_id: 'ps', elevation_m: 1.1 };
    const r = computeQuantities({ materials: MATERIALS, elements: [wall('a', 'pa')], slabs: [slab], paths: [...paths, slabPath], profiles: [pr, slabProfile] });
    const vol = (id) => r.rows.find((x) => x.materialId === id).volumeM3;
    // the slab hangs from z 1.1 (timber to 1.05, steel to 0.9); the 1 m wall reaches 0.1 into the steel only
    expect(vol('mat-timber')).toBeCloseTo(12 * 0.05, 6);
    expect(vol('mat-steel')).toBeCloseTo(12 * 0.15 - 0.8 * 0.1, 6);
    expect(r.overlaps).toEqual([expect.objectContaining({ from: 's', by: 'a', kind: 'slab' })]);
  });
});

describe('computeQuantities: slab openings (#258)', () => {
  const sq = (id, x0, y0, x1, y1) => loop(id, [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
  const hole = (id, pathId, host = 's') => ({ id, type: 'Opening', host_element_id: host, boundary_path_id: pathId });
  const slab = { id: 's', boundary_path_id: 'b', thickness_m: 0.15, material_id: 'mat-conc' };
  const conc = (r) => r.rows.find((x) => x.materialId === 'mat-conc');

  it('overlapArea: the plan area two polygons share', () => {
    const pts = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    expect(overlapArea(pts(0, 0, 4, 2), pts(1, 0.5, 2, 1.5))).toBeCloseTo(1, 9);
    expect(overlapArea(pts(0, 0, 4, 2), pts(3.5, 1.5, 4.5, 2.5))).toBeCloseTo(0.25, 9);
    expect(overlapArea(pts(0, 0, 4, 2), pts(5, 5, 6, 6))).toBe(0);
    // an L (10 m2) and a square over its notch: only the part in the L
    const L = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 3 }, { x: 0, y: 3 }];
    expect(overlapArea(L, pts(1, 1, 3, 3))).toBeCloseTo(3, 9);
  });

  it('takes the opening out of a plain slab: its area x thickness, and its area', () => {
    const r = computeQuantities({ materials: MATERIALS, slabs: [slab], openings: [hole('o', 'h')], paths: [sq('b', 0, 0, 4, 2), sq('h', 1, 0.5, 2, 1.5)] });
    expect(conc(r).volumeM3).toBeCloseTo((8 - 1) * 0.15, 9);
    expect(conc(r).areaM2).toBeCloseTo(7, 9);
    expect(r.skipped).toEqual([]);
  });

  it('an opening partly outside the slab takes out only what it overlaps; one outside takes out nothing', () => {
    const paths = [sq('b', 0, 0, 4, 2), sq('h', 3.5, 1.5, 4.5, 2.5), sq('far', 10, 10, 11, 11)];
    const r = computeQuantities({ materials: MATERIALS, slabs: [slab], openings: [hole('o', 'h'), hole('o2', 'far')], paths });
    expect(conc(r).volumeM3).toBeCloseTo((8 - 0.25) * 0.15, 9);
  });

  it('skips with a reason an opening whose host or outline is missing, and counts the slab whole', () => {
    const r = computeQuantities({
      materials: MATERIALS, slabs: [slab], paths: [sq('b', 0, 0, 4, 2), sq('h', 1, 0.5, 2, 1.5)],
      openings: [hole('no-path', 'nope'), hole('no-host', 'h', 'slab-gone')],
    });
    expect(conc(r).volumeM3).toBeCloseTo(8 * 0.15, 9);
    expect(r.skipped).toEqual([
      { id: 'no-path', reason: expect.stringMatching(/boundary path nope not found/) },
      { id: 'no-host', reason: expect.stringMatching(/slab-gone is not a slab that is counted/) },
    ]);
  });

  it('takes the opening out of every band and out of each region piece it crosses, in a stacked slab', () => {
    const profile = { id: 'pr', profile_type: 'slab', alignment: 'top-face', width: 1, assembly: [
      { layer: 1, material_id: 'mat-a', thickness: 0.1 },
      { layer: 2, material_id: 'mat-c', thickness: 0.05 },
      { type: 'region', layer: 3, material_id: 'mat-b', vertices: [{ x: 0.4, y: 0.15 }, { x: 0.6, y: 0.15 }, { x: 0.6, y: 0.35 }, { x: 0.4, y: 0.35 }] },
    ] };
    const s = { id: 's', thickness_m: 0.35, material_id: 'mat-a', profile_id: 'pr', boundary_path_id: 'p', elevation_m: 0 };
    // the hole: x 0.3 to 0.7, y 0.2 to 0.5 (0.12 m2), over the joist of the first strip (x 0.4 to 0.6) only
    const q = computeQuantities({ materials: [{ id: 'mat-a' }, { id: 'mat-b' }, { id: 'mat-c' }], slabs: [s], paths: [sq('p', 0, 0, 2, 1), sq('h', 0.3, 0.2, 0.7, 0.5)], profiles: [profile], openings: [hole('o', 'h')] });
    const vol = (id) => q.rows.find((r) => r.materialId === id)?.volumeM3;
    expect(vol('mat-a')).toBeCloseTo((2 - 0.12) * 0.1, 9);
    expect(vol('mat-c')).toBeCloseTo((2 - 0.12) * 0.05, 9);
    // two joists, 0.2 x 0.2 by 1 m; the hole takes 0.2 x 0.3 of the first, the full depth
    expect(vol('mat-b')).toBeCloseTo(2 * 0.04 - 0.2 * 0.3 * 0.2, 6);
  });

  it('a wall in the opening has no slab there to give way', () => {
    const pr = profile('pr', [band('mat-steel', 0.2)], { height_limit_m: 1, origin: { x: 0.1, y: 0 } });
    const wall = { id: 'a', path_id: 'pa', profile_id: 'pr' };
    const s = { id: 's', thickness_m: 0.2, material_id: 'mat-conc', boundary_path_id: 'ps', elevation_m: 0.5 };
    const paths = [{ id: 'pa', type: 'Path', segments: [line({ x: 0, y: 0 }, { x: 4, y: 0 })] }, sq('ps', -1, -1, 5, 1), sq('h', 1, -0.5, 2, 0.5)];
    const r = computeQuantities({ materials: MATERIALS, elements: [wall], slabs: [s], paths, profiles: [pr], openings: [hole('o', 'h')] });
    // slab 12 m2 less the 1 m2 hole; the wall (4 x 0.2 in plan) is in the slab for 3 m of it
    expect(conc(r).volumeM3).toBeCloseTo((12 - 1) * 0.2 - 3 * 0.2 * 0.2, 6);
    expect(r.overlaps).toEqual([expect.objectContaining({ from: 's', by: 'a', kind: 'slab' })]);
    expect(r.overlaps[0].volumeM3).toBeCloseTo(3 * 0.2 * 0.2, 6);
  });

  it('readQuantityInputs reads a slab opening\'s boundary path', async () => {
    const adapter = new MemoryAdapter(new Map(Object.entries({
      'model.json': { slabs: ['s'], openings: ['o'] },
      'slabs/s.json': slab,
      'paths/b.json': sq('b', 0, 0, 4, 2),
      'paths/h.json': sq('h', 1, 0.5, 2, 1.5),
      'openings/o.json': hole('o', 'h'),
    }).map(([k, v]) => [k, JSON.stringify(v)])), 'test');
    const input = await readQuantityInputs(adapter);
    expect(input.paths.has('h')).toBe(true);
    expect(conc(computeQuantities({ ...input, materials: MATERIALS })).volumeM3).toBeCloseTo(7 * 0.15, 9);
  });
});

describe('computeQuantities: a slab with edge slopes (#338)', () => {
  const rect = (id, x0, y0, x1, y1) => loop(id, [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
  // a gable roof: eaves at z 3 along y = 0 and y = 6, its ridge at z 6 along y = 3, 0.2 m deep measured vertically
  const roof = { id: 's', boundary_path_id: 'b', elevation_m: 3, thickness_m: 0.2, material_id: 'mat-timber', edge_slopes_deg: [45, null, 45, null] };
  const wallProfile = profile('pr', [band('mat-conc', 0.2)], { height_limit_m: 10, origin: { x: 0.1, y: 0 } });
  const seg = (id, a, b) => ({ id, type: 'Path', segments: [line(a, b)] });
  const wall = (extra = {}) => ({ id: 'w', path_id: 'pw', profile_id: 'pr', ...extra });
  const along = seg('pw', { x: 2, y: 2 }, { x: 4, y: 2 });   // 2 m long at y = 2, 1.9 to 2.1
  const run = ({ slab = roof, elements = [], paths = [along], ...extra } = {}) =>
    computeQuantities({ materials: MATERIALS, slabs: [slab], elements, paths: [rect('b', 0, 0, 10, 6), ...paths], profiles: [wallProfile], ...extra });
  const timber = (r) => r.rows.find((x) => x.materialId === 'mat-timber')?.volumeM3;

  it('is its plan area x thickness, less its openings', () => {
    expect(timber(run())).toBeCloseTo(12, 9);
    const r = run({ paths: [rect('h', 4, 2.5, 5, 3.5)], openings: [{ id: 'o', host_element_id: 's', boundary_path_id: 'h' }] });
    expect(timber(r)).toBeCloseTo(59 * 0.2, 9);
  });

  it('gives way to a wall that passes through it, by the vertical thickness over the wall', () => {
    const r = run({ elements: [wall()] });
    expect(timber(r)).toBeCloseTo(12 - 2 * 0.2 * 0.2, 5);
    expect(r.overlaps).toEqual([expect.objectContaining({ from: 's', by: 'w', kind: 'slab' })]);
  });

  it('gives way to the part of a wall that reaches into it', () => {
    // up the slope from y = 1 to 3, level at z 4.5: full depth to y = 1.5, then none left at y = 1.7
    const r = run({ elements: [wall({ top: { type: 'plane', height_at_start_m: 4.5, height_at_end_m: 4.5 } })], paths: [seg('pw', { x: 5, y: 1 }, { x: 5, y: 3 })] });
    expect(timber(r)).toBeCloseTo(12 - 0.2 * (0.5 * 0.2 + 0.2 * 0.2 / 2), 5);
  });

  it('a wall whose top is attached to its underside takes nothing out', () => {
    const l = Math.SQRT1_2;   // the planes that top_attach gives (roofUnderside)
    const top = [{ type: 'plane', point: { x: 0, y: 0, z: 2.8 }, normal: { x: 0, y: -l, z: l } }, { type: 'plane', point: { x: 0, y: 6, z: 2.8 }, normal: { x: 0, y: l, z: l } }];
    for (const paths of [[along], [seg('pw', { x: 5, y: 0 }, { x: 5, y: 6 })]]) {
      const r = run({ elements: [wall({ top })], paths });
      expect(r.overlaps).toEqual([]);
      expect(timber(r)).toBeCloseTo(12, 9);
    }
  });

  it('keeps the slab where the wall has an opening or the slab has one', () => {
    // over y 1.9 to 2.1 the roof lies between 2.8 + y and 3 + y; the window is z 4.7 to 4.9, so it takes 0.1 on average
    const window = { id: 'o', host_element_id: 'w', path_id: 'pw', path_position: 0.5, width_m: 1, sill_height_m: 4.7, height_m: 0.2 };
    expect(timber(run({ elements: [wall()], openings: [window] }))).toBeCloseTo(12 - (0.08 - 1 * 0.2 * 0.1), 5);
    const hole = { id: 'h', host_element_id: 's', boundary_path_id: 'h' };   // 1 m2, over half the wall
    expect(timber(run({ elements: [wall()], openings: [hole], paths: [along, rect('h', 3, 1.5, 4, 2.5)] }))).toBeCloseTo(12 - 0.2 - 0.04, 5);
  });

  it('gives way band by band through a stacked profile, and notes region layers that are left out', () => {
    const slabProfile = { id: 'sp', profile_type: 'slab', alignment: 'top-face', width: 1, assembly: [band('mat-steel', 0.05), band('mat-timber', 0.15),
      { type: 'region', material_id: 'mat-brick', vertices: [{ x: 0, y: 0.2 }, { x: 0.1, y: 0.2 }, { x: 0.1, y: 0.3 }] }] };
    const r = computeQuantities({ materials: MATERIALS, slabs: [{ ...roof, profile_id: 'sp' }], elements: [wall()], paths: [rect('b', 0, 0, 10, 6), along], profiles: [wallProfile, slabProfile] });
    expect(timber(r)).toBeCloseTo((60 - 0.4) * 0.15, 5);
    expect(r.rows.find((x) => x.materialId === 'mat-steel').volumeM3).toBeCloseTo((60 - 0.4) * 0.05, 5);
    expect(r.rows.find((x) => x.materialId === 'mat-brick')).toBeUndefined();
    expect(r.notes.join()).toContain('cannot be laid on a slab with edge slopes');
  });

  it('counts a slab whose slopes give no roof as flat, with a note', () => {
    const r = run({ slab: { ...roof, edge_slopes_deg: [45] } });
    expect(timber(r)).toBeCloseTo(12, 9);
    expect(r.notes).toEqual([expect.stringMatching(/s: edge slopes give no roof .*counted as a flat slab/)]);
  });
});

describe('computeQuantities: parts, by entity, layer and material (#340)', () => {
  const rect = (id, x0, y0, x1, y1) => loop(id, [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
  const seg = (id, a, b) => ({ id, type: 'Path', segments: [line(a, b)] });
  const example = (name) => fileURLToPath(new URL(`../../../example/${name}.oebf`, import.meta.url));
  /** The parts add up to the rows, volume and area. */
  const expectSums = (r) => {
    expect(new Set(r.parts.map((p) => p.materialId))).toEqual(new Set(r.rows.map((x) => x.materialId)));
    for (const row of r.rows) {
      const own = r.parts.filter((p) => p.materialId === row.materialId);
      expect(Math.abs(own.reduce((s, p) => s + p.volumeM3, 0) - row.volumeM3)).toBeLessThan(1e-9);
      expect(Math.abs(own.reduce((s, p) => s + (p.areaM2 ?? 0), 0) - (row.areaM2 ?? 0))).toBeLessThan(1e-9);
    }
  };

  it.each(['terraced-house', 'nmb-two-storey'])('%s: the parts add up to the rows, and scripts/quantities.mjs prints them', async (name) => {
    const r = computeQuantities(await readQuantityInputs(createNodeFolderAdapter(example(name))));
    expect(r.parts.length).toBeGreaterThan(r.rows.length);
    expectSums(r);
    const script = fileURLToPath(new URL('../../scripts/quantities.mjs', import.meta.url));
    const out = JSON.parse(execFileSync('node', [script, example(name)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
    const { rooms, missing, ...rest } = r;
    expect(out).toEqual(JSON.parse(JSON.stringify(rest)));
  }, 120000);

  it('scripts/quantities.mjs fails with a message, and nothing on stdout, for a folder that is not a bundle', () => {
    const script = fileURLToPath(new URL('../../scripts/quantities.mjs', import.meta.url));
    let err = null;
    try { execFileSync('node', [script, fileURLToPath(new URL('.', import.meta.url))], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { err = e; }
    expect(err).toMatchObject({ status: 1, stdout: '' });
    expect(err.stderr).toContain('model.json');
  }, 30000);

  it('clips an opening that overhangs the slab outline, in the slab area and its part', () => {
    const r = computeQuantities({ slabs: [{ id: 's', boundary_path_id: 'b', thickness_m: 0.2, material_id: 'mat-conc' }],
      paths: [rect('b', 0, 0, 4, 3), rect('h', 3, 1, 5, 2)], openings: [{ id: 'o', host_element_id: 's', boundary_path_id: 'h' }] });
    expect(r.slabAreas.s.netAreaM2).toBeCloseTo(11, 9);
    expect(r.parts).toEqual([{ entityId: 's', table: 'slabs', layer: null, layerIndex: null, joint: false, materialId: 'mat-conc', volumeM3: expect.closeTo(2.2, 9), areaM2: expect.closeTo(11, 9), wholeUnits: null, cutUnits: null }]);
  });

  it('gives the mortar of a coursed layer its own part, and numbers layers past a region that is left out', () => {
    const units = { type: 'region', layer: 7, material_id: 'mat-brick', joint_material_id: 'mat-mortar', depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075,
      vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 0.065 }, { x: 0, y: 0.065 }] };
    const r = computeQuantities({ elements: [{ id: 'e', path_id: 'p', profile_id: 'pr' }], paths: [straight('p', 2)],
      profiles: [profile('pr', [{ type: 'region', material_id: 'mat-conc', vertices: [] }, units], { width: 0.1, height_limit_m: 1.5 })] });
    expect(r.parts).toMatchObject([
      { entityId: 'e', table: 'elements', layer: 7, layerIndex: 1, joint: false, materialId: 'mat-brick' },
      { entityId: 'e', table: 'elements', layer: 7, layerIndex: 1, joint: true, materialId: 'mat-mortar', areaM2: null },
    ]);
    expect(r.parts[1].volumeM3).toBeGreaterThan(0);
    expectSums(r);
  });

  it('takes an overlap out of the part that gives way: a wall at a cross or CSG junction, a slab band', () => {
    const base = { elements: [{ id: 'a', path_id: 'pa', profile_id: 'pr' }, { id: 'b', path_id: 'pb', profile_id: 'pr' }],
      paths: [seg('pa', { x: 0, y: 0 }, { x: 4, y: 0 }), seg('pb', { x: 2, y: -2 }, { x: 2, y: 2 }), rect('sb', 0, -2, 4, 2)],
      profiles: [profile('pr', [band('mat-conc', 0.2)], { origin: { x: 0.1, y: 0 }, height_limit_m: 3 })] };
    const vol = (r, id) => r.parts.filter((p) => p.entityId === id).reduce((s, p) => s + p.volumeM3, 0);
    const cross = computeQuantities(base);
    expect(vol(cross, 'a')).toBeCloseTo(2.4, 5);
    expect(vol(cross, 'b')).toBeCloseTo(2.4 - 0.12, 5);
    const csg = computeQuantities({ ...base, junctions: [{ id: 'j', elements: ['a', 'b'], trim_method: 'csg', priority: ['b'] }] });
    expect(vol(csg, 'a')).toBeCloseTo(2.4 - 0.12, 5);
    expect(vol(csg, 'b')).toBeCloseTo(2.4, 5);
    const slab = computeQuantities({ ...base, elements: [base.elements[0]], slabs: [{ id: 's', boundary_path_id: 'sb', elevation_m: 1, thickness_m: 0.2, material_id: 'mat-timber' }] });
    expect(vol(slab, 's')).toBeCloseTo(16 * 0.2 - 4 * 0.2 * 0.2, 5);
    expect(vol(slab, 'a')).toBeCloseTo(2.4, 5);
    for (const r of [cross, csg, slab]) expectSums(r);
  });

  it('numbers the parts of an object by its symbol', () => {
    const r = computeQuantities({ symbols: [{ id: 'y', geometry_definition: 'parts', parts: [
      { shape: 'box', material_id: 'mat-steel', size_m: { x: 1, y: 1, z: 1 } }, { shape: 'box', material_id: 'mat-timber', size_m: { x: 1, y: 1, z: 2 } }] }],
    objects: [{ id: 'o', symbol_id: 'y', array: { count_along: 3 } }] });
    expect(r.parts).toMatchObject([{ entityId: 'o', table: 'objects', layer: 1, layerIndex: 0, volumeM3: 3 }, { layer: 2, layerIndex: 1, volumeM3: 6 }]);
  });
});

describe('computeQuantities: units of coursed layers (#367)', () => {
  // a single leaf 102.5 mm thick, centred on its path, of 215 x 65 units at 225 x 75, four courses (290 mm high)
  const leaf = (id, extra = {}) => profile(id, [{ type: 'region', material_id: 'mat-brick', function: 'finish', ...extra,
    vertices: [{ x: 0, y: 0 }, { x: 0.1025, y: 0 }, { x: 0.1025, y: 0.065 }, { x: 0, y: 0.065 }],
    depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075 }], { width: 0.1025, height_limit_m: 0.3, origin: { x: 0.05125, y: 0 } });
  const seg = (id, a, b) => ({ id, type: 'Path', segments: [line(a, b)] });
  const el = (id, path_id, profile_id = 'leaf', extra = {}) => ({ id, path_id, profile_id, ...extra });
  const count = (x) => [x.wholeUnits, x.cutUnits];
  const run = (input) => computeQuantities({ materials: MATERIALS, profiles: [leaf('leaf')], ...input });
  const L = 2.24;   // ten units and nine joints

  it('counts ten whole units a course on a straight wall', () => {
    const r = run({ elements: [el('w', 'p')], paths: [straight('p', L)] });
    expect(count(r.rows[0])).toEqual([40, 0]);
    expect(count(r.parts[0])).toEqual([40, 0]);
  });

  it('leaves out the units an opening takes away, and counts the ones it cuts', () => {
    // 0.35 to 0.9 along the wall, courses 2 and 3: the second unit (0.225-0.44) is cut, the third and fourth go
    const cut = (path_position, width_m) => run({ elements: [el('w', 'p')], paths: [straight('p', L)],
      openings: [{ id: 'o', host_element_id: 'w', path_id: 'p', path_position, width_m, height_m: 0.15, sill_height_m: 0.075 }] });
    expect(count(cut(0.35, 0.55).rows[0])).toEqual([34, 2]);
    // 0.2 mm into the fifth unit (from 0.9) is under 0.2% of it: still whole
    expect(count(cut(0.35, 0.5502).rows[0])).toEqual([34, 2]);
    // 2 mm into it is not
    expect(count(cut(0.35, 0.552).rows[0])).toEqual([32, 4]);
  });

  it('sums the two walls of a corner: a half unit at the free end of each stopping course', () => {
    // through courses run from the outer face: 0.05125 + 2.18875 = 2.24, ten units. Stopping courses start a joint
    // beyond the inner face, at 0.06125: nine units and a half
    const r = run({
      elements: [el('a', 'pa'), el('b', 'pb')],
      paths: [seg('pa', { x: 0, y: 0 }, { x: 2.18875, y: 0 }), seg('pb', { x: 0, y: 0 }, { x: 0, y: 2.18875 })],
      junctions: [{ id: 'j', elements: ['a', 'b'], rule: 'butt', priority: ['a', 'b'] }],
    });
    expect(r.parts.map((p) => [p.entityId, ...count(p)])).toEqual([['a', 38, 2], ['b', 38, 2]]);
    expect(count(r.rows[0])).toEqual([76, 4]);
  });

  it('cuts the units of the wall that gives way at a cross with no junction', () => {
    // b gives way; a's leaf takes 1.06875 to 1.17125 along b, a fifth off each of the units either side
    const r = run({
      elements: [el('a', 'pa'), el('b', 'pb')],
      paths: [seg('pa', { x: 0, y: 0 }, { x: L, y: 0 }), seg('pb', { x: 1, y: -1.12 }, { x: 1, y: 1.12 })],
    });
    expect(r.parts.map((p) => [p.entityId, ...count(p)])).toEqual([['a', 40, 0], ['b', 32, 8]]);
    expect(count(r.rows[0])).toEqual([72, 8]);
  });

  it('gives null for bands, mortar and slabs, and sums only the parts that are counted', () => {
    const r = run({
      profiles: [leaf('leaf', { joint_material_id: 'mat-timber' }), profile('solid', [band('mat-brick', 0.2), band('mat-conc', 0.1)], { height_limit_m: 1 })],
      elements: [el('w', 'p'), el('s', 'q', 'solid')],
      paths: [straight('p', L), seg('q', { x: 0, y: 5 }, { x: 2, y: 5 }), loop('b', [{ x: 0, y: 10 }, { x: 1, y: 10 }, { x: 1, y: 11 }])],
      slabs: [{ id: 'sl', boundary_path_id: 'b', thickness_m: 0.2, material_id: 'mat-conc' }],
    });
    const row = (id) => r.rows.find((x) => x.materialId === id);
    expect(count(row('mat-brick'))).toEqual([40, 0]);
    expect(count(row('mat-conc'))).toEqual([null, null]);
    expect(count(row('mat-timber'))).toEqual([null, null]);   // the mortar
    expect(r.parts.filter((p) => p.wholeUnits !== null).map((p) => [p.entityId, p.joint])).toEqual([['w', false]]);
  });

  it('notes a coursed layer drawn whole, once, and counts no units for it', () => {
    const r = run({ elements: [el('w', 'p', 'leaf', { sweep_mode: 'fixed' })], paths: [straight('p', L)] });
    expect(count(r.rows[0])).toEqual([null, null]);
    expect(r.notes.filter((n) => n.includes('units'))).toEqual([expect.stringContaining('joints between the units'), 'w: a fixed sweep draws its coursed layers whole, so they are counted whole, with no units']);
  });

  // 2 x 1 m, a 100 mm band over two 200 x 200 joists running y, at x 0.4 to 0.6 and 1.4 to 1.6 (#392)
  const joisted = (holeAt, joist = 'mat-timber') => ({
    slabs: [{ id: 's', thickness_m: 0.3, material_id: 'mat-conc', profile_id: 'sp', boundary_path_id: 'b', elevation_m: 0 }],
    profiles: [{ id: 'sp', profile_type: 'slab', alignment: 'top-face', width: 1, assembly: [band('mat-conc', 0.1),
      { type: 'region', material_id: joist, vertices: [{ x: 0.4, y: 0.1 }, { x: 0.6, y: 0.1 }, { x: 0.6, y: 0.3 }, { x: 0.4, y: 0.3 }] }] }],
    paths: [loop('b', [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 0, y: 1 }]),
      ...(holeAt ? [loop('h', [{ x: holeAt[0], y: holeAt[1] }, { x: holeAt[2], y: holeAt[1] }, { x: holeAt[2], y: holeAt[3] }, { x: holeAt[0], y: holeAt[3] }])] : [])],
    openings: holeAt ? [{ id: 'o', host_element_id: 's', boundary_path_id: 'h' }] : [],
  });
  const of = (r, id) => r.rows.find((x) => x.materialId === id);

  it('counts each joist of a slab as a unit, cut where an opening takes some of it, and no units for a band', () => {
    expect(count(of(run(joisted()), 'mat-timber'))).toEqual([2, 0]);
    // the hole splits the first joist in two: still one cut unit
    const r = run(joisted([0.3, 0.2, 0.7, 0.5]));
    expect(count(of(r, 'mat-timber'))).toEqual([1, 1]);
    expect(of(r, 'mat-timber').volumeM3).toBeCloseTo(0.08 - 0.012, 6);
    expect(of(r, 'mat-timber').notByUnitM3).toBe(0);
    expect(count(of(r, 'mat-conc'))).toEqual([null, null]);
    expect(of(r, 'mat-conc').notByUnitM3).toBeNull();
  });

  it('does not count a joist that an opening takes away', () => {
    const r = run(joisted([0.3, -0.1, 0.7, 1.1]));
    expect(count(of(r, 'mat-timber'))).toEqual([1, 0]);
    expect(of(r, 'mat-timber').volumeM3).toBeCloseTo(0.04, 6);
  });

  it('gives the volume of a counted material that is in plain bands: a coursed wall and a solid one', () => {
    const r = run({
      profiles: [leaf('leaf'), profile('solid', [band('mat-brick', 0.2)], { height_limit_m: 1 })],
      elements: [el('w', 'p'), el('s', 'q', 'solid')],
      paths: [straight('p', L), seg('q', { x: 0, y: 5 }, { x: 2, y: 5 })],
    });
    expect(count(r.rows[0])).toEqual([40, 0]);
    expect(r.rows[0].notByUnitM3).toBeCloseTo(2 * 0.2 * 1, 6);
    expect(run({ elements: [el('w', 'p')], paths: [straight('p', L)] }).rows[0].notByUnitM3).toBe(0);
    expect(r.parts.some((p) => 'notByUnitM3' in p)).toBe(false);
  });

  it('gives the volume of a joist material that is also a plain wall band', () => {
    const input = joisted();
    const r = run({ ...input, profiles: [...input.profiles, profile('solid', [band('mat-timber', 0.1)], { height_limit_m: 1 })],
      elements: [el('s', 'q', 'solid')], paths: [...input.paths, seg('q', { x: 0, y: 5 }, { x: 2, y: 5 })] });
    expect(count(of(r, 'mat-timber'))).toEqual([2, 0]);
    expect(of(r, 'mat-timber').notByUnitM3).toBeCloseTo(2 * 0.1 * 1, 6);
  });
});
