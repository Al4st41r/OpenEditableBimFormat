/**
 * ifcSpatial326.test.js — the IFC spatial hierarchy (#326, docs/plans/2026-12-20-spatial-hierarchy-326.md): the
 * browser importer keeps the sites, buildings, facilities and facility parts as model.json hierarchy nodes; the browser
 * exporter writes them back as nested IfcSite / IfcBuilding entities (a facility as an IfcBuilding with ObjectType its
 * class); the editor validation accepts a group in a spatial container.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { parseStep } from './stepParser.js';
import { validateBundle } from '../editor/aiValidate.js';
import { NotFoundError } from '../editor/storageAdapter.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SIMPLE_SCENE = readFileSync(`${ROOT}ifc-tools/tests/fixtures/buildingsmart/ifc4-Building-Architecture.ifc`, 'utf8');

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
const read = (a, path) => JSON.parse(a.store.get(path));

/** Import `text` into a fresh bundle and list what it wrote in model.json, as the editor does. */
async function imported(text, file = 'a.ifc') {
  const adapter = memoryAdapter({ 'manifest.json': { project_name: 'A' }, 'model.json': { elements: [] } });
  const res = await importIfcText(text, adapter, { sourceFile: file });
  const model = read(adapter, 'model.json');
  adapter.store.set('model.json', JSON.stringify({
    ...model, elements: res.elementIds, slabs: res.slabIds, openings: res.openingIds, objects: res.objectIds,
    spaces: res.spaceIds, storeys: res.storeys.map(s => s.id),
  }));
  return { adapter, res, model: read(adapter, 'model.json') };
}

/** The hierarchy's nodes as [depth, type, id, name, ifc_type], depth first; product ids left out. */
function outline(node, depth = 0, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push([depth, node.type, node.id, node.name, node.ifc_type]);
  for (const child of node.children ?? []) outline(child, depth + 1, out);
  return out;
}

/** { node id: node } of every node of the hierarchy. */
function nodesById(node, out = {}) {
  if (!node || typeof node !== 'object') return out;
  out[node.id] = node;
  for (const child of node.children ?? []) nodesById(child, out);
  return out;
}

/** The editor validation's reader over a memory adapter. */
const readerOf = (adapter) => ({
  readJson: (p) => adapter.readJson(p).catch(() => { throw new NotFoundError(p); }),
  readRaw: async (p) => { if (!adapter.store.has(p)) throw new NotFoundError(p); return adapter.store.get(p); },
  async listDir(dir) {
    const names = [...adapter.store.keys()].filter(k => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/'))
      .map(k => k.slice(dir.length + 1));
    if (!names.length) throw new NotFoundError(dir);
    return names;
  },
});

// IfcSite > IfcBridge > IfcBridgePart (IFC4X3), with one wall contained in the bridge part
const BRIDGE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('bridge.ifc','2026-12-20T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('1bProject0000000000000',$,'Bridge project',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCLOCALPLACEMENT($,#5);
#10=IFCSITE('1bSite000000000000000a',$,'River site',$,$,#6,$,$,.ELEMENT.,$,$,$,$,$);
#11=IFCBRIDGE('1bBridge00000000000000',$,'Footbridge',$,$,#6,$,$,.ELEMENT.,$,$,$);
#12=IFCBRIDGEPART('1bBridgePart0000000000',$,'Deck',$,$,#6,$,$,.PARTIAL.,$,$);
#20=IFCRELAGGREGATES('1bAgg00000000000000001',$,$,$,#1,(#10));
#21=IFCRELAGGREGATES('1bAgg00000000000000002',$,$,$,#10,(#11));
#22=IFCRELAGGREGATES('1bAgg00000000000000003',$,$,$,#11,(#12));
#30=IFCWALL('1bWall0000000000000000',$,'Parapet',$,$,$,$,$,$);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('1bContain0000000000000',$,$,$,(#30),#12);
ENDSEC;
END-ISO-10303-21;
`;

describe('Simple-Scene spatial hierarchy (#326)', () => {
  it('keeps Project > Site > Site > Building > Storey with names, ifc_type and GlobalIds', async () => {
    const { model } = await imported(SIMPLE_SCENE, 'ifc4-Building-Architecture.ifc');
    const h = model.hierarchy;
    expect(h).toMatchObject({ type: 'Project', id: 'project-root' });
    expect(outline(h).slice(1)).toEqual([
      [1, 'Site', 'site-environment-site', 'environment - site', 'IfcSite'],
      [2, 'Site', 'site-house-site', 'house - site', 'IfcSite'],
      [3, 'Building', 'building-single-family-house', 'Single-family house', 'IfcBuilding'],
      [4, 'Storey', 'storey-00-groundfloor', '00 groundfloor', 'IfcBuildingStorey'],
    ]);
    const nodes = nodesById(h);
    for (const id of ['site-environment-site', 'site-house-site', 'building-single-family-house', 'storey-00-groundfloor']) {
      expect(nodes[id].global_id).toMatch(/^[0-9A-Za-z_$]{22}$/);
      expect(nodes[id].description).toBe(nodes[id].name);
    }
    expect(model.hierarchy.children.some(c => c === 'site-main' || c?.id === 'site-main')).toBe(false);
  });

  it('round-trips the hierarchy through the browser exporter with the same ids, names and GlobalIds', async () => {
    const { adapter, model } = await imported(SIMPLE_SCENE, 'ifc4-Building-Architecture.ifc');
    const text = await exportBundleToIfc(adapter);
    const sites = [...parseStep(text).values()].filter(e => e.type === 'IFCSITE');
    expect(sites.map(e => e.attrs[2])).toEqual(['environment - site', 'house - site']);
    const { model: again } = await imported(text, 'again.ifc');
    const strip = (node) => {
      const { type, id, name, ifc_type, global_id } = node;
      return { type, id, name, ifc_type, global_id };
    };
    const before = Object.values(nodesById(model.hierarchy)).filter(n => n.type !== 'Project').map(strip);
    const after = Object.values(nodesById(again.hierarchy)).filter(n => n.type !== 'Project').map(strip);
    expect(after).toEqual(before);
    // the roof parts contained in the house site stay in its container group
    const roof = nodesById(model.hierarchy)['site-house-site'].children.filter(c => typeof c === 'string');
    expect(roof.length).toBeGreaterThan(0);
    expect(nodesById(again.hierarchy)['site-house-site'].children.filter(c => typeof c === 'string').length).toBe(roof.length);
  });
});

describe('facilities and facility parts (#326)', () => {
  it('imports IfcBridge and IfcBridgePart as Facility and FacilityPart nodes, the wall in the part\'s container group', async () => {
    const { adapter, res, model } = await imported(BRIDGE, 'bridge.ifc');
    expect(outline(model.hierarchy).slice(1)).toEqual([
      [1, 'Site', 'site-river-site', 'River site', 'IfcSite'],
      [2, 'Facility', 'facility-footbridge', 'Footbridge', 'IfcBridge'],
      [3, 'FacilityPart', 'facility-part-deck', 'Deck', 'IfcBridgePart'],
    ]);
    const nodes = nodesById(model.hierarchy);
    expect(nodes['facility-footbridge'].global_id).toBe('1bBridge00000000000000');
    expect(nodes['facility-part-deck'].global_id).toBe('1bBridgePart0000000000');
    expect(res.containerIds).toEqual(['facility-part-deck']);
    expect(model.groups).toContain('facility-part-deck');
    expect(read(adapter, 'groups/facility-part-deck.json')).toMatchObject({
      id: 'facility-part-deck', type: 'Group', ifc_type: 'IfcBridgePart', name: 'Deck' });
    const [wallId] = res.elementIds;
    expect(read(adapter, `elements/${wallId}.json`).parent_group_id).toBe('facility-part-deck');
    expect(nodes['facility-part-deck'].children).toEqual([wallId]);
  });

  it('exports a facility as an IfcBuilding with ObjectType its class, a part as PARTIAL, nested by IfcRelAggregates', async () => {
    const { adapter } = await imported(BRIDGE, 'bridge.ifc');
    const entities = parseStep(await exportBundleToIfc(adapter));
    const all = [...entities].map(([id, e]) => ({ ...e, id }));
    const site = all.find(e => e.type === 'IFCSITE');
    const buildings = all.filter(e => e.type === 'IFCBUILDING');
    expect(buildings.map(e => [e.attrs[0], e.attrs[2], e.attrs[4], e.attrs[8]?.value])).toEqual([
      ['1bBridge00000000000000', 'Footbridge', 'IfcBridge', 'ELEMENT'],
      ['1bBridgePart0000000000', 'Deck', 'IfcBridgePart', 'PARTIAL'],
    ]);
    expect([site.attrs[0], site.attrs[2]]).toEqual(['1bSite000000000000000a', 'River site']);
    const aggs = all.filter(e => e.type === 'IFCRELAGGREGATES').map(e => [e.attrs[4].id, e.attrs[5].map(r => r.id)]);
    expect(aggs).toContainEqual([site.id, [buildings[0].id]]);
    expect(aggs).toContainEqual([buildings[0].id, [buildings[1].id]]);   // the part only: no default storey (#359)
    expect(all.filter(e => e.type === 'IFCBUILDINGSTOREY')).toEqual([]);
    // the wall is contained in the bridge part; no assembly or group is made of the container group
    const wall = all.find(e => e.type === 'IFCWALL');
    const rel = all.find(e => e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE' && e.attrs[4].some(r => r.id === wall.id));
    expect(rel.attrs[5].id).toBe(buildings[1].id);
    expect(all.filter(e => e.type === 'IFCELEMENTASSEMBLY')).toEqual([]);
  });

  it('re-imports the export with the same nodes, ifc_type, GlobalIds and the wall in the facility part', async () => {
    const { adapter, model } = await imported(BRIDGE, 'bridge.ifc');
    const { adapter: again, res, model: model2 } = await imported(await exportBundleToIfc(adapter), 'again.ifc');
    const strip = (n) => [n.type, n.id, n.name, n.ifc_type, n.global_id];
    const keep = (h) => Object.values(nodesById(h)).filter(n => n.type !== 'Project').map(strip);
    expect(keep(model2.hierarchy)).toEqual(keep(model.hierarchy));
    expect(model2.storeys).toEqual([]);
    const [wallId] = res.elementIds;
    expect(read(again, `elements/${wallId}.json`)).toMatchObject({
      parent_group_id: 'facility-part-deck', provenance: { global_id: '1bWall0000000000000000' } });
  });

  /** The export's entities with their ids, and the id of the spatial element containing product `p`. */
  const exportedEntities = async (adapter) => {
    const all = [...parseStep(await exportBundleToIfc(adapter))].map(([id, e]) => ({ ...e, id }));
    const containerOf = (p) => all.find(e => e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE'
      && e.attrs[4].some(r => r.id === p.id))?.attrs[5].id;
    return { all, containerOf, of: (type) => all.filter(e => e.type === type) };
  };

  /** Takes element `id` out of its container group and hierarchy node. */
  const loosen = (adapter, id) => {
    const element = read(adapter, `elements/${id}.json`);
    delete element.parent_group_id;
    adapter.store.set(`elements/${id}.json`, JSON.stringify(element));
    const model = read(adapter, 'model.json');
    for (const node of Object.values(nodesById(model.hierarchy))) {
      if (node.children) node.children = node.children.filter(c => c !== id);
    }
    adapter.store.set('model.json', JSON.stringify(model));
  };

  it('with no storeys, contains a loose element in the first facility (#359)', async () => {
    const { adapter, res } = await imported(BRIDGE, 'bridge.ifc');
    loosen(adapter, res.elementIds[0]);
    const { of, containerOf } = await exportedEntities(adapter);
    expect(containerOf(of('IFCWALL')[0])).toBe(of('IFCBUILDING')[0].id);
    expect(of('IFCBUILDING')[0].attrs[2]).toBe('Footbridge');
    expect(of('IFCBUILDINGSTOREY')).toEqual([]);
  });

  const wall = (id, extra) => ({ id, type: 'Element', description: id, ifc_type: 'IfcWall', path_id: 'path-1',
    profile_id: null, ...extra });
  /** A bundle of one named site "Yard" holding wall w-site, with wall w-loose in no node. `model` and `files` add to it. */
  const yard = ({ children = [], model = {}, files = {} } = {}) => memoryAdapter({
    'manifest.json': { project_name: 'A' },
    'model.json': { elements: ['w-site', 'w-loose'], hierarchy: { type: 'Project', id: 'p', children: [
      { type: 'Site', id: 'site-yard', name: 'Yard', children: ['w-site', ...children] }] }, ...model },
    'elements/w-site.json': wall('w-site', { parent_group_id: 'site-yard' }),
    'elements/w-loose.json': wall('w-loose'),
    'paths/path-1.json': { id: 'path-1', type: 'Path', closed: false,
      segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 } }] },
    ...files,
  });
  const wallContainers = ({ of, containerOf }) => Object.fromEntries(of('IFCWALL').map(e => [e.attrs[2], containerOf(e)]));
  const aggregations = ({ of }) => of('IFCRELAGGREGATES').map(e => [e.attrs[4].id, e.attrs[5].map(r => r.id)]);

  it('with one named site, no building and no storeys, contains a loose element in the IfcSite (#387)', async () => {
    const out = await exportedEntities(yard());
    const site = out.of('IFCSITE')[0].id;
    expect(wallContainers(out)).toEqual({ 'w-site': site, 'w-loose': site });
    expect(out.of('IFCBUILDING')).toEqual([]);
    expect(out.of('IFCBUILDINGSTOREY')).toEqual([]);
  });

  it('re-imports an export of named sites only with no Building node (#387)', async () => {
    const { model } = await imported(await exportBundleToIfc(yard()), 'again.ifc');
    const types = outline(model.hierarchy).map(n => n[1]);
    expect(types).toContain('Site');
    expect(types).not.toContain('Building');
  });

  it('with named sites only, puts a loose assembly and a space in the site (#387)', async () => {
    const adapter = yard({
      model: { elements: ['w-site', 'w-loose'], groups: ['group-rail'], spaces: ['space-a'] },
      files: {
        'groups/group-rail.json': {
          id: 'group-rail', type: 'Group', ifc_type: 'IfcElementAssembly', name: 'Rail', children: ['w-loose'] },
        'spaces/space-a.json': {
          id: 'space-a', type: 'Space', name: 'Bay', storey_id: 'storey-none', seed: { x: 1, y: 1 } },
      },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await exportedEntities(adapter);
    const site = out.of('IFCSITE')[0].id;
    const [assembly] = out.of('IFCELEMENTASSEMBLY'), [space] = out.of('IFCSPACE');
    expect(out.containerOf(assembly)).toBe(site);
    expect(aggregations(out)).toContainEqual([site, [space.id]]);
    expect(out.of('IFCBUILDING')).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the space is placed in the first site'));
    warn.mockRestore();
  });

  it('with named sites only, aggregates a storey of the site by it, with no building (#387)', async () => {
    const out = await exportedEntities(yard({
      children: [{ type: 'Storey', id: 'storey-gf', description: 'Ground', elevation: 0, children: [] }] }));
    const site = out.of('IFCSITE')[0].id;
    const [storey] = out.of('IFCBUILDINGSTOREY');
    expect(out.of('IFCBUILDING')).toEqual([]);
    expect(aggregations(out)).toContainEqual([site, [storey.id]]);
    expect(wallContainers(out)).toEqual({ 'w-site': site, 'w-loose': storey.id });
  });

  it('still writes a building for a storey with no parent node (#387)', async () => {
    const out = await exportedEntities(yard({
      model: { storeys: ['storey-ed'] },
      files: { 'groups/storey-ed.json': {
        id: 'storey-ed', type: 'Group', ifc_type: 'IfcBuildingStorey', name: 'First', z_m: 3 } },
    }));
    const [building] = out.of('IFCBUILDING');
    expect(building.attrs[2]).toBe('Building');
    expect(aggregations(out)).toContainEqual([out.of('IFCSITE')[0].id, [building.id]]);
    expect(aggregations(out)).toContainEqual([building.id, [out.of('IFCBUILDINGSTOREY')[0].id]]);
  });

  it('still writes a building for an unnamed Building node under the site (#387)', async () => {
    const out = await exportedEntities(yard({ children: [{ type: 'Building', id: 'building-main', children: [] }] }));
    const [building] = out.of('IFCBUILDING');
    expect(building.attrs[2]).toBe('Building');
    expect(wallContainers(out)['w-loose']).toBe(building.id);
  });

  it('still writes a building to carry model.building.classifications (#387)', async () => {
    const out = await exportedEntities(yard({ model: { building: { classifications: [
      { system: 'Uniclass', code: 'En_45', name: 'Residential' }] } } }));
    const [building] = out.of('IFCBUILDING');
    const rels = out.of('IFCRELASSOCIATESCLASSIFICATION');
    expect(rels.map(e => e.attrs[4].map(r => r.id))).toEqual([[building.id]]);
  });

  it('with no storeys, exports an assembly and a space, both in the first facility (#359)', async () => {
    const { adapter, res, model } = await imported(BRIDGE, 'bridge.ifc');
    const [wallId] = res.elementIds;
    loosen(adapter, wallId);
    adapter.store.set('groups/group-rail.json', JSON.stringify({
      id: 'group-rail', type: 'Group', ifc_type: 'IfcElementAssembly', name: 'Rail', children: [wallId] }));
    adapter.store.set('spaces/space-a.json', JSON.stringify({
      id: 'space-a', type: 'Space', name: 'Bay', storey_id: 'storey-none', seed: { x: 1, y: 1 } }));
    const now = read(adapter, 'model.json');
    adapter.store.set('model.json', JSON.stringify({ ...now, groups: [...model.groups, 'group-rail'], spaces: ['space-a'] }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { of, containerOf } = await exportedEntities(adapter);
    const facility = of('IFCBUILDING')[0].id;
    const [assembly] = of('IFCELEMENTASSEMBLY'), [space] = of('IFCSPACE');
    expect(containerOf(assembly)).toBe(facility);
    const aggs = of('IFCRELAGGREGATES').map(e => [e.attrs[4].id, e.attrs[5].map(r => r.id)]);
    expect(aggs).toContainEqual([assembly.id, [of('IFCWALL')[0].id]]);
    expect(aggs).toContainEqual([facility, [space.id]]);
    expect(of('IFCBUILDINGSTOREY')).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the space is placed in the first building'));
    warn.mockRestore();
  });

  it('exports a bundle with no named nodes as one IfcSite "Site" and one IfcBuilding "Building"', async () => {
    const adapter = memoryAdapter({
      'manifest.json': { project_name: 'A' },
      'model.json': { elements: [], hierarchy: { type: 'Project', id: 'project-root', children: [
        { type: 'Site', id: 'site-main', children: [{ type: 'Building', id: 'building-main', children: [
          { type: 'Storey', id: 'storey-gf', description: 'Ground', elevation: 0, children: [] }] }] }] } },
    });
    const all = [...parseStep(await exportBundleToIfc(adapter)).values()];
    expect(all.filter(e => e.type === 'IFCSITE').map(e => e.attrs[2])).toEqual(['Site']);
    expect(all.filter(e => e.type === 'IFCBUILDING').map(e => [e.attrs[2], e.attrs[4]])).toEqual([['Building', null]]);
  });
});

describe('editor validation of a group in a spatial container (#326)', () => {
  const withAssembly = async (parent, extra = {}) => {
    const { adapter, model } = await imported(BRIDGE, 'bridge.ifc');
    adapter.store.set('groups/group-rail.json', JSON.stringify({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: 'group-rail', type: 'Group', description: 'Rail', ifc_type: 'IfcElementAssembly',
      name: 'Rail', children: [], parent_group_id: parent }));
    for (const [k, v] of Object.entries(extra)) adapter.store.set(k, JSON.stringify(v));
    const groups = [...model.groups, 'group-rail', ...Object.keys(extra).map(k => k.slice(7, -5))];
    adapter.store.set('model.json', JSON.stringify({ ...model, groups }));
    return (await validateBundle(readerOf(adapter))).filter(p => p.code === 'storey-missing');
  };

  it('accepts a facility part or a site of the hierarchy as a group\'s parent', async () => {
    expect(await withAssembly('facility-part-deck')).toEqual([]);
    expect(await withAssembly('site-river-site')).toEqual([]);
  });

  it('accepts a group whose ifc_type is a facility class as a group\'s parent', async () => {
    expect(await withAssembly('road-loose', { 'groups/road-loose.json': {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: 'road-loose', type: 'Group', description: 'Road', ifc_type: 'IfcRoad', name: 'Road' } })).toEqual([]);
  });

  it('still rejects an unknown parent', async () => {
    expect(await withAssembly('ghost')).toEqual([expect.objectContaining({
      path: 'groups/group-rail.json', pointer: '/parent_group_id',
      message: 'parent group "ghost" is not a storey or a site, building or facility in model.json' })]);
  });
});
