/**
 * ifcMergeMove360.test.js — a later file with another map conversion is moved into the bundle's frame on a merge
 * (#360, docs/plans/2026-12-29-ifc-merge-map-conversion.md). fixtures/geo/merge-move.json is shared with the Python
 * importer's test_ifc_merge_move_360.py.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { relation, moveDoc, turnRegions } from '../geo/bundleMove.js';
import { localToMap, mapToLocal } from '../geo/georeference.js';

const file = (p) => readFileSync(fileURLToPath(new URL(`../../../${p}`, import.meta.url)), 'utf8');
const SHARED = JSON.parse(file('fixtures/geo/merge-move.json'));

/** `got` is `want` with numbers to 1e-5 and the same keys. */
function close(got, want, at = 'doc') {
  if (typeof want === 'number') {
    expect(typeof got, at).toBe('number');
    expect(Math.abs(got - want), `${at}: ${got} != ${want}`).toBeLessThan(1e-5);
  } else if (want && typeof want === 'object') {
    expect(Object.keys(got ?? {}).sort(), at).toEqual(Object.keys(want).sort());
    for (const k of Object.keys(want)) close(got[k], want[k], `${at}.${k}`);
  } else expect(got, at).toEqual(want);
}

describe('the shared relations and moves (merge-move.json)', () => {
  it.each(SHARED.relations.map(c => [c.name, c]))('relation: %s', (_, c) => {
    const r = relation(c.bundle, c.file);
    expect(r.moved).toBe(c.moved);
    if (c.moved) close(r.move, c.move);
    else {
      expect(r.move).toBeNull();
      if (c.reason_contains == null) expect(r.reason).toBeNull();
      else expect(r.reason).toContain(c.reason_contains);
    }
  });

  it.each(SHARED.docs.filter(c => !c.python_only).map(c => [c.name, c]))('doc: %s', (_, c) => {
    const before = JSON.stringify(c.in);
    close(moveDoc(c.folder, c.in, c.move, { boundary: c.boundary }), c.out);
    expect(JSON.stringify(c.in)).toBe(before);
  });

  // profile (x, y) is world (x, y) on a path running up and (x, -y) on one running down (sweep.js _computeFrames)
  it.each([['up', true, 1], ['down', false, -1]])('turns a column section on a path running %s as the world turns', (_, up, sign) => {
    const [[[x, y]]] = turnRegions([[[0.3, 0.1]]], { dx_m: 5, dy_m: 5, dz_m: 5, turn_deg: 90, scale: 1 }, up);
    close([x, sign * y], [-sign * 0.1, 0.3]);
  });

  it('writes no negative zero', () => {
    const p = moveDoc('spaces', { seed: { x: 0, y: 0 } }, { dx_m: 0, dy_m: 0, dz_m: 0, turn_deg: 180, scale: 1 });
    expect(Object.is(p.seed.x, 0) && Object.is(p.seed.y, 0)).toBe(true);
  });
});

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

/** Import `text` as `name` and list what it wrote in model.json, as the editor does. */
async function importInto(a, text, name) {
  const res = await importIfcText(text, a, { sourceFile: name });
  const m = read(a, 'model.json');
  for (const [k, ids] of [['elements', res.elementIds], ['slabs', res.slabIds], ['openings', res.openingIds], ['objects', res.objectIds], ['spaces', res.spaceIds]]) {
    m[k] = [...new Set([...(m[k] ?? []), ...ids])];
  }
  a.store.set('model.json', JSON.stringify(m));
  return res;
}

// ── one building in two local frames ────────────────────────────────────────

const rad = (d) => d * Math.PI / 180;
const real = (n) => { const s = String(Number(n.toFixed(12))); return s.includes('.') || s.includes('e') ? s : `${s}.`; };
const conversion = (e, n, h, turn, scale = 1) => ({ eastings: e, northings: n, orthogonal_height: h, x_axis_abscissa: Math.cos(rad(turn)), x_axis_ordinate: Math.sin(rad(turn)), scale });
const georef = (mc, crs = 'EPSG:32760') => ({ projected_crs: { name: crs, map_unit: 'METRE' }, map_conversion: mc });
const A_GEO = georef(conversion(729000, 9064000, 1.3, 30));
const B_GEO = georef(conversion(729012.5, 9064007.25, 2.8, 75));
const STOREY_Z = 3;

/**
 * A wall with a window opening, a slab, a turned I-section column, a chair and a space on one storey, as the frame
 * `geo` sees the building that frame A_GEO draws at the origin: only the root placement and the map conversion differ.
 * `gid` distinguishes the two files' GlobalIds.
 */
function building(geo, gid, { crs = geo?.projected_crs.name, ashift = [0, 0, 0] } = {}) {
  const at = geo ?? A_GEO;
  const origin = mapToLocal(at, localToMap(A_GEO, [0, 0, 0])).map((v, i) => v + ashift[i]);
  const x = mapToLocal(at, localToMap(A_GEO, [1, 0, 0])).map((v, i) => v + ashift[i] - origin[i]);
  const id = (n) => `${gid}${String(n).padStart(21, '0')}`;
  const mc = geo?.map_conversion;
  let n = 1000;
  const lines = [];
  const add = (body) => { n += 1; lines.push(`#${n}=${body};`); return `#${n}`; };
  const point = (...p) => add(`IFCCARTESIANPOINT((${p.map(real).join(',')}))`);
  const dir = (...p) => add(`IFCDIRECTION((${p.map(real).join(',')}))`);
  const axis3 = (p, refX = [1, 0, 0]) => add(`IFCAXIS2PLACEMENT3D(${point(...p)},${dir(0, 0, 1)},${dir(...refX)})`);
  const root = add(`IFCLOCALPLACEMENT($,${axis3(origin, [x[0], x[1], 0])})`);
  const placed = (p, turn = 0) => add(`IFCLOCALPLACEMENT(${root},${axis3(p, [Math.cos(rad(turn)), Math.sin(rad(turn)), 0])})`);
  const solid = (profile, depth) => add(`IFCEXTRUDEDAREASOLID(${profile},${axis3([0, 0, 0])},${dir(0, 0, 1)},${real(depth)})`);
  const rect = (cx, cy, w, d) => add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${add(`IFCAXIS2PLACEMENT2D(${point(cx, cy)},$)`)},${real(w)},${real(d)})`);
  const shape = (item) => add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(${item}))`)}))`);
  const product = (type, k, name, placement, item, extra) => add(`${type}('${id(k)}',$,'${name}',$,$,${placement},${shape(item)},${extra})`);

  const storey = add(`IFCBUILDINGSTOREY('${id(20)}',$,'Level 1',$,$,${placed([0, 0, STOREY_Z])},$,$,.ELEMENT.,$)`);
  const wall = product('IFCWALL', 1, 'Wall', placed([1, 2, STOREY_Z], 10), solid(rect(2.5, 0, 5, 0.3), 2.7), '$,$');
  const opening = product('IFCOPENINGELEMENT', 2, 'Window hole', placed([1, 2, STOREY_Z], 10), solid(rect(2, 0, 1.2, 0.5), 1.1), '$,$');
  add(`IFCRELVOIDSELEMENT('${id(3)}',$,$,$,${wall},${opening})`);
  const slab = product('IFCSLAB', 4, 'Floor', placed([0, 0, STOREY_Z], 5), solid(rect(3, 2, 6, 4), 0.2), '$,$');
  const profile = add(`IFCISHAPEPROFILEDEF(.AREA.,$,${add(`IFCAXIS2PLACEMENT2D(${point(0, 0)},$)`)},0.2,0.3,0.012,0.018,$,$,$)`);
  const column = product('IFCCOLUMN', 5, 'Column', placed([4, 5, STOREY_Z], 20), solid(profile, 3), '$,$');
  const chair = product('IFCFURNITURE', 6, 'Chair', placed([2, 3, STOREY_Z], 40), solid(rect(0, 0, 0.6, 0.5), 0.9), '$,$');
  const space = add(`IFCSPACE('${id(7)}',$,'Room',$,$,${placed([0, 0, STOREY_Z])},${shape(solid(rect(3, 2, 5, 3), 2.5))},$,.ELEMENT.,$,$)`);
  const head = [
    `#1=IFCPROJECT('2JgJoeURz0pxG8eSFLPu_C',$,'P',$,$,$,$,(#5),#3);`,
    `#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
    `#3=IFCUNITASSIGNMENT((#2));`,
    `#4=IFCAXIS2PLACEMENT3D(#6,$,$);`, `#6=IFCCARTESIANPOINT((0.,0.,0.));`,
    `#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);`,
    ...(mc ? [
      `#7=IFCPROJECTEDCRS('${crs}',$,$,$,$,$,#2);`,
      `#8=IFCMAPCONVERSION(#5,#7,${[mc.eastings, mc.northings, mc.orthogonal_height, mc.x_axis_abscissa, mc.x_axis_ordinate, mc.scale].map(real).join(',')});`,
    ] : []),
    `#10=IFCBUILDING('036aFqA2n3QACdWzJrqjXp',$,'Building',$,$,$,$,$,$,$,$,$);`,
    `#11=IFCRELAGGREGATES('2mvKIdjEL2Y9u7eZaEFFUX',$,$,$,#1,(#10));`,
  ];
  add(`IFCRELAGGREGATES('${id(8)}',$,$,$,#10,(${storey}))`);
  add(`IFCRELAGGREGATES('${id(9)}',$,$,$,${storey},(${space}))`);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${id(10)}',$,$,$,(${[wall, slab, column, chair].join(',')}),${storey})`);
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${[...head, ...lines].join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
}

/** Every position an import wrote, in the frame of the bundle's model.json, as name -> [x, y, z]. */
function positions(a, res) {
  const out = {};
  const doc = (dir, id) => read(a, `${dir}/${id}.json`);
  const points = (key, pathId) => doc('paths', pathId).segments.forEach((s, i) => {
    out[`${key} ${i} start`] = [s.start.x, s.start.y, s.start.z];
    out[`${key} ${i} end`] = [s.end.x, s.end.y, s.end.z];
  });
  for (const id of res.elementIds) {
    const e = doc('elements', id);
    points(e.description, e.path_id);
    const path = doc('paths', e.path_id).segments[0];
    const profile = doc('profiles', e.profile_id);
    // a column's section corners: the profile about the foot of its (upward) path
    if (e.ifc_type === 'IfcColumn') {
      profile.assembly.forEach((l, i) => l.vertices.forEach((v, j) => { out[`corner ${i} ${j}`] = [path.start.x + v.x, path.start.y + v.y, path.start.z]; }));
    }
  }
  for (const id of res.slabIds) {
    const s = doc('slabs', id);
    points(s.description, s.boundary_path_id);
    out[`${s.description} level`] = [0, 0, s.elevation_m];
  }
  for (const id of res.openingIds) out['opening along'] = [doc('openings', id).path_position, 0, 0];
  for (const id of res.objectIds) { const o = doc('objects', id); out[o.description] = [o.position.x, o.position.y, o.position.z]; out[`${o.description} turn`] = [o.rotation_deg, 0, 0]; }
  for (const id of res.spaceIds) { const s = doc('spaces', id); out[s.name] = [s.seed.x, s.seed.y, 0]; }
  return out;
}

function sameWithin(got, want, tol = 1e-3) {
  expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort());
  for (const k of Object.keys(want)) {
    for (let i = 0; i < 3; i++) expect(Math.abs(got[k][i] - want[k][i]), `${k}[${i}]: ${got[k]} != ${want[k]}`).toBeLessThan(tol);
  }
}

async function two(second, first = building(A_GEO, 'a')) {
  const a = memoryAdapter({ 'model.json': MODEL });
  const one = await importInto(a, first, 'a.ifc');
  const before = new Map(a.store);
  const res = await importInto(a, second, 'b.ifc');
  return { a, one, res, before };
}

/** The files of the first import that the second changed, model.json apart. */
const changed = (a, before) => [...before].filter(([k, v]) => k !== 'model.json' && k !== 'ifc/mapping.json' && a.store.get(k) !== v).map(([k]) => k);

describe('the same building in two local frames', () => {
  it('coincides after the second import, column corners included, on the one storey', async () => {
    const { a, one, res, before } = await two(building(B_GEO, 'b'));
    const want = positions(a, one);
    expect(Object.keys(want).filter(k => k.startsWith('corner')).length).toBeGreaterThan(7);
    expect(want['opening along'][0]).toBeGreaterThan(0);
    sameWithin(positions(a, res), want);
    expect(res.storeys).toEqual(one.storeys);
    expect([...a.store.keys()].filter(k => k.startsWith('groups/'))).toEqual(['groups/storey-level-1.json']);
    expect(changed(a, before)).toEqual([]);
    expect(read(a, 'model.json').georeference).toEqual(one.georeference);
    expect(res.georeference).toEqual(one.georeference);
    expect(res.report.georeference_differs).toHaveLength(1);
    expect(res.report.georeference_differs[0]).toMatchObject({ file: 'b.ifc', moved: true, reason: null, move: { turn_deg: 45, dz_m: 1.5, scale: 1 } });
    expect(res.warnings.filter(w => w.startsWith('b.ifc: its georeference differs'))).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/was moved into the bundle's coordinates: shifted x .* m, y .* m, z 1.5 m, turned 45 degrees anticlockwise; the bundle's/);
  });

  it('is not moved when the georeference is the same, and nothing is reported', async () => {
    const { a, one, res } = await two(building(A_GEO, 'b'));
    sameWithin(positions(a, res), positions(a, one), 1e-9);
    expect(res.report.georeference_differs).toEqual([]);
    expect(res.warnings.filter(w => w.includes('georeference'))).toEqual([]);
  });

  it('is not moved into another CRS, with a warning', async () => {
    const { a, res } = await two(building(B_GEO, 'b', { crs: 'EPSG:27700' }));
    const alone = memoryAdapter({ 'model.json': MODEL });
    sameWithin(positions(a, res), positions(alone, await importInto(alone, building(B_GEO, 'b'), 'b.ifc')), 1e-9);
    expect(res.report.georeference_differs[0]).toMatchObject({ moved: false, move: null });
    expect(res.warnings.some(w => /not moved.*EPSG:27700.*georeference is kept/.test(w))).toBe(true);
    expect(read(a, 'model.json').georeference.projected_crs.name).toBe('EPSG:32760');
  });

  it('scales positions by a projection scale factor and keeps sizes', async () => {
    const scaled = georef({ ...A_GEO.map_conversion, scale: 0.9996 });
    const { a, one, res } = await two(building(A_GEO, 'b'), building(scaled, 'a'));
    const wallOf = (r) => read(a, `elements/${r.elementIds.find(id => read(a, `elements/${id}.json`).ifc_type === 'IfcWall')}.json`);
    expect(read(a, `profiles/${wallOf(res).profile_id}.json`).width).toBe(read(a, `profiles/${wallOf(one).profile_id}.json`).width);
    const openings = [one, res].map(r => read(a, `openings/${r.openingIds[0]}.json`));
    expect(openings[1].path_position).toBeCloseTo(openings[0].path_position / 0.9996, 3);
    expect(openings[1].width_m).toBe(openings[0].width_m);
    expect(res.report.georeference_differs[0].move.scale).toBe(1.0004);
    expect(res.warnings[0]).toContain('positions scaled by 1.0004 (sizes are kept)');
  });

  it('gives no georeference to a bundle with content and none of its own', async () => {
    const { a, res } = await two(building(B_GEO, 'b'), building(null, 'a'));
    expect(res.georeference).toBeNull();
    expect(read(a, 'model.json').georeference).toBeUndefined();
    expect(res.report.georeference_differs[0]).toMatchObject({ moved: false, reason: 'the bundle has no georeference' });
    expect(res.warnings[0]).toContain("the bundle was not given the file's");
  });

  it('keeps the bundle\'s georeference when the file has none', async () => {
    const { a, one, res } = await two(building(null, 'b'));
    expect(res.georeference).toEqual(one.georeference);
    expect(read(a, 'model.json').georeference).toEqual(one.georeference);
    expect(res.report.georeference_differs).toEqual([]);
  });
});

// ── the buildingSMART pair ──────────────────────────────────────────────────

describe('a buildingSMART file with another map conversion', () => {
  it.each([['Architecture', 'Structural'], ['Structural', 'Architecture']])('%s then %s: the second lands where its own georeference puts it; the first and its georeference are left alone', async (firstName, secondName) => {
    const dir = 'ifc-tools/tests/fixtures/buildingsmart/ifc4-Building-';
    const second = file(`${dir}${secondName}.ifc`)
      .replace(/(IFCMAPCONVERSION\(#\d+,#\d+),[^)]*\)/, `$1,729050.25,9064011.5,2.8,${Math.cos(rad(100))},${Math.sin(rad(100))},0.001)`);
    const { a, one, res, before } = await two(second, file(`${dir}${firstName}.ifc`));
    expect(changed(a, before).filter(k => !k.startsWith('groups/'))).toEqual([]);
    expect(read(a, 'model.json').georeference).toEqual(one.georeference);
    const alone = memoryAdapter({ 'model.json': MODEL });
    const own = await importInto(alone, second, 'b.ifc');
    expect(res.report.georeference_differs[0].moved).toBe(true);
    const [A, B] = [one.georeference, own.georeference];
    let checked = 0;
    const same = (mine, theirs, what) => {   // bundle-local and file-local points at one place on the map
      const m = localToMap(A, mine), t = localToMap(B, theirs);
      m.forEach((v, i) => expect(Math.abs(v - t[i]), `${what}: ${m} != ${t}`).toBeLessThan(1e-3));
      checked += 1;
    };
    const both = (dirName, id) => [read(a, `${dirName}/${id}.json`), read(alone, `${dirName}/${id}.json`)];
    const paths = (mineId, theirsId, boundary) => {
      const mine = read(a, `paths/${mineId}.json`).segments, theirs = read(alone, `paths/${theirsId}.json`).segments;
      expect(mine).toHaveLength(theirs.length);
      mine.forEach((s, i) => ['start', 'mid', 'end'].filter(k => s[k]).forEach(k => {
        if (boundary) expect(s[k].z).toBe(theirs[i][k].z);
        same([s[k].x, s[k].y, boundary ? 0 : s[k].z], [theirs[i][k].x, theirs[i][k].y, boundary ? -2.8 + 1.3 : theirs[i][k].z], `${mineId} ${i} ${k}`);
      }));
    };
    for (const id of res.elementIds) {
      const [mine, theirs] = both('elements', id);
      paths(mine.path_id, theirs.path_id, false);
      const [p, q] = [read(a, `profiles/${mine.profile_id}.json`), read(alone, `profiles/${theirs.profile_id}.json`)];
      const [from, to] = [read(a, `paths/${mine.path_id}.json`).segments[0], read(alone, `paths/${theirs.path_id}.json`).segments[0]];
      if (p.assembly[0].vertices && Math.hypot(from.end.x - from.start.x, from.end.y - from.start.y) < 1e-6) {   // a column
        p.assembly.forEach((l, i) => l.vertices.forEach((v, j) => {
          const w = q.assembly[i].vertices[j];
          same([from.start.x + v.x, from.start.y + v.y, from.start.z], [to.start.x + w.x, to.start.y + w.y, to.start.z], `${id} corner ${j}`);
        }));
      } else expect(p.width).toBeCloseTo(q.width, 6);
    }
    for (const id of res.slabIds) {
      const [mine, theirs] = both('slabs', id);
      paths(mine.boundary_path_id, theirs.boundary_path_id, true);
      same([0, 0, mine.elevation_m], [...mapToLocal(B, localToMap(A, [0, 0, 0])).slice(0, 2), theirs.elevation_m], `${id} level`);
    }
    for (const id of res.objectIds) {
      const [mine, theirs] = both('objects', id);
      if (mine.position) same(Object.values(mine.position), Object.values(theirs.position), id);
    }
    for (const id of res.openingIds) {
      const [mine, theirs] = both('openings', id);
      if (mine.boundary_path_id) paths(mine.boundary_path_id, theirs.boundary_path_id, true);
      else expect(mine.path_position).toBeCloseTo(theirs.path_position, 6);
    }
    expect(res.elementIds.length + res.slabIds.length).toBeGreaterThan(0);
    expect(checked).toBeGreaterThan(10);
  });
});
