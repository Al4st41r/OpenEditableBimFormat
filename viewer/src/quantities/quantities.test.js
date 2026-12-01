import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { materialFactors, computeQuantities, readQuantityInputs, unitRunLength, polygonArea, partVolume } from './quantities.js';
import { MemoryAdapter } from '../editor/storageAdapter.js';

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
    expect(conc.volumeM3).toBeCloseTo(0.2 * 3 * 4, 9);
    expect(conc.areaM2).toBeCloseTo(12, 9);
    expect(conc.massKg).toBeCloseTo(2.4 * 2400, 6);
    expect(conc.carbonKg).toBeCloseTo(2.4 * 300, 6);
    const air = r.rows.find((x) => x.materialId === 'mat-air');
    expect(air).toMatchObject({ massKg: 0, carbonKg: 0 });
    expect(r.totals.carbonKg).toBeCloseTo(720, 6);
    expect(r.missing).toEqual({ density: [], carbon: [], library: [] });
    expect(r.rows[0].materialId).toBe('mat-conc');
  });

  it('counts only the units of a coursed layer, row by row with the stagger', () => {
    const coursed = profile('pc', [{ type: 'region', material_id: 'mat-brick', function: 'finish',
      vertices: [{ x: 0, y: 0 }, { x: 0.102, y: 0 }, { x: 0.102, y: 0.065 }, { x: 0, y: 0.065 }],
      depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075, offset_x_m: 0.1125 }], { width: 0.102, height_limit_m: 0.15 });
    const r = computeQuantities({ materials: MATERIALS, elements: [{ id: 'e', path_id: 'p', profile_id: 'pc' }], paths: [straight('p', 1)], profiles: [coursed] });
    // two rows (0.065 and 0.14 fit under 0.15), each with 0.96 m of units
    expect(r.rows[0].volumeM3).toBeCloseTo(0.102 * 0.065 * 1.92, 9);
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

  it('skips a coursed layer under a sloping top rather than guess it', () => {
    const coursed = profile('pc', [{ type: 'region', material_id: 'mat-brick', vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 0.065 }, { x: 0, y: 0.065 }], depth_m: 0.215, repeat_x_m: 0.225, repeat_y_m: 0.075 }]);
    const r = computeQuantities({ materials: MATERIALS, elements: [{ id: 'e', path_id: 'p', profile_id: 'pc', top: { type: 'plane', height_at_start_m: 2, height_at_end_m: 3 } }], paths: [straight('p', 2)], profiles: [coursed] });
    expect(r.rows).toEqual([]);
    expect(r.skipped[0].id).toBe('e layer 1');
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
    expect(r.rows[0].volumeM3).toBeCloseTo(0.1 * 1 * 2 + 0.2, 9);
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
