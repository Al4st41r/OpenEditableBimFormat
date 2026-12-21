/**
 * ifcImportReport317.test.js — the browser IFC importer's import report (#317): the ImportReport class (the port of
 * ifc-tools ifc_import_report.py), the class rules, and what importIfcText records for synthetic files: every
 * IfcProduct is imported, folded or skipped, with a reason, and the totals account for all of them.
 */

import { describe, it, expect } from 'vitest';
import { importIfcText, freeBox } from './ifcImporter.js';
import { ImportReport, skipReason, foldedInto, WARNINGS_PER_REASON } from './importReport.js';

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

/** A small IFC4 file: a context, a 2 x 1 x 0.5 extruded box (#27) and the given STEP lines. */
function ifc(body) {
  const lines = [
    `#1=IFCPROJECT('2JgJoeURz0pxG8eSFLPu_C',$,'Report',$,$,$,$,(#10),#5);`,
    `#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
    `#5=IFCUNITASSIGNMENT((#2));`,
    `#6=IFCCARTESIANPOINT((0.,0.,0.));`,
    `#7=IFCDIRECTION((0.,0.,1.));`,
    `#8=IFCDIRECTION((1.,0.,0.));`,
    `#9=IFCAXIS2PLACEMENT3D(#6,#7,#8);`,
    `#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);`,
    `#21=IFCCARTESIANPOINT((1.,0.5));`,
    `#22=IFCAXIS2PLACEMENT2D(#21,$);`,
    `#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,#22,2.,1.);`,
    `#25=IFCAXIS2PLACEMENT3D(#6,$,$);`,
    `#27=IFCEXTRUDEDAREASOLID(#23,#25,#7,0.5);`,
    `#29=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#27));`,
    `#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#29));`,
  ];
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\n${body}\nENDSEC;\nEND-ISO-10303-21;`;
}
/** A product line of `type` with a body (#30) or none; attribute 6 is its representation. */
const product = (n, type, name, { body = true, tail = '' } = {}) =>
  `#${n}=${type}('guid${String(n).padStart(17, '0')}',$,'${name}',$,$,$,${body ? '#30' : '$'}${tail});`;
const aggregate = (n, whole, parts) => `#${n}=IFCRELAGGREGATES('agg${String(n).padStart(19, '0')}',$,$,$,#${whole},(${parts.map(p => `#${p}`).join(',')}));`;
const voids = (n, host, opening) => `#${n}=IFCRELVOIDSELEMENT('void${String(n).padStart(18, '0')}',$,$,$,#${host},#${opening});`;

/** A STEP entity as the report sees it: type, id, [GlobalId, owner, Name]. */
const ent = (id, type, name = null, guid = null) => ({ id, type, attrs: [guid, null, name] });
const outcomeOf = (report, cls) => report.products.filter(p => p.ifc_class === cls);

describe('ImportReport (#317)', () => {
  it('lets an import win over an earlier folded or skipped outcome; otherwise the first outcome stands', () => {
    const r = new ImportReport('a.ifc', 'IFC4');
    const w = ent(1, 'IFCWALL', 'W');
    r.folded(w, 'its 2 parts');
    r.imported(w, 'element', 'wall-1');
    expect(r.toDict().products[0]).toMatchObject({ outcome: 'imported', as: 'element', id: 'wall-1' });
    const s = ent(2, 'IFCSLAB', 'S');
    r.folded(s, 'first');
    r.skipped(s, 'second');
    r.folded(s, 'third');
    expect(r.toDict().products.find(p => p.ifc_class === 'IfcSlab')).toMatchObject({ outcome: 'folded', into: 'first' });
  });

  it('warns "skipped <Class> <Name>: <reason>" and caps the warnings per class and reason', () => {
    const warnings = [];
    const r = new ImportReport('a.ifc', 'IFC4', warnings);
    const total = WARNINGS_PER_REASON + 3;
    for (let i = 0; i < total; i++) r.skipped(ent(10 + i, 'IFCCHIMNEY', `C${i}`), 'no shape');
    r.skipped(ent(99, 'IFCCHIMNEY', 'Other'), 'other reason');
    expect(warnings[0]).toBe('skipped IfcChimney C0: no shape');
    expect(warnings).toHaveLength(WARNINGS_PER_REASON + 1);
    r.finish(new Map());
    expect(warnings).toHaveLength(WARNINGS_PER_REASON + 2);
    expect(warnings.at(-1)).toBe('skipped 3 more IfcChimney: no shape');
  });

  it('finish() folds the spatial structure, skips annotation and unknown products, and ignores non-products', () => {
    const r = new ImportReport('a.ifc', 'IFC4');
    const entities = new Map([
      [1, ent(1, 'IFCBUILDINGSTOREY', 'L1')], [2, ent(2, 'IFCSITE', 'Site')], [3, ent(3, 'IFCBUILDING', 'B')],
      [4, ent(4, 'IFCANNOTATION', 'Note')], [5, ent(5, 'IFCCHIMNEY', 'Flue')],
      [6, ent(6, 'IFCWALLTYPE', 'WT')], [7, ent(7, 'IFCPROPERTYSET', 'PS')],
    ]);
    r.finish(entities);
    const { products } = r.toDict();
    expect(products.map(p => p.ifc_class).sort()).toEqual(['IfcAnnotation', 'IfcBuilding', 'IfcBuildingStorey', 'IfcChimney', 'IfcSite']);
    for (const cls of ['IfcBuildingStorey', 'IfcSite', 'IfcBuilding']) expect(products.find(p => p.ifc_class === cls).outcome).toBe('folded');
    expect(products.find(p => p.ifc_class === 'IfcAnnotation')).toMatchObject({ outcome: 'skipped', reason: skipReason('IFCANNOTATION', 'IFC4') });
    expect(products.find(p => p.ifc_class === 'IfcChimney').reason).toBe('the importer does not read this class');
  });

  it('classes() sorts by class and counts; the totals add up', () => {
    const r = new ImportReport('a.ifc', 'IFC4');
    r.imported(ent(1, 'IFCWALL', 'W1'), 'element', 'w1');
    r.imported(ent(2, 'IFCWALL', 'W2'), 'element', 'w2');
    r.folded(ent(3, 'IFCSLAB', 'S'), 'its 2 parts');
    r.skipped(ent(4, 'IFCBEAM', 'B'), 'it has no body shape');
    const rows = r.classes();
    expect(rows.map(x => x.ifc_class)).toEqual(['IfcBeam', 'IfcSlab', 'IfcWall']);
    expect(rows[2]).toMatchObject({ found: 2, imported: { element: 2 }, folded: 0, skipped: 0 });
    expect(rows[1]).toMatchObject({ found: 1, folded: 1, folded_into: { 'its 2 parts': 1 } });
    expect(rows[0].reasons).toEqual({ 'it has no body shape': 1 });
    const d = r.toDict();
    expect(d).toMatchObject({ source: 'a.ifc', schema: 'IFC4', totals: { found: 4, imported: 2, folded: 1, skipped: 1 } });
  });
});

describe('class rules (#317)', () => {
  it('skips a reinforcing bar (a subclass of IfcReinforcingElement) with the reinforcement reason', () => {
    expect(skipReason('IFCREINFORCINGBAR', 'IFC4')).toBe('reinforcement (bars, mesh, tendons) is not imported');
    expect(skipReason('IFCWALL', 'IFC4')).toBeNull();
  });

  it('folds a storey into its own group', () => {
    expect(foldedInto('IFCBUILDINGSTOREY', 'IFC4')).toBe('a storey group of its own (#299)');
    expect(foldedInto('IFCWALL', 'IFC4')).toBeNull();
  });
});

describe('importIfcText report (#317)', () => {
  const run = async (body) => {
    const a = memoryAdapter();
    const result = await importIfcText(ifc(body), a, { sourceFile: 'r.ifc' });
    return { a, ...result };
  };
  const accounted = (report) => {
    const { found, imported, folded, skipped } = report.totals;
    expect(imported + folded + skipped).toBe(found);
    expect(report.products).toHaveLength(found);
  };

  it('imports a bodiless stair as a group of its flight and the flight as an Object with a box symbol (#324)', async () => {
    const { a, report, objectIds, symbolIds } = await run([
      product(40, 'IFCSTAIR', 'Stair', { body: false }),
      product(41, 'IFCSTAIRFLIGHT', 'Flight', {}),
      aggregate(42, 40, [41]),
    ].join('\n'));
    const stair = outcomeOf(report, 'IfcStair')[0];
    expect(stair).toMatchObject({ outcome: 'imported', as: 'group' });
    const flight = outcomeOf(report, 'IfcStairFlight')[0];
    expect(flight).toMatchObject({ outcome: 'imported', as: 'object' });
    expect(symbolIds[0]).toMatch(/^symbol-imported-stair-flight-/);
    const obj = read(a, `objects/${objectIds[0]}.json`);
    expect(flight.id).toBe(objectIds[0]);
    expect(obj.symbol_id).toBe(symbolIds[0]);
    expect(obj.position).toBeTruthy();
    expect(obj).toHaveProperty('rotation_deg');
    accounted(report);
  });

  it('skips a reinforcing bar with the reinforcement reason', async () => {
    const { report, warnings } = await run(product(40, 'IFCREINFORCINGBAR', 'Bar'));
    expect(outcomeOf(report, 'IfcReinforcingBar')[0]).toMatchObject({ outcome: 'skipped', reason: skipReason('IFCREINFORCINGBAR', 'IFC4') });
    expect(warnings.some(w => w.startsWith('skipped IfcReinforcingBar Bar: reinforcement'))).toBe(true);
    accounted(report);
  });

  it('imports a footing with an extruded body as an element with ifc_type IfcFooting', async () => {
    const { a, report, elementIds } = await run(product(40, 'IFCFOOTING', 'Pad'));
    expect(outcomeOf(report, 'IfcFooting')[0]).toMatchObject({ outcome: 'imported', as: 'element' });
    expect(elementIds).toHaveLength(1);
    expect(read(a, `elements/${elementIds[0]}.json`).ifc_type).toBe('IfcFooting');
    accounted(report);
  });

  it('skips a chimney with no representation: it has no body shape', async () => {
    const { report } = await run(product(40, 'IFCCHIMNEY', 'Flue', { body: false }));
    expect(outcomeOf(report, 'IfcChimney')[0]).toMatchObject({ outcome: 'skipped', reason: 'it has no body shape' });
    accounted(report);
  });

  it('folds a building element part into the imported wall that has a body', async () => {
    const { report } = await run([
      product(40, 'IFCWALL', 'Main wall'),
      product(41, 'IFCBUILDINGELEMENTPART', 'Layer', {}),
      aggregate(42, 40, [41]),
    ].join('\n'));
    const part = outcomeOf(report, 'IfcBuildingElementPart')[0];
    expect(part.outcome).toBe('folded');
    expect(part.into).toBe('IfcWall Main wall');
    accounted(report);
  });

  it('skips an opening whose host was not imported', async () => {
    for (const host of [product(40, 'IFCREINFORCINGBAR', 'Bar'), product(40, 'IFCCHIMNEY', 'Flue', { body: false })]) {
      const { report } = await run([
        host,
        `#41=IFCOPENINGELEMENT('open00000000000000001',$,'Hole',$,$,$,#30,$,.OPENING.);`,
        voids(42, 40, 41),
      ].join('\n'));
      expect(outcomeOf(report, 'IfcOpeningElement')[0]).toMatchObject({ outcome: 'skipped', reason: 'the element it cuts was not imported' });
      accounted(report);
    }
  });
});

describe('freeBox (#317)', () => {
  it('measures a 2 x 1 x 0.5 box turned 90 degrees as width 2, depth 1, height 0.5', () => {
    // the box's long side runs along world Y once the frame is turned
    const points = [];
    for (const x of [0, 1]) for (const y of [0, 2]) for (const z of [0, 0.5]) points.push([x, y, z]);
    const box = freeBox(points, 90);
    expect(box.width).toBeCloseTo(2, 9);
    expect(box.depth).toBeCloseTo(1, 9);
    expect(box.height).toBeCloseTo(0.5, 9);
    expect(box.position.z).toBe(0);
  });
});

describe('importer version', () => {
  it('names the importer and the build version in the report', async () => {
    const { IMPORTER } = await import('../appVersion.js');
    const d = new ImportReport('a.ifc', 'IFC4').toDict();
    expect(d.importer).toEqual(IMPORTER);
    expect(IMPORTER.name).toBe('oebf-viewer');
    expect(IMPORTER.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
