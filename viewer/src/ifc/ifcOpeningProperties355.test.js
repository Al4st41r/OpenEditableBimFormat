/**
 * ifcOpeningProperties355.test.js — properties of openings in the viewer's IFC export and import (#355,
 * docs/plans/2026-12-29-ifc-opening-properties.md). The first import is covered by the shared cases
 * (ifcAttributes.test.js).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { parseStep } from './stepParser.js';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const validate = new Ajv({ strict: false }).compile(JSON.parse(readFileSync(`${ROOT}spec/schema/opening.schema.json`, 'utf8')));
const fixture = (name) => readFileSync(`${ROOT}fixtures/ifc/${name}`, 'utf8');

const WALL = '2Op3n1ngWa110000000355';
const SLAB = '2Op3n1ngS1ab0000000355';
const ATTRIBUTE_KEYS = ['ifc_description', 'ifc_object_type', 'ifc_tag', 'ifc_type_name'];

function memoryAdapter() {
  const store = new Map([['manifest.json', '{"project_name":"A"}'], ['model.json', '{"elements":[]}']]);
  return {
    store,
    async readJson(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return JSON.parse(store.get(path)); },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeText(path, text) { store.set(path, text); },
    async writeRaw(path, text) { store.set(path, text); },
    async readText(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return store.get(path); },
  };
}

const openingsOf = (adapter) => [...adapter.store].filter(([k]) => k.startsWith('openings/')).map(([, v]) => JSON.parse(v));
const byGlobalId = (adapter) => Object.fromEntries(openingsOf(adapter).map(o => [o.provenance.global_id, o]));

/** Import into a fresh bundle (with `mapping` as its ifc/mapping.json) and list what was written in model.json. */
async function imported(text, mapping = null) {
  const adapter = memoryAdapter();
  if (mapping) adapter.store.set('ifc/mapping.json', mapping);
  const res = await importIfcText(text, adapter);
  adapter.store.set('model.json', JSON.stringify({
    elements: res.elementIds, slabs: res.slabIds, openings: res.openingIds, objects: res.objectIds,
  }));
  for (const o of openingsOf(adapter)) expect(validate(o), JSON.stringify(validate.errors)).toBe(true);
  return adapter;
}

/** { type, attrs, sets: { set name: { property: value } } } of the product with GlobalId `gid`. */
function product(text, gid) {
  const entities = parseStep(text);
  const [id, e] = [...entities].find(([, x]) => x.attrs[0] === gid);
  const sets = {};
  for (const [, rel] of entities) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES' || !rel.attrs[4].some(r => r.id === id)) continue;
    const set = entities.get(rel.attrs[5].id);
    const quantities = set.type === 'IFCELEMENTQUANTITY';
    sets[set.attrs[2]] = Object.fromEntries(set.attrs[quantities ? 5 : 4].map(r => entities.get(r.id))
      .map(p => [p.attrs[0], quantities ? p.attrs[3] : p.attrs[2]?.value ?? p.attrs[2]]));
  }
  return { ...e, sets };
}

describe.each(['opening-properties-ifc4.ifc', 'opening-properties-ifc2x3.ifc'])('%s (#355)', (name) => {
  it('exports the attributes and sets of wall and slab openings, none of the keys in OEBF_Properties', async () => {
    const out = await exportBundleToIfc(await imported(fixture(name)));
    const wall = product(out, WALL);
    expect([wall.attrs[3], wall.attrs[4], wall.attrs[7]]).toEqual(['Structural opening for W1', 'structural opening', 'O-01']);
    expect(Object.keys(wall.sets.Pset_OpeningElementCommon)).toEqual(['Purpose', 'FireExit']);
    expect(Object.keys(wall.sets.Acme_Opening)).toEqual(['LintelMark']);
    expect(wall.sets.Acme_OpeningQuantities).toEqual({ RevealArea: 1.32 });
    const slab = product(out, SLAB);
    expect([slab.attrs[4], slab.attrs[8]?.value]).toEqual(['service riser', 'OPENING']);
    expect(Object.keys(slab.sets.Pset_OpeningElementCommon)).toEqual(['Purpose']);
    for (const p of [wall, slab]) {
      for (const k of ATTRIBUTE_KEYS) expect(p.sets.OEBF_Properties ?? {}).not.toHaveProperty(k);
    }
  });

  it('gives the same opening properties after export and import, with or without the mapping', async () => {
    const first = await imported(fixture(name));
    const out = await exportBundleToIfc(first);
    for (const mapping of [first.store.get('ifc/mapping.json'), null]) {
      const again = byGlobalId(await imported(out, mapping));
      expect(again[SLAB]).toHaveProperty('boundary_path_id');
      for (const gid of [WALL, SLAB]) expect(again[gid].properties).toEqual(byGlobalId(first)[gid].properties);
    }
  });
});

describe('opening properties (#355)', () => {
  const ifc4 = () => fixture('opening-properties-ifc4.ifc');

  it('keeps another class\'s common property and ifc_type_name in OEBF_Properties', async () => {
    const adapter = await imported(ifc4());
    const opening = byGlobalId(adapter)[WALL];
    opening.properties = { ...opening.properties, fire_rating: 'REI30', ifc_type_name: 'Lined' };
    await adapter.writeJson(`openings/${opening.id}.json`, opening);
    const out = await exportBundleToIfc(adapter);
    expect(product(out, WALL).sets.OEBF_Properties).toEqual({ fire_rating: 'REI30', ifc_type_name: 'Lined' });
    expect(byGlobalId(await imported(out))[WALL].properties).toEqual(opening.properties);
  });

  it('takes an edited IFC attribute or value over the record of a restored slab opening', async () => {
    const out = await exportBundleToIfc(await imported(ifc4()));
    const edited = out.replace('\'service riser\'', '\'soil stack\'').replace('(\'Services\')', '(\'Drainage\')');
    expect(byGlobalId(await imported(edited))[SLAB].properties).toEqual({ purpose: 'Drainage', ifc_object_type: 'soil stack' });
  });

  it('gives a restored slab opening no properties when the IFC has none', async () => {
    const out = await exportBundleToIfc(await imported(ifc4()));
    const { id } = [...parseStep(out)].map(([id, e]) => ({ id, ...e })).find(e => e.attrs[0] === SLAB);
    const bare = out.replace('\'service riser\'', '$')
      .replace(new RegExp(`^#\\d+=IFCRELDEFINESBYPROPERTIES\\([^\\n]*\\(#${id}\\),#\\d+\\);\\n`, 'gm'), '');
    expect(product(bare, SLAB).sets).toEqual({});
    expect(byGlobalId(await imported(bare))[SLAB]).not.toHaveProperty('properties');
  });

  it('writes none for an opening with no sets or attributes, or for a boolean cut', async () => {
    for (const name of ['wall-opening.ifc', 'wall-box-cut.ifc']) {
      const adapter = await imported(fixture(name));
      expect(openingsOf(adapter).length).toBeGreaterThan(0);
      for (const o of openingsOf(adapter)) expect(o).not.toHaveProperty('properties');
      const out = await exportBundleToIfc(adapter);
      for (const [, e] of parseStep(out)) {
        if (e.type !== 'IFCOPENINGELEMENT') continue;
        expect([e.attrs[3], e.attrs[4], e.attrs[7]]).toEqual([null, null, null]);
        expect(Object.keys(product(out, e.attrs[0]).sets)).toEqual(['OEBF_Element']);
      }
    }
  });
});
