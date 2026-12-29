/**
 * ifcExporterPsets.test.js — the browser exporter's property sets (#248), as the Python exporter writes them: the
 * OEBF_Element identity set, properties mapped through ifc/mapping.json into Pset_<X>Common for the entity's own
 * class (#219), the rest in OEBF_Properties, each value of the right IFC type and STEP-encoded.
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';
import { parseStep } from './stepParser.js';
import { importIfcText } from './ifcImporter.js';
import { propertySets, commonPsetFor, isA, typedValue, PropertyRebuilder } from './ifcPsets.js';

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeText(path, text) { store.set(path, text); },
    async readText(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return store.get(path); },
  };
}

const MAPPING = {
  classes: {},
  property_sets: {
    fire_rating:   { pset: 'Pset_WallCommon', name: 'FireRating' },
    load_bearing:  { pset: 'Pset_WallCommon', name: 'LoadBearing' },
    u_value_W_m2K: { pset: 'Pset_WallCommon', name: 'ThermalTransmittance' },
  },
  materials: {},
};

const line = (x0, x1) => ({ type: 'line', start: { x: x0, y: 0, z: 0 }, end: { x: x1, y: 0, z: 0 } });
const square = {
  id: 'p-slab', type: 'Path', closed: true,
  segments: [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y], i, a) => {
    const [qx, qy] = a[(i + 1) % a.length];
    return { type: 'line', start: { x, y, z: 0 }, end: { x: qx, y: qy, z: 0 } };
  }),
};

function bundle({ wallProps = {}, slabProps = {}, slab = {}, mapping = MAPPING, wall = {} } = {}) {
  return memoryAdapter({
    'manifest.json': { project_name: 'Psets' },
    'model.json': { elements: ['w1'], slabs: ['s1'] },
    'materials/library.json': { materials: [
      { id: 'mat-brick', name: 'Brick' }, { id: 'mat-concrete', name: 'Concrete' },
      { id: 'mat-dpm', name: 'DPM', category: 'membrane' }] },
    ...(mapping ? { 'ifc/mapping.json': mapping } : {}),
    'elements/w1.json': { id: 'w1', type: 'Element', description: 'Wall', ifc_type: 'IfcWall', path_id: 'p-wall',
      profile_id: 'pr1', properties: wallProps, ...wall },
    'paths/p-wall.json': { id: 'p-wall', type: 'Path', segments: [line(0, 4)] },
    'profiles/pr1.json': { id: 'pr1', type: 'Profile', assembly: [{ layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.2 }] },
    'slabs/s1.json': { id: 's1', type: 'Slab', description: 'Floor', ifc_type: 'IfcSlab', boundary_path_id: 'p-slab',
      thickness_m: 0.15, elevation_m: 0, material_id: 'mat-concrete', properties: slabProps, ...slab },
    'paths/p-slab.json': square,
  });
}

/**
 * { product type: { pset name: { property: raw STEP value } } } from the export: each IFCRELDEFINESBYPROPERTIES
 * followed from its product to its set. The raw value keeps its type, e.g. "IFCLABEL('REI 60')".
 */
function psetsOf(text) {
  const ents = parseStep(text);
  const raw = new Map();
  for (const m of text.matchAll(/^#(\d+)=IFCPROPERTYSINGLEVALUE\('((?:[^']|'')*)',\$,(.*),\$\);$/gm)) raw.set(+m[1], m[3]);
  const out = {};
  for (const e of ents.values()) {
    if (e.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const pset = ents.get(e.attrs[5].id);
    for (const ref of e.attrs[4]) {
      const product = ents.get(ref.id);
      const sets = (out[product.type] ??= {});
      sets[pset.attrs[2]] = Object.fromEntries(pset.attrs[4].map(r => [ents.get(r.id).attrs[0], raw.get(r.id)]));
    }
  }
  return out;
}

describe('browser IFC exporter property sets (#248)', () => {
  it('writes a wall\'s mapped fire_rating and load_bearing in Pset_WallCommon, typed', async () => {
    const text = await exportBundleToIfc(bundle({ wallProps: { fire_rating: 'REI 60', load_bearing: true, u_value_W_m2K: 0.3 } }));
    const sets = psetsOf(text).IFCWALL;
    expect(sets.Pset_WallCommon).toEqual({
      FireRating: "IFCLABEL('REI 60')",
      LoadBearing: 'IFCBOOLEAN(.T.)',
      ThermalTransmittance: 'IFCTHERMALTRANSMITTANCEMEASURE(0.3)',
    });
    expect(sets.OEBF_Properties).toBeUndefined();
  });

  it('moves a slab\'s Pset_WallCommon properties to Pset_SlabCommon (#219)', async () => {
    const text = await exportBundleToIfc(bundle({ slabProps: { fire_rating: 'REI 90', load_bearing: false } }));
    const sets = psetsOf(text).IFCSLAB;
    expect(sets.Pset_WallCommon).toBeUndefined();
    expect(sets.Pset_SlabCommon).toEqual({ FireRating: "IFCLABEL('REI 90')", LoadBearing: 'IFCBOOLEAN(.F.)' });
  });

  it('writes a membrane slab as an IfcCovering with Pset_CoveringCommon, LoadBearing kept in OEBF_Properties', async () => {
    const text = await exportBundleToIfc(bundle({ slab: { function: 'membrane' }, slabProps: { fire_rating: 'E', load_bearing: false } }));
    expect(text).toMatch(/=IFCCOVERING\(.*,\.MEMBRANE\.\);/);
    const sets = psetsOf(text).IFCCOVERING;
    expect(sets.Pset_CoveringCommon).toEqual({ FireRating: "IFCLABEL('E')" });
    expect(sets.OEBF_Properties).toEqual({ load_bearing: 'IFCBOOLEAN(.F.)' });
  });

  it('puts an unmapped property in OEBF_Properties under its OEBF key, typed by its value', async () => {
    const text = await exportBundleToIfc(bundle({ wallProps: { fire_rating: 'REI 60', nmb_wall_type: 'NMB-EW-01', count: 3, ratio: 0.5, ok: false } }));
    expect(psetsOf(text).IFCWALL.OEBF_Properties).toEqual({
      nmb_wall_type: "IFCLABEL('NMB-EW-01')", count: 'IFCINTEGER(3)', ratio: 'IFCREAL(0.5)', ok: 'IFCBOOLEAN(.F.)',
    });
  });

  it('puts every property in OEBF_Properties when the bundle has no mapping', async () => {
    const text = await exportBundleToIfc(bundle({ mapping: null, wallProps: { fire_rating: 'REI 60' } }));
    const sets = psetsOf(text).IFCWALL;
    expect(sets.Pset_WallCommon).toBeUndefined();
    expect(sets.OEBF_Properties).toEqual({ fire_rating: "IFCLABEL('REI 60')" });
  });

  it('writes the OEBF_Element identity set on every element and slab, even with no properties', async () => {
    const text = await exportBundleToIfc(bundle());
    const all = psetsOf(text);
    expect(all.IFCWALL).toEqual({ OEBF_Element: { OebfId: "IFCLABEL('w1')" } });
    expect(all.IFCSLAB).toEqual({ OEBF_Element: { OebfId: "IFCLABEL('s1')" } });
    // one IFCRELDEFINESBYPROPERTIES per set, each relating one product, and the project's OEBF_Bundle (#282)
    expect(text.match(/=IFCRELDEFINESBYPROPERTIES\(/g)).toHaveLength(3);
    expect(text.match(/'OEBF_Bundle'/g)).toHaveLength(1);
  });

  it('STEP-encodes a non-ASCII value and property name (#247)', async () => {
    const text = await exportBundleToIfc(bundle({ wallProps: { fire_rating: 'REI 60 – façade', 'note_é': "it's" } }));
    expect(text).toContain("IFCLABEL('REI 60 \\X2\\2013\\X0\\ fa\\X2\\00E7\\X0\\ade')");
    expect(text).toContain("'note_\\X2\\00E9\\X0\\',$,IFCLABEL('it''s')");
    expect(text).not.toMatch(/[^\x00-\x7f]/);
    // and it decodes back to the original text
    const sets = psetsOf(text).IFCWALL;
    const ents = parseStep(text);
    const labels = [...ents.values()].filter(e => e.type === 'IFCPROPERTYSINGLEVALUE').map(e => e.attrs[2]);
    expect(labels).toContain('REI 60 – façade');
    expect(Object.keys(sets.OEBF_Properties)).toEqual(['note_é']);
  });

  it('applies the mapping\'s class and keeps Pset_WallCommon on an IfcWallStandardCase', async () => {
    const text = await exportBundleToIfc(bundle({ mapping: { ...MAPPING, classes: { IfcWall: 'IfcWallStandardCase' } }, wallProps: { fire_rating: 'REI 60' } }));
    expect(psetsOf(text).IFCWALLSTANDARDCASE.Pset_WallCommon).toEqual({ FireRating: "IFCLABEL('REI 60')" });
  });
});

describe('ifcPsets helpers', () => {
  it('walks the class tree', () => {
    expect(isA('IfcWallStandardCase', 'IfcWall')).toBe(true);
    expect(isA('IFCSLAB', 'IfcWall')).toBe(false);
    expect(commonPsetFor('IfcWallStandardCase')).toBe('Pset_WallCommon');
    expect(commonPsetFor('IfcBuildingElementPart')).toBe('Pset_ElementComponentCommon');
    expect(commonPsetFor('IfcNotAClass')).toBe(null);
  });

  it('sends everything to OEBF_Properties on a class with no common set', () => {
    expect(propertySets('IfcNotAClass', { fire_rating: 'x' }, MAPPING)).toEqual([['OEBF_Properties', { fire_rating: 'x' }]]);
  });

  it('casts a value to its template type as IfcOpenShell does', () => {
    expect(typedValue('Pset_WallCommon', 'ThermalTransmittance', '0.25')).toEqual({ type: 'IfcThermalTransmittanceMeasure', kind: 'd', value: 0.25 });
    expect(typedValue('Pset_WallCommon', 'FireRating', 60)).toEqual({ type: 'IfcLabel', kind: 's', value: '60' });
    expect(typedValue('Pset_WallCommon', 'FireRating', true)).toEqual({ type: 'IfcLabel', kind: 's', value: 'True' });
    expect(typedValue('OEBF_Properties', 'x', null)).toEqual({ type: 'IfcLabel', kind: 's', value: 'None' });
  });
});

describe('round trip through the browser importer', () => {
  // #281: the importer reads OEBF_Element.OebfId, the mapped common sets and OEBF_Properties
  it('brings back the OEBF ids and properties', async () => {
    const text = await exportBundleToIfc(bundle({ wallProps: { fire_rating: 'REI 60', nmb_wall_type: 'NMB-EW-01' } }));
    const target = memoryAdapter({});
    const { elementIds } = await importIfcText(text, target);
    expect(elementIds).toContain('w1');
    const wall = JSON.parse(target.store.get('elements/w1.json'));
    expect(wall.properties).toMatchObject({ fire_rating: 'REI 60', nmb_wall_type: 'NMB-EW-01' });
  });

  it('maps a common set back through the bundle mapping and keeps the rest under their OEBF keys', async () => {
    const text = await exportBundleToIfc(bundle({
      wallProps: { fire_rating: 'REI 60', load_bearing: true, count: 3, note: 'x' },
      slabProps: { fire_rating: 'REI 30' },
    }));
    const target = memoryAdapter({ 'ifc/mapping.json': MAPPING });
    const { elementIds, slabIds } = await importIfcText(text, target);
    expect(elementIds).toEqual(['w1']);
    expect(slabIds).toEqual(['s1']);
    const wall = JSON.parse(target.store.get('elements/w1.json'));
    expect(wall.properties).toEqual({ imported_from_ifc: true, fire_rating: 'REI 60', load_bearing: true, count: 3, note: 'x' });
    const slab = JSON.parse(target.store.get('slabs/s1.json'));
    expect(slab.properties).toMatchObject({ fire_rating: 'REI 30' });
    expect(JSON.parse(target.store.get('ifc/mapping.json'))).toEqual(MAPPING);   // nothing new to record
  });

  it('records a property from a common set the bundle does not map', async () => {
    // a file that carries no OEBF_Bundle.Mapping (#353), as another tool's
    const text = (await exportBundleToIfc(bundle({ wallProps: { fire_rating: 'REI 60' } })))
      .replace("'Mapping',$,IFCTEXT", "'Unread',$,IFCTEXT");
    const target = memoryAdapter({});
    await importIfcText(text, target);
    expect(JSON.parse(target.store.get('elements/w1.json')).properties.fire_rating).toBe('REI 60');
    expect(JSON.parse(target.store.get('ifc/mapping.json')).property_sets)
      .toEqual({ fire_rating: { pset: 'Pset_WallCommon', name: 'FireRating' } });
  });

  it('brings a membrane slab back from its IfcCovering', async () => {
    const text = await exportBundleToIfc(bundle({ slab: { material_id: 'mat-dpm' }, slabProps: { note: 'DPM' } }));
    expect(text).toMatch(/IFCCOVERING\(.*\.MEMBRANE\.\)/);
    const target = memoryAdapter({});
    const { slabIds } = await importIfcText(text, target);
    expect(slabIds).toEqual(['s1']);
    const slab = JSON.parse(target.store.get('slabs/s1.json'));
    expect(slab).toMatchObject({ ifc_type: 'IfcSlab', function: 'membrane', properties: { note: 'DPM' } });
    expect(slab.thickness_m).toBeCloseTo(0.15);
  });

  it('does not overwrite an entity of the same id already in the bundle', async () => {
    const text = await exportBundleToIfc(bundle());
    const target = memoryAdapter({ 'elements/w1.json': { id: 'w1', keep: true } });
    const { elementIds, warnings } = await importIfcText(text, target);
    expect(elementIds).toHaveLength(1);
    expect(elementIds[0]).toMatch(/^imp-/);
    expect(JSON.parse(target.store.get('elements/w1.json')).keep).toBe(true);
    expect(warnings.some(w => w.includes('elements/w1.json'))).toBe(true);
  });
});

describe('PropertyRebuilder', () => {
  it('gives an OEBF_Properties key the bare key and moves a common set value of the same key under its set', () => {
    const r = new PropertyRebuilder();
    expect(r.properties({ Pset_WallCommon: { FireRating: 'REI 60' }, OEBF_Properties: { fire_rating: 'own' } }))
      .toEqual({ fire_rating: 'own', pset_wall_common_fire_rating: 'REI 60' });
    expect(r.added).toEqual({ pset_wall_common_fire_rating: { pset: 'Pset_WallCommon', name: 'FireRating' } });
  });

  it('keeps OEBF identity and junction sets out of the properties', () => {
    expect(new PropertyRebuilder().properties({ OEBF_Element: { OebfId: 'w1' }, OEBF_Junction_j1: { JunctionId: 'j1' } })).toEqual({});
  });
});
