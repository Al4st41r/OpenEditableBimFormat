/**
 * ifcFreeObjects349.test.js — a free-standing Object, its Symbol and its array are recorded in OEBF_Bundle by the IFC
 * export and restored by the import (#349), in place of one box Object per first instance.
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc, bundleExtensions, encodeStepString } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
import { parseStep } from './stepParser.js';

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
    async listDir(dir) { return [...store.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1)); },
  };
}
const read = (a, path) => JSON.parse(a.store.get(path));
const files = (a, dir) => [...a.store.keys()].filter(k => k.startsWith(`${dir}/`)).sort();
const MODEL = { hierarchy: { type: 'Project', id: 'project-root', description: 'Merged', children: [] }, elements: [], slabs: [] };
const SCHEMA = 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/';

async function importInto(a, text, name = 'a.ifc') {
  const res = await importIfcText(text, a, { sourceFile: name });
  const m = a.store.has('model.json') ? read(a, 'model.json') : structuredClone(MODEL);
  for (const [k, ids] of [['elements', res.elementIds], ['slabs', res.slabIds], ['openings', res.openingIds], ['objects', res.objectIds], ['storeys', res.storeys.map(s => s.id)]]) {
    m[k] = [...new Set([...(m[k] ?? []), ...ids])];
  }
  a.store.set('model.json', JSON.stringify(m));
  if (res.materials.length) {
    const lib = a.store.has('materials/library.json') ? read(a, 'materials/library.json') : { materials: [] };
    for (const mat of res.materials) if (!lib.materials.some(x => x.id === mat.id)) lib.materials.push(mat);
    a.store.set('materials/library.json', JSON.stringify(lib));
  }
  return res;
}

const material = (id, name, colour_hex) => ({ id, type: 'Material', name, category: 'metal', colour_hex, ifc_material_name: name });
const MATERIALS = [material('mat-steel', 'Galvanised steel', '#99aabb'), material('mat-oak', 'European oak', '#aa7744')];
const SYMBOL = {
  $schema: `${SCHEMA}symbol.schema.json`, id: 'sym-post', type: 'Symbol', ifc_type: 'IfcColumn', description: 'Post',
  parameters: { width_m: 0.2, depth_m: 0.2, height_m: 1 }, geometry_definition: 'parts',
  parts: [
    { name: 'foot', shape: 'box', material_id: 'mat-steel', size_m: { x: 0.2, y: 0.2, z: 0.05 }, offset_m: { x: 0, y: 0, z: 0.025 } },
    { name: 'post', shape: 'cylinder', material_id: 'mat-oak', radius_m: 0.04, length_m: 0.95, offset_m: { x: 0, y: 0, z: 0.525 } },
  ],
};
const object = (over = {}) => ({
  $schema: `${SCHEMA}object.schema.json`, id: 'posts', type: 'Object', description: 'Posts', ifc_type: 'IfcColumn', symbol_id: 'sym-post',
  position: { x: 2, y: 3, z: 0.5 }, rotation_deg: 30, array: { count_along: 3, spacing_along_m: 1.5, count_up: 2, spacing_up_m: 1.25 },
  parameter_overrides: {}, parent_group_id: 'storey-gf', ...over,
});

function source(objects = [object()], symbols = [SYMBOL], extra = {}, model = {}) {
  const out = {
    'manifest.json': { project_name: 'T349' },
    'materials/library.json': { materials: MATERIALS },
    'model.json': { objects: objects.map(o => o.id), storeys: ['storey-gf'], hierarchy: { type: 'Project', id: 'project', children: [] }, ...model },
    'groups/storey-gf.json': { id: 'storey-gf', type: 'Group', ifc_type: 'IfcBuildingStorey', name: 'Ground', z_m: 0 },
    ...extra,
  };
  for (const o of objects) out[`objects/${o.id}.json`] = o;
  for (const s of symbols) out[`symbols/${s.id}.json`] = s;
  return memoryAdapter(out);
}
const exported = async (...args) => exportBundleToIfc(source(...args));

/** The products carrying OEBF_Element, as [{stepId, type, oebfId, instance, pointId, point}] by instance. */
function products(text) {
  const ents = parseStep(text);
  const out = [];
  for (const [, rel] of ents) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const pset = ents.get(rel.attrs[5].id);
    if (pset.attrs[2] !== 'OEBF_Element') continue;
    const values = Object.fromEntries(pset.attrs[4].map(r => ents.get(r.id)).map(p => [p.attrs[0], p.attrs[2]?.value ?? p.attrs[2]]));
    const product = ents.get(rel.attrs[4][0].id);
    const axes = ents.get(ents.get(product.attrs[5].id).attrs[1].id);
    out.push({ stepId: rel.attrs[4][0].id, type: product.type, oebfId: values.OebfId, instance: values.Instance ?? 1, pointId: axes.attrs[0].id, point: ents.get(axes.attrs[0].id).attrs[0] });
  }
  return out.sort((a, b) => a.instance - b.instance);
}
/** `text` with the products `pick` chooses moved by (dx, dy, dz). */
function shift(text, [dx, dy, dz], pick = () => true) {
  let out = text;
  for (const p of products(text).filter(pick)) {
    const [x, y, z] = p.point;
    out = out.replace(new RegExp(`#${p.pointId}=IFCCARTESIANPOINT\\([^;]*;`), `#${p.pointId}=IFCCARTESIANPOINT((${(x + dx).toFixed(9)},${(y + dy).toFixed(9)},${(z + dz).toFixed(9)}));`);
  }
  return out;
}
/** `text` with the OEBF_Bundle value `key` replaced by the JSON text `json`. */
function setBundle(text, key, json) {
  const re = new RegExp(`(IFCPROPERTYSINGLEVALUE\\('${key}',\\$,IFCTEXT\\(')(?:[^']|'')*('\\))`);
  expect(text).toMatch(re);
  return text.replace(re, (_, a, b) => a + encodeStepString(json) + b);
}
const without = ({ provenance, ...doc }) => doc;

describe('free-standing objects round trip through IFC (#349)', () => {
  it('records free objects and their symbols after Openings, and no hosted object', async () => {
    const model = { paths: {}, profileIds: new Set(), elements: {}, slabs: {}, openings: { o: {} } };
    const out = await bundleExtensions(memoryAdapter(), {}, { ...model, objects: { a: {} }, symbols: { s: {} } });
    expect(Object.keys(out)).toEqual(['Openings', 'Objects', 'Symbols']);
    expect(Object.keys(await bundleExtensions(memoryAdapter(), {}, model))).toEqual(['Openings']);
    const hosted = { $schema: `${SCHEMA}object.schema.json`, id: 'door', type: 'Object', symbol_id: 'sym-post', path_id: 'p', path_position: 1, parent_group_id: 'storey-gf' };
    const text = await exported([hosted], [SYMBOL], { 'paths/p.json': { segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 3, y: 0, z: 0 } }] } });
    expect(products(text)).toHaveLength(1);
    expect(text).not.toMatch(/'(Objects|Symbols)'/);
  });

  it('restores the object, its symbol, array and materials into an empty bundle', async () => {
    const text = await exported();
    const a = memoryAdapter();
    const res = await importInto(a, text);
    expect(res.objectIds).toEqual(['posts']);
    expect(files(a, 'objects')).toEqual(['objects/posts.json']);
    expect(files(a, 'symbols')).toEqual(['symbols/sym-post.json']);
    expect(without(read(a, 'objects/posts.json'))).toEqual(object());
    expect(read(a, 'objects/posts.json').provenance).toMatchObject({ file: 'a.ifc', ifc_class: 'IfcColumn' });
    expect(read(a, 'symbols/sym-post.json')).toEqual(SYMBOL);
    expect(res.symbolIds).toEqual(['sym-post']);
    for (const m of MATERIALS) expect(res.materials.find(x => x.id === m.id)).toEqual(m);
    expect(res.report.totals.skipped).toBe(0);
    expect(JSON.stringify(res.report)).toContain('object posts (instance 6 of its array)');
    expect(res.warnings).toEqual([]);
    expect(res.hierarchy && JSON.stringify(res.hierarchy)).toContain('posts');
    a.store.set('manifest.json', JSON.stringify({ project_name: 'T349' }));
    const again = await exportBundleToIfc(a);
    expect(products(again).map(p => p.point)).toEqual(products(text).map(p => p.point));
  });

  it.each(['IfcColumn', 'IfcSanitaryTerminal', 'IfcDoor'])('restores an object of class %s', async (ifcType) => {
    const doc = object({ ifc_type: ifcType });
    const a = memoryAdapter();
    const res = await importInto(a, await exported([doc]));
    expect(res.objectIds).toEqual(['posts']);
    expect(without(read(a, 'objects/posts.json'))).toEqual(doc);
    expect(res.report.totals.skipped).toBe(0);
    expect(res.warnings).toEqual([]);
  });

  it('keeps the recorded colour of a material whose id is that of its IfcMaterial name', async () => {
    const steel = material('mat-galvanised-steel', 'Galvanised steel', '#99aabb');
    const symbol = { ...SYMBOL, parts: [{ ...SYMBOL.parts[0], material_id: steel.id }] };
    const text = await exported([object()], [symbol], { 'materials/library.json': { materials: [steel] } });
    const res = await importInto(memoryAdapter(), text);
    expect(res.materials.filter(m => m.id === steel.id)).toEqual([steel]);
    // the bundle's own material of that id is kept
    const mine = { ...steel, colour_hex: '#123456' };
    const a = memoryAdapter({ 'materials/library.json': { materials: [mine] } });
    await importInto(a, text);
    expect(read(a, 'materials/library.json').materials.filter(m => m.id === steel.id)).toEqual([mine]);
  });

  it('restores a mesh symbol, and adds no rotation the record did not have', async () => {
    const mesh = {
      $schema: `${SCHEMA}symbol.schema.json`, id: 'sym-rock', type: 'Symbol', ifc_type: 'IfcFurnishingElement',
      parameters: { width_m: 1, depth_m: 1, height_m: 1 }, geometry_definition: 'mesh',
      mesh: { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], triangles: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]], material_id: 'mat-oak' },
    };
    const { rotation_deg: _, array: _a, ...doc } = object({ id: 'rock', symbol_id: 'sym-rock', ifc_type: 'IfcFurnishingElement' });
    const a = memoryAdapter();
    const res = await importInto(a, await exported([doc], [mesh]));
    expect(without(read(a, 'objects/rock.json'))).toEqual(doc);
    expect(read(a, 'symbols/sym-rock.json')).toEqual(mesh);
    expect(res.materials.find(x => x.id === 'mat-oak')).toEqual(MATERIALS[1]);
  });

  it('takes the position of a moved array from the IFC and keeps the array', async () => {
    const a = memoryAdapter();
    const res = await importInto(a, shift(await exported(), [10, -2, 0.25]));
    const doc = read(a, 'objects/posts.json');
    expect(doc.position).toEqual({ x: 12, y: 1, z: 0.75 });
    expect(doc.rotation_deg).toBe(30);
    expect(doc.array).toEqual(object().array);
    expect(res.warnings).toEqual([expect.stringMatching(/^object posts: it was moved or turned/)]);
  });

  it('works back from a later instance when the first is not in the file', async () => {
    const text = await exported();
    const first = products(text)[0];
    const a = memoryAdapter();
    const res = await importInto(a, text.replace(new RegExp(`\\n#${first.stepId}=IFCCOLUMN\\([^\\n]*`), ''));
    expect(without(read(a, 'objects/posts.json'))).toEqual(object());
    expect(res.warnings.filter(w => w.startsWith('object posts'))).toEqual([expect.stringMatching(/the array in the OEBF record was kept$/)]);
  });

  it('warns when one instance has moved', async () => {
    const a = memoryAdapter();
    const res = await importInto(a, shift(await exported(), [0, 0.5, 0], p => p.instance === 4));
    expect(without(read(a, 'objects/posts.json'))).toEqual(object());
    expect(res.warnings).toEqual(['object posts: its instances in the file are not all where its array puts them; the array in the OEBF record was kept']);
  });

  it('reuses an equal symbol of the bundle, keys in any order, and gives a taken object id a suffix', async () => {
    const reordered = Object.fromEntries(Object.entries(SYMBOL).reverse());
    const a = source([object({ description: 'Already here' })], [reordered], {}, {});
    const res = await importInto(a, await exported());
    expect(res.symbolIds).toEqual([]);
    expect(res.objectIds).toHaveLength(1);
    expect(res.objectIds[0]).not.toBe('posts');
    expect(read(a, `objects/${res.objectIds[0]}.json`).symbol_id).toBe('sym-post');
    expect(read(a, 'objects/posts.json').description).toBe('Already here');
    // the file's IfcMaterials are the recorded ones (#381): returned under their ids, so the library gains nothing
    expect(res.materials).toEqual(MATERIALS);
    expect(read(a, 'materials/library.json').materials).toEqual(MATERIALS);
  });

  it('writes a different symbol of the same id as -2', async () => {
    const a = memoryAdapter({ 'symbols/sym-post.json': { ...SYMBOL, description: 'Another' } });
    const res = await importInto(a, await exported());
    expect(res.symbolIds).toEqual(['sym-post-2']);
    expect(read(a, 'objects/posts.json').symbol_id).toBe('sym-post-2');
    expect(read(a, 'symbols/sym-post.json').description).toBe('Another');
  });

  it('adds nothing when the same file is imported twice', async () => {
    const text = await exported();
    const a = memoryAdapter();
    await importInto(a, text);
    const before = [...a.store.keys()].sort();
    const res = await importInto(a, text);
    expect([...a.store.keys()].sort()).toEqual(before);
    expect(res.objectIds).toEqual([]);
    expect(res.symbolIds).toEqual([]);
    expect(res.report.duplicates.map(d => d.id)).toEqual(['posts']);
  });

  it('moves the restored object with a georeferenced merge', async () => {
    const georeference = (eastings) => ({ projected_crs: { name: 'EPSG:27700', map_unit: 'METRE' },
      map_conversion: { eastings, northings: 100, orthogonal_height: 0, x_axis_abscissa: 1, x_axis_ordinate: 0, scale: 1 } });
    const a = memoryAdapter({ 'model.json': { ...MODEL, georeference: georeference(1000) } });
    const res = await importInto(a, await exported([object()], [SYMBOL], {}, { georeference: georeference(1010) }));
    expect(read(a, 'objects/posts.json').position).toEqual({ x: 12, y: 3, z: 0.5 });
    expect(res.warnings.filter(w => w.startsWith('object '))).toEqual([]);
  });

  it('says a void in a restored object is not cut into its recorded symbol', async () => {
    const text = await exported();
    const host = products(text)[0].stepId;
    const res = await importInto(memoryAdapter(), text.replace(/ENDSEC;\s*END-ISO/, `#90001=IFCOPENINGELEMENT('0aaaaaaaaaaaaaaaaaaaaa',$,'Hole',$,$,$,$,$,$);\n#90002=IFCRELVOIDSELEMENT('0bbbbbbbbbbbbbbbbbbbbb',$,$,$,#${host},#90001);\nENDSEC;\nEND-ISO`));
    expect(JSON.stringify(res.report)).toContain('free-standing object posts (its recorded symbol; the void is not cut)');
  });

  const record = (over) => JSON.stringify({ posts: object(over) });
  it.each([
    ['Objects a list', 'Objects', '[1, 2]'],
    ['Objects not JSON', 'Objects', '{'],
    ['a null record', 'Objects', '{"posts": null}'],
    ['a huge array', 'Objects', record({ array: { count_along: 1e9 } })],
    ['a negative spacing', 'Objects', record({ array: { spacing_up_m: -1 } })],
    ['a text rotation', 'Objects', record({ rotation_deg: '30' })],
    ['a position of text', 'Objects', record({ position: { x: '1', y: 2, z: 3 } })],
    ['a path as symbol id', 'Objects', record({ symbol_id: '../../x' })],
    ['a symbol not recorded', 'Objects', record({ symbol_id: 'constructor' })],
    ['Symbols a list', 'Symbols', '[]'],
    ['a symbol of another id', 'Symbols', JSON.stringify({ 'sym-post': { ...SYMBOL, id: '../../x' } })],
  ])('falls back on %s', async (_, key, json) => {
    const a = memoryAdapter();
    const res = await importInto(a, setBundle(await exported(), key, json));
    expect(files(a, 'symbols')).not.toContain('symbols/sym-post.json');
    expect([...a.store.keys()].filter(k => k.includes('..'))).toEqual([]);
    expect(JSON.stringify(res.report)).not.toContain('of its array)');
  });

  it('falls back on an object id of __proto__', async () => {
    const text = setBundle(await exported(), 'Objects', `{"__proto__": ${JSON.stringify(object({ id: '__proto__' }))}}`)
      .replaceAll(`('posts')`, `('__proto__')`);
    const a = memoryAdapter();
    const res = await importInto(a, text);
    expect([...a.store.keys()].filter(k => k.includes('__proto__'))).toEqual([]);
    expect(JSON.stringify(res.report)).not.toContain('of its array)');
  });

  it('reads a file without the records as before: one box object, the other instances skipped', async () => {
    const text = (await exported([object({ ifc_type: 'IfcFurnishingElement' })])).replace(`('Objects',`, `('Other',`);
    const a = memoryAdapter();
    const res = await importInto(a, text);
    expect(res.objectIds).toEqual(['posts']);
    expect(files(a, 'symbols')).toEqual([expect.stringContaining('symbol-imported-furnishing-element')]);
    expect(read(a, 'objects/posts.json').array).toBeUndefined();
    expect(res.report.totals.skipped).toBe(5);
  });
});
