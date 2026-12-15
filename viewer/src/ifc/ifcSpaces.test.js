/**
 * ifcSpaces.test.js — Spaces (#302) through the browser IFC exporter and importer, as ifc_exporter._export_spaces and
 * ifc_importer._import_spaces: an IfcSpace aggregated by its storey with its net boundary as body and
 * Qto_SpaceBaseQuantities; back in, a Space with a seed inside its footprint, its name, number and storey.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportBundleToIfc } from './ifcExporter.js';
import { importIfcText, spaceNames } from './ifcImporter.js';
import { seedInside, pointInRing } from './seedInside.js';
import { parseStep } from './stepParser.js';
import { readSpaceInputs, deriveSpaces } from '../spaces/bundleSpaces.js';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
const SPACE = 'spaces/space-living-gf.json';

/** The example bundle as an adapter over a Map of path -> JSON text, with `edit(map)` applied first. */
function bundleAdapter(edit = () => {}) {
  const store = new Map();
  const walk = (dir) => {
    for (const ent of fs.readdirSync(path.join(BUNDLE, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(rel);
      else if (rel.endsWith('.json')) store.set(rel, fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));
    }
  };
  walk('');
  edit(store);
  return memoryAdapter(store);
}

function memoryAdapter(store = new Map()) {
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

const editJson = (store, p, fn) => { const d = JSON.parse(store.get(p)); fn(d); store.set(p, JSON.stringify(d)); };

/** The STEP entities, with a lookup of the entities of a type. */
function step(text) {
  const byId = parseStep(text);
  const all = (type) => [...byId.entries()].filter(([, e]) => e.type === type).map(([id, e]) => ({ id, ...e }));
  return { byId, all };
}

/** {name: value} of the property set or quantity set `name` on product `id`. */
function setOn({ byId, all }, id, name) {
  for (const rel of all('IFCRELDEFINESBYPROPERTIES')) {
    if (!rel.attrs[4].some((r) => r.id === id)) continue;
    const set = byId.get(rel.attrs[5].id);
    if (set.attrs[2] !== name) continue;
    const list = set.type === 'IFCELEMENTQUANTITY' ? set.attrs[5] : set.attrs[4];
    return Object.fromEntries(list.map((r) => {
      const q = byId.get(r.id);
      return [q.attrs[0], q.type === 'IFCPROPERTYSINGLEVALUE' ? q.attrs[2] : { type: q.type, value: q.attrs[3] }];
    }));
  }
  return null;
}

afterEach(() => vi.restoreAllMocks());

describe('browser IFC export of spaces (#302)', () => {
  it('writes one IfcSpace aggregated by its storey, with its name, number, body and quantities', async () => {
    const adapter = bundleAdapter((s) => editJson(s, SPACE, (d) => { d.properties.occupancy = 'Living'; }));
    const f = step(await exportBundleToIfc(adapter));
    const spaces = f.all('IFCSPACE');
    expect(spaces).toHaveLength(1);
    const sp = spaces[0];
    expect(sp.attrs[2]).toBe('Living Room');
    expect(sp.attrs[7]).toBe('G01');
    expect(sp.attrs[8]).toEqual({ type: 'enum', value: 'ELEMENT' });
    // aggregated by the Ground Floor storey, and in no containment
    const agg = f.all('IFCRELAGGREGATES').filter((r) => r.attrs[5].some((x) => x.id === sp.id));
    expect(agg).toHaveLength(1);
    const storey = f.byId.get(agg[0].attrs[4].id);
    expect(storey.type).toBe('IFCBUILDINGSTOREY');
    expect(storey.attrs[2]).toBe('Ground Floor');
    expect(f.all('IFCRELCONTAINEDINSPATIALSTRUCTURE').some((r) => r.attrs[4].some((x) => x.id === sp.id))).toBe(false);
    // quantities, rounded to 1e-6 as the Python exporter
    const q = setOn(f, sp.id, 'Qto_SpaceBaseQuantities');
    expect(q.NetFloorArea).toEqual({ type: 'IFCQUANTITYAREA', value: 41.9531 });
    expect(q.GrossFloorArea).toEqual({ type: 'IFCQUANTITYAREA', value: 45.9 });
    expect(q.NetPerimeter).toEqual({ type: 'IFCQUANTITYLENGTH', value: 26.64 });
    // identity, and the number kept out of the property sets
    expect(setOn(f, sp.id, 'OEBF_Element').OebfId).toBe('space-living-gf');
    const props = setOn(f, sp.id, 'OEBF_Properties');
    expect(props.occupancy).toBe('Living');
    expect(props).not.toHaveProperty('number');
    // the body: the net boundary extruded up by the storey height (one storey: 2.7 m)
    const shape = f.byId.get(sp.attrs[6].id);
    const rep = f.byId.get(shape.attrs[2][0].id);
    const solid = f.byId.get(rep.attrs[3][0].id);
    expect(solid.type).toBe('IFCEXTRUDEDAREASOLID');
    expect(solid.attrs[3]).toBeCloseTo(2.7, 9);
    const curve = f.byId.get(f.byId.get(solid.attrs[0].id).attrs[2].id);
    const ring = curve.attrs[0].map((r) => f.byId.get(r.id).attrs[0]);
    let a = 0;
    for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    expect(a / 2).toBeCloseTo(41.9531, 4);
  });

  it('reuses the space provenance GlobalId', async () => {
    const gid = 'OEBFspaceGlobalId00001';
    const adapter = bundleAdapter((s) => editJson(s, SPACE, (d) => { d.provenance = { format: 'ifc', file: 'in.ifc', global_id: gid }; }));
    const f = step(await exportBundleToIfc(adapter));
    expect(f.all('IFCSPACE')[0].attrs[0]).toBe(gid);
  });

  it('writes a space the walls do not enclose with no body or quantities, and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const adapter = bundleAdapter((s) => editJson(s, SPACE, (d) => { d.seed = { x: 20, y: 4.25 }; }));
    const f = step(await exportBundleToIfc(adapter));
    const [sp] = f.all('IFCSPACE');
    expect(sp.attrs[6]).toBeNull();
    expect(setOn(f, sp.id, 'Qto_SpaceBaseQuantities')).toBeNull();
    expect(f.all('IFCRELAGGREGATES').some((r) => r.attrs[5].some((x) => x.id === sp.id))).toBe(true);
    expect(warn.mock.calls.flat().join('\n')).toContain('space space-living-gf is exported with no body or quantities: the walls of its storey do not enclose its seed');
  });

  it('writes no IfcSpace for a bundle with no spaces', async () => {
    const adapter = bundleAdapter((s) => editJson(s, 'model.json', (m) => { delete m.spaces; }));
    expect(step(await exportBundleToIfc(adapter)).all('IFCSPACE')).toEqual([]);
  });
});

describe('browser IFC import of spaces (#302)', () => {
  it('round trip of the terraced house keeps the name, number, storey and room', async () => {
    const text = await exportBundleToIfc(bundleAdapter());
    const target = memoryAdapter();
    const res = await importIfcText(text, target, { sourceFile: 'rt.ifc' });
    expect(res.spaceIds).toEqual(['space-living-gf']);
    const space = JSON.parse(target.store.get(SPACE));
    expect(space.name).toBe('Living Room');
    expect(space.properties).toEqual({ number: 'G01' });
    expect(space.storey_id).toBe('storey-ground-floor');
    expect(res.storeys.map((s) => s.id)).toContain(space.storey_id);
    expect(space.provenance).toMatchObject({ format: 'ifc', file: 'rt.ifc', ifc_class: 'IfcSpace' });
    // the model.json the editor writes from the result: the boundary is derived again from the imported walls
    await target.writeJson('model.json', {
      elements: res.elementIds, slabs: res.slabIds, storeys: res.storeys.map((s) => s.id), spaces: res.spaceIds,
    });
    const [derived] = deriveSpaces(await readSpaceInputs((p) => target.readJson(p)));
    expect(derived.status).toBe('ok');
    expect(derived.net_area_m2).toBeCloseTo(41.9531, 4);
  });

  it('reads a space from another tool: number in Name, room in LongName, seed inside an L footprint', async () => {
    const ring = [[0, 0], [6, 0], [6, 1], [1, 1], [1, 6], [0, 6]];
    const pts = ring.map(([x, y], i) => `#${60 + i}=IFCCARTESIANPOINT((${x}.,${y}.));`);
    const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj000000000000000000',$,'P',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCLOCALPLACEMENT($,#11);
#20=IFCBUILDINGSTOREY('storey0000000000000000',$,'Ground',$,$,#12,$,$,.ELEMENT.,0.);
#30=IFCSPACE('spaceguid0000000000001',$,'G02',$,$,#12,#40,'Kitchen',.ELEMENT.,$,$);
#31=IFCRELAGGREGATES('agg0000000000000000001',$,$,$,#20,(#30));
${pts.join('\n')}
#50=IFCPOLYLINE((${ring.map((_, i) => `#${60 + i}`).join(',')},#60));
#51=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#50);
#52=IFCDIRECTION((0.,0.,1.));
#53=IFCEXTRUDEDAREASOLID(#51,#11,#52,2.5);
#54=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#53));
#40=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
ENDSEC;
END-ISO-10303-21;`;
    const target = memoryAdapter();
    const res = await importIfcText(text, target);
    expect(res.spaceIds).toEqual(['space-kitchen']);
    const doc = JSON.parse(target.store.get('spaces/space-kitchen.json'));
    expect(doc.name).toBe('Kitchen');
    expect(doc.properties).toEqual({ number: 'G02' });
    expect(doc.storey_id).toBe('storey-ground');
    expect(doc.provenance.global_id).toBe('spaceguid0000000000001');
    expect(pointInRing([doc.seed.x, doc.seed.y], ring)).toBe(true);
  });

  it('skips a space with no readable footprint, with a warning', async () => {
    const text = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#20=IFCBUILDINGSTOREY('storey0000000000000000',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#30=IFCSPACE('spaceguid0000000000001',$,'Lounge',$,$,$,$,$,.ELEMENT.,$,$);
#31=IFCRELAGGREGATES('agg0000000000000000001',$,$,$,#20,(#30));
ENDSEC;
END-ISO-10303-21;`;
    const res = await importIfcText(text, memoryAdapter());
    expect(res.spaceIds).toEqual([]);
    expect(res.warnings).toContain('skipped IfcSpace Lounge: its footprint could not be read, so it has no seed point');
  });
});

describe('spaceNames', () => {
  const e = (name, longName) => ({ attrs: ['g', null, name, null, null, null, null, longName] });
  it('an OEBF export: Name is the name, LongName the number', () => {
    expect(spaceNames(e('Living Room', 'G01'), 'space-living')).toEqual(['Living Room', 'G01']);
    expect(spaceNames(e('Living Room', null), 'space-living')).toEqual(['Living Room', null]);
  });
  it('another tool: LongName is the name, Name the number unless the same', () => {
    expect(spaceNames(e('G02', 'Kitchen'), null)).toEqual(['Kitchen', 'G02']);
    expect(spaceNames(e('Kitchen', 'Kitchen'), null)).toEqual(['Kitchen', null]);
    expect(spaceNames(e('Lounge', null), null)).toEqual(['Lounge', null]);
    expect(spaceNames(e(null, null), null)).toEqual(['Space', null]);
  });
});

describe('seedInside (spaces.py seed_inside)', () => {
  it('a rectangle gives its centroid', () => {
    const [x, y] = seedInside([[0, 0], [4, 0], [4, 2], [0, 2]]);
    expect(x).toBeCloseTo(2, 9);
    expect(y).toBeCloseTo(1, 9);
  });
  it('a U shape gives the middle of its widest chord', () => {
    const u = [[0, 0], [6, 0], [6, 4], [5, 4], [5, 1], [1, 1], [1, 4], [0, 4]];
    const [x, y] = seedInside(u);
    expect(pointInRing([x, y], u)).toBe(true);
    expect(y > 0 && y < 1).toBe(true);
    expect(x).toBeCloseTo(3, 9);
  });
  it('a ring with no area gives null', () => {
    expect(seedInside([[0, 0], [1, 0], [2, 0]])).toBeNull();
  });
});
