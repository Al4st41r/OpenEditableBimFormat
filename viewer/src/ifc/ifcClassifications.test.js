/**
 * ifcClassifications.test.js — classification references through the browser IFC importer and exporter (#322),
 * and materials and spatial nodes (#354),
 * against fixtures/ifc/classifications.json (the Python importer is tested against the same file).
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText, mergeHierarchy } from './ifcImporter.js';
import { mergeMaterials } from './ifcClassifications.js';
import { syncHierarchyStoreys } from '../detail/levelResolver.js';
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

/** Every hierarchy node under and including `node`. */
function nodesOf(node) {
  if (!node || typeof node !== 'object') return [];
  return [node, ...(node.children ?? []).flatMap(nodesOf)];
}

const named = list => Object.fromEntries(list.filter(x => x.classifications).map(x => [x.name, x.classifications]));

/** What an import wrote: classifications by GlobalId, storey name, project, node name and material name. */
function classified(adapter, materials = null) {
  const entities = {};
  for (const doc of docsIn(adapter, 'elements', 'slabs', 'objects', 'openings', 'spaces')) {
    const gid = doc.provenance?.global_id;
    if (gid && doc.classifications) entities[gid] = doc.classifications;
  }
  const model = JSON.parse(adapter.store.get('model.json'));
  const [root, ...nodes] = nodesOf(model.hierarchy);
  const library = materials ?? JSON.parse(adapter.store.get('materials/library.json')).materials;
  return {
    entities, storeys: named(docsIn(adapter, 'groups')), project: root.classifications ?? null,
    nodes: named(nodes), materials: named(library),
  };
}

const fresh = () => memoryAdapter({ 'manifest.json': { project_name: 'C' }, 'model.json': { elements: [] } });

/** Import `text` and do what the editor does after it: the ids on model.json, the materials into the library. */
async function load(adapter, text, file = 'a.ifc') {
  const res = await importIfcText(text, adapter, { sourceFile: file });
  const model = JSON.parse(adapter.store.get('model.json'));
  model.elements = docsIn(adapter, 'elements').map(d => d.id);
  model.storeys = docsIn(adapter, 'groups').map(d => d.id);
  adapter.store.set('model.json', JSON.stringify(model));
  const lib = adapter.store.has('materials/library.json') ? JSON.parse(adapter.store.get('materials/library.json')) : { materials: [] };
  mergeMaterials(lib.materials, res.materials);
  adapter.store.set('materials/library.json', JSON.stringify(lib));
  return res;
}

const read = file => readFileSync(`${ROOT}${file}`, 'utf8');

describe('classifications.json cases', () => {
  test.each(cases.map(c => [c.file, c]))('%s', async (_name, c) => {
    const adapter = fresh();
    const res = await importIfcText(read(c.file), adapter, { sourceFile: c.file });
    const got = classified(adapter, res.materials);
    for (const key of ['entities', 'storeys', 'project', 'nodes', 'materials']) expect(got[key]).toEqual(c[key]);
    // storeys keep theirs on the group, and the joined site and building lists are gone
    expect(nodesOf(res.hierarchy).filter(n => n.type === 'Storey' && n.classifications)).toEqual([]);
    const model = JSON.parse(adapter.store.get('model.json'));
    expect([model.site, model.building, res.site, res.building]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

const ofType = (text, type) => [...parseStep(text)].map(([id, e]) => ({ id, ...e })).filter(e => e.type === type);

describe('round trip', () => {
  test.each([FIXTURE, 'fixtures/ifc/classification-ifc2x3.ifc'])('%s survives an import, an export and an import', async (file) => {
    const first = fresh();
    await load(first, read(file));
    const text = await exportBundleToIfc(first);

    const second = fresh();
    await load(second, text, 'b.ifc');
    const want = classified(first);
    const got = classified(second);
    const wallOf = a => docsIn(a, 'elements')[0].classifications;
    expect(wallOf(second)).toEqual(wallOf(first));
    for (const key of ['storeys', 'project', 'nodes', 'materials']) expect(got[key]).toEqual(want[key]);
    expect(Object.keys(want.nodes)).toEqual(['Site', 'Building', 'Plot B']);
    expect(Object.keys(want.materials)).toEqual(['Brick', 'Blockwork']);
  });

  test('two editions of one system stay two IFCCLASSIFICATIONs, a reference shared with materials', async () => {
    const adapter = fresh();
    await load(adapter, read(FIXTURE));
    const text = await exportBundleToIfc(adapter);
    const uniclass = ofType(text, 'IFCCLASSIFICATION').filter(e => e.attrs[3] === 'Uniclass 2015');
    expect(uniclass.map(e => [e.attrs[0], e.attrs[1], e.attrs[2], e.attrs[5]])).toEqual([
      ['NBS', 'v1.33', '2023-07-01', 'https://uniclass.thenbs.com'],
      ['NBS', 'v1.10', '2018-07-01', 'https://uniclass.thenbs.com'],
    ]);
    // one reference per distinct item; every IFCMATERIAL of a library material is classified
    const refs = ofType(text, 'IFCCLASSIFICATIONREFERENCE').map(r => JSON.stringify(r.attrs));
    expect(new Set(refs).size).toBe(refs.length);
    const masonry = ofType(text, 'IFCCLASSIFICATIONREFERENCE').find(r => r.attrs[1] === 'Pr_20_93_52_12');
    const rel = ofType(text, 'IFCEXTERNALREFERENCERELATIONSHIP').find(r => r.attrs[2].id === masonry.id);
    expect(rel.attrs[3].map(r => r.id)).toEqual(ofType(text, 'IFCMATERIAL').map(m => m.id));
  });
});

describe('merging a second file', () => {
  test('node, project and material lists are united, none twice', async () => {
    const adapter = fresh();
    await load(adapter, read(FIXTURE));
    const before = classified(adapter);
    // the same file with other codes for the project, the site and a material
    const other = read(FIXTURE).replace("'PM_10'", "'PM_20'").replace("'SL_90_10'", "'SL_90_20'").replace("'F10'", "'F20'");
    await load(adapter, other, 'b.ifc');
    const after = classified(adapter);
    const codes = list => list.map(i => i.identification);
    expect(codes(after.project)).toEqual(['PM_10', 'PM_20']);
    expect(codes(after.nodes.Site)).toEqual(['SL_90_10', 'SL_90_20']);
    expect(after.nodes.Building).toEqual(before.nodes.Building);
    expect(codes(after.materials.Brick)).toEqual(['Pr_20_93_52_12', 'Pr_20_93', 'F10', 'F20']);
    expect(after.materials.Blockwork).toEqual(before.materials.Blockwork);
  });

  test('mergeHierarchy keeps what a node holds when the import has none', () => {
    const list = [{ identification: 'A' }];
    const node = extra => ({ type: 'Project', id: 'project-root', children: [{ type: 'Site', id: 's', children: [], ...extra }], ...extra });
    const merged = mergeHierarchy(node({ classifications: list }), node());
    expect(merged.classifications).toEqual(list);
    expect(merged.children[0].classifications).toEqual(list);
    const synced = syncHierarchyStoreys(merged, [{ id: 'l0', z_m: 0 }]);
    expect(synced.classifications).toEqual(list);
    expect(synced.children[0].classifications).toEqual(list);
  });

  test('mergeMaterials adds new materials and unites the lists of those the library has', () => {
    const a = { identification: 'A' }, b = { system: 'S', system_edition: '1' }, c = { system: 'S', system_edition: '2' };
    const lib = [{ id: 'm', name: 'Mine', classifications: [a, b] }, { id: 'n', name: 'N' }];
    mergeMaterials(lib, [{ id: 'm', name: 'Theirs', classifications: [{ ...b }, c] }, { id: 'n', name: 'N' }, { id: 'o', name: 'O' }]);
    expect(lib).toEqual([{ id: 'm', name: 'Mine', classifications: [a, b, c] }, { id: 'n', name: 'N' }, { id: 'o', name: 'O' }]);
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
describe('export', () => {
  test('a bundle with no classifications writes no IFCCLASSIFICATION', async () => {
    const text = await exportBundleToIfc(bundle());
    expect(text).not.toMatch(/IFCCLASSIFICATION/);
    expect(text).not.toMatch(/IFCRELASSOCIATESCLASSIFICATION/);
    expect(text).not.toMatch(/IFCEXTERNALREFERENCERELATIONSHIP/);
  });

  test('the site and building lists of an older bundle go on the first site and building', async () => {
    const adapter = bundle();
    adapter.store.set('model.json', JSON.stringify({
      elements: ['w1'], site: { classifications: [{ identification: 'OLD-S' }] }, building: { classifications: [{ identification: 'OLD-B' }] },
    }));
    const text = await exportBundleToIfc(adapter);
    const carrier = code => {
      const ref = ofType(text, 'IFCCLASSIFICATIONREFERENCE').find(r => r.attrs[1] === code);
      const rel = ofType(text, 'IFCRELASSOCIATESCLASSIFICATION').find(r => r.attrs[5].id === ref.id);
      return rel.attrs[4].map(x => x.id);
    };
    expect(carrier('OLD-S')).toEqual(ofType(text, 'IFCSITE').map(e => e.id));
    expect(carrier('OLD-B')).toEqual(ofType(text, 'IFCBUILDING').map(e => e.id));
  });

  test('system_ fields without a system are ignored', async () => {
    const text = await exportBundleToIfc(bundle({ classifications: [{ system_edition: '1', identification: 'A' }] }));
    expect(ofType(text, 'IFCCLASSIFICATION')).toHaveLength(0);
    expect(ofType(text, 'IFCCLASSIFICATIONREFERENCE')).toHaveLength(1);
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
