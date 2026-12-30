/**
 * ifcSlabOpenings.test.js — openings in slabs (#258) in the viewer's IFC export and import, as ifc-tools
 * tests/test_slab_openings_258.py: an IfcOpeningElement voiding the slab's product, its body the boundary path extruded
 * straight through the slab's depth plus SLAB_CUT_MARGIN; read back from OEBF_Bundle.Openings, from the opening's shape
 * when the bundle records are stripped, from a foreign IfcSlab's rectangular opening, and from a boolean cut.
 */

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportBundleToIfc, SLAB_CUT_MARGIN } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
import { parseStep } from './stepParser.js';
import { makeReader, bodyItems } from './ifcShapes.js';
import { openingRing } from './ifcMesh.js';

const EXAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
const OUTLINE = [[4.6, 7.5], [4.9, 7.5], [4.9, 7.8], [4.6, 7.8]];   // the example's soil stack opening, in plan

/** The example bundle read from disk. */
function exampleAdapter() {
  return { async readJson(p) { return JSON.parse(fs.readFileSync(path.join(EXAMPLE, p), 'utf8')); } };
}

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async readJson(p) {
      if (!store.has(p)) throw new Error(`Missing: ${p}`);
      return JSON.parse(store.get(p));
    },
    async writeJson(p, data) { store.set(p, JSON.stringify(data)); },
    async writeRaw(p, text) { store.set(p, text); },
  };
}

/** The same closed outline within tol, whatever corner it starts at and whichever way it runs. */
function sameRing(got, want, tol = 1e-3) {
  if (got.length !== want.length) return false;
  for (const ring of [want, [...want].reverse()]) {
    for (let k = 0; k < ring.length; k++) {
      const turned = ring.slice(k).concat(ring.slice(0, k));
      if (got.every((p, i) => Math.abs(p[0] - turned[i][0]) <= tol && Math.abs(p[1] - turned[i][1]) <= tol)) return true;
    }
  }
  return false;
}

const ringOf = (p) => p.segments.map(s => [s.start.x, s.start.y]);
/** Entities of one type, each with its STEP id (parseStep keys the map by id but leaves it off the entity). */
const of = (ents, type) => [...ents].filter(([, e]) => e.type === type).map(([id, e]) => ({ id, ...e }));

let exported = null;
async function exampleIfc() {
  exported ??= await exportBundleToIfc(exampleAdapter());
  return exported;
}

describe('export: a slab opening voids its slab (#258)', () => {
  it('writes an IfcOpeningElement (.OPENING.) voiding the ground floor slab, its outline the boundary path', async () => {
    const ents = parseStep(await exampleIfc());
    const reader = makeReader(ents);
    const opening = of(ents, 'IFCOPENINGELEMENT').find(e => e.attrs[8]?.value === 'OPENING');
    expect(opening).toBeTruthy();
    expect(opening.attrs[2]).toMatch(/soil stack/);
    const rel = of(ents, 'IFCRELVOIDSELEMENT').find(r => r.attrs[5]?.id === opening.id);
    const host = ents.get(rel.attrs[4].id);
    expect(host.type).toBe('IFCSLAB');
    expect(host.attrs[2]).toMatch(/Ground floor concrete slab/);
    expect(sameRing(openingRing(reader, opening), OUTLINE, 1e-6)).toBe(true);
    // OEBF_Element identity set
    const psetRel = of(ents, 'IFCRELDEFINESBYPROPERTIES').find(r => r.attrs[4].some(x => x.id === opening.id));
    const pset = ents.get(psetRel.attrs[5].id);
    expect(pset.attrs[2]).toBe('OEBF_Element');
    expect(ents.get(pset.attrs[4][0].id).attrs[2].value ?? ents.get(pset.attrs[4][0].id).attrs[2]).toBeTruthy();
  });

  it('extrudes it from the margin above the slab top through its thickness plus twice the margin', async () => {
    const ents = parseStep(await exampleIfc());
    const reader = makeReader(ents);
    const opening = of(ents, 'IFCOPENINGELEMENT').find(e => e.attrs[8]?.value === 'OPENING');
    const [{ item, m }] = bodyItems(reader, opening);
    expect(item.type).toBe('IFCEXTRUDEDAREASOLID');
    expect(ents.get(item.attrs[0].id).type).toBe('IFCARBITRARYCLOSEDPROFILEDEF');
    expect(ents.get(ents.get(item.attrs[0].id).attrs[2].id).type).toBe('IFCPOLYLINE');
    expect(m[2][3]).toBeCloseTo(0 + SLAB_CUT_MARGIN, 9);   // slab-gf: elevation 0
    expect(ents.get(item.attrs[2].id).attrs[0]).toEqual([0, 0, -1]);
    expect(item.attrs[3]).toBeCloseTo(0.15 + 2 * SLAB_CUT_MARGIN, 9);
  });

  it('records the opening and its boundary path in the project OEBF_Bundle set', async () => {
    const ents = parseStep(await exampleIfc());
    const pset = of(ents, 'IFCPROPERTYSET').find(p => p.attrs[2] === 'OEBF_Bundle');
    const props = Object.fromEntries(pset.attrs[4].map(r => ents.get(r.id)).map(p => [p.attrs[0], JSON.parse(p.attrs[2].value ?? p.attrs[2])]));
    expect(props.Openings['opening-slab-gf-soil-stack'].boundary_path_id).toBe('path-opening-slab-gf-soil-stack');
    expect(props.Paths['path-opening-slab-gf-soil-stack'].closed).toBe(true);
    const rel = of(ents, 'IFCRELDEFINESBYPROPERTIES').find(r => r.attrs[5].id === pset.id);
    expect(ents.get(rel.attrs[4][0].id).type).toBe('IFCPROJECT');
  });

  it('voids a membrane slab written as an IfcCovering, and skips an opening whose slab is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const square = (x0, y0, x1, y1) => ({
      id: 'p', type: 'Path', closed: true,
      segments: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((a, i, r) => ({ type: 'line', start: { x: a[0], y: a[1], z: 0 }, end: { x: r[(i + 1) % 4][0], y: r[(i + 1) % 4][1], z: 0 } })),
    });
    const adapter = memoryAdapter({
      'manifest.json': { project_name: 'M' },
      'model.json': { elements: [], slabs: ['dpm'], openings: ['o1', 'o2'] },
      'slabs/dpm.json': { id: 'dpm', type: 'Slab', function: 'membrane', boundary_path_id: 'pb', thickness_m: 0.002, elevation_m: -0.15 },
      'paths/pb.json': { ...square(0, 0, 4, 3), id: 'pb' },
      'openings/o1.json': { id: 'o1', type: 'Opening', host_element_id: 'dpm', boundary_path_id: 'po' },
      'paths/po.json': { ...square(1, 1, 1.2, 1.3), id: 'po' },
      'openings/o2.json': { id: 'o2', type: 'Opening', host_element_id: 'nope', boundary_path_id: 'po' },
    });
    const ents = parseStep(await exportBundleToIfc(adapter));
    warn.mockRestore();
    const openings = of(ents, 'IFCOPENINGELEMENT');
    expect(openings).toHaveLength(1);
    const rel = of(ents, 'IFCRELVOIDSELEMENT')[0];
    expect(ents.get(rel.attrs[4].id).type).toBe('IFCCOVERING');
    const [{ m }] = bodyItems(makeReader(ents), openings[0]);
    expect(m[2][3]).toBeCloseTo(-0.15 + SLAB_CUT_MARGIN, 9);
  });
});

describe('import: a slab opening comes back (#258)', () => {
  it('restores the slab opening as written from OEBF_Bundle.Openings', async () => {
    const adapter = memoryAdapter();
    const { openingIds } = await importIfcText(await exampleIfc(), adapter);
    expect(openingIds).toContain('opening-slab-gf-soil-stack');
    const op = JSON.parse(adapter.store.get('openings/opening-slab-gf-soil-stack.json'));
    expect(op.host_element_id).toBe('slab-gf');
    expect(op.boundary_path_id).toBe('path-opening-slab-gf-soil-stack');
    expect(op.provenance.ifc_class).toBe('IfcOpeningElement');
    const p = JSON.parse(adapter.store.get(`paths/${op.boundary_path_id}.json`));
    expect(sameRing(ringOf(p), OUTLINE)).toBe(true);
  });

  it('reads the outline from the opening shape when the OEBF_Bundle set is stripped', async () => {
    const stripped = (await exampleIfc()).replace("'OEBF_Bundle'", "'Other_Bundle'");
    const adapter = memoryAdapter();
    const { openingIds } = await importIfcText(stripped, adapter);
    expect(openingIds).toContain('opening-slab-gf-soil-stack');
    const op = JSON.parse(adapter.store.get('openings/opening-slab-gf-soil-stack.json'));
    expect(op).toMatchObject({ host_element_id: 'slab-gf', boundary_path_id: 'path-opening-slab-gf-soil-stack' });
    expect(op.provenance).toMatchObject({ format: 'ifc', ifc_class: 'IfcOpeningElement' });
    const p = JSON.parse(adapter.store.get('paths/path-opening-slab-gf-soil-stack.json'));
    expect(p.closed).toBe(true);
    expect(p.segments.every(s => s.type === 'line')).toBe(true);
    expect(sameRing(ringOf(p), OUTLINE)).toBe(true);
  });
});

// A foreign IfcSlab in millimetres (8 x 6 m, 200 mm, top at 3 m, placed at x 1000 mm), with a rectangular opening
// placed relative to it and turned 90 degrees, and a second slab with a boolean cut.
const FOREIGN = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','Other tool','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCPROJECT('0Proj00000000000000000',$,'Foreign',$,$,$,$,$,#2);
#10=IFCCARTESIANPOINT((1000.,0.,2800.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCLOCALPLACEMENT($,#11);
#13=IFCCARTESIANPOINT((0.,0.));
#14=IFCCARTESIANPOINT((8000.,0.));
#15=IFCCARTESIANPOINT((8000.,6000.));
#16=IFCCARTESIANPOINT((0.,6000.));
#17=IFCPOLYLINE((#13,#14,#15,#16,#13));
#18=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#17);
#19=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCAXIS2PLACEMENT3D(#19,$,$);
#21=IFCDIRECTION((0.,0.,1.));
#22=IFCEXTRUDEDAREASOLID(#18,#20,#21,200.);
#23=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCSLAB('1Slab00000000000000000',$,'Floor',$,$,#12,#24,$,.FLOOR.);
#30=IFCCARTESIANPOINT((2000.,3000.,-50.));
#31=IFCDIRECTION((0.,1.,0.));
#32=IFCAXIS2PLACEMENT3D(#30,$,#31);
#33=IFCLOCALPLACEMENT(#12,#32);
#34=IFCCARTESIANPOINT((0.,0.));
#35=IFCAXIS2PLACEMENT2D(#34,$);
#36=IFCRECTANGLEPROFILEDEF(.AREA.,$,#35,400.,600.);
#37=IFCEXTRUDEDAREASOLID(#36,#20,#21,300.);
#38=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#37));
#39=IFCPRODUCTDEFINITIONSHAPE($,$,(#38));
#40=IFCOPENINGELEMENT('2Open00000000000000000',$,'Riser',$,$,#33,#39,$,.OPENING.);
#41=IFCRELVOIDSELEMENT('3Rel000000000000000000',$,$,$,#25,#40);
#50=IFCCARTESIANPOINT((0.,0.,0.));
#51=IFCAXIS2PLACEMENT3D(#50,$,$);
#52=IFCLOCALPLACEMENT($,#51);
#53=IFCCARTESIANPOINT((10000.,0.,-100.));
#54=IFCAXIS2PLACEMENT3D(#53,$,$);
#55=IFCEXTRUDEDAREASOLID(#18,#54,#21,100.);
#56=IFCCARTESIANPOINT((11000.,1000.,-200.));
#57=IFCAXIS2PLACEMENT3D(#56,$,$);
#58=IFCRECTANGLEPROFILEDEF(.AREA.,$,#35,500.,500.);
#59=IFCEXTRUDEDAREASOLID(#58,#57,#21,400.);
#60=IFCBOOLEANRESULT(.DIFFERENCE.,#55,#59);
#61=IFCSHAPEREPRESENTATION($,'Body','CSG',(#60));
#62=IFCPRODUCTDEFINITIONSHAPE($,$,(#61));
#63=IFCSLAB('4Slab00000000000000000',$,'Deck',$,$,#52,#62,$,.FLOOR.);
ENDSEC;
END-ISO-10303-21;
`;

describe('import: a foreign slab opening (#258)', () => {
  it('reads a rectangular opening voiding a foreign IfcSlab in world metres', async () => {
    const adapter = memoryAdapter();
    const { slabIds, openingIds, warnings } = await importIfcText(FOREIGN, adapter, { sourceFile: 'f.ifc' });
    expect(slabIds).toHaveLength(2);
    const id = openingIds.find(o => !o.includes('-cut-'));
    const op = JSON.parse(adapter.store.get(`openings/${id}.json`));
    const slabId = slabIds.find(s => JSON.parse(adapter.store.get(`slabs/${s}.json`)).description === 'Floor');
    expect(op).toMatchObject({ description: 'Riser', host_element_id: slabId, boundary_path_id: `path-${id}` });
    expect(op.provenance).toMatchObject({ file: 'f.ifc', global_id: '2Open00000000000000000', ifc_class: 'IfcOpeningElement' });
    expect(op.ifc_type).toBeUndefined();
    // centre (1 + 2, 3) m; 400 mm along local x, which is turned to world y; 600 mm along world x
    const p = JSON.parse(adapter.store.get(`paths/${op.boundary_path_id}.json`));
    expect(p.closed).toBe(true);
    expect(sameRing(ringOf(p), [[2.7, 2.8], [3.3, 2.8], [3.3, 3.2], [2.7, 3.2]])).toBe(true);
    const ring = ringOf(p);
    const signed = ring.reduce((s, a, i) => { const b = ring[(i + 1) % ring.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0);
    expect(signed).toBeGreaterThan(0);   // anticlockwise
    expect(warnings.filter(w => /opening/.test(w))).toEqual([]);
  });

  it('reads an upright boolean cut out of a foreign slab as opening-<slab>-cut-1', async () => {
    const adapter = memoryAdapter();
    const { slabIds, openingIds } = await importIfcText(FOREIGN, adapter);
    const deck = slabIds.find(s => JSON.parse(adapter.store.get(`slabs/${s}.json`)).description === 'Deck');
    expect(openingIds).toContain(`opening-${deck}-cut-1`);
    const op = JSON.parse(adapter.store.get(`openings/opening-${deck}-cut-1.json`));
    expect(op.host_element_id).toBe(deck);
    const p = JSON.parse(adapter.store.get(`paths/${op.boundary_path_id}.json`));
    expect(sameRing(ringOf(p), [[10.75, 0.75], [11.25, 0.75], [11.25, 1.25], [10.75, 1.25]])).toBe(true);
  });

  it('skips with a warning an opening whose plan outline cannot be read', async () => {
    const text = FOREIGN.replace('#39=IFCPRODUCTDEFINITIONSHAPE($,$,(#38));', '#39=IFCPRODUCTDEFINITIONSHAPE($,$,());');
    const adapter = memoryAdapter();
    const { openingIds, warnings } = await importIfcText(text, adapter);
    expect(openingIds.filter(o => !o.includes('-cut-'))).toEqual([]);
    expect(warnings.some(w => /Riser.*plan outline in the slab cannot be read/.test(w))).toBe(true);
  });
});
