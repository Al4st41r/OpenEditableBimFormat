/**
 * ifcMergeKept388.test.js — what a later IFC file hangs on a wall or storey kept from the first (#388, #327): a new
 * opening, door or window is measured along the kept wall's path, and a kept storey keeps its level everywhere.
 */

import { describe, it, expect } from 'vitest';
import { importIfcText } from './ifcImporter.js';
import { parsePath } from '../loader/loadPath.js';
import { localToMap, mapToLocal } from '../geo/georeference.js';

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
const MODEL = { hierarchy: { type: 'Project', id: 'project-root', description: 'Merged', children: [] }, elements: [], slabs: [] };

async function importInto(a, text, name) {
  const res = await importIfcText(text, a, { sourceFile: name });
  const m = read(a, 'model.json');
  for (const [k, ids] of [['elements', res.elementIds], ['openings', res.openingIds], ['objects', res.objectIds]]) {
    m[k] = [...new Set([...(m[k] ?? []), ...ids])];
  }
  a.store.set('model.json', JSON.stringify(m));
  return res;
}

const rad = (d) => d * Math.PI / 180;
const real = (n) => { const s = String(Number(n.toFixed(12))); return s.includes('.') || s.includes('e') ? s : `${s}.`; };
const conversion = (e, n, h, turn) => ({ eastings: e, northings: n, orthogonal_height: h, x_axis_abscissa: Math.cos(rad(turn)), x_axis_ordinate: Math.sin(rad(turn)), scale: 1 });
const georef = (mc) => ({ projected_crs: { name: 'EPSG:32760', map_unit: 'METRE' }, map_conversion: mc });
const A_GEO = georef(conversion(729000, 9064000, 1.3, 30));
const B_GEO = georef(conversion(729012.5, 9064007.25, 2.8, 75));

const gid = (n) => `g${String(n).padStart(21, '0')}`;

/**
 * One storey `Level 1` at `level` with a wall along the x axis from `from` to `to` (its path runs that way) whose base
 * is at `base`, and, when given, a window in an opening centred at x = `window` (sill 0.9 above z = 0) and a door in no
 * opening centred at x = `door` (standing on z = 0). All in the frame of A_GEO, written as the frame `geo` sees it.
 */
function building({ from = 0, to = 5, base = 0, level = 0, window = null, door = null, geo = null }) {
  const local = (p) => (geo ? mapToLocal(geo, localToMap(A_GEO, p)) : p);
  const origin = local([0, 0, 0]);
  const x = local([1, 0, 0]).map((v, i) => v - origin[i]);
  let n = 1000;
  const lines = [];
  const add = (body) => { n += 1; lines.push(`#${n}=${body};`); return `#${n}`; };
  const point = (...p) => add(`IFCCARTESIANPOINT((${p.map(real).join(',')}))`);
  const dir = (...p) => add(`IFCDIRECTION((${p.map(real).join(',')}))`);
  const axis3 = (p, refX = [1, 0, 0]) => add(`IFCAXIS2PLACEMENT3D(${point(...p)},${dir(0, 0, 1)},${dir(...refX)})`);
  const root = add(`IFCLOCALPLACEMENT($,${axis3(origin, [x[0], x[1], 0])})`);
  const placed = (p, turn = 0) => add(`IFCLOCALPLACEMENT(${root},${axis3(p, [Math.cos(rad(turn)), Math.sin(rad(turn)), 0])})`);
  const shape = (cx, w, d, h) => {
    const profile = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${add(`IFCAXIS2PLACEMENT2D(${point(cx, 0)},$)`)},${real(w)},${real(d)})`);
    const solid = add(`IFCEXTRUDEDAREASOLID(${profile},${axis3([0, 0, 0])},${dir(0, 0, 1)},${real(h)})`);
    return add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(${solid}))`)}))`);
  };
  const storey = add(`IFCBUILDINGSTOREY('${gid(20)}',$,'Level 1',$,$,${placed([0, 0, level])},$,$,.ELEMENT.,$)`);
  const length = Math.abs(to - from);
  const wall = add(`IFCWALL('${gid(1)}',$,'Wall',$,$,${placed([from, 0, base], to < from ? 180 : 0)},${shape(length / 2, length, 0.3, 2.7)},$,$)`);
  if (window !== null) {
    const hole = add(`IFCOPENINGELEMENT('${gid(2)}',$,'Window hole',$,$,${placed([window, 0, 0.9])},${shape(0, 1.2, 0.5, 1.1)},$,$)`);
    add(`IFCRELVOIDSELEMENT('${gid(3)}',$,$,$,${wall},${hole})`);
    const filler = add(`IFCWINDOW('${gid(4)}',$,'Window',$,$,${placed([window, 0, 0.9])},${shape(0, 1.2, 0.1, 1.1)},$,1.1,1.2,$,$,$)`);
    add(`IFCRELFILLSELEMENT('${gid(5)}',$,$,$,${hole},${filler})`);
  }
  const contents = [wall];
  if (door !== null) contents.push(add(`IFCDOOR('${gid(6)}',$,'Door',$,$,${placed([door, 0, 0])},${shape(0, 0.9, 0.1, 2.1)},$,2.1,0.9,$,$,$)`));
  const head = [
    `#1=IFCPROJECT('2JgJoeURz0pxG8eSFLPu_C',$,'P',$,$,$,$,(#5),#3);`,
    `#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
    `#3=IFCUNITASSIGNMENT((#2));`,
    `#4=IFCAXIS2PLACEMENT3D(#6,$,$);`, `#6=IFCCARTESIANPOINT((0.,0.,0.));`,
    `#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);`,
    ...(geo ? [
      `#7=IFCPROJECTEDCRS('EPSG:32760',$,$,$,$,$,#2);`,
      `#8=IFCMAPCONVERSION(#5,#7,${['eastings', 'northings', 'orthogonal_height', 'x_axis_abscissa', 'x_axis_ordinate', 'scale'].map(k => real(geo.map_conversion[k])).join(',')});`,
    ] : []),
    `#10=IFCBUILDING('036aFqA2n3QACdWzJrqjXp',$,'Building',$,$,$,$,$,$,$,$,$);`,
    `#11=IFCRELAGGREGATES('2mvKIdjEL2Y9u7eZaEFFUX',$,$,$,#1,(#10));`,
  ];
  add(`IFCRELAGGREGATES('${gid(8)}',$,$,$,#10,(${storey}))`);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${gid(10)}',$,$,$,(${contents.join(',')}),${storey})`);
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${[...head, ...lines].join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
}

async function two(second, first) {
  const a = memoryAdapter({ 'model.json': MODEL });
  const one = await importInto(a, first, 'a.ifc');
  const before = new Map(a.store);
  const res = await importInto(a, second, 'b.ifc');
  return { a, one, res, before };
}

const kept = (a, one) => read(a, `paths/${read(a, `elements/${one.elementIds[0]}.json`).path_id}.json`);

/** World [x, y, z] of the centre of the window opening, the window and the door the second file added, along the kept path. */
function world(a, one, res) {
  const path = kept(a, one);
  const { points } = parsePath(path);
  const [p, q] = [points[0], points.at(-1)];
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  const at = (s, up) => [p.x + (q.x - p.x) * s / length, p.y + (q.y - p.y) * s / length, p.z + up];
  const out = {};
  for (const id of res.openingIds) {
    const o = read(a, `openings/${id}.json`);
    expect(o.path_id).toBe(path.id);
    out['window hole'] = at(o.path_position + o.width_m / 2, o.sill_height_m);
  }
  for (const id of res.objectIds) {
    const o = read(a, `objects/${id}.json`);
    expect(o.path_id).toBe(path.id);
    out[o.description] = at(o.path_position, o.base_height_m ?? 0);
  }
  return out;
}

function near(got, want) {
  expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort());
  for (const k of Object.keys(want)) want[k].forEach((v, i) => expect(Math.abs(got[k][i] - v), `${k}: ${got[k]} != ${want[k]}`).toBeLessThan(1e-3));
}

const TRUE = { 'window hole': [2, 0, 0.9], Window: [2, 0, 0], Door: [4, 0, 0] };   // a window in an opening has no height

describe('a storey matched by GlobalId at another level (#388)', () => {
  it('keeps the first level in the node, the group and the returned storeys', async () => {
    const { a, one, res } = await two(building({ level: 0.5 }), building({ level: 0.2 }));
    const id = one.storeys[0].id;
    expect(one.storeys[0].z_m).toBe(0.2);
    expect(res.storeys).toEqual(one.storeys);
    expect(read(a, `groups/${id}.json`).z_m).toBe(0.2);
    const find = (n) => (n.id === id ? n : (n.children ?? []).filter(c => typeof c === 'object').map(find).find(Boolean));
    expect(find(read(a, 'model.json').hierarchy).elevation).toBe(0.2);
  });
});

describe('what a later file hangs on a kept wall (#388)', () => {
  // the later wall starts at x = 6 and runs the other way, its base 0.2 lower
  const later = { from: 6, to: 0, base: -0.2, window: 2, door: 4 };

  it('is measured along the kept path when the later wall starts elsewhere and runs the other way', async () => {
    const { a, one, res } = await two(building(later), building({}));
    expect(res.openingIds).toHaveLength(1);
    expect(res.objectIds).toHaveLength(2);
    near(world(a, one, res), TRUE);
    expect(res.warnings.filter(w => /kept from the first file/.test(w))).toEqual([]);
  });

  it('is so too when the later file is turned and shifted by its map conversion (#360)', async () => {
    const { a, one, res } = await two(building({ ...later, geo: B_GEO }), building({ geo: A_GEO }));
    expect(res.report.georeference_differs[0].moved).toBe(true);
    near(world(a, one, res), TRUE);
  });

  it('is written with a warning when it lies beyond the end of a shorter kept wall', async () => {
    const { a, one, res } = await two(building({ to: 9, window: 7 }), building({}));
    expect(world(a, one, res)['window hole'][0]).toBeCloseTo(7, 3);
    // once for the opening and its window together
    expect(res.warnings.filter(w => w.endsWith('it lies beyond the end of the wall kept from the first file'))).toHaveLength(1);
  });

  it('keeps its numbers, with a warning, when the kept path cannot be read', async () => {
    const a = memoryAdapter({ 'model.json': MODEL });
    const one = await importInto(a, building({}), 'a.ifc');
    const pathId = read(a, `elements/${one.elementIds[0]}.json`).path_id;
    a.store.delete(`paths/${pathId}.json`);
    const res = await importInto(a, building(later), 'b.ifc');
    const o = read(a, `openings/${res.openingIds[0]}.json`);
    expect(o).toMatchObject({ path_id: pathId, path_position: 3.4, sill_height_m: 1.1 });
    expect(res.warnings.filter(w => w.includes('could not be measured')).length).toBeGreaterThan(0);
  });

  it('leaves the first import and an opening already in the bundle as they are', async () => {
    const alone = memoryAdapter({ 'model.json': MODEL });
    const res = await importInto(alone, building(later), 'b.ifc');
    expect(read(alone, `openings/${res.openingIds[0]}.json`)).toMatchObject({ path_position: 3.4, sill_height_m: 1.1 });
    const { a, one, res: again, before } = await two(building(later), building({ window: 2, door: 4 }));
    expect(again.openingIds).toEqual([]);
    expect(again.objectIds).toEqual([]);
    for (const id of one.openingIds) expect(a.store.get(`openings/${id}.json`)).toBe(before.get(`openings/${id}.json`));
    for (const id of one.objectIds) expect(a.store.get(`objects/${id}.json`)).toBe(before.get(`objects/${id}.json`));
  });
});
