/**
 * ifcClassifications.test.js — classification references through the browser IFC importer and exporter (#322),
 * against fixtures/ifc/classifications.json (the Python importer is tested against the same file).
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { parseStep } from './stepParser.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const cases = JSON.parse(readFileSync(`${ROOT}fixtures/ifc/classifications.json`, 'utf8')).cases;
const FIXTURE = 'fixtures/ifc/classification-ifc4.ifc';

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
}

/** Every JSON doc under `dir`/ of the adapter. */
function docsIn(adapter, ...dirs) {
  return [...adapter.store].filter(([k]) => dirs.some(d => k.startsWith(`${d}/`)) && k.endsWith('.json')).map(([, v]) => JSON.parse(v));
}

/** What an import wrote: classifications by GlobalId, by storey name, and the model's site and building. */
function classified(adapter) {
  const entities = {};
  for (const doc of docsIn(adapter, 'elements', 'slabs', 'objects', 'openings', 'spaces')) {
    const gid = doc.provenance?.global_id;
    if (gid && doc.classifications) entities[gid] = doc.classifications;
  }
  const storeys = {};
  for (const doc of docsIn(adapter, 'groups')) if (doc.classifications) storeys[doc.name] = doc.classifications;
  const model = JSON.parse(adapter.store.get('model.json'));
  return { entities, storeys, site: model.site?.classifications ?? null, building: model.building?.classifications ?? null };
}

const fresh = () => memoryAdapter({ 'manifest.json': { project_name: 'C' }, 'model.json': { elements: [] } });

describe('classifications.json cases', () => {
  test.each(cases.map(c => [c.file, c]))('%s', async (_name, c) => {
    const adapter = fresh();
    const res = await importIfcText(readFileSync(`${ROOT}${c.file}`, 'utf8'), adapter, { sourceFile: c.file });
    const got = classified(adapter);
    expect(got.entities).toEqual(c.entities);
    expect(got.storeys).toEqual(c.storeys);
    expect(got.site).toEqual(c.site);
    expect(got.building).toEqual(c.building);
    expect(res.site?.classifications ?? null).toEqual(c.site);
    expect(res.building?.classifications ?? null).toEqual(c.building);
  });
});

describe('round trip', () => {
  test('classification-ifc4.ifc survives an import, an export and an import', async () => {
    const first = fresh();
    await importIfcText(readFileSync(`${ROOT}${FIXTURE}`, 'utf8'), first, { sourceFile: 'a.ifc' });
    // the editor puts the ids on model.json; the test does the same
    const model = JSON.parse(first.store.get('model.json'));
    model.elements = docsIn(first, 'elements').map(d => d.id);
    model.storeys = docsIn(first, 'groups').map(d => d.id);
    first.store.set('model.json', JSON.stringify(model));
    const text = await exportBundleToIfc(first);
    const uri = 'https://uniclass.thenbs.com/taxon/ef_25_10';
    const refs = [...parseStep(text).values()].filter(e => e.type === 'IFCCLASSIFICATIONREFERENCE');
    expect(refs.some(r => r.attrs[0] === uri)).toBe(true);

    const second = fresh();
    await importIfcText(text, second, { sourceFile: 'b.ifc' });
    const want = classified(first);
    expect(Object.keys(want.entities)).toHaveLength(1);
    const got = classified(second);
    const wallOf = a => docsIn(a, 'elements')[0].classifications;
    expect(wallOf(second)).toEqual(wallOf(first));
    expect(got.storeys).toEqual(want.storeys);
    expect(got.site).toEqual(want.site);
    expect(got.building).toEqual(want.building);
    expect(got.site).not.toBeNull();
    expect(got.building).toHaveLength(2);
  });
});

const p = (x, y, z = 0) => ({ x, y, z });
function bundle(wallExtra = {}) {
  return memoryAdapter({
    'manifest.json': { project_name: 'Plain' },
    'model.json': { elements: ['w1'] },
    'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }] },
    'elements/w1.json': { id: 'w1', type: 'Element', description: 'W', ifc_type: 'IfcWall', path_id: 'p1', profile_id: 'pr1', cap_start: 'flat', cap_end: 'flat', ...wallExtra },
    'paths/p1.json': { id: 'p1', type: 'Path', closed: false, segments: [{ type: 'line', start: p(0, 0), end: p(4, 0) }] },
    'profiles/pr1.json': { id: 'pr1', type: 'Profile', width: 0.3, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5,
      assembly: [{ layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.3, function: 'structure' }] },
  });
}
const ofType = (text, type) => [...parseStep(text)].map(([id, e]) => ({ id, ...e })).filter(e => e.type === type);

describe('export', () => {
  test('a bundle with no classifications writes no IFCCLASSIFICATION', async () => {
    const text = await exportBundleToIfc(bundle());
    expect(text).not.toMatch(/IFCCLASSIFICATION/);
    expect(text).not.toMatch(/IFCRELASSOCIATESCLASSIFICATION/);
  });

  test('one classification per system, one reference and association per item', async () => {
    const a = { system: 'S1', identification: 'A', name: 'Alpha', uri: 'https://x/a' };
    const b = { system: 'S1', identification: 'B' };
    const text = await exportBundleToIfc(bundle({ classifications: [a, b, { ...a }, { name: "It's" }] }));
    expect(ofType(text, 'IFCCLASSIFICATION').map(e => e.attrs[3])).toEqual(['S1']);
    const refs = ofType(text, 'IFCCLASSIFICATIONREFERENCE');
    expect(refs.map(r => [r.attrs[0], r.attrs[1], r.attrs[2]])).toEqual([['https://x/a', 'A', 'Alpha'], [null, 'B', null], [null, null, "It's"]]);
    expect(refs[2].attrs[3]).toBeNull();
    expect(ofType(text, 'IFCRELASSOCIATESCLASSIFICATION')).toHaveLength(3);
  });

  test('the Archicad target adds exactly one ARCHICAD association to an entity that already holds one', async () => {
    const held = { system: 'ARCHICAD Classification', identification: 'Wall', name: 'Wall' };
    const text = await exportBundleToIfc(bundle({ classifications: [held] }), { target: 'archicad' });
    const wall = ofType(text, 'IFCWALL')[0];
    const rels = ofType(text, 'IFCRELASSOCIATESCLASSIFICATION').filter(r => r.attrs[4].some(x => x.id === wall.id));
    expect(rels).toHaveLength(1);
    expect(ofType(text, 'IFCCLASSIFICATION')).toHaveLength(1);
    // without the item the target writes its own
    const plain = await exportBundleToIfc(bundle(), { target: 'archicad' });
    expect(ofType(plain, 'IFCRELASSOCIATESCLASSIFICATION')).toHaveLength(1);
  });
});
