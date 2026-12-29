/**
 * ifcGroups.test.js — IFC groups and systems kept as groups with their members (#325, rules:
 * docs/plans/2026-12-20-ifc-groups.md): the shared fixtures (fixtures/ifc/groups.json, also read by
 * ifc-tools/tests/test_ifc_groups.py), the import report, the editor validation, the browser exporter, the import ->
 * export -> import round trip and the buildingSMART Building files.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseStep } from './stepParser.js';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { ifc4GroupClass, isGroupFamily } from './ifcGroups.js';
import { validateBundle } from '../editor/aiValidate.js';
import { NotFoundError } from '../editor/storageAdapter.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SHARED = JSON.parse(readFileSync(`${ROOT}fixtures/ifc/groups.json`, 'utf8'));
const BSI = `${ROOT}ifc-tools/tests/fixtures/buildingsmart/`;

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

/** Every entity and group written, by id. */
function byIdOf(adapter) {
  const byId = new Map();
  for (const dir of ['elements', 'slabs', 'objects', 'openings', 'spaces', 'groups']) for (const d of docs(adapter, dir)) byId.set(d.id, d);
  return byId;
}

/** { GlobalId: { ifc_type, name, ifc_predefined_type, properties, children, parent } } of the IFC groups, children as GlobalIds. */
function groupsByGlobalId(adapter) {
  const byId = byIdOf(adapter);
  const out = {};
  for (const g of docs(adapter, 'groups')) {
    if (!isGroupFamily(g.ifc_type) || !g.provenance?.global_id) continue;
    const { imported_from_ifc: _, ...properties } = g.properties ?? {};
    out[g.provenance.global_id] = {
      ifc_type: g.ifc_type, name: g.name, ifc_predefined_type: g.ifc_predefined_type, properties,
      children: g.children.map(c => byId.get(c)?.provenance?.global_id), parent: g.parent_group_id,
    };
  }
  return out;
}

const expectedGroups = (c) => Object.fromEntries(Object.entries(c.groups).map(([gid, g]) => [gid, {
  ifc_type: g.ifc_type, name: g.name, ifc_predefined_type: g.ifc_predefined_type, properties: g.properties, children: g.children, parent: undefined,
}]));

/** The editor validation's reader over a memory adapter. */
const readerOf = (adapter) => ({
  readJson: (p) => adapter.readJson(p).catch(() => { throw new NotFoundError(p); }),
  readRaw: async (p) => { if (!adapter.store.has(p)) throw new NotFoundError(p); return adapter.store.get(p); },
  async listDir(dir) {
    const names = [...adapter.store.keys()].filter(k => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/')).map(k => k.slice(dir.length + 1));
    if (!names.length) throw new NotFoundError(dir);
    return names;
  },
});

describe.each(SHARED.cases)('$file', (c) => {
  const text = readFileSync(`${ROOT}${c.file}`, 'utf8');

  it('imports the groups of the shared fixture with their members, properties and no parent group', async () => {
    const { adapter } = await imported(text, c.file);
    expect(groupsByGlobalId(adapter)).toEqual(expectedGroups(c));
  });

  it('lists the groups in model.json in file order, each with its provenance and description', async () => {
    const { adapter, res } = await imported(text, c.file);
    const model = JSON.parse(adapter.store.get('model.json'));
    expect(model.groups).toEqual(res.groupIds);
    const order = model.groups.map(id => JSON.parse(adapter.store.get(`groups/${id}.json`)).provenance.global_id);
    expect(order).toEqual(['1aZone0000000000000000', '1aFlueSystem0000000000', '1aServices000000000000']);
    for (const id of model.groups) {
      const g = JSON.parse(adapter.store.get(`groups/${id}.json`));
      expect(g).toMatchObject({ $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', type: 'Group', provenance: { format: 'ifc', file: c.file, ifc_class: g.ifc_type } });
      expect(g.description).toBe(g.name);
    }
  });

  it('keeps ifc_long_name and the other reserved keys out of ifc/mapping.json', async () => {
    const { adapter } = await imported(text, c.file);
    const mapping = adapter.store.has('ifc/mapping.json') ? JSON.parse(adapter.store.get('ifc/mapping.json')) : {};
    for (const key of ['ifc_long_name', 'ifc_description', 'ifc_object_type']) expect(mapping.property_sets ?? {}).not.toHaveProperty(key);
    expect(mapping.property_sets?.reference).toEqual({ pset: 'Fixture_SystemCommon', name: 'Reference' });
  });

  it('reports each group as imported as a group, with its members found and kept, apart from the products', async () => {
    const { res } = await imported(text, c.file);
    const byGid = Object.fromEntries(res.report.groups.map(p => [p.global_id, p]));
    for (const [gid, as] of Object.entries(c.report)) {
      const [found, kept] = c.groups[gid].members;
      expect(byGid[gid]).toMatchObject({ outcome: 'imported', as, ifc_class: c.groups[gid].ifc_type, members: [found, kept], note: `${kept} of ${found} members kept` });
      expect(res.groupIds).toContain(byGid[gid].id);
    }
    const t = res.report.totals;
    expect(t.groups).toBe(Object.keys(c.groups).length);
    expect(t.imported + t.folded + t.skipped).toBe(t.found);
    expect(res.report.products).toHaveLength(t.found);
    expect(res.report.products.some(p => p.as === 'group')).toBe(false);
    const rows = Object.fromEntries(res.report.classes.map(r => [r.ifc_class, r]));
    expect(rows.IfcGroup).toMatchObject({ found: 1, imported: { group: 1 } });
    expect(rows.IfcZone).toMatchObject({ found: 1, imported: { group: 1 } });
  });

  it('passes the editor validation', async () => {
    const { adapter } = await imported(text, c.file);
    const problems = (await validateBundle(readerOf(adapter)))
      .filter(p => ['missing-file', 'storey-missing', 'child-missing'].includes(p.code) && p.path !== 'materials/library.json');
    expect(problems).toEqual([]);
  });

  it('exports each group as its IFC4 class with no placement, and one IfcRelAssignsToGroup of its children', async () => {
    const { adapter } = await imported(text, c.file);
    const entities = parseStep(await exportBundleToIfc(adapter));
    const byGid = Object.fromEntries([...entities].filter(([, e]) => typeof e.attrs[0] === 'string').map(([id, e]) => [e.attrs[0], { id, ...e }]));
    const assigned = new Map();
    for (const [, e] of entities) if (e.type === 'IFCRELASSIGNSTOGROUP') assigned.set(e.attrs[6].id, e.attrs[4].map(r => r.id));
    const contained = new Set([...entities.values()].filter(e => e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE').flatMap(e => e.attrs[4].map(r => r.id)));
    for (const [gid, g] of Object.entries(c.groups)) {
      const e = byGid[gid];
      expect(e.type, gid).toBe(ifc4GroupClass(g.ifc_type).name.toUpperCase());
      expect(e.attrs[2]).toBe(g.name);
      expect(e.attrs[3] ?? undefined).toBe(g.properties.ifc_description);
      expect(e.attrs[4] ?? undefined).toBe(g.properties.ifc_object_type);
      expect(assigned.get(e.id)).toEqual(g.children.map(ch => byGid[ch].id));
      expect(contained.has(e.id)).toBe(false);
      expect([...entities.values()].some(r => r.type === 'IFCELEMENTASSEMBLY')).toBe(false);
    }
    const zone = byGid['1aZone0000000000000000'];
    expect(zone.attrs).toHaveLength(6);
    expect(zone.attrs[5] ?? undefined).toBe(c.groups['1aZone0000000000000000'].properties.ifc_long_name);
    const system = byGid['1aFlueSystem0000000000'];
    if (system.type === 'IFCDISTRIBUTIONSYSTEM') {
      expect(system.attrs).toHaveLength(7);
      expect(system.attrs[5]).toBe('Flue');
      expect(system.attrs[6]).toEqual({ type: 'enum', value: 'EXHAUST' });
    } else {
      expect(system.attrs).toHaveLength(5);
    }
    // the system's property set and its OEBF id; no property set carries the reserved keys
    const props = [...entities.values()].filter(e => e.type === 'IFCPROPERTYSINGLEVALUE').map(e => e.attrs[0]);
    expect(props).toContain('Reference');
    for (const k of ['ifc_long_name', 'ifc_description', 'ifc_object_type']) expect(props).not.toContain(k);
    const ids = [...entities.values()].filter(e => e.type === 'IFCRELDEFINESBYPROPERTIES' && e.attrs[4].some(r => r.id === system.id));
    expect(ids.length).toBeGreaterThanOrEqual(2);
  });

  it('round-trips the groups and their children by GlobalId, with the same OEBF ids', async () => {
    const { adapter, res } = await imported(text, c.file);
    const first = groupsByGlobalId(adapter);
    const { adapter: again, res: res2 } = await imported(await exportBundleToIfc(adapter), 'again.ifc');
    // the zone's two spaces stand in no walls: exported with no body, their seeds come back from the placement (#358)
    expect(groupsByGlobalId(again)).toEqual(first);
    expect(res2.groupIds).toEqual(res.groupIds);
    expect(Object.keys(first)).toHaveLength(3);
  });
});

describe('export of group-family classes', () => {
  const bundle = (groups) => memoryAdapter({
    'manifest.json': { project_name: 'A' },
    'model.json': { elements: [], groups: Object.keys(groups) },
    ...Object.fromEntries(Object.entries(groups).map(([id, g]) => [`groups/${id}.json`, { id, type: 'Group', children: [], ...g }])),
  });

  it('maps IfcBuiltSystem, IfcElectricalCircuit and IfcCondition, and drops a predefined type outside the enumeration', async () => {
    const adapter = bundle({
      'g-built': { ifc_type: 'IfcBuiltSystem', name: 'Shell', ifc_predefined_type: 'OUTERSHELL', properties: { ifc_long_name: 'Outer shell' } },
      'g-circuit': { ifc_type: 'IfcElectricalCircuit', name: 'Ring' },
      'g-cond': { ifc_type: 'IfcCondition', name: 'Survey' },
      'g-dist': { ifc_type: 'IfcDistributionSystem', name: 'Odd', ifc_predefined_type: 'NOT_A_VALUE' },
      'g-outer': { ifc_type: 'IfcGroup', name: 'All', children: ['g-later', 'g-built'] },
      'g-later': { ifc_type: 'IfcZone', name: 'Later' },
    });
    const entities = [...parseStep(await exportBundleToIfc(adapter)).entries()];
    const named = (n) => entities.find(([, e]) => e.attrs[2] === n);
    expect(named('Shell')[1]).toMatchObject({ type: 'IFCBUILDINGSYSTEM' });
    expect(named('Shell')[1].attrs[5]).toEqual({ type: 'enum', value: 'OUTERSHELL' });
    expect(named('Shell')[1].attrs[6]).toBe('Outer shell');
    expect(named('Ring')[1].type).toBe('IFCDISTRIBUTIONCIRCUIT');
    expect(named('Survey')[1].type).toBe('IFCGROUP');
    expect(named('Odd')[1].attrs[6]).toBeNull();
    // a group may hold one written after it; an empty group has no relation
    const rels = entities.filter(([, e]) => e.type === 'IFCRELASSIGNSTOGROUP').map(([, e]) => e);
    expect(rels).toHaveLength(1);
    expect(rels[0].attrs[6].id).toBe(named('All')[0]);
    expect(rels[0].attrs[4].map(r => r.id)).toEqual([named('Later')[0], named('Shell')[0]]);
  });
});

describe('the buildingSMART Building files', () => {
  const cases = [
    ['ifc4-Building-Architecture.ifc', 'IfcZone', 'house - living space', 2],
    ['ifc2x3-Building-Architecture.ifc', 'IfcZone', 'house - living space', 2],
    ['ifc4x3-Building-Architecture.ifc', 'IfcZone', 'house - living space', 2],
    ['ifc4-Building-Hvac.ifc', 'IfcDistributionSystem', 'house - chimney flue', 3],
    ['ifc2x3-Building-Hvac.ifc', 'IfcSystem', 'house - chimney flue', 3],
    ['ifc4x3-Building-Hvac.ifc', 'IfcDistributionSystem', 'house - chimney flue', 3],
  ];
  it.each(cases)('%s keeps the %s "%s" with its %i members', async (file, cls, name, n) => {
    if (!existsSync(`${BSI}${file}`)) return;
    const { adapter, res } = await imported(readFileSync(`${BSI}${file}`, 'utf8'), file);
    const groups = docs(adapter, 'groups').filter(g => g.ifc_type === cls);
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe(name);
    expect(groups[0].children).toHaveLength(n);
    expect(groups[0].parent_group_id).toBeUndefined();
    const byId = byIdOf(adapter);
    for (const ch of groups[0].children) expect(byId.has(ch), ch).toBe(true);
    if (cls === 'IfcZone') for (const ch of groups[0].children) expect(byId.get(ch).type).toBe('Space');
    expect(res.groupIds).toContain(groups[0].id);
    expect(res.report.groups.find(g => g.id === groups[0].id)).toMatchObject({ outcome: 'imported', as: 'group', note: `${n} of ${n} members kept` });
  });

  it.each(cases.filter(([file]) => file.includes('Architecture')))('%s keeps both zone members through export and re-import', async (file) => {
    if (!existsSync(`${BSI}${file}`)) return;
    const { adapter } = await imported(readFileSync(`${BSI}${file}`, 'utf8'), file);
    const zones = (a) => Object.fromEntries(Object.entries(groupsByGlobalId(a)).filter(([, g]) => g.ifc_type === 'IfcZone'));
    const first = zones(adapter);
    const { adapter: again } = await imported(await exportBundleToIfc(adapter), 'again.ifc');
    expect(Object.values(first).map(g => g.children.length)).toEqual([2]);
    expect(zones(again)).toEqual(first);
  });
});
