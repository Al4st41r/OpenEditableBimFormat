/**
 * ifcMaterialIds381.test.js — material ids come back from OEBF_Bundle.Materials when the IFC name is not the id's
 * slug (#381).
 */

import { describe, it, expect } from 'vitest';
import { parseStep } from './stepParser.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
import { mergeMaterials } from './ifcClassifications.js';

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async readJson(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return JSON.parse(store.get(path)); },
    async readRaw(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return store.get(path); },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
}

const OWN = { system: 'Uniclass', identification: 'Pr_20' };
const BRICK = {
  id: 'mat-brick', type: 'Material', name: 'Facing', category: 'masonry', colour_hex: '#aa3322',
  properties: { density_kg_m3: 1900 }, interactions: {}, classifications: [OWN],
};
const MAPPED = { $schema: 's', type: 'IfcMapping', materials: { 'mat-brick': 'Clay brick' } };

/** An export of a wall and a slab in the recorded material. */
function exported({ material = BRICK, mapping = MAPPED } = {}) {
  const line = (a, b) => ({ type: 'line', start: { x: a[0], y: a[1], z: 0 }, end: { x: b[0], y: b[1], z: 0 } });
  const corners = [[0, 0], [4, 0], [4, 3], [0, 3]];
  return exportBundleToIfc(memoryAdapter({
    'manifest.json': { project_name: 'M' },
    'model.json': { elements: ['w1'], slabs: ['s1'] },
    'materials/library.json': { materials: [material] },
    ...(mapping ? { 'ifc/mapping.json': mapping } : {}),
    'elements/w1.json': { id: 'w1', type: 'Element', ifc_type: 'IfcWall', path_id: 'p', profile_id: 'pr', properties: {} },
    'paths/p.json': { id: 'p', type: 'Path', segments: [line([0, 0], [4, 0])] },
    'paths/b.json': { id: 'b', type: 'Path', closed: true, segments: corners.map((c, i) => line(c, corners[(i + 1) % 4])) },
    'profiles/pr.json': { id: 'pr', type: 'Profile', assembly: [{ layer: 1, name: 'Brick', material_id: material.id, thickness: 0.2 }] },
    'slabs/s1.json': { id: 's1', type: 'Slab', ifc_type: 'IfcSlab', boundary_path_id: 'b', thickness_m: 0.15, material_id: material.id, elevation_m: 0 },
  }));
}

/** The exported text with OEBF_Bundle.Materials holding `value` (any JSON), or no such property. */
function withMaterials(text, value) {
  const json = JSON.stringify(value)?.replace(/\\/g, '\\\\').replace(/'/g, "''");
  const out = text.replace(/'Materials',\$,IFCTEXT\('(?:[^']|'')*'\)/,
    () => (value === undefined ? "'Other',$,IFCTEXT('1')" : `'Materials',$,IFCTEXT('${json}')`));
  expect(out).not.toBe(text);
  return out;
}

/** The exported text with a second IfcMaterial of each of `names`, used by nothing. */
const withForeign = (text, ...names) => text.replace(/ENDSEC;\s*END-ISO/, m => `${names.map((n, i) => `#${90001 + i}=IFCMATERIAL('${n}',$,$);\n`).join('')}${m}`);

/** `text` with a classification of `code` on the IfcMaterial named `name`. */
function classified(text, name, code) {
  const id = [...parseStep(text)].find(([, e]) => e.type === 'IFCMATERIAL' && e.attrs[0] === name)[0];
  return text.replace(/ENDSEC;\s*END-ISO/, m => `#90100=IFCCLASSIFICATIONREFERENCE($,'${code}',$,$,$,$);\n`
    + `#90101=IFCEXTERNALREFERENCERELATIONSHIP($,$,#90100,(#${id}));\n${m}`);
}

async function run(text, files = {}) {
  const adapter = memoryAdapter(files);
  const res = await importIfcText(text, adapter);
  const element = await adapter.readJson(`elements/${res.elementIds[0]}.json`);
  const profile = await adapter.readJson(`profiles/${element.profile_id}.json`);
  const slab = await adapter.readJson(`slabs/${res.slabIds[0]}.json`);
  return { res, layer: profile.assembly[0].material_id, slab: slab.material_id, ids: res.materials.map(m => m.id) };
}

describe('material ids from OEBF_Bundle.Materials (#381)', () => {
  it('restores the record with its fields, for the wall and the slab', async () => {
    const got = await run(await exported());
    expect(got.res.materials).toEqual([BRICK]);
    expect(got.layer).toBe('mat-brick');
    expect(got.slab).toBe('mat-brick');
  });

  it('finds it by ifc_material_name without a mapping', async () => {
    const material = { ...BRICK, ifc_material_name: 'Red clay' };
    const got = await run(await exported({ material, mapping: null }));
    expect(got.res.materials).toEqual([material]);
    expect(got.slab).toBe('mat-brick');
  });

  it('numbers foreign materials whose slug is a recorded id', async () => {
    const got = await run(withForeign(await exported(), 'Brick', 'BRICK', 'Brick', 'Brick 2'));
    const byName = Object.fromEntries(got.res.materials.map(m => [m.ifc_material_name ?? m.name, m.id]));
    expect(got.ids).toHaveLength(4);
    expect(new Set(got.ids).size).toBe(4);
    expect(byName['Brick 2']).toBe('mat-brick-2');   // its own slug, so not given away
    expect([byName.Brick, byName.BRICK].sort()).toEqual(['mat-brick-3', 'mat-brick-4']);
    expect(got.layer).toBe('mat-brick');
  });

  it('gives a foreign "Brick" mat-brick-2', async () => {
    // also when the recorded material is itself called Brick, but mapped to another IFC name
    const got = await run(withForeign(await exported({ material: { ...BRICK, name: 'Brick' } }), 'Brick'));
    expect(got.ids).toEqual(['mat-brick', 'mat-brick-2']);
    expect(got.res.materials[1]).toMatchObject({ name: 'Brick', category: 'imported' });
  });

  it.each([null, 3, 'text', [null, 4, {}, { id: 5 }]])('falls back to slug ids on malformed Materials: %j', async (bad) => {
    const got = await run(withMaterials(await exported(), bad));
    expect(got.ids).toEqual(['mat-clay-brick']);
    expect(got.layer).toBe('mat-clay-brick');
  });

  it('is unchanged without OEBF_Bundle.Materials', async () => {
    const got = await run(withMaterials(await exported(), undefined));
    expect(got.res.materials).toEqual([expect.objectContaining({ id: 'mat-clay-brick', name: 'Clay brick', category: 'imported' })]);
    expect(got.slab).toBe('mat-clay-brick');
  });

  it('replaces the record\'s classifications with the file\'s, else keeps them', async () => {
    const material = { ...BRICK, classifications: undefined };
    const text = await exported({ material });   // the export writes none
    const record = withMaterials(text, [BRICK]);
    expect((await run(record)).res.materials[0].classifications).toEqual([OWN]);
    expect((await run(classified(record, 'Clay brick', 'Pr_99'))).res.materials[0].classifications).toEqual([{ identification: 'Pr_99' }]);
  });

  it('leaves the entry a bundle already has for that id', async () => {
    const mine = { id: 'mat-brick', name: 'Mine', colour_hex: '#000000' };
    const got = await run(await exported({ material: { ...BRICK, classifications: undefined } }), { 'materials/library.json': { materials: [mine] } });
    const library = mergeMaterials([{ ...mine }], got.res.materials);
    expect(library).toEqual([mine]);
    expect(got.layer).toBe('mat-brick');
  });
});
