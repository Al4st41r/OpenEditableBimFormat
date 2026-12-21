/**
 * ifcQuantities.test.js — IfcElementQuantity on import and export (docs/plans/2026-12-19-ifc-quantity-sets.md):
 * unit scales, readQuantitySets, the keys and mapping entries the importer writes, the exporter's IFCELEMENTQUANTITY
 * and the import -> export -> import round trip.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseStep } from './stepParser.js';
import { unitScales, readQuantitySets, quantitySets, propertySets, PropertyRebuilder } from './ifcPsets.js';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';

const FIXTURE = fileURLToPath(new URL('../../../ifc-tools/tests/fixtures/buildingsmart/ifc4-Building-Architecture.ifc', import.meta.url));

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

const wrap = (body) => `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;`;
const units = (...u) => parseStep(wrap(u.map((x, i) => `#${i + 1}=${x};`).join('\n')
  + `\n#90=IFCUNITASSIGNMENT((${u.map((_, i) => '#' + (i + 1)).join(',')}));\n#91=IFCPROJECT('p',$,'P',$,$,$,$,$,#90);`));

describe('unitScales', () => {
  it('reads millimetre length, SI area and volume, a kilogram and seconds', () => {
    const s = units('IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)', 'IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)',
      'IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.)', 'IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.)', 'IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.)');
    const sc = unitScales(s);
    expect(sc.length).toBe(1e-3);
    expect(sc.area).toBe(1);
    expect(sc.volume).toBe(1e-3 ** 3);
    expect(sc.mass).toBe(1);
    expect(sc.time).toBe(1);
  });

  it('takes a gram with no prefix as 0.001 kg', () => {
    expect(unitScales(units('IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.)')).mass).toBe(0.001);
  });

  it('follows a conversion-based unit to its measure', () => {
    const s = parseStep(wrap(`#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#3=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#1);
#4=IFCCONVERSIONBASEDUNIT(#2,.LENGTHUNIT.,'foot',#3);
#5=IFCUNITASSIGNMENT((#4));
#6=IFCPROJECT('p',$,'P',$,$,$,$,$,#5);`));
    expect(unitScales(s).length).toBe(0.3048);
  });

  it('is 1 for a unit the project does not set', () => {
    expect(unitScales(units('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)'))).toEqual({ length: 1, area: 1, volume: 1, mass: 1, time: 1 });
    expect(unitScales(parseStep(wrap('')))).toEqual({ length: 1, area: 1, volume: 1, mass: 1, time: 1 });
  });
});

const SNIPPET = wrap(`#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#2=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#3=IFCUNITASSIGNMENT((#1,#2));
#4=IFCPROJECT('p',$,'P',$,$,$,$,$,#3);
#10=IFCWALL('w',$,'Wall',$,$,$,$,$,$);
#11=IFCQUANTITYLENGTH('Length',$,$,4000.,$);
#12=IFCQUANTITYAREA('NetSideArea',$,$,12.5,$);
#13=IFCQUANTITYCOUNT('Openings',$,$,3.,$);
#14=IFCQUANTITYWEIGHT('Skipped',$,$,$,$);
#15=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#11,#12,#13,#14));
#16=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#15);
#17=IFCELEMENTQUANTITY('q2',$,'OEBF_Hidden',$,$,(#11));
#18=IFCRELDEFINESBYPROPERTIES('r2',$,$,$,(#10),#17);`);

describe('readQuantitySets', () => {
  it('reads simple quantities in SI units, skipping OEBF_ sets and non-numbers', () => {
    const entities = parseStep(SNIPPET);
    const got = readQuantitySets(entities, unitScales(entities));
    expect(got.get(10)).toEqual({
      Qto_WallBaseQuantities: {
        Length: { quantity: 'length', unit: 'm', value: 4000 * 1e-3 },
        NetSideArea: { quantity: 'area', unit: 'm2', value: 12.5 },
        Openings: { quantity: 'count', value: 3 },
      },
    });
  });
});

describe('PropertyRebuilder quantities', () => {
  const qtos = { Qto_WallBaseQuantities: { NetSideArea: { quantity: 'area', unit: 'm2', value: 12.5 }, Openings: { quantity: 'count', value: 3 } } };

  it('builds keys with set, name and unit, and records the mapping entries', () => {
    const r = new PropertyRebuilder();
    expect(r.properties(undefined, qtos)).toEqual({ qto_wall_base_quantities_net_side_area_m2: 12.5, qto_wall_base_quantities_openings: 3 });
    expect(r.added).toEqual({
      qto_wall_base_quantities_net_side_area_m2: { pset: 'Qto_WallBaseQuantities', name: 'NetSideArea', quantity: 'area', unit: 'm2' },
      qto_wall_base_quantities_openings: { pset: 'Qto_WallBaseQuantities', name: 'Openings', quantity: 'count' },
    });
  });

  it('reuses a key the mapping already sends to this set and name, and never overwrites OEBF_Properties', () => {
    const r = new PropertyRebuilder({ property_sets: { side: { pset: 'Qto_WallBaseQuantities', name: 'NetSideArea', quantity: 'area', unit: 'm2' } } });
    const out = r.properties({ OEBF_Properties: { qto_wall_base_quantities_openings: 'mine' } }, qtos);
    expect(out).toEqual({ side: 12.5, qto_wall_base_quantities_openings: 'mine' });
    expect(r.added).toEqual({});
  });

  it('puts the set in front again when the key is mapped to something else', () => {
    const r = new PropertyRebuilder({ property_sets: { qto_wall_base_quantities_openings: { pset: 'Other', name: 'X' } } });
    expect(Object.keys(r.properties(undefined, qtos))).toContain('qto_wall_base_quantities_qto_wall_base_quantities_openings');
  });
});

describe('quantity export placement', () => {
  const mapping = { property_sets: { a: { pset: 'Qto_X', name: 'Area', quantity: 'area', unit: 'm2' }, fr: { pset: 'Pset_WallCommon', name: 'FireRating' } } };
  it('keeps quantity keys out of property sets and skips non-numbers', () => {
    expect(propertySets('IfcWall', { a: 2, fr: 'E' }, mapping)).toEqual([['Pset_WallCommon', { FireRating: 'E' }]]);
    expect(propertySets('IfcWall', { a: 2 }, mapping)).toEqual([]);
    expect(quantitySets({ a: 2, fr: 'E' }, mapping)).toEqual([['Qto_X', [{ name: 'Area', quantity: 'area', value: 2 }]]]);
    expect(quantitySets({ a: 'x' }, mapping)).toEqual([]);
  });
});

function quantitySetsOf(text) {
  const ents = parseStep(text);
  const out = {};
  for (const e of ents.values()) {
    if (e.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const q = ents.get(e.attrs[5].id);
    if (q.type !== 'IFCELEMENTQUANTITY') continue;
    for (const ref of e.attrs[4]) {
      const product = ents.get(ref.id);
      (out[product.type] ??= {})[q.attrs[2]] = Object.fromEntries(q.attrs[5].map(r => { const x = ents.get(r.id); return [x.attrs[0], [x.type, x.attrs[3]]]; }));
    }
  }
  return out;
}

const wallBundle = (props, mapping) => memoryAdapter({
  'manifest.json': { project_name: 'Q' },
  'model.json': { elements: ['w1'] },
  'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }] },
  'ifc/mapping.json': mapping,
  'elements/w1.json': { id: 'w1', type: 'Element', description: 'Wall', ifc_type: 'IfcWall', path_id: 'p', profile_id: 'pr', properties: props },
  'paths/p.json': { id: 'p', type: 'Path', segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 } }] },
  'profiles/pr.json': { id: 'pr', type: 'Profile', assembly: [{ layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.2 }] },
});

describe('export writes IFCELEMENTQUANTITY', () => {
  const mapping = { classes: {}, materials: {}, property_sets: {
    l: { pset: 'Qto_WallBaseQuantities', name: 'Length', quantity: 'length', unit: 'm' },
    a: { pset: 'Qto_WallBaseQuantities', name: 'NetSideArea', quantity: 'area', unit: 'm2' },
    v: { pset: 'Qto_WallBaseQuantities', name: 'NetVolume', quantity: 'volume', unit: 'm3' },
    n: { pset: 'Qto_Extra', name: 'Count', quantity: 'count' },
    w: { pset: 'Qto_Extra', name: 'Mass', quantity: 'weight', unit: 'kg' },
    t: { pset: 'Qto_Extra', name: 'Duration', quantity: 'time', unit: 's' },
  } };

  it('writes one set per pset with the right quantity types and values, after the property sets', async () => {
    const text = await exportBundleToIfc(wallBundle({ l: 4, a: 12.5, v: 2.5, n: 3, w: 10.5, t: 60, bad: 1, extra: 'x' }, mapping));
    expect(quantitySetsOf(text).IFCWALL).toEqual({
      Qto_WallBaseQuantities: { Length: ['IFCQUANTITYLENGTH', 4], NetSideArea: ['IFCQUANTITYAREA', 12.5], NetVolume: ['IFCQUANTITYVOLUME', 2.5] },
      Qto_Extra: { Count: ['IFCQUANTITYCOUNT', 3], Mass: ['IFCQUANTITYWEIGHT', 10.5], Duration: ['IFCQUANTITYTIME', 60] },
    });
    expect(text.indexOf('IFCELEMENTQUANTITY')).toBeLessThan(text.indexOf("'OEBF_Properties'"));
  });

  it('writes no quantity set for a bundle with no quantity mappings', async () => {
    const text = await exportBundleToIfc(wallBundle({ x: 1 }, { classes: {}, materials: {}, property_sets: {} }));
    expect(text).not.toContain('IFCELEMENTQUANTITY');
  });
});

describe('ifc4-Building-Architecture.ifc', () => {
  const text = readFileSync(FIXTURE, 'utf8');
  const entities = parseStep(text);

  it('reads its quantity sets with millimetre lengths in metres', () => {
    const got = readQuantitySets(entities, unitScales(entities));
    expect(got.size).toBeGreaterThan(0);
    for (const sets of got.values()) for (const qs of Object.values(sets)) for (const q of Object.values(qs)) {
      expect(Number.isFinite(q.value)).toBe(true);
      expect(['length', 'area', 'volume']).toContain(q.quantity);
    }
  });

  it('imports quantity keys and mapping entries, and round-trips them through the export', async () => {
    const adapter = memoryAdapter();
    const res = await importIfcText(text, adapter);
    const mapping = JSON.parse(adapter.store.get('ifc/mapping.json'));
    const quantityKeys = Object.entries(mapping.property_sets).filter(([, t]) => t.quantity);
    expect(quantityKeys.length).toBeGreaterThan(0);
    for (const [k, t] of quantityKeys) {
      expect(k.startsWith(t.pset.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_'))).toBe(true);
      if (t.quantity === 'count') expect(t.unit).toBeUndefined(); else expect(t.unit).toBe({ length: 'm', area: 'm2', volume: 'm3' }[t.quantity]);
    }
    // the walls and roof slabs are mesh objects since #328, so their quantities are on objects
    const quantitiesOf = (a, ids) => Object.fromEntries(ids.map(id => {
      const e = JSON.parse(a.store.get(`elements/${id}.json`) ?? a.store.get(`objects/${id}.json`));
      return [id, Object.fromEntries(Object.entries(e.properties).filter(([k]) => mapping.property_sets[k]?.quantity))];
    }));
    const first = quantitiesOf(adapter, [...res.elementIds, ...res.objectIds]);
    expect(Object.values(first).some(q => Object.keys(q).length)).toBe(true);

    adapter.store.set('manifest.json', JSON.stringify({ project_name: 'Q' }));
    adapter.store.set('model.json', JSON.stringify({ elements: res.elementIds, slabs: res.slabIds, openings: res.openingIds, objects: res.objectIds }));
    const exported = await exportBundleToIfc(adapter);
    expect(exported).toContain('IFCELEMENTQUANTITY');
    const adapter2 = memoryAdapter();
    // the re-import sees the bundle's mapping, as an OEBF file re-imported into the same bundle does
    adapter2.store.set('ifc/mapping.json', adapter.store.get('ifc/mapping.json'));
    const res2 = await importIfcText(exported, adapter2);
    const second = quantitiesOf(adapter2, [...res2.elementIds, ...res2.objectIds]);
    const flat = (o) => Object.values(o).flatMap(q => Object.entries(q)).sort(([a], [b]) => a.localeCompare(b));
    const a1 = flat(first), a2 = flat(second);
    expect(a2.length).toBe(a1.length);
    for (let i = 0; i < a1.length; i++) {
      expect(a2[i][0]).toBe(a1[i][0]);
      expect(a2[i][1]).toBeCloseTo(a1[i][1], 9);
    }
  });
});

// the shared expectation the Python importer is also checked against (ifc-tools/scripts/build_quantities.py)
const BSI = fileURLToPath(new URL('../../../ifc-tools/tests/fixtures/buildingsmart/', import.meta.url));
const SHARED = JSON.parse(readFileSync(`${BSI}quantities.json`, 'utf8')).files;

describe('buildingSMART files keep the shared quantities', () => {
  it.each(Object.keys(SHARED))('%s', async (name) => {
    const adapter = memoryAdapter();
    await importIfcText(readFileSync(`${BSI}${name}`, 'utf8'), adapter, { sourceFile: name });
    let sets = {};
    try { sets = (await adapter.readJson('ifc/mapping.json')).property_sets ?? {}; } catch { /* none */ }
    const mapping = Object.fromEntries(Object.entries(sets).filter(([, v]) => 'quantity' in v));
    const products = {};
    for (const [path, text] of adapter.store) {
      if (!/^(elements|slabs|objects|openings)\/[^/]+\.json$/.test(path)) continue;
      const doc = JSON.parse(text);
      const q = Object.fromEntries(Object.entries(doc.properties ?? {}).filter(([k]) => k in mapping));
      if (doc.provenance?.global_id && Object.keys(q).length) products[doc.provenance.global_id] = q;
    }
    expect(products).toEqual(SHARED[name].products);
    expect(mapping).toEqual(SHARED[name].mapping);
  }, 60000);
});
