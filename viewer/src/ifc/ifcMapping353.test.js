/**
 * ifcMapping353.test.js — ifc/mapping.json carried in OEBF_Bundle.Mapping (#353): the export writes it, an import
 * merges it under the bundle's own mapping and writes a schema-valid ifc/mapping.json.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { parseStep } from './stepParser.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
import { cleanMapping, PropertyRebuilder, readPropertySets, readPropertySet } from './ifcPsets.js';

const SCHEMA = JSON.parse(readFileSync(fileURLToPath(new URL('../../../spec/schema/ifc-mapping.schema.json', import.meta.url)), 'utf8'));
const validate = new Ajv({ strict: false }).compile(SCHEMA);

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async readJson(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return JSON.parse(store.get(path)); },
    async readRaw(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return store.get(path); },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
}

const MAPPING = {
  $schema: SCHEMA.$id, type: 'IfcMapping', description: 'Source mapping',
  classes: { IfcWall: 'IfcWallStandardCase' },
  property_sets: {
    acoustic_rating_Rw: { pset: 'Pset_WallCommon', name: 'AcousticRating' },
    side_area: { pset: 'Qto_WallBaseQuantities', name: 'NetSideArea', quantity: 'area', unit: 'm2' },
  },
  materials: { 'mat-brick': 'Clay brick', 'mat-unused': 'Unused' },
};

const bundle = (mapping = MAPPING) => memoryAdapter({
  'manifest.json': { project_name: 'M' },
  'model.json': { elements: ['w1'] },
  'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }] },
  ...(mapping ? { 'ifc/mapping.json': mapping } : {}),
  'elements/w1.json': { id: 'w1', type: 'Element', description: 'Wall', ifc_type: 'IfcWall', path_id: 'p', profile_id: 'pr',
    properties: { acoustic_rating_Rw: 52, side_area: 12.5 } },
  'paths/p.json': { id: 'p', type: 'Path', segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 } }] },
  'profiles/pr.json': { id: 'pr', type: 'Profile', assembly: [{ layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.2 }] },
});

/** OEBF_Bundle.Mapping of an exported file, parsed, or undefined. */
function carried(text) {
  const entities = parseStep(text);
  const project = [...entities.values()].find(e => e.type === 'IFCPROJECT');
  const pset = [...entities.values()].find(e => e.type === 'IFCPROPERTYSET' && e.attrs[2] === 'OEBF_Bundle');
  if (!pset || !project) return undefined;
  const props = readPropertySet(entities, pset);
  return props.Mapping === undefined ? undefined : JSON.parse(props.Mapping);
}

/** The wall's property and quantity sets, by name, from an exported file. */
function wallSets(text) {
  const entities = parseStep(text);
  const [wallId] = [...entities].find(([, e]) => e.type.startsWith('IFCWALL'));
  const sets = readPropertySets(entities).get(wallId) ?? {};
  for (const e of entities.values()) {
    if (e.type !== 'IFCRELDEFINESBYPROPERTIES' || !e.attrs[4].some(r => r.id === wallId)) continue;
    const q = entities.get(e.attrs[5].id);
    if (q.type === 'IFCELEMENTQUANTITY') sets[q.attrs[2]] = Object.fromEntries(q.attrs[5].map(r => [entities.get(r.id).attrs[0], entities.get(r.id).attrs[3]]));
  }
  return sets;
}

/** An export of the source bundle with its OEBF_Bundle.Mapping replaced by `value` (any JSON). */
async function withMapping(value) {
  const text = await exportBundleToIfc(bundle());
  const json = (v) => JSON.stringify(v).replace(/\\/g, '\\\\').replace(/'/g, "''");
  const out = text.replace(/('Mapping',\$,IFCTEXT\(')(?:[^']|'')*('\))/, (_, a, b) => `${a}${json(value)}${b}`);
  expect(out).not.toBe(text);
  return out;
}

const read = (adapter) => adapter.readJson('ifc/mapping.json');
const wallOf = async (adapter, res) => adapter.readJson(`elements/${res.elementIds[0]}.json`);

describe('OEBF_Bundle.Mapping export (#353)', () => {
  it('writes the mapping as it is on disk, after Materials', async () => {
    const text = await exportBundleToIfc(bundle());
    expect(carried(text)).toEqual(MAPPING);
    expect(text.indexOf("'Mapping',$,IFCTEXT")).toBeGreaterThan(text.indexOf("'Materials',$,IFCTEXT"));
  });

  it('writes none without a mapping, or with an empty one', async () => {
    for (const mapping of [null, { $schema: 's', type: 'IfcMapping', classes: {}, property_sets: {} }]) {
      expect(carried(await exportBundleToIfc(bundle(mapping)))).toBeUndefined();
    }
  });
});

describe('OEBF_Bundle.Mapping import (#353)', () => {
  it('round-trips into an empty bundle and exports the same sets again', async () => {
    const first = await exportBundleToIfc(bundle());
    const adapter = memoryAdapter();
    const res = await importIfcText(first, adapter);
    const doc = await read(adapter);
    expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
    expect(doc.description).toBe('Source mapping');
    expect(doc.classes).toEqual(MAPPING.classes);
    expect(doc.property_sets).toMatchObject(MAPPING.property_sets);
    expect(doc.materials).toEqual({ 'mat-brick': 'Clay brick' });   // the id comes back (#381); mat-unused does not
    expect(res.materials).toEqual([expect.objectContaining({ id: 'mat-brick', name: 'Brick' })]);
    const profile = await adapter.readJson(`profiles/${(await wallOf(adapter, res)).profile_id}.json`);
    expect(profile.assembly.map(l => l.material_id)).toEqual(['mat-brick']);
    const wall = await wallOf(adapter, res);
    expect(wall.properties).toMatchObject({ acoustic_rating_Rw: '52', side_area: 12.5 });   // AcousticRating is an IfcLabel
    expect(wall.properties).not.toHaveProperty('acoustic_rating');

    adapter.store.set('manifest.json', JSON.stringify({ project_name: 'M' }));
    adapter.store.set('model.json', JSON.stringify({ elements: res.elementIds }));
    adapter.store.set('materials/library.json', JSON.stringify({ materials: res.materials }));
    const secondText = await exportBundleToIfc(adapter);
    expect(secondText).toContain("IFCMATERIAL('Clay brick'");
    const second = wallSets(secondText);
    for (const set of ['Pset_WallCommon', 'Qto_WallBaseQuantities']) expect(second[set]).toEqual(wallSets(first)[set]);
  });

  it('keeps the bundle\'s own entries, description, classes and materials', async () => {
    const own = {
      description: 'Mine',
      classes: { IfcWall: 'IfcWall' },
      property_sets: {
        my_rw: { pset: 'Pset_WallCommon', name: 'AcousticRating' },
        side_area: { pset: 'Other', name: 'X' },
      },
      materials: { 'mat-brick': 'My brick' },
    };
    const adapter = memoryAdapter({ 'ifc/mapping.json': own, 'materials/library.json': { materials: [{ id: 'mat-unused', name: 'U' }] } });
    const res = await importIfcText(await exportBundleToIfc(bundle()), adapter);
    const doc = await read(adapter);
    expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
    expect(doc.$schema).toBe(SCHEMA.$id);
    expect(doc.type).toBe('IfcMapping');
    expect(doc.description).toBe('Mine');
    expect(doc.classes).toEqual({ IfcWall: 'IfcWall' });
    expect(doc.materials).toEqual({ 'mat-brick': 'My brick', 'mat-unused': 'Unused' });
    expect(doc.property_sets).toMatchObject({ ...own.property_sets, acoustic_rating_Rw: MAPPING.property_sets.acoustic_rating_Rw });
    const wall = await wallOf(adapter, res);
    expect(wall.properties.my_rw).toBe('52');   // the bundle's key wins the target
    expect(wall.properties).not.toHaveProperty('acoustic_rating_Rw');
    expect(wall.properties).not.toHaveProperty('side_area');   // that key means something else here
  });

  it('gives a new document a description when the file has none', async () => {
    const adapter = memoryAdapter();
    await importIfcText(await withMapping({ property_sets: MAPPING.property_sets }), adapter);
    const doc = await read(adapter);
    expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
    expect(doc.description).toMatch(/^Property sets read from/);
  });

  it.each([null, 3, 'text', [], { classes: 'x', property_sets: [1], materials: 7, description: {} }])('ignores a malformed Mapping: %j', async (bad) => {
    const adapter = memoryAdapter();
    const res = await importIfcText(await withMapping(bad), adapter);
    expect(res.elementIds).toHaveLength(1);
    const doc = await read(adapter);
    expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
    expect(doc).not.toHaveProperty('classes');
  });

  it('keeps only what the schema allows', () => {
    const raw = JSON.parse(`{"extra": 1, "classes": {"A": "IfcWall", "B": "Wall", "C": 4, "__proto__": "IfcSlab"},
      "materials": {"m": "Name", "e": "", "n": null},
      "property_sets": {"ok": {"pset": "P", "name": "N", "junk": 1}, "q": {"pset": "Q", "name": "N", "quantity": "area", "unit": "m2"},
        "badq": {"pset": "Q", "name": "N", "quantity": "speed"}, "badu": {"pset": "Q", "name": "N", "unit": "mm"},
        "nopset": {"name": "N"}, "str": "x", "nil": null, "7": {"pset": "P", "name": "N"},
        "ifc_tag": {"pset": "P", "name": "N"}, "__proto__": {"pset": "P", "name": "N"}, "constructor": {"pset": "P", "name": "C"}}}`);
    const got = cleanMapping(raw);
    expect(got.classes).toEqual({ A: 'IfcWall' });
    expect(got.materials).toEqual({ m: 'Name' });
    expect(Object.keys(got.property_sets)).toEqual(['ok', 'q', 'constructor']);
    expect(got.property_sets.ok).toEqual({ pset: 'P', name: 'N' });
    expect(Object.getPrototypeOf(got.property_sets)).toBe(Object.prototype);
    expect(got).not.toHaveProperty('extra');
  });

  it('gives a target two keys map to the first', () => {
    const r = new PropertyRebuilder({ property_sets: { first: { pset: 'P', name: 'N' }, second: { pset: 'P', name: 'N' } } });
    expect(r.properties({ P: { N: 1 } })).toEqual({ first: 1 });
  });

  it.each(['{ not json', '[1]'])('leaves an unreadable mapping.json untouched: %s', async (text) => {
    const adapter = memoryAdapter({ 'ifc/mapping.json': text });
    const res = await importIfcText(await exportBundleToIfc(bundle()), adapter);
    expect(adapter.store.get('ifc/mapping.json')).toBe(text);
    expect(res.warnings.some(w => w.startsWith('ifc/mapping.json'))).toBe(true);
    expect(res.elementIds).toHaveLength(1);
  });

  it('does not rewrite a mapping that already has everything', async () => {
    const adapter = memoryAdapter();
    const text = await exportBundleToIfc(bundle());
    await importIfcText(text, adapter);
    const before = adapter.store.get('ifc/mapping.json');
    let writes = 0;
    const write = adapter.writeJson;
    adapter.writeJson = async (p, d) => { if (p === 'ifc/mapping.json') writes++; return write(p, d); };
    await importIfcText(text, adapter);
    expect(writes).toBe(0);
    expect(adapter.store.get('ifc/mapping.json')).toBe(before);
  });
});
