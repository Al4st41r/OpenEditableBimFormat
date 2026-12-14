/**
 * ifcExporter295.test.js — the browser IFC exporter reuses an entity's provenance.global_id as the product's GlobalId
 * (#295), once only per export, and writes a fresh one otherwise.
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';
import { parseStep } from './stepParser.js';

function memoryAdapter(files) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async readJson(p) {
      if (!store.has(p)) throw new Error(`Missing: ${p}`);
      return JSON.parse(store.get(p));
    },
  };
}

const wallPath = { id: 'p-wall', type: 'Path', segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 6, y: 0, z: 0 } }] };
const slabPath = {
  id: 'p-slab', type: 'Path', closed: true,
  segments: [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y], i, a) => {
    const [qx, qy] = a[(i + 1) % a.length];
    return { type: 'line', start: { x, y, z: 0 }, end: { x: qx, y: qy, z: 0 } };
  }),
};

const G = n => String(n).padStart(22, 'A');   // a valid 22-character GlobalId
const prov = n => ({ provenance: { global_id: G(n) } });

function files(over = {}, model = {}) {
  return {
    'manifest.json': { project_name: 'T295' },
    'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }, { id: 'mat-concrete', name: 'Concrete' }] },
    'paths/p-wall.json': wallPath,
    'paths/p-slab.json': slabPath,
    'profiles/pr1.json': { id: 'pr1', type: 'Profile', assembly: [{ layer: 1, name: 'Leaf', material_id: 'mat-brick', thickness: 0.1 }] },
    'symbols/sym-door.json': { id: 'sym-door', type: 'Symbol', ifc_type: 'IfcDoor', ifc_predefined_type: 'DOOR',
      parameters: { width_m: 0.9, depth_m: 0.05, height_m: 2.1 } },
    'model.json': { elements: [], ...model },
    ...over,
  };
}
const wall = (id, extra = {}) => ({ [`elements/${id}.json`]: { id, type: 'Element', description: id, ifc_type: 'IfcWall', path_id: 'p-wall', profile_id: 'pr1', ...extra } });
const slab = (id, extra = {}) => ({ [`slabs/${id}.json`]: { id, type: 'Slab', ifc_type: 'IfcSlab', boundary_path_id: 'p-slab', thickness_m: 0.15, elevation_m: 0, material_id: 'mat-concrete', ...extra } });
const door = (id, extra = {}) => ({ [`objects/${id}.json`]: { id, type: 'Object', symbol_id: 'sym-door', path_id: 'p-wall', path_position: 1, ...extra } });

async function run(f) {
  const text = await exportBundleToIfc(memoryAdapter(f));
  const guids = [...text.matchAll(/^#\d+=[A-Z0-9]+\('([0-9A-Za-z_$]{22})'/gm)].map(m => m[1]);
  return { text, ents: parseStep(text), guids };
}
const count = (r, g) => r.guids.filter(x => x === g).length;

describe('provenance GlobalIds (#295)', () => {
  it('reuses the GlobalId of an element and a slab', async () => {
    const r = await run(files({ ...wall('w1', prov(1)), ...slab('s1', prov(2)) }, { elements: ['w1'], slabs: ['s1'] }));
    expect(r.text).toContain(`IFCWALL('${G(1)}'`);
    expect(r.text).toMatch(new RegExp(`IFCSLAB\\('${G(2)}'`));
  });

  it('reuses the GlobalId of a slab opening and of a wall opening', async () => {
    const r = await run(files({
      ...wall('w1'), ...slab('s1'),
      'openings/o-slab.json': { id: 'o-slab', type: 'Opening', host_element_id: 's1', boundary_path_id: 'p-slab', ...prov(3) },
      'openings/o-wall.json': { id: 'o-wall', type: 'Opening', host_element_id: 'w1', path_id: 'p-wall', path_position: 1, width_m: 0.9, height_m: 2.1, ...prov(4) },
    }, { elements: ['w1'], slabs: ['s1'], openings: ['o-slab', 'o-wall'] }));
    expect(r.text).toContain(`IFCOPENINGELEMENT('${G(3)}'`);
    expect(r.text).toContain(`IFCOPENINGELEMENT('${G(4)}'`);
  });

  it('reuses the GlobalId of an object', async () => {
    const r = await run(files({ ...wall('w1'), ...door('d1', prov(5)) }, { elements: ['w1'], objects: ['d1'] }));
    expect(r.text).toContain(`IFCDOOR('${G(5)}'`);
  });

  it('gives the first of two entities with the same global_id the id and the second a fresh one', async () => {
    const r = await run(files({ ...wall('w1', prov(6)), ...wall('w2', prov(6)) }, { elements: ['w1', 'w2'] }));
    expect(count(r, G(6))).toBe(1);
    const walls = [...r.text.matchAll(/IFCWALL\('([^']+)',\$,'(w\d)'/g)];
    expect(walls).toHaveLength(2);
    expect(walls.find(m => m[2] === 'w1')[1]).toBe(G(6));
    expect(walls.find(m => m[2] === 'w2')[1]).not.toBe(G(6));
  });

  it('lets only the first instance of an arrayed object take the GlobalId', async () => {
    const r = await run(files({ ...wall('w1'), ...door('d1', { ...prov(7), array: { count_along: 3, spacing_along_m: 1 } }) },
      { elements: ['w1'], objects: ['d1'] }));
    expect(count(r, G(7))).toBe(1);
    expect(r.text).toContain(`IFCDOOR('${G(7)}',$,'d1 (1 of 3)'`);
    expect([...r.text.matchAll(/IFCDOOR\(/g)]).toHaveLength(3);
  });

  it('writes fresh ids without provenance and ignores an invalid global_id', async () => {
    const r = await run(files({ ...wall('w1'), ...wall('w2', { provenance: { global_id: 'too-short' } }) }, { elements: ['w1', 'w2'] }));
    expect(r.text).not.toContain("IFCWALL('too-short'");
    expect(r.text).toMatch(/IFCWALL\('[0-9A-Za-z_$]{22}'/);
  });

  it('writes every GlobalId in the file once', async () => {
    const r = await run(files({
      ...wall('w1', prov(8)), ...wall('w2', prov(8)), ...slab('s1', prov(8)),
      ...door('d1', { ...prov(8), array: { count_along: 2, spacing_along_m: 1 } }),
    }, { elements: ['w1', 'w2'], slabs: ['s1'], objects: ['d1'] }));
    expect(r.guids.length).toBeGreaterThan(8);
    expect(new Set(r.guids).size).toBe(r.guids.length);
    expect(count(r, G(8))).toBe(1);
  });
});
