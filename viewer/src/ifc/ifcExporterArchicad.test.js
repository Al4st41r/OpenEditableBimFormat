/**
 * ifcExporterArchicad.test.js — the Archicad export target (#132): presentation layers and the ARCHICAD
 * classification, and the Archicad facts the importer reads back (application, layer, classification).
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
import { parseStep } from './stepParser.js';
import { DEFAULT_LAYERS, DEFAULT_CLASSIFICATIONS, FALLBACK_LAYER, layerFor, classificationFor } from './archicadProfile.js';

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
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

const p = (x, y, z = 0) => ({ x, y, z });
const LAYERS = [
  { layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.1, function: 'finish' },
  { layer: 2, name: 'Block', material_id: 'mat-block', thickness: 0.2, function: 'structure' },
];

function bundle({ wallProps = {}, slabProps = {}, segments } = {}) {
  return memoryAdapter({
    'manifest.json': { project_name: 'Archicad' },
    'model.json': { elements: ['w1'], slabs: ['s1'] },
    'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }, { id: 'mat-block', name: 'Block' }] },
    'elements/w1.json': { id: 'w1', type: 'Element', description: 'W', ifc_type: 'IfcWall', path_id: 'p1', profile_id: 'pr1', cap_start: 'flat', cap_end: 'flat', properties: wallProps },
    'paths/p1.json': { id: 'p1', type: 'Path', closed: false, segments: segments ?? [{ type: 'line', start: p(0, 0), end: p(4, 0) }] },
    'profiles/pr1.json': { id: 'pr1', type: 'Profile', width: 0.3, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5, assembly: LAYERS },
    'slabs/s1.json': { id: 's1', type: 'Slab', description: 'S', ifc_type: 'IfcSlab', boundary_path_id: 'p2', thickness_m: 0.2, elevation_m: 0, material_id: '', properties: slabProps },
    'paths/p2.json': { id: 'p2', type: 'Path', closed: true, segments: [
      { type: 'line', start: p(0, 0), end: p(5, 0) }, { type: 'line', start: p(5, 0), end: p(5, 4) }, { type: 'line', start: p(5, 4), end: p(0, 4) }] },
  });
}

const entitiesOf = text => [...parseStep(text)].map(([id, e]) => ({ id, ...e }));
const ofType = (text, type) => entitiesOf(text).filter(e => e.type === type);

describe('Archicad export target', () => {
  it('leaves the generic output unchanged and rejects an unknown target', async () => {
    const generic = await exportBundleToIfc(bundle());
    const plain = t => t.replace(/'[0-9A-Za-z_$]{22}'/g, "'G'");
    expect(plain(await exportBundleToIfc(bundle(), { target: 'generic' }))).toBe(plain(generic));
    expect(generic).not.toMatch(/IFCPRESENTATIONLAYERASSIGNMENT|IFCCLASSIFICATION/);
    await expect(exportBundleToIfc(bundle(), { target: 'revit' })).rejects.toThrow(/Unknown IFC export target/);
  });

  it('writes one layer per name listing the Body representations of its products', async () => {
    const text = await exportBundleToIfc(bundle(), { target: 'archicad' });
    const byName = Object.fromEntries(ofType(text, 'IFCPRESENTATIONLAYERASSIGNMENT').map(e => [e.attrs[0], e]));
    expect(Object.keys(byName).sort()).toEqual(['OEBF - Slabs', 'OEBF - Walls']);
    const entities = parseStep(text);
    for (const layer of Object.values(byName)) {
      expect(layer.attrs[1]).toBeNull();
      expect(layer.attrs[3]).toBeNull();
      expect(layer.attrs[2].length).toBeGreaterThan(0);
      for (const ref of layer.attrs[2]) expect(entities.get(ref.id).attrs[1]).toBe('Body');
    }
    const wall = ofType(text, 'IFCWALL')[0];
    const bodies = entities.get(wall.attrs[6].id).attrs[2].filter(r => entities.get(r.id).attrs[1] === 'Body').map(r => r.id);
    expect(byName['OEBF - Walls'].attrs[2].map(r => r.id)).toEqual(bodies);
  });

  it('uses properties.layer and properties.archicad_classification over the defaults', async () => {
    const text = await exportBundleToIfc(bundle({ wallProps: { layer: 'A-WALL', archicad_classification: 'Curtain Wall' } }), { target: 'archicad' });
    expect(ofType(text, 'IFCPRESENTATIONLAYERASSIGNMENT').map(e => e.attrs[0]).sort()).toEqual(['A-WALL', 'OEBF - Slabs']);
    expect(ofType(text, 'IFCCLASSIFICATIONREFERENCE').map(e => e.attrs[1]).sort()).toEqual(['Curtain Wall', 'Slab']);
  });

  it('writes the ARCHICAD Classification system, a reference per item and one association per item', async () => {
    const text = await exportBundleToIfc(bundle(), { target: 'archicad' });
    const [system] = ofType(text, 'IFCCLASSIFICATION');
    expect(system.attrs).toEqual(['Graphisoft', 'v 2.0', null, 'ARCHICAD Classification', null, null, null]);
    const refs = ofType(text, 'IFCCLASSIFICATIONREFERENCE');
    expect(refs.map(r => [r.attrs[1], r.attrs[2]]).sort()).toEqual([['Slab', 'Slab'], ['Wall', 'Wall']]);
    for (const r of refs) { expect(r.attrs[0]).toBeNull(); expect(r.attrs[3].id).toBe(system.id); expect(r.attrs).toHaveLength(6); }
    const rels = ofType(text, 'IFCRELASSOCIATESCLASSIFICATION');
    expect(rels).toHaveLength(2);
    const wallRef = refs.find(r => r.attrs[1] === 'Wall');
    const rel = rels.find(r => r.attrs[5].id === wallRef.id);
    expect(rel.attrs).toHaveLength(6);
    expect(rel.attrs[4].map(r => r.id)).toEqual([ofType(text, 'IFCWALL')[0].id]);
  });

  it('puts the parts of a wall written with parts per piece on the wall layer and classification', async () => {
    const L = [{ type: 'line', start: p(0, 0), end: p(0.3, 0) }, { type: 'line', start: p(0.3, 0), end: p(0.3, -3) }];
    const text = await exportBundleToIfc(bundle({ segments: L }), { target: 'archicad', partsPerPiece: true });
    const parts = ofType(text, 'IFCBUILDINGELEMENTPART');
    expect(parts).toHaveLength(2);
    const wallLayer = ofType(text, 'IFCPRESENTATIONLAYERASSIGNMENT').find(e => e.attrs[0] === 'OEBF - Walls');
    expect(wallLayer.attrs[2]).toHaveLength(2);
    const rel = ofType(text, 'IFCRELASSOCIATESCLASSIFICATION').find(r => r.attrs[4].some(x => x.id === parts[0].id));
    expect(rel.attrs[4].map(x => x.id)).toEqual(expect.arrayContaining(parts.map(x => x.id)));
  });

  it('matches the default tables of archicad.py', () => {
    expect(layerFor('IfcWallStandardCase')).toBe(DEFAULT_LAYERS.IfcWall);
    expect(layerFor('IfcFurniture')).toBe(FALLBACK_LAYER);
    expect(classificationFor('IfcOpeningElement')).toBeNull();
    expect(classificationFor('IfcFurniture')).toBe('Element');
    expect(DEFAULT_CLASSIFICATIONS.IfcCovering).toBe('Covering');
  });
});

describe('Archicad facts on import (#132)', () => {
  it('reads application, layer and classification back from an Archicad-profile export', async () => {
    const text = (await exportBundleToIfc(bundle(), { target: 'archicad' }))
      .replace(/^ENDSEC;\s*END-ISO/m, "#990001=IFCAPPLICATION($,'26.0','ARCHICAD','ARCHICAD');\nENDSEC;\nEND-ISO");
    const back = memoryAdapter();
    const { elementIds, slabIds } = await importIfcText(text, back, { sourceFile: 'a.ifc' });
    const wall = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    expect(wall.properties.layer).toBe('OEBF - Walls');
    expect(wall.properties).not.toHaveProperty('classification');
    expect(wall.properties).not.toHaveProperty('classification_system');
    expect(wall.properties).not.toHaveProperty('archicad_classification');
    expect(wall.classifications).toEqual([{ system: 'ARCHICAD Classification', system_source: 'Graphisoft', system_edition: 'v 2.0', identification: 'Wall', name: 'Wall' }]);
    expect(wall.provenance).toMatchObject({ file: 'a.ifc', application: 'ARCHICAD 26.0' });
    const slab = JSON.parse(back.store.get(`slabs/${slabIds[0]}.json`));
    expect(slab.properties.layer).toBe('OEBF - Slabs');
    expect(slab.provenance.application).toBe('ARCHICAD 26.0');
  });

  it('omits application when the file names none, and keeps non-Archicad classifications apart', async () => {
    const text = (await exportBundleToIfc(bundle(), { target: 'archicad' })).replace(/ARCHICAD Classification/g, 'Uniclass');
    const back = memoryAdapter();
    const { elementIds } = await importIfcText(text, back);
    const wall = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    expect(wall.provenance.application).toBeUndefined();
    expect(wall.classifications).toEqual([{ system: 'Uniclass', system_source: 'Graphisoft', system_edition: 'v 2.0', identification: 'Wall', name: 'Wall' }]);
    expect(wall.properties).not.toHaveProperty('classification_system');
    expect(wall.properties).not.toHaveProperty('archicad_classification');
  });

  it('lets a property set value of the same name win over the layer', async () => {
    const text = (await exportBundleToIfc(bundle({ wallProps: { layer: 'FROM-PSET' } }), { target: 'archicad' }))
      .replace(/(IFCPRESENTATIONLAYERASSIGNMENT\()'FROM-PSET'/, "$1'FROM-LAYER'");
    expect(text).toMatch(/IFCPRESENTATIONLAYERASSIGNMENT\('FROM-LAYER'/);
    const back = memoryAdapter();
    const { elementIds } = await importIfcText(text, back);
    const wall = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    expect(wall.properties.layer).toBe('FROM-PSET');
  });
});

const ARCHICAD_APP = "#990001=IFCAPPLICATION($,'26.0','ARCHICAD','ARCHICAD');";
/** Append STEP lines before the data section ends. */
const withLines = (text, ...lines) => text.replace(/^ENDSEC;\s*END-ISO/m, `${lines.join('\n')}\nENDSEC;\nEND-ISO`);
/** The export with its wall (or slab) written as an IfcBuildingElementProxy, as Archicad writes a Morph. */
const asProxy = (text, cls) => text.replace(new RegExp(`=${cls}\\(`), '=IFCBUILDINGELEMENTPROXY(');
/** An ArchiCADProperties set with an Element ID on the product with STEP id `id`. */
const elementIdSet = (id, value) => [
  `#990010=IFCPROPERTYSINGLEVALUE('Element ID',$,IFCLABEL('${value}'),$);`,
  "#990011=IFCPROPERTYSET('0aaaaaaaaaaaaaaaaaaaaa',$,'ArchiCADProperties',$,(#990010));",
  `#990012=IFCRELDEFINESBYPROPERTIES('0bbbbbbbbbbbbbbbbbbbbb',$,$,$,(#${id}),#990011);`,
];

describe('Archicad proxies and the Element ID on import (#312)', () => {
  const read = (back, dir, id) => JSON.parse(back.store.get(`${dir}/${id}.json`));

  it('imports a proxy classified Wall in an Archicad file as a wall, keeping its class in provenance', async () => {
    const text = withLines(asProxy(await exportBundleToIfc(bundle(), { target: 'archicad' }), 'IFCWALL'), ARCHICAD_APP);
    expect(ofType(text, 'IFCWALL')).toHaveLength(0);
    expect(ofType(text, 'IFCBUILDINGELEMENTPROXY')[0].attrs[8]).toEqual(expect.objectContaining({ value: 'NOTDEFINED' }));
    const back = memoryAdapter();
    const { elementIds } = await importIfcText(text, back);
    expect(elementIds).toHaveLength(1);
    const wall = read(back, 'elements', elementIds[0]);
    expect(wall.ifc_type).toBe('IfcWall');
    expect(wall.provenance.ifc_class).toBe('IfcBuildingElementProxy');
    expect(wall.classifications).toEqual([{ system: 'ARCHICAD Classification', system_source: 'Graphisoft', system_edition: 'v 2.0', identification: 'Wall', name: 'Wall' }]);
    expect(read(back, 'profiles', wall.profile_id).assembly.map(l => l.thickness)).toEqual([0.1, 0.2]);
  });

  it('imports a proxy classified Slab as a slab', async () => {
    const text = withLines(asProxy(await exportBundleToIfc(bundle(), { target: 'archicad' }), 'IFCSLAB'), ARCHICAD_APP);
    const back = memoryAdapter();
    const { slabIds } = await importIfcText(text, back);
    expect(slabIds).toHaveLength(1);
    const slab = read(back, 'slabs', slabIds[0]);
    expect(slab).toMatchObject({ ifc_type: 'IfcSlab', thickness_m: 0.2, provenance: { ifc_class: 'IfcBuildingElementProxy' } });
  });

  it('counts an ArchiCADProperties set as an Archicad file when no application is named', async () => {
    let text = asProxy(await exportBundleToIfc(bundle(), { target: 'archicad' }), 'IFCWALL');
    const proxy = ofType(text, 'IFCBUILDINGELEMENTPROXY')[0];
    text = withLines(text, ...elementIdSet(proxy.id, 'W-01'));
    const { elementIds } = await importIfcText(text, memoryAdapter());
    expect(elementIds).toHaveLength(1);
  });

  it('leaves a proxy alone in a file not from Archicad, unclassified, or classified in another system', async () => {
    const unclassified = (text) => {
      const proxy = ofType(text, 'IFCBUILDINGELEMENTPROXY')[0];
      const out = text.replace(new RegExp(`^#\\d+=IFCRELASSOCIATESCLASSIFICATION\\([^;]*\\(#${proxy.id}\\),#\\d+\\);$`, 'm'), '');
      expect(out).not.toBe(text);
      return out;
    };
    const archicad = await exportBundleToIfc(bundle(), { target: 'archicad' });
    const cases = [
      asProxy(archicad, 'IFCWALL'),
      withLines(unclassified(asProxy(archicad, 'IFCWALL')), ARCHICAD_APP),
      withLines(asProxy(archicad, 'IFCWALL').replace(/ARCHICAD Classification/g, 'Uniclass'), ARCHICAD_APP),
    ];
    // not read as a wall: the OEBF export's element (in OEBF_Bundle.Elements, #325) comes back as a proxy element
    for (const text of cases) {
      const back = memoryAdapter();
      const { elementIds } = await importIfcText(text, back);
      for (const id of elementIds) expect(read(back, 'elements', id).ifc_type).toBe('IfcBuildingElementProxy');
    }
  });

  it('falls back to the Element ID for a description when Name is empty, and a Name wins', async () => {
    const plain = await exportBundleToIfc(bundle(), { target: 'archicad' });
    const wall = ofType(plain, 'IFCWALL')[0];
    const unnamed = plain.replace(new RegExp(`^(#${wall.id}=IFCWALL\\('[^']*',[^,]*,)'W'`, 'm'), '$1$');
    expect(unnamed).not.toBe(plain);
    for (const [text, want] of [[unnamed, 'W-01'], [plain, 'W']]) {
      const back = memoryAdapter();
      const { elementIds } = await importIfcText(withLines(text, ...elementIdSet(wall.id, 'W-01')), back);
      expect(read(back, 'elements', elementIds[0]).description).toBe(want);
    }
  });
});
