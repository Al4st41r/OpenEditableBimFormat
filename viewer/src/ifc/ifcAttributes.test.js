/**
 * ifcAttributes.test.js — IFC attributes as properties and type property sets (#323,
 * docs/plans/2026-12-19-ifc-attributes.md): the shared fixtures (fixtures/ifc/attributes.json, also read by
 * ifc-tools/tests/test_ifc_attributes.py), the export of the four keys and the import -> export -> import round trip.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseStep } from './stepParser.js';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { PropertyRebuilder } from './ifcPsets.js';
import { IfcAttributes, typeAssignments, typeClassFor, hasTag, exportAttributes } from './ifcAttributes.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SHARED = JSON.parse(readFileSync(`${ROOT}fixtures/ifc/attributes.json`, 'utf8'));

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

/** GlobalId -> the entity's properties without imported_from_ifc, for every product entity written. */
function propertiesByGlobalId(adapter) {
  const out = {};
  for (const [path, text] of adapter.store) {
    if (!/^(elements|slabs|objects|openings|spaces)\/[^/]+\.json$/.test(path)) continue;
    const doc = JSON.parse(text);
    const gid = doc.provenance?.global_id;
    if (!gid) continue;
    const { imported_from_ifc: _, ...props } = doc.properties ?? {};
    out[gid] = props;
  }
  return out;
}

const mappingOf = (adapter) => (adapter.store.has('ifc/mapping.json') ? JSON.parse(adapter.store.get('ifc/mapping.json')).property_sets : {});

/** The bundle a first import wrote, with model.json listing what it imported, as the editor does. */
async function imported(text) {
  const adapter = fresh();
  const res = await importIfcText(text, adapter);
  adapter.store.set('model.json', JSON.stringify({
    elements: res.elementIds, slabs: res.slabIds, openings: res.openingIds, objects: res.objectIds, spaces: res.spaceIds,
  }));
  return { adapter, res };
}

/** Each product line of a STEP text by GlobalId: { type, attrs }. */
function productsByGlobalId(text) {
  const out = {};
  for (const [id, e] of parseStep(text)) {
    if (typeof e.attrs[0] === 'string' && /^[0-9A-Za-z_$]{22}$/.test(e.attrs[0])) out[e.attrs[0]] = { id, ...e };
  }
  return out;
}

/** OEBF_Properties of each product id: { product id: { name: value } }. */
function oebfProperties(entities) {
  const out = {};
  for (const [, rel] of entities) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const pset = entities.get(rel.attrs[5]?.id);
    if (pset?.attrs[2] !== 'OEBF_Properties') continue;
    const names = Object.fromEntries(pset.attrs[4].map(r => entities.get(r.id)).map(p => [p.attrs[0], p.attrs[2]]));
    for (const r of rel.attrs[4]) out[r.id] = names;
  }
  return out;
}

describe.each(SHARED.cases)('$file', (c) => {
  const text = readFileSync(`${ROOT}${c.file}`, 'utf8');

  it('imports exactly the shared properties and mapping entries', async () => {
    const adapter = fresh();
    await importIfcText(text, adapter, { sourceFile: c.file });
    const got = propertiesByGlobalId(adapter);
    for (const [gid, want] of Object.entries(c.entities)) expect(got[gid]).toEqual(want.properties);
    expect(mappingOf(adapter)).toEqual(c.mapping);
  });

  it('round-trips the four keys by GlobalId, none of them in OEBF_Properties', async () => {
    const { adapter } = await imported(text);
    const first = propertiesByGlobalId(adapter);
    const exported = await exportBundleToIfc(adapter);
    const entities = parseStep(exported);
    const oebf = oebfProperties(entities);
    for (const [gid, product] of Object.entries(productsByGlobalId(exported))) {
      if (!c.entities[gid]) continue;
      for (const k of ['ifc_description', 'ifc_object_type', 'ifc_tag', 'ifc_type_name']) expect(oebf[product.id] ?? {}).not.toHaveProperty(k);
    }
    const again = memoryAdapter();
    again.store.set('ifc/mapping.json', adapter.store.get('ifc/mapping.json'));
    await importIfcText(exported, again);
    const second = propertiesByGlobalId(again);
    const attrs = (p) => Object.fromEntries(Object.entries(p ?? {}).filter(([k]) => k.startsWith('ifc_')));
    for (const gid of Object.keys(c.entities)) {
      expect(Object.keys(attrs(first[gid])).length).toBeGreaterThan(0);
      expect(attrs(second[gid])).toEqual(attrs(first[gid]));
    }
  });
});

const wrap = (body, schema = 'IFC4') => `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;`;

describe('IfcAttributes', () => {
  it('reads non-empty strings only, takes the first type relationship by STEP id and gives a space no description or tag', () => {
    const entities = parseStep(wrap(`#1=IFCWALL('a',$,'W','',$,$,$,$,$);
#2=IFCSPACE('b',$,'S','Kitchen','Room',$,$,'L',.ELEMENT.,$,$);
#3=IFCWALLTYPE('c',$,'Second',$,$,$,$,$,$,.STANDARD.);
#4=IFCWALLTYPE('d',$,'First',$,$,$,$,$,$,.STANDARD.);
#5=IFCSPACETYPE('e',$,'Space type',$,$,$,$,$,$,.INTERNAL.,$);
#9=IFCRELDEFINESBYTYPE('f',$,$,$,(#1),#3);
#8=IFCRELDEFINESBYTYPE('g',$,$,$,(#1),#4);
#7=IFCRELDEFINESBYTYPE('h',$,$,$,(#2),#5);`));
    for (const [id, e] of entities) e.id = id;
    const a = new IfcAttributes(entities, 'IFC4');
    expect(typeAssignments(entities).get(1)).toBe(4);
    expect(a.of(entities.get(1))).toEqual({ ifc_type_name: 'First' });
    expect(a.of(entities.get(2))).toEqual({ ifc_object_type: 'Room', ifc_type_name: 'Space type' });
  });

  it('reads Tag only on an IfcElement subtype', () => {
    const entities = parseStep(wrap(`#1=IFCBUILDINGSTOREY('a',$,'G',$,$,$,$,'Long',.ELEMENT.,$);`));
    entities.get(1).id = 1;
    expect(new IfcAttributes(entities, 'IFC4').of(entities.get(1))).toEqual({});
  });

  it('keeps a space\'s object type and type name on import', async () => {
    const adapter = fresh();
    await importIfcText(wrap(`#1=IFCPROJECT('2JgJoeURz0pxG8eSFLPu_C',$,'P',$,$,$,$,$,$);
#2=IFCBUILDINGSTOREY('0UYR1Xj9X0DObHhaFtDZFx',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCRELAGGREGATES('2mvKIdjEL2Y9u7eZaEFFUX',$,$,$,#1,(#2));
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((4.,0.));
#12=IFCCARTESIANPOINT((4.,3.));
#13=IFCCARTESIANPOINT((0.,3.));
#14=IFCPOLYLINE((#10,#11,#12,#13,#10));
#15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14);
#16=IFCCARTESIANPOINT((0.,0.,0.));
#17=IFCAXIS2PLACEMENT3D(#16,$,$);
#18=IFCDIRECTION((0.,0.,1.));
#19=IFCEXTRUDEDAREASOLID(#15,#17,#18,2.5);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#17,$);
#21=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#19));
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#21));
#23=IFCLOCALPLACEMENT($,#17);
#30=IFCSPACE('1lB_B5N1Z0_8ijDudgE47C',$,'Kitchen','A kitchen','Room',#23,#22,$,.ELEMENT.,$,$);
#31=IFCRELAGGREGATES('0f5uX9HwT4U2cd7oaq8Z15',$,$,$,#2,(#30));
#32=IFCSPACETYPE('2g6vY0IxU5V3de8pbr9_26',$,'Kitchen type',$,$,$,$,$,$,.INTERNAL.,$);
#33=IFCRELDEFINESBYTYPE('0i8x_2KzW7X5fgAradB148',$,$,$,(#30),#32);`), adapter);
    const space = [...adapter.store].find(([k]) => k.startsWith('spaces/'));
    const doc = JSON.parse(space[1]);
    expect(doc.description).toBe('A kitchen');
    expect(doc.properties).toEqual({ ifc_object_type: 'Room', ifc_type_name: 'Kitchen type' });
  });
});

describe('PropertyRebuilder and the reserved keys', () => {
  it('gives a property set key that is a reserved name no mapping entry', () => {
    const r = new PropertyRebuilder();
    expect(r.properties({ Acme: { IfcTag: 'x', Other: 1 } })).toEqual({ ifc_tag: 'x', other: 1 });
    expect(r.added).toEqual({ other: { pset: 'Acme', name: 'Other' } });
  });
});

describe('typeClassFor / hasTag', () => {
  it('takes the class\'s own type, else its nearest supertype\'s, else none', () => {
    expect(typeClassFor('IfcWall').name).toBe('IfcWallType');
    expect(typeClassFor('IFCWALLSTANDARDCASE').name).toBe('IfcWallType');
    expect(typeClassFor('IfcBuildingElementProxy').name).toBe('IfcBuildingElementProxyType');
    expect(typeClassFor('IfcSpace')).toEqual({ name: 'IfcSpaceType', count: 11, notDefined: [9] });
    expect(typeClassFor('IfcDoor')).toEqual({ name: 'IfcDoorType', count: 13, notDefined: [9, 10] });
    expect(typeClassFor('IfcOpeningElement')).toBeNull();
    expect(typeClassFor('NotAClass')).toBeNull();
  });

  it('gives a Tag to IfcElement subtypes only', () => {
    expect(hasTag('IfcWall')).toBe(true);
    expect(hasTag('IfcOpeningElement')).toBe(true);
    expect(hasTag('IfcSpace')).toBe(false);
  });
});

describe('exportAttributes', () => {
  it('takes the four keys out, as text', () => {
    const { attributes, properties } = exportAttributes('IfcWall', {
      fire_rating: 'REI60', ifc_description: 'D', ifc_object_type: true, ifc_tag: 12, ifc_type_name: 'T',
    });
    expect(attributes).toEqual({ description: 'D', objectType: 'True', tag: '12', typeName: 'T' });
    expect(properties).toEqual({ fire_rating: 'REI60' });
  });

  it('keeps ifc_tag with no Tag and ifc_type_name with no type class in the properties', () => {
    expect(exportAttributes('IfcSpace', { ifc_tag: 'X', ifc_type_name: 'T' })).toEqual({ attributes: { typeName: 'T' }, properties: { ifc_tag: 'X' } });
    expect(exportAttributes('IfcOpeningElement', { ifc_tag: 'X', ifc_type_name: 'T' })).toEqual({ attributes: { tag: 'X' }, properties: { ifc_type_name: 'T' } });
  });

  it('returns properties with none of the keys as they are', () => {
    const props = { a: 1 };
    expect(exportAttributes('IfcWall', props).properties).toBe(props);
  });
});

// ── Export ────────────────────────────────────────────────────────────────

const wallFiles = (elements) => {
  const files = {
    'manifest.json': { project_name: 'E' },
    'model.json': { elements: elements.map(e => e.id) },
    'profiles/pr.json': { id: 'pr', type: 'Profile', assembly: [{ layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.2 }] },
  };
  elements.forEach((e, i) => {
    files[`paths/p${i}.json`] = { id: `p${i}`, type: 'Path', closed: false, segments: [{ type: 'line', start: { x: 0, y: i * 2, z: 0 }, end: { x: 4, y: i * 2, z: 0 } }] };
    files[`elements/${e.id}.json`] = { id: e.id, type: 'Element', ifc_type: e.ifc_type ?? 'IfcWall', path_id: `p${i}`, profile_id: 'pr', sweep_mode: 'perpendicular', height_m: 3, properties: e.properties };
  });
  return files;
};

describe('export writes the IFC attributes and type objects', () => {
  it('writes Description, ObjectType and Tag on the product and keeps the keys out of OEBF_Properties', async () => {
    const text = await exportBundleToIfc(memoryAdapter(wallFiles([
      { id: 'w1', properties: { note: 'n', ifc_description: "It's a wall", ifc_object_type: 'solid', ifc_tag: 'W-01', ifc_type_name: 'Cavity' } },
    ])));
    const entities = parseStep(text);
    const wall = [...entities.values()].find(e => e.type === 'IFCWALL');
    expect(wall.attrs[3]).toBe("It's a wall");
    expect(wall.attrs[4]).toBe('solid');
    expect(wall.attrs[7]).toBe('W-01');
    expect(Object.values(oebfProperties(entities))).toEqual([{ note: 'n' }]);
    const type = [...entities.values()].find(e => e.type === 'IFCWALLTYPE');
    expect(type.attrs[2]).toBe('Cavity');
    expect(type.attrs.length).toBe(10);
    expect(type.attrs[9]).toEqual({ type: 'enum', value: 'NOTDEFINED' });
    // after the property sets
    expect(text.indexOf('IFCWALLTYPE')).toBeGreaterThan(text.lastIndexOf('IFCRELDEFINESBYPROPERTIES'));
  });

  it('writes one type object per class and name, related to every product with it', async () => {
    const text = await exportBundleToIfc(memoryAdapter(wallFiles([
      { id: 'w1', properties: { ifc_type_name: 'A' } },
      { id: 'w2', properties: { ifc_type_name: 'B' } },
      { id: 'w3', properties: { ifc_type_name: 'A' } },
      { id: 'c1', ifc_type: 'IfcColumn', properties: { ifc_type_name: 'A' } },
    ])));
    const entities = parseStep(text);
    const types = [...entities].filter(([, e]) => /TYPE$/.test(e.type) && e.type !== 'IFCRELDEFINESBYTYPE');
    expect(types.map(([, e]) => [e.type, e.attrs[2]])).toEqual([['IFCWALLTYPE', 'A'], ['IFCWALLTYPE', 'B'], ['IFCCOLUMNTYPE', 'A']]);
    const rels = [...entities.values()].filter(e => e.type === 'IFCRELDEFINESBYTYPE');
    expect(rels.length).toBe(3);
    const nameOf = id => entities.get(id).attrs[2];
    expect(rels.map(r => [nameOf(r.attrs[5].id), r.attrs[4].map(x => entities.get(x.id).type)])).toEqual([
      ['A', ['IFCWALL', 'IFCWALL']], ['B', ['IFCWALL']], ['A', ['IFCCOLUMN']],
    ]);
  });

  it('writes nothing new for a bundle with none of the keys', async () => {
    const strip = t => t.replace(/'[0-9A-Za-z_$]{22}'/g, "'G'").replace(/FILE_NAME\([^;]*;/, '');
    const plain = await exportBundleToIfc(memoryAdapter(wallFiles([{ id: 'w1', properties: { note: 'n' } }])));
    expect(plain).not.toMatch(/IFCRELDEFINESBYTYPE|IFCWALLTYPE/);
    const wall = [...parseStep(plain).values()].find(e => e.type === 'IFCWALL');
    expect([wall.attrs[3], wall.attrs[4], wall.attrs[7]]).toEqual([null, null, null]);
    const again = await exportBundleToIfc(memoryAdapter(wallFiles([{ id: 'w1', properties: { note: 'n' } }])));
    expect(strip(again)).toBe(strip(plain));
  });

  it('writes a space\'s ifc_description over its description, and keeps its ifc_tag in OEBF_Properties', async () => {
    const files = wallFiles([]);
    files['model.json'] = { elements: [], storeys: ['g'], spaces: ['s1'] };
    files['groups/g.json'] = { id: 'g', type: 'Group', name: 'Ground', z_m: 0 };
    files['spaces/s1.json'] = { id: 's1', type: 'Space', name: 'Kitchen', storey_id: 'g', seed: { x: 1, y: 1 }, description: 'Old',
      properties: { ifc_description: 'New', ifc_object_type: 'Room', ifc_tag: 'T', ifc_type_name: 'Kitchen type' } };
    const entities = parseStep(await exportBundleToIfc(memoryAdapter(files)));
    const space = [...entities.values()].find(e => e.type === 'IFCSPACE');
    expect(space.attrs[3]).toBe('New');
    expect(space.attrs[4]).toBe('Room');
    expect(space.attrs[7]).toBeNull();   // LongName, not a Tag
    expect(Object.values(oebfProperties(entities))).toEqual([{ ifc_tag: 'T' }]);
    const type = [...entities.values()].find(e => e.type === 'IFCSPACETYPE');
    expect(type.attrs.length).toBe(11);
    expect(type.attrs[2]).toBe('Kitchen type');
  });
});
