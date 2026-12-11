/**
 * ifcImporterProvenance.test.js — IFC provenance on imported entities, and the OEBF ids of openings and doors and
 * windows read back from OEBF_Element.OebfId (#287).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { validateEntity } from '../editor/aiValidate.js';

const DIR = fileURLToPath(new URL('../../../fixtures/ifc/', import.meta.url));
const fixture = name => readFileSync(`${DIR}${name}`, 'utf8');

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
const read = (a, path) => JSON.parse(a.store.get(path));

/** Add OEBF_Element.OebfId sets to the given STEP entity ids of an IFC text. */
function withOebfIds(text, ids) {
  let n = 900;
  const add = [];
  for (const [target, oebfId] of Object.entries(ids)) {
    const v = n++, s = n++, r = n++;
    add.push(`#${v}=IFCPROPERTYSINGLEVALUE('OebfId',$,IFCLABEL('${oebfId}'),$);`,
      `#${s}=IFCPROPERTYSET('0000000000000000000${String(s).padStart(3, '0')}',$,'OEBF_Element',$,(#${v}));`,
      `#${r}=IFCRELDEFINESBYPROPERTIES('0000000000000000000${String(r).padStart(3, '0')}',$,$,$,(#${target}),#${s});`);
  }
  const at = text.lastIndexOf('ENDSEC;');
  return `${text.slice(0, at)}${add.join('\n')}\n${text.slice(at)}`;
}

describe('provenance on imported entities (#287)', () => {
  it('records file, GlobalId and IFC-cased class on an element', async () => {
    const a = memoryAdapter();
    const { elementIds } = await importIfcText(fixture('wall-box.ifc'), a, { sourceFile: 'house.ifc' });
    const el = read(a, `elements/${elementIds[0]}.json`);
    expect(el.provenance).toMatchObject({ format: 'ifc', file: 'house.ifc', ifc_class: 'IfcWall' });
    expect(el.provenance.global_id).toMatch(/^[0-9A-Za-z_$]{22}$/);
    expect(Object.keys(el.provenance)).toEqual(['format', 'file', 'global_id', 'ifc_class']);
    expect(validateEntity(`elements/${elementIds[0]}.json`, el)).toEqual([]);
  });

  it('defaults the file name', async () => {
    const a = memoryAdapter();
    const { elementIds } = await importIfcText(fixture('wall-box.ifc'), a);
    expect(read(a, `elements/${elementIds[0]}.json`).provenance.file).toBe('imported.ifc');
  });

  it('records provenance on a slab', async () => {
    const a = memoryAdapter();
    const { slabIds } = await importIfcText(fixture('slab-outline.ifc'), a, { sourceFile: 's.ifc' });
    const slab = read(a, `slabs/${slabIds[0]}.json`);
    expect(slab.provenance).toMatchObject({ format: 'ifc', file: 's.ifc', ifc_class: 'IfcSlab' });
    expect(slab.provenance.global_id).toHaveLength(22);
    expect(validateEntity(`slabs/${slabIds[0]}.json`, slab)).toEqual([]);
  });

  it('records the opening element and the door and window as products', async () => {
    const a = memoryAdapter();
    const { openingIds, objectIds } = await importIfcText(fixture('wall-door-window.ifc'), a, { sourceFile: 'dw.ifc' });
    const opening = read(a, `openings/${openingIds[0]}.json`);
    expect(opening.provenance).toEqual({ format: 'ifc', file: 'dw.ifc', global_id: '2h$GgdAOnC9PD3qoA39Z33', ifc_class: 'IfcOpeningElement' });
    expect(validateEntity(`openings/${openingIds[0]}.json`, opening)).toEqual([]);
    const door = objectIds.map(id => read(a, `objects/${id}.json`)).find(o => o.ifc_type === 'IfcDoor');
    expect(door.provenance).toEqual({ format: 'ifc', file: 'dw.ifc', global_id: '1LRcDN95b5IuRZY8r98cTV', ifc_class: 'IfcDoor' });
    expect(door.properties.imported_from_ifc).toBe(true);
    expect(validateEntity(`objects/${door.id}.json`, door)).toEqual([]);
  });

  it('gives a boolean-cut opening only format and file', async () => {
    const a = memoryAdapter();
    // wall-box with a 1 m x 1.5 m box cut out of its body, 0.5 m up
    const cutBox = ['#60=IFCCARTESIANPOINT((0.,0.,0.5));', '#61=IFCAXIS2PLACEMENT3D(#60,$,$);',
      '#62=IFCRECTANGLEPROFILEDEF(.AREA.,$,#22,1.,0.6);', '#63=IFCEXTRUDEDAREASOLID(#62,#61,#26,1.5);',
      '#64=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#27,#63);'].join('\n');
    const text0 = fixture('wall-box.ifc').replace("'SweptSolid',(#27)", "'Clipping',(#64)");
    const end = text0.lastIndexOf('ENDSEC;');
    const text = `${text0.slice(0, end)}${cutBox}\n${text0.slice(end)}`;
    const { openingIds } = await importIfcText(text, a, { sourceFile: 'c.ifc' });
    const cuts = openingIds.map(id => read(a, `openings/${id}.json`)).filter(o => /-cut-/.test(o.id));
    expect(cuts.length).toBeGreaterThan(0);
    for (const c of cuts) {
      expect(c.provenance).toEqual({ format: 'ifc', file: 'c.ifc' });
      expect(validateEntity(`openings/${c.id}.json`, c)).toEqual([]);
    }
  });

  it('omits ifc_class for a class it does not map and global_id for a malformed one', async () => {
    const a = memoryAdapter();
    const text = fixture('wall-box.ifc').replace(/IFCWALL(STANDARDCASE)?\('[^']*'/, "IFCWALL('short'");
    const { elementIds } = await importIfcText(text, a);
    const p = read(a, `elements/${elementIds[0]}.json`).provenance;
    expect(p.global_id).toBeUndefined();
    expect(p.ifc_class).toBe('IfcWall');
  });
});

describe('OEBF ids of openings and objects (#287)', () => {
  it('reads OEBF_Element.OebfId on an opening and on a door, falls back to the GlobalId id otherwise', async () => {
    const text = withOebfIds(fixture('wall-door-window.ifc'), { 41: 'my-opening', 52: 'my-door' });
    const a = memoryAdapter();
    const { openingIds, objectIds } = await importIfcText(text, a);
    expect(openingIds).toContain('my-opening');
    expect(objectIds).toContain('my-door');
    expect(objectIds.filter(id => id !== 'my-door')).toHaveLength(1);   // the window keeps its GlobalId id
    expect(objectIds.find(id => id !== 'my-door')).toMatch(/^object-/);
    expect(read(a, 'objects/my-door.json').id).toBe('my-door');
  });

  it('gives a second instance with the same OebfId its GlobalId id', async () => {
    const text = withOebfIds(fixture('wall-door-window.ifc'), { 52: 'same', 63: 'same' });
    const { objectIds } = await importIfcText(text, memoryAdapter());
    expect(objectIds).toHaveLength(2);
    expect(new Set(objectIds).size).toBe(2);
    expect(objectIds.filter(id => id === 'same')).toHaveLength(1);
  });
});

describe('export then import (#287)', () => {
  it('keeps element ids and records provenance', async () => {
    const line = { type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 } };
    const src = memoryAdapter({
      'manifest.json': { project_name: 'Round' },
      'model.json': { elements: ['w1'] },
      'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }] },
      'elements/w1.json': { id: 'w1', type: 'Element', description: 'Wall', ifc_type: 'IfcWall', path_id: 'p-wall', profile_id: 'pr1', properties: {} },
      'paths/p-wall.json': { id: 'p-wall', type: 'Path', segments: [line] },
      'profiles/pr1.json': { id: 'pr1', type: 'Profile', assembly: [{ layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.2 }] },
    });
    const ifcText = await exportBundleToIfc(src);
    const dst = memoryAdapter();
    const { elementIds } = await importIfcText(ifcText, dst, { sourceFile: 'round.ifc' });
    expect(elementIds).toEqual(['w1']);
    const el = read(dst, 'elements/w1.json');
    expect(el.provenance).toMatchObject({ format: 'ifc', file: 'round.ifc', ifc_class: 'IfcWall' });
    expect(validateEntity('elements/w1.json', el)).toEqual([]);
  });
});
