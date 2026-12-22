/**
 * ifcImporterStoreys.test.js — the browser IFC importer keeps the building storeys (#299): each IfcBuildingStorey
 * becomes groups/<id>.json and the elements and slabs contained in it take it as parent_group_id.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText, storeyContainment } from './ifcImporter.js';
import { parseStep } from './stepParser.js';
import { makeReader } from './ifcShapes.js';
import { validateEntity } from '../editor/aiValidate.js';

const FIXTURES = fileURLToPath(new URL('../../../ifc-tools/tests/fixtures/', import.meta.url));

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
const read = (a, path) => JSON.parse(a.store.get(path));

/**
 * A small IFC: a building placed 0.5 units up, storeys placed in it at the given heights (`z`, file units) or with
 * only an Elevation attribute (`elevation`), and the products and relations given as STEP lines.
 */
function ifc({ unit = '$', storeys, body = '' }) {
  const lines = [
    `#1=IFCPROJECT('2JgJoeURz0pxG8eSFLPu_C',$,'Storeys',$,$,$,$,$,#3);`,
    `#2=IFCSIUNIT(*,.LENGTHUNIT.,${unit},.METRE.);`,
    `#3=IFCUNITASSIGNMENT((#2));`,
    `#4=IFCDIRECTION((0.,0.,1.));`,
    `#5=IFCDIRECTION((1.,0.,0.));`,
    `#6=IFCCARTESIANPOINT((0.,0.,0.5));`,
    `#7=IFCAXIS2PLACEMENT3D(#6,#4,#5);`,
    `#8=IFCLOCALPLACEMENT($,#7);`,
    `#10=IFCBUILDING('036aFqA2n3QACdWzJrqjXp',$,'Building',$,$,#8,$,$,$,$,$,$);`,
    `#11=IFCRELAGGREGATES('2mvKIdjEL2Y9u7eZaEFFUX',$,$,$,#1,(#10));`,
  ];
  const ids = [];
  storeys.forEach((s, i) => {
    const n = 100 + i * 10;
    ids.push(n);
    if (s.z !== undefined) {
      lines.push(`#${n + 1}=IFCCARTESIANPOINT((0.,0.,${s.z}));`, `#${n + 2}=IFCAXIS2PLACEMENT3D(#${n + 1},$,$);`, `#${n + 3}=IFCLOCALPLACEMENT(#8,#${n + 2});`);
    }
    lines.push(`#${n}=IFCBUILDINGSTOREY('0UYR1Xj9X0DObHhaFtDZ${String(i).padStart(2, '0')}',$,'${s.name}',$,$,${s.z !== undefined ? `#${n + 3}` : '$'},$,$,.ELEMENT.,${s.elevation ?? '$'});`);
  });
  lines.push(`#12=IFCRELAGGREGATES('004Bd5ksz39h4WOBhktUqG',$,$,$,#10,(${ids.map(n => `#${n}`).join(',')}));`);
  return `ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${lines.join('\n')}\n${body}\nENDSEC;\nEND-ISO-10303-21;`;
}
const wall = (n, name) => `#${n}=IFCWALL('wallguid${String(n).padStart(14, '0')}',$,'${name}',$,$,$,$,$,$);`;
/** A slab body as STEP lines (#900-#908): a triangle extruded 0.2 m. */
const SLAB_BODY = [
  '#900=IFCCARTESIANPOINT((0.,0.));', '#901=IFCCARTESIANPOINT((4.,0.));', '#902=IFCCARTESIANPOINT((4.,3.));',
  '#903=IFCPOLYLINE((#900,#901,#902,#900));', '#904=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#903);',
  '#905=IFCDIRECTION((0.,0.,1.));', '#906=IFCEXTRUDEDAREASOLID(#904,$,#905,0.2);',
  "#907=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#906));", '#908=IFCPRODUCTDEFINITIONSHAPE($,$,(#907));',
].join('\n');
const slab = (n, name) => `#${n}=IFCSLAB('slabguid${String(n).padStart(14, '0')}',$,'${name}',$,$,$,#908,$,$);`;
const contain = (n, products, storey) => `#${n}=IFCRELCONTAINEDINSPATIALSTRUCTURE('rel${String(n).padStart(19, '0')}',$,$,$,(${products.map(p => `#${p}`).join(',')}),#${storey});`;
const aggregate = (n, whole, parts) => `#${n}=IFCRELAGGREGATES('agg${String(n).padStart(19, '0')}',$,$,$,#${whole},(${parts.map(p => `#${p}`).join(',')}));`;
const elementId = (n) => `imp-wallguid${String(n).padStart(14, '0')}`.toLowerCase();
const slabId = (n) => `imp-slabguid${String(n).padStart(14, '0')}`.toLowerCase();

const TWO = ifc({
  storeys: [{ name: 'Level 2', z: 3 }, { name: 'Level 1', z: 0 }],
  body: [wall(200, 'Upper wall'), wall(201, 'Lower wall'), slab(202, 'Upper floor'), SLAB_BODY, contain(210, [200, 202], 100), contain(211, [201], 110)].join('\n'),
});

describe('storeys from an IFC (#299)', () => {
  it('writes a storey group for each storey and puts each element and slab in its storey', async () => {
    const a = memoryAdapter();
    const { storeys } = await importIfcText(TWO, a);
    // the building is 0.5 m up: the storey's world height counts it
    expect(storeys).toEqual([
      { id: 'storey-level-1', name: 'Level 1', z_m: 0.5 },
      { id: 'storey-level-2', name: 'Level 2', z_m: 3.5 },
    ]);
    const g = read(a, 'groups/storey-level-2.json');
    expect(g).toEqual({ $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: 'storey-level-2', type: 'Group', description: 'Level 2', ifc_type: 'IfcBuildingStorey', name: 'Level 2', z_m: 3.5 });
    expect(validateEntity('groups/storey-level-2.json', g)).toEqual([]);
    expect(read(a, `elements/${elementId(200)}.json`).parent_group_id).toBe('storey-level-2');
    expect(read(a, `elements/${elementId(201)}.json`).parent_group_id).toBe('storey-level-1');
    expect(read(a, `slabs/${slabId(202)}.json`).parent_group_id).toBe('storey-level-2');
  });

  it('orders the storeys by elevation, keeping the file order for equal ones', async () => {
    const text = ifc({ storeys: [{ name: 'Roof', z: 6 }, { name: 'B', z: 0 }, { name: 'Basement', z: -3 }, { name: 'A', z: 0 }] });
    const { storeys } = await importIfcText(text, memoryAdapter());
    expect(storeys.map(s => s.name)).toEqual(['Basement', 'B', 'A', 'Roof']);
  });

  it('takes the Elevation attribute when the storey has no placement, else 0', async () => {
    const text = ifc({ storeys: [{ name: 'First', elevation: 2.75 }, { name: 'Nowhere' }] });
    const { storeys } = await importIfcText(text, memoryAdapter());
    expect(storeys).toEqual([{ id: 'storey-nowhere', name: 'Nowhere', z_m: 0 }, { id: 'storey-first', name: 'First', z_m: 2.75 }]);
  });

  it('scales the elevation by the length unit (millimetres)', async () => {
    const text = ifc({ unit: '.MILLI.', storeys: [{ name: 'Placed', z: 3100 }, { name: 'Attribute', elevation: -1250 }] });
    const { storeys } = await importIfcText(text, memoryAdapter());
    expect(storeys).toEqual([{ id: 'storey-attribute', name: 'Attribute', z_m: -1.25 }, { id: 'storey-placed', name: 'Placed', z_m: 3.1005 }]);
  });

  it('puts an element contained in a space under a storey in that storey', async () => {
    const text = ifc({
      storeys: [{ name: 'Ground', z: 0 }],
      body: [`#300=IFCSPACE('spaceguid0000000000000',$,'Kitchen',$,$,$,$,$,$,$,$);`, aggregate(301, 100, [300]),
        wall(302, 'Kitchen wall'), contain(303, [302], 300)].join('\n'),
    });
    const a = memoryAdapter();
    await importIfcText(text, a);
    expect(read(a, `elements/${elementId(302)}.json`).parent_group_id).toBe('storey-ground');
  });

  it('puts a slab that is part of a roof in the storey of the roof', async () => {
    const text = ifc({
      storeys: [{ name: 'Ground', z: 0 }, { name: 'Roof', z: 6 }],
      body: [`#400=IFCROOF('roofguid00000000000000',$,'Roof',$,$,$,$,$,$);`, slab(401, 'Roof slab'), SLAB_BODY, aggregate(402, 400, [401]), contain(403, [400], 110)].join('\n'),
    });
    const a = memoryAdapter();
    await importIfcText(text, a);
    expect(read(a, `slabs/${slabId(401)}.json`).parent_group_id).toBe('storey-roof');
  });

  it('puts an element contained in the building in a container group named after it (#326)', async () => {
    const text = ifc({ storeys: [{ name: 'Ground', z: 0 }], body: [wall(500, 'Loose wall'), contain(501, [500], 10)].join('\n') });
    const a = memoryAdapter();
    const { containerIds, storeys } = await importIfcText(text, a);
    expect(read(a, `elements/${elementId(500)}.json`).parent_group_id).toBe('building-building');
    expect(containerIds).toEqual(['building-building']);
    expect(storeys.map(s => s.id)).toEqual(['storey-ground']);
    const g = read(a, 'groups/building-building.json');
    expect(g).toMatchObject({ id: 'building-building', type: 'Group', ifc_type: 'IfcBuilding', name: 'Building', z_m: 0.5 });
    expect(validateEntity('groups/building-building.json', g)).toEqual([]);
  });

  it('puts an element under no spatial element in the default storey storey-imported (#326)', async () => {
    const text = ifc({ storeys: [{ name: 'Ground', z: 0 }], body: wall(500, 'Loose wall') });
    const a = memoryAdapter();
    const { storeys, hierarchy } = await importIfcText(text, a);
    expect(read(a, `elements/${elementId(500)}.json`).parent_group_id).toBe('storey-imported');
    expect(storeys.map(s => s.id)).toEqual(['storey-imported', 'storey-ground']);
    expect(read(a, 'groups/storey-imported.json')).toMatchObject({ ifc_type: 'IfcBuildingStorey', name: 'Imported', z_m: 0 });
    expect(hierarchy.children.at(-1)).toEqual({ type: 'Storey', id: 'storey-imported', name: 'Imported', description: 'Imported', elevation: 0, children: [elementId(500)] });
  });

  it('writes no default storey when everything is in a storey', async () => {
    const a = memoryAdapter();
    await importIfcText(TWO, a);
    expect(a.store.has('groups/storey-imported.json')).toBe(false);
  });

  it('reuses the storeys of an earlier import of the same file', async () => {
    const a = memoryAdapter();
    const first = await importIfcText(TWO, a);
    const second = await importIfcText(TWO, a);
    expect(second.storeys).toEqual(first.storeys);
    expect([...a.store.keys()].filter(k => k.startsWith('groups/')).sort()).toEqual(['groups/storey-level-1.json', 'groups/storey-level-2.json']);
  });

  it('does not overwrite a different group of the same id, and keeps ids unique within the file', async () => {
    const a = memoryAdapter({ 'groups/storey-level-1.json': { $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: 'storey-level-1', type: 'Group', description: 'Level 1', ifc_type: 'IfcBuildingStorey', name: 'Level 1', z_m: 9 } });
    const text = ifc({ storeys: [{ name: 'Level 1', z: 0 }, { name: 'Level 1', z: 1 }] });
    const { storeys } = await importIfcText(text, a);
    expect(storeys.map(s => s.id)).toEqual(['storey-level-1-2', 'storey-level-1-3']);
    expect(read(a, 'groups/storey-level-1.json').z_m).toBe(9);
    expect(read(a, 'groups/storey-level-1-3.json').z_m).toBe(1.5);
  });
});

describe('storeys of real files (#299)', () => {
  for (const schema of ['ifc2x3', 'ifc4', 'ifc4x3']) {
    it(`keeps the buildingSMART ${schema} storey and the products in it`, async () => {
      const a = memoryAdapter();
      const text = readFileSync(`${FIXTURES}buildingsmart/${schema}-Building-Architecture.ifc`, 'utf8');
      const { storeys, elementIds, slabIds, objectIds } = await importIfcText(text, a);
      expect(storeys).toEqual([{ id: 'storey-00-groundfloor', name: '00 groundfloor', z_m: 0 }]);
      const parents = [...elementIds.map(id => read(a, `elements/${id}.json`)), ...slabIds.map(id => read(a, `slabs/${id}.json`)),
        ...objectIds.map(id => read(a, `objects/${id}.json`))]
        .filter(e => !/kitchen/.test(e.description))
        .map(e => [e.description, e.parent_group_id]);
      // the floor and the four walls (mesh objects since #328) are in the storey; the roof and its slabs are contained
      // in the site, so in the site's container group (#326)
      expect(parents.filter(([, g]) => g === 'storey-00-groundfloor').length).toBe(5);
      const site = schema === 'ifc2x3' ? 'site-environment-site' : 'site-house-site';
      for (const [name, g] of parents) if (/roof/.test(name)) expect(g).toBe(site);
    });
  }

  const DUPLEX = `${FIXTURES}unlicensed/Ifc2x3_Duplex_Architecture.ifc`;
  it.skipIf(!existsSync(DUPLEX))('keeps the four Duplex storeys in order, each holding elements', async () => {
    const a = memoryAdapter();
    const text = readFileSync(DUPLEX, 'utf8');
    const { storeys, elementIds, slabIds } = await importIfcText(text, a);
    expect(storeys.map(s => [s.name, s.z_m])).toEqual([['T/FDN', -1.25], ['Level 1', 0], ['Level 2', 3.1], ['Roof', 6]]);
    const counts = new Map();
    for (const path of [...elementIds.map(id => `elements/${id}.json`), ...slabIds.map(id => `slabs/${id}.json`)]) {
      const g = read(a, path).parent_group_id;
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    for (const s of storeys) expect(counts.get(s.id) ?? 0).toBeGreaterThan(0);
    // the containment helper reads the same storeys without writing anything
    const spatial = storeyContainment(makeReader(parseStep(text)));
    expect(spatial.storeys.map(s => s.name)).toEqual(['T/FDN', 'Level 1', 'Level 2', 'Roof']);
  });
});

describe('storey ids recorded by an OEBF export (OEBF_Bundle Levels)', () => {
  it('reuses the recorded level id when name and elevation match', async () => {
    const levels = JSON.stringify([{ id: 'storey-ground', name: 'Level 1', elevation: 0.5 }, { id: 'storey-x', name: 'Level 2', elevation: 9 }]);
    const body = [
      `#9000=IFCPROPERTYSINGLEVALUE('Levels',$,IFCTEXT('${levels}'),$);`,
      `#9001=IFCPROPERTYSET('psetx0000000000000001',$,'OEBF_Bundle',$,(#9000));`,
      `#9002=IFCRELDEFINESBYPROPERTIES('relx0000000000000001',$,$,$,(#1),#9001);`,
    ].join('\n');
    const a = memoryAdapter();
    const { storeys } = await importIfcText(ifc({ storeys: [{ name: 'Level 1', z: 0 }, { name: 'Level 2', z: 3 }], body }), a);
    expect(storeys.map(s => s.id)).toEqual(['storey-ground', 'storey-level-2']);
  });
});
