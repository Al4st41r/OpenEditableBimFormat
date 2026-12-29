/**
 * ifcAssemblies.test.js — IFC assemblies kept as groups with their parts (#324, rules:
 * docs/plans/2026-12-19-ifc-assemblies.md): the shared fixtures (fixtures/ifc/assemblies.json, also read by
 * ifc-tools/tests/test_ifc_assemblies.py), the import report, the browser exporter and the import -> export ->
 * import round trip.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseStep } from './stepParser.js';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { validateBundle } from '../editor/aiValidate.js';
import { buildFrame, DEFAULT_FRAME_PARAMS } from '../editor/frameGenerator.js';
import { NotFoundError } from '../editor/storageAdapter.js';
import { productAttributes } from './ifcPsets.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SHARED = JSON.parse(readFileSync(`${ROOT}fixtures/ifc/assemblies.json`, 'utf8'));
const BSI = `${ROOT}ifc-tools/tests/fixtures/buildingsmart/ifc4-Building-Architecture.ifc`;

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async readJson(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return JSON.parse(store.get(path)); },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeText(path, text) { store.set(path, text); },
    async writeRaw(path, text) { store.set(path, text); },
    async readText(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return store.get(path); },
  };
}

const fresh = () => memoryAdapter({ 'manifest.json': { project_name: 'A' }, 'model.json': { elements: [] } });

/** Import `text` and list what it wrote in model.json, as the editor does. */
async function imported(text, file = 'a.ifc') {
  const adapter = fresh();
  const res = await importIfcText(text, adapter, { sourceFile: file });
  const model = JSON.parse(adapter.store.get('model.json'));
  adapter.store.set('model.json', JSON.stringify({
    ...model, elements: res.elementIds, slabs: res.slabIds, openings: res.openingIds, objects: res.objectIds, spaces: res.spaceIds,
    storeys: res.storeys.map(s => s.id),
  }));
  return { adapter, res };
}

const docs = (adapter, dir) => [...adapter.store].filter(([k]) => k.startsWith(`${dir}/`)).map(([, v]) => JSON.parse(v));

/** Every group and entity written, by id and by GlobalId. */
function indexOf(adapter) {
  const byId = new Map(), byGid = new Map();
  for (const dir of ['elements', 'slabs', 'objects', 'groups']) {
    for (const d of docs(adapter, dir)) {
      byId.set(d.id, d);
      if (d.provenance?.global_id) byGid.set(d.provenance.global_id, d);
    }
  }
  return { byId, byGid };
}

/** { GlobalId: { ifc_type, name, ifc_predefined_type, storey, properties, children } } of the assembly groups, children as GlobalIds. */
function groupsByGlobalId(adapter) {
  const { byId } = indexOf(adapter);
  const out = {};
  for (const g of docs(adapter, 'groups')) {
    if (g.ifc_type === 'IfcBuildingStorey' || !g.provenance?.global_id) continue;
    const { imported_from_ifc: _, ...properties } = g.properties ?? {};
    out[g.provenance.global_id] = {
      ifc_type: g.ifc_type, name: g.name, ifc_predefined_type: g.ifc_predefined_type, properties,
      storey: g.parent_group_id ? byId.get(g.parent_group_id)?.name : undefined,
      children: g.children.map(c => byId.get(c)?.provenance?.global_id),
    };
  }
  return out;
}

const expectedGroups = (c) => Object.fromEntries(Object.entries(c.groups).map(([gid, g]) => [gid, {
  ifc_type: g.ifc_type, name: g.name, ifc_predefined_type: g.ifc_predefined_type, properties: g.properties, storey: g.storey, children: g.children,
}]));

describe.each(SHARED.cases)('$file', (c) => {
  const text = readFileSync(`${ROOT}${c.file}`, 'utf8');

  it('imports the assembly groups of the shared fixture with their children, storey and properties', async () => {
    const { adapter } = await imported(text, c.file);
    expect(groupsByGlobalId(adapter)).toEqual(expectedGroups(c));
  });

  it('lists the groups in model.json, parents before the groups nested in them, and gives each its provenance', async () => {
    const { adapter, res } = await imported(text, c.file);
    const model = JSON.parse(adapter.store.get('model.json'));
    expect(model.groups).toEqual(res.groupIds);
    expect(res.groupIds).toHaveLength(Object.keys(c.groups).length);
    const order = model.groups.map(id => JSON.parse(adapter.store.get(`groups/${id}.json`)).provenance.global_id);
    expect(order.indexOf('1aDeck0000000000000004')).toBeLessThan(order.indexOf('1aGirder00000000000006'));
    for (const id of model.groups) {
      const g = JSON.parse(adapter.store.get(`groups/${id}.json`));
      expect(g).toMatchObject({ type: 'Group', provenance: { format: 'ifc', file: c.file, ifc_class: g.ifc_type } });
      expect(g.description).toBe(g.name);
    }
  });

  it('reports each whole as imported as a group and each part as its own kind', async () => {
    const { res } = await imported(text, c.file);
    const byGid = Object.fromEntries(res.report.products.map(p => [p.global_id, p]));
    for (const [gid, as] of Object.entries(c.report)) expect(byGid[gid]).toMatchObject({ outcome: 'imported', as });
    for (const [gid, kinds] of Object.entries(c.parts_kind)) {
      expect(byGid[gid].outcome).toBe('imported');
      expect(kinds).toContain(byGid[gid].as);
    }
    const t = res.report.totals;
    expect(t.imported + t.folded + t.skipped).toBe(t.found);
  });

  it('passes the editor validation', async () => {
    const { adapter } = await imported(text, c.file);
    const reader = {
      readJson: (p) => adapter.readJson(p).catch(() => { throw new NotFoundError(p); }),
      readRaw: async (p) => { if (!adapter.store.has(p)) throw new NotFoundError(p); return adapter.store.get(p); },
      async listDir(dir) {
        const names = [...adapter.store.keys()].filter(k => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/')).map(k => k.slice(dir.length + 1));
        if (!names.length) throw new NotFoundError(dir);
        return names;
      },
    };
    const problems = (await validateBundle(reader)).filter(p => ['missing-file', 'storey-missing', 'child-missing'].includes(p.code) && p.path !== 'materials/library.json');
    expect(problems).toEqual([]);
  });

  it('exports each group as one product with no shape, aggregating its parts, which are no longer contained', async () => {
    const { adapter } = await imported(text, c.file);
    const exported = await exportBundleToIfc(adapter);
    const entities = parseStep(exported);
    const byGid = Object.fromEntries([...entities].filter(([, e]) => typeof e.attrs[0] === 'string').map(([id, e]) => [e.attrs[0], { id, ...e }]));
    const contained = new Set();
    const aggregated = new Map();
    for (const [, e] of entities) {
      if (e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') for (const r of e.attrs[4]) contained.add(r.id);
      if (e.type === 'IFCRELAGGREGATES') aggregated.set(e.attrs[4].id, e.attrs[5].map(r => r.id));
    }
    for (const [gid, g] of Object.entries(c.groups)) {
      const whole = byGid[gid];
      expect(whole.type, gid).toBe(g.ifc_type.toUpperCase());
      expect(whole.attrs[2]).toBe(g.name);
      expect(whole.attrs[6], 'no representation').toBeNull();
      expect(aggregated.get(whole.id)).toEqual(g.children.map(ch => byGid[ch].id));
      for (const ch of g.children) expect(contained.has(byGid[ch].id), `${ch} contained`).toBe(false);
      // the tops of the tree are contained in their storey
      const nested = Object.values(c.groups).some(o => o.children.includes(gid));
      expect(contained.has(whole.id), gid).toBe(!nested);
    }
    expect(byGid['1aRoof0000000000000000'].attrs[8]?.value).toBe('GABLE_ROOF');
    expect(byGid['1aDeck0000000000000004'].attrs[9]?.value ?? null).toBe(c.groups['1aDeck0000000000000004'].ifc_predefined_type ?? null);
  });

  it('round-trips the groups and their children by GlobalId', async () => {
    const { adapter } = await imported(text, c.file);
    const first = groupsByGlobalId(adapter);
    const exported = await exportBundleToIfc(adapter);
    const { adapter: again } = await imported(exported, 'again.ifc');
    expect(groupsByGlobalId(again)).toEqual(first);
    expect(Object.keys(first)).toHaveLength(3);
  });
});

describe('a roof made of slabs in the buildingSMART Building-Architecture file', () => {
  it.skipIf(!existsSync(BSI))('is a group of its two slabs; the three IfcSlab are the only slabs', async () => {
    const { adapter, res } = await imported(readFileSync(BSI, 'utf8'), 'ifc4-Building-Architecture.ifc');
    const classes = Object.fromEntries(res.report.classes.map(r => [r.ifc_class, r]));
    expect(classes.IfcRoof.imported).toEqual({ group: 1 });
    expect(classes.IfcRoof.folded).toBe(0);
    expect(classes.IfcSlab.found).toBe(3);
    const roofs = docs(adapter, 'groups').filter(g => g.ifc_type === 'IfcRoof');
    expect(roofs).toHaveLength(1);
    expect(roofs[0].children).toHaveLength(2);
    // no slab or element is the roof itself
    for (const d of [...docs(adapter, 'slabs'), ...docs(adapter, 'elements')]) expect(d.provenance?.ifc_class).not.toBe('IfcRoof');
    expect(docs(adapter, 'slabs').filter(s => s.provenance?.ifc_class === 'IfcSlab').length).toBeLessThanOrEqual(3);
  });
});

describe('model.json groups', () => {
  it('keeps the groups the bundle already lists', async () => {
    const adapter = memoryAdapter({ 'manifest.json': { project_name: 'A' }, 'model.json': { elements: [], groups: ['group-frame'] } });
    const res = await importIfcText(readFileSync(`${ROOT}${SHARED.cases[0].file}`, 'utf8'), adapter);
    const model = JSON.parse(adapter.store.get('model.json'));
    expect(model.groups).toEqual(['group-frame', ...res.groupIds]);
  });

  it('writes the PredefinedType of any element class and leaves out a value outside its enumeration (#357)', async () => {
    const group = (id, ifc_type, ifc_predefined_type) => ({ id, type: 'Group', ifc_type, ifc_predefined_type, name: id, children: [] });
    const adapter = memoryAdapter({
      'manifest.json': { project_name: 'A' },
      'model.json': { elements: [], groups: ['g-rail', 'g-pile', 'g-bad'] },
      'groups/g-rail.json': group('g-rail', 'IfcRailing', 'handrail'),
      'groups/g-pile.json': group('g-pile', 'IfcPile', 'BORED'),
      'groups/g-bad.json': group('g-bad', 'IfcRailing', 'BORED'),
    });
    const products = [...parseStep(await exportBundleToIfc(adapter)).values()];
    const predefined = (name) => {
      const e = products.find(p => p.attrs[2] === name && (p.type === 'IFCRAILING' || p.type === 'IFCPILE'));
      return e.attrs[productAttributes(e.type).predefined]?.value ?? null;
    };
    expect(predefined('g-rail')).toBe('HANDRAIL');
    expect(predefined('g-pile')).toBe('BORED');
    expect(predefined('g-bad')).toBeNull();
  });

  it('exports a group with no ifc_type class as an IfcElementAssembly and skips a storey group and a missing file', async () => {
    const adapter = memoryAdapter({
      'manifest.json': { project_name: 'A' },
      'model.json': { elements: [], groups: ['g-odd', 'storey-x', 'g-none'], storeys: ['storey-x'] },
      'groups/storey-x.json': { id: 'storey-x', type: 'Group', ifc_type: 'IfcBuildingStorey', name: 'X', z_m: 0 },
      'groups/g-odd.json': { id: 'g-odd', type: 'Group', ifc_type: 'IfcWidget', name: 'Odd', children: [] },
    });
    const text = await exportBundleToIfc(adapter);
    const types = [...parseStep(text).values()].map(e => e.type);
    expect(types.filter(t => t === 'IFCELEMENTASSEMBLY')).toHaveLength(1);
    expect(types.filter(t => t === 'IFCRELAGGREGATES').length).toBe(3);   // project > site, site > building, building > storey; none for the empty group
  });
});

describe('the grid frame generator group', () => {
  it('exports as an IfcElementAssembly of its elements and slabs, which are not also contained', async () => {
    const f = buildFrame(DEFAULT_FRAME_PARAMS);
    const adapter = memoryAdapter(Object.fromEntries(f.files.map(x => [x.path, x.data])));
    adapter.store.set('manifest.json', JSON.stringify({ project_name: 'F' }));
    adapter.store.set('model.json', JSON.stringify({ elements: f.elements.map(e => e.id), slabs: f.slabs.map(s => s.id), storeys: f.storeys.map(s => s.id), groups: [f.frameGroup.id] }));
    const entities = parseStep(await exportBundleToIfc(adapter));
    const assembly = [...entities].find(([, e]) => e.type === 'IFCELEMENTASSEMBLY');
    expect(assembly[1].attrs[2]).toBe('Grid frame');
    const rel = [...entities.values()].find(e => e.type === 'IFCRELAGGREGATES' && e.attrs[4].id === assembly[0]);
    expect(rel.attrs[5].length).toBe(f.elements.length + f.slabs.length);
    const contained = new Set([...entities.values()].filter(e => e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE').flatMap(e => e.attrs[4].map(r => r.id)));
    for (const r of rel.attrs[5]) expect(contained.has(r.id)).toBe(false);
    expect(contained.has(assembly[0])).toBe(true);
  });
});
