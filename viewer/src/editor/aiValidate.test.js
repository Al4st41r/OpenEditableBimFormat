import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotFoundError } from './storageAdapter.js';
import { schemaFor, validateEntity, validateBundle, problemKey, newProblems, toJsonReport, isError, formatProblem, pointerToken } from './aiValidate.js';
import CODES from '../../../spec/validation-codes.json';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');

/** Every file of the example bundle as path -> text. */
function loadFiles() {
  const map = new Map();
  const walk = dir => {
    for (const ent of fs.readdirSync(path.join(BUNDLE, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(rel);
      else map.set(rel, fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));
    }
  };
  walk('');
  return map;
}

/** A reader over a Map, with the adapters' listDir shape (file names directly inside the folder). */
function memoryReader(map) {
  return {
    async readJson(p) { if (!map.has(p)) throw new NotFoundError(p); return JSON.parse(map.get(p)); },
    async readRaw(p) { if (!map.has(p)) throw new NotFoundError(p); return map.get(p); },
    async listDir(dir) {
      const prefix = `${dir}/`;
      const names = [];
      for (const k of map.keys()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) names.push(k.slice(prefix.length));
      }
      if (!names.length) throw new NotFoundError(dir);
      return names;
    },
  };
}

function editedBundle(edit) {
  const map = loadFiles();
  edit(map);
  return memoryReader(map);
}

const readFileSync0 = (rel) => fs.readFileSync(path.join(BUNDLE, rel), 'utf8');
const readMap = (map, p) => JSON.parse(map.get(p));
const setJson = (map, p, data) => map.set(p, JSON.stringify(data, null, 2));

describe('schemaFor', () => {
  test('maps bundle paths to schema ids', () => {
    expect(schemaFor('paths/path-a.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json');
    expect(schemaFor('elements/e.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json');
    expect(schemaFor('profiles/p.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json');
    expect(schemaFor('junctions/j.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json');
    expect(schemaFor('model.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/model.schema.json');
    expect(schemaFor('manifest.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/manifest.schema.json');
    expect(schemaFor('materials/library.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/materials.schema.json');
    expect(schemaFor('ifc/mapping.json')).toBe('https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/ifc-mapping.schema.json');
    expect(schemaFor('profiles/p.svg')).toBeNull();
    expect(schemaFor('notes/readme.json')).toBeNull();
  });
});

describe('validateEntity', () => {
  test('a good element has no problems', () => {
    const el = JSON.parse(loadFiles().get('elements/element-wall-south-gf.json'));
    expect(validateEntity('elements/element-wall-south-gf.json', el)).toEqual([]);
  });

  test('a path with no segments is a schema problem', () => {
    const p = JSON.parse(loadFiles().get('paths/path-wall-south-gf.json'));
    delete p.segments;
    const out = validateEntity('paths/path-wall-south-gf.json', p);
    expect(out.some(m => m.includes("must have required property 'segments'"))).toBe(true);
  });

  test('an id that differs from the file name is a problem', () => {
    const el = JSON.parse(loadFiles().get('elements/element-wall-south-gf.json'));
    const out = validateEntity('elements/element-other.json', el);
    expect(out.join('\n')).toContain('does not match the file name "element-other"');
  });

  test('nothing to check for non-JSON or unknown paths', () => {
    expect(validateEntity('profiles/p.svg', '<svg/>')).toEqual([]);
    expect(validateEntity('notes/x.json', { a: 1 })).toEqual([]);
  });
});

describe('validateBundle', () => {
  test('the example bundle is sound', async () => {
    expect(await validateBundle(memoryReader(loadFiles()))).toEqual([]);
  });

  test('a region standing for a layer of a profile that does not exist gives profile-missing (#343)', async () => {
    const reader = editedBundle(map => {
      const d = readMap(map, 'details/detail-corner-cavity-butt.json');
      d.geometry.regions[0].stands_for = { profile_id: 'profile-nope', layer: 1 };
      setJson(map, 'details/detail-corner-cavity-butt.json', d);
    });
    expect((await validateBundle(reader)).map(p => [p.code, p.pointer, p.message])).toContainEqual(['profile-missing',
      '/geometry/regions/0/stands_for/profile_id', 'region 0 stands for a layer of profile "profile-nope", which does not exist']);
  });

  test('loose layer ends of a detail without records are reported by the browser rule (#343)', async () => {
    const reader = editedBundle(map => {
      const d = readMap(map, 'details/detail-corner-cavity-butt.json');
      for (const m of d.members) delete m.drawn_for;
      setJson(map, 'details/detail-corner-cavity-butt.json', d);
      const profile = readMap(map, 'profiles/profile-cavity-250.json');
      profile.assembly[1].thickness = 0.1;
      profile.width = 0.315;
      profile.origin.x = 0.1575;
      setJson(map, 'profiles/profile-cavity-250.json', profile);
    });
    const loose = (await validateBundle(reader)).filter(p => p.code === 'detail-ends-loose');
    expect(loose.map(p => [p.path, p.pointer, p.severity])).toEqual([
      ['details/detail-corner-cavity-butt.json', '/members/0/layer_ends', 'warning'],
      ['details/detail-corner-cavity-butt.json', '/members/1/layer_ends', 'warning'],
    ]);
  });

  test('an element with a missing profile gives profile-missing', async () => {
    const reader = editedBundle(map => {
      const e = readMap(map, 'elements/element-wall-south-gf.json');
      e.profile_id = 'profile-nope';
      setJson(map, 'elements/element-wall-south-gf.json', e);
    });
    const problems = await validateBundle(reader);
    expect(problems).toContainEqual({
      code: 'profile-missing', path: 'elements/element-wall-south-gf.json', pointer: '/profile_id',
      message: 'profile "profile-nope" does not exist',
      hint: CODES.codes['profile-missing'].hint, severity: 'error',
    });
  });

  test('a slab profile_id is cross-checked (#221)', async () => {
    const withSlab = (edit) => editedBundle(map => {
      const sl = readMap(map, 'slabs/slab-gf.json');
      edit(sl, map);
      setJson(map, 'slabs/slab-gf.json', sl);
    });
    let problems = await validateBundle(withSlab(sl => { sl.profile_id = 'profile-nope'; }));
    expect(problems).toContainEqual(expect.objectContaining({ code: 'profile-missing', path: 'slabs/slab-gf.json', pointer: '/profile_id', message: 'profile "profile-nope" does not exist' }));
    // a wall profile is not a slab profile aligned to a face
    problems = await validateBundle(withSlab(sl => { sl.profile_id = 'profile-cavity-250'; }));
    expect(problems.map(p => p.code)).toContain('slab-profile-invalid');
    // a slab profile aligned to a face whose bands total 0.15 m
    const slabProfile = { ...JSON.parse(readFileSync0('profiles/profile-cavity-250.json')), profile_type: 'slab', alignment: 'top-face',
      assembly: [{ layer: 1, material_id: 'mat-dense-aggregate', thickness: 0.15, function: 'structure' }] };
    problems = await validateBundle(withSlab((sl, map) => { sl.profile_id = 'profile-cavity-250'; setJson(map, 'profiles/profile-cavity-250.json', slabProfile); }));
    expect(problems.map(p => p.code)).not.toContain('slab-profile-invalid');
    expect(problems.map(p => p.code)).not.toContain('slab-thickness-mismatch');
    problems = await validateBundle(withSlab((sl, map) => { sl.profile_id = 'profile-cavity-250'; sl.thickness_m = 0.3; setJson(map, 'profiles/profile-cavity-250.json', slabProfile); }));
    expect(problems.map(p => p.code)).toContain('slab-thickness-mismatch');
  });

  test('a path with no segments gives a schema problem', async () => {
    const reader = editedBundle(map => {
      const p = readMap(map, 'paths/path-wall-south-gf.json');
      delete p.segments;
      setJson(map, 'paths/path-wall-south-gf.json', p);
    });
    const problems = await validateBundle(reader);
    expect(problems.some(p => p.code === 'schema' && p.path === 'paths/path-wall-south-gf.json'
      && p.message.includes("must have required property 'segments'"))).toBe(true);
  });

  test('id and file name mismatch, unlisted file and missing model.json', async () => {
    const reader = editedBundle(map => {
      const e = readMap(map, 'elements/element-wall-south-gf.json');
      setJson(map, 'elements/element-copy.json', e);
    });
    const codes = (await validateBundle(reader)).map(p => p.code);
    expect(codes).toContain('id-filename');
    expect(codes).toContain('unlisted-file');

    const noModel = editedBundle(map => map.delete('model.json'));
    expect(await validateBundle(noModel)).toEqual([expect.objectContaining({ code: 'missing-file', path: 'model.json', pointer: '', message: 'required file is missing' })]);
  });

  test('invalid JSON is json-invalid', async () => {
    const reader = editedBundle(map => map.set('paths/path-wall-south-gf.json', '{ nope'));
    const problems = await validateBundle(reader);
    expect(problems.some(p => p.code === 'json-invalid' && p.path === 'paths/path-wall-south-gf.json')).toBe(true);
  });

  test('a missing folder counts as empty', async () => {
    const reader = editedBundle(map => {
      for (const k of [...map.keys()]) if (k.startsWith('openings/')) map.delete(k);
    });
    const problems = await validateBundle(reader);
    expect(problems.some(p => p.code === 'missing-file' && p.message.startsWith('openings lists'))).toBe(true);
  });
});

describe('newProblems', () => {
  test('returns only problems absent before', () => {
    const a = { code: 'x', path: 'p', message: 'm' };
    const b = { code: 'y', path: 'p', message: 'm' };
    expect(problemKey(a)).toBe('x|p|m');
    expect(newProblems([a], [a, b])).toEqual([b]);
    expect(newProblems([a, b], [a])).toEqual([]);
  });
});

// ── problem shape, pointers, catalogue ───────────────────────────────────────

const KEYS = ['code', 'path', 'pointer', 'message', 'hint', 'severity'];
const find = (problems, code, p) => problems.find(x => x.code === code && (!p || x.path === p));
const edit = (file, fn) => editedBundle(map => { const d = readMap(map, file); fn(d, map); setJson(map, file, d); });

describe('problem shape and pointers', () => {
  test('every problem has the six keys in order, with hint and severity from the catalogue', async () => {
    const reader = editedBundle(map => {
      map.set('paths/path-wall-south-gf.json', '{ nope');
      const e = readMap(map, 'elements/element-wall-south-gf.json');
      e.profile_id = 'profile-nope'; e.path_id = 'path-nope';
      setJson(map, 'elements/element-wall-south-gf.json', e);
      setJson(map, 'elements/element-copy.json', e);
    });
    const problems = await validateBundle(reader);
    expect(problems.length).toBeGreaterThan(3);
    for (const p of problems) {
      expect(Object.keys(p)).toEqual(KEYS);
      expect(typeof p.pointer).toBe('string');
      expect(p.hint).toBe(CODES.codes[p.code].hint);
      expect(p.severity).toBe(CODES.codes[p.code].severity);
    }
  });

  test('schema problems take the pointer from the failing instance', async () => {
    const problems = await validateBundle(edit('paths/path-wall-south-gf.json', (d) => { delete d.segments; }));
    expect(find(problems, 'schema', 'paths/path-wall-south-gf.json')).toMatchObject({ pointer: '', message: expect.stringContaining('(root)') });
    const deep = await validateBundle(edit('profiles/profile-cavity-250.json', (d) => { d.assembly[1].thickness = 'thick'; }));
    expect(deep.find(p => p.code === 'schema' && p.pointer === '/assembly/1/thickness')).toBeTruthy();
  });

  test('file-level pointers', async () => {
    const copy = editedBundle(map => {
      const e = readMap(map, 'elements/element-wall-south-gf.json');
      setJson(map, 'elements/element-copy.json', e);
      const { $schema, ...bare } = e;
      setJson(map, 'elements/element-bare.json', { ...bare, id: 'element-bare' });
    });
    const problems = await validateBundle(copy);
    expect(find(problems, 'id-filename', 'elements/element-copy.json').pointer).toBe('/id');
    expect(find(problems, 'unlisted-file', 'elements/element-copy.json').pointer).toBe('');
    expect(find(problems, 'schema-field', 'elements/element-bare.json').pointer).toBe('/$schema');
    expect(find(await validateBundle(editedBundle(m => m.set('paths/path-wall-south-gf.json', '{ nope'))), 'json-invalid').pointer).toBe('');
  });

  test('model.json listing gives the index of the id in the list', async () => {
    const reader = editedBundle(map => {
      const m = readMap(map, 'model.json');
      m.elements.splice(1, 0, 'element-ghost');
      setJson(map, 'model.json', m);
    });
    const p = find(await validateBundle(reader), 'missing-file', 'model.json');
    expect(p.pointer).toBe('/elements/1');
    expect(p.message).toContain('element-ghost');
  });

  test('references point at the field', async () => {
    const problems = await validateBundle(edit('elements/element-wall-south-gf.json', (d) => { d.path_id = 'nope'; d.profile_id = 'nope'; }));
    expect(find(problems, 'path-missing').pointer).toBe('/path_id');
    expect(find(problems, 'profile-missing').pointer).toBe('/profile_id');
  });

  test('top_attach names another slab or element (#305)', async () => {
    const W = 'elements/element-wall-south-gf.json';
    expect(find(await validateBundle(edit(W, (d) => { d.top_attach = 'slab-gf'; })), 'top-attach-missing')).toBeUndefined();
    expect(find(await validateBundle(edit(W, (d) => { d.top_attach = 'element-wall-north-gf'; })), 'top-attach-missing')).toBeUndefined();
    const ghost = find(await validateBundle(edit(W, (d) => { d.top_attach = 'slab-ghost'; })), 'top-attach-missing', W);
    expect(ghost.pointer).toBe('/top_attach');
    expect(find(await validateBundle(edit(W, (d) => { d.top_attach = 'element-wall-south-gf'; })), 'top-attach-missing', W).message).toContain('itself');
  });

  test('edge slopes that give no roof (#338); a missing boundary path has its own problem only', async () => {
    const S = 'slabs/slab-gf.json';
    const n = JSON.parse(readFileSync0('paths/' + JSON.parse(readFileSync0(S)).boundary_path_id + '.json')).segments.length;
    expect(find(await validateBundle(edit(S, (d) => { d.edge_slopes_deg = Array(n).fill(35); })), 'edge-slopes-invalid')).toBeUndefined();
    const short = find(await validateBundle(edit(S, (d) => { d.edge_slopes_deg = Array(n + 1).fill(35); })), 'edge-slopes-invalid', S);
    expect(short).toMatchObject({ pointer: '/edge_slopes_deg', severity: 'error', message: `edge slopes give no roof: edge_slopes_deg has ${n + 1} values for ${n} boundary edges` });
    const lost = await validateBundle(edit(S, (d) => { d.edge_slopes_deg = [35, 35, 35]; d.boundary_path_id = 'path-nope'; }));
    expect(find(lost, 'path-missing', S)).toBeTruthy();
    expect(find(lost, 'edge-slopes-invalid')).toBeUndefined();
  });

  test('junction pointers: element, axis and level', async () => {
    const problems = await validateBundle(edit('junctions/junction-ne-corner.json', (d) => {
      d.elements[1] = 'element-ghost';
      d.location.axes[1] = 'ZZ';
      d.location.level_id = 'storey-nope';
    }));
    expect(find(problems, 'element-missing').pointer).toBe('/elements/1');
    expect(find(problems, 'location-axis').pointer).toBe('/location/axes/1');
    expect(find(problems, 'location-level').pointer).toBe('/location/level_id');
  });

  test.each([
    ['two radial axes at different angles', ['R', 'S'], [0, 45], null],
    ['parallel radial axes', ['R', 'S'], [30, 210], ['location-parallel', 'axes "R" and "S" are parallel and do not intersect']],
    ['an arc that an x axis cuts twice', ['C', 'A'], [0, 45], ['location-axes', 'Axes "C" and "A" meet at two points, so they do not name one place']],
    ['two arcs', ['C', 'D'], [0, 45], ['location-axes', 'Axes "C" and "D" are both arcs; a point needs a straight or radial axis']],
  ])('junction location: %s (#389)', async (_name, ids, [r, s], want) => {
    const files = edit('grids/grid-structural.json', (g, map) => {
      g.axes.push({ id: 'R', direction: 'radial', angle_deg: r }, { id: 'S', direction: 'radial', angle_deg: s },
        { id: 'C', direction: 'arc', radius_m: 40 }, { id: 'D', direction: 'arc', radius_m: 50 });
      const junction = readMap(map, 'junctions/junction-ne-corner.json');
      junction.location.axes = ids;
      setJson(map, 'junctions/junction-ne-corner.json', junction);
    });
    const found = (await validateBundle(files)).filter((p) => p.code.startsWith('location-'));
    expect(found.map((p) => [p.code, p.message, p.pointer])).toEqual(want ? [[...want, '/location/axes']] : []);
  });

  test.each([5, [5, null, { direction: 'radial' }, { id: 3 }]])('grid axes that break the schema do not stop the checks: %j (#389)', async (axes) => {
    const problems = await validateBundle(edit('grids/grid-structural.json', (g) => { g.axes = axes; }));
    expect(find(problems, 'schema', 'grids/grid-structural.json')).toBeTruthy();
  });

  test('a junction may join a slab (#310)', async () => {
    const problems = await validateBundle(edit('junctions/junction-ne-corner.json', (d) => { d.elements = ['element-wall-north-gf', 'slab-gf']; d.priority = ['slab-gf']; }));
    expect(find(problems, 'element-missing')).toBeUndefined();
  });

  test('detail region vertex parameter and region material', async () => {
    const problems = await validateBundle(edit('details/detail-wall-cavity-section.json', (d) => {
      d.geometry.regions[0].vertices[2].y = { param: 'height' };
      d.geometry.regions[0].material_id = 'mat-nope';
    }));
    expect(find(problems, 'param-undeclared').pointer).toBe('/geometry/regions/0/vertices/2/y/param');
    expect(find(problems, 'material-missing', 'details/detail-wall-cavity-section.json').pointer).toBe('/geometry/regions/0/material_id');
  });

  test('layer repeat checks point at the layer, and a band layer repeat is a warning', async () => {
    const band = await validateBundle(edit('profiles/profile-cavity-250.json', (d) => { d.assembly[2].repeat_x_m = 0.5; }));
    const w = find(band, 'layer-repeat-band');
    expect(w).toMatchObject({ pointer: '/assembly/2', severity: 'warning' });
    expect(isError(w)).toBe(false);

    const unit = [{ x: 0, y: 0 }, { x: 0.2, y: 0 }, { x: 0.2, y: 0.1 }, { x: 0, y: 0.1 }];
    const region = (extra) => ({ layer: 9, name: 'u', type: 'region', material_id: 'mat-brick-common', function: 'finish', vertices: unit, ...extra });
    let problems = await validateBundle(edit('profiles/profile-cavity-250.json', (d) => { d.assembly.push(region({ depth_m: 0.2 })); }));
    const n = readMap(loadFiles(), 'profiles/profile-cavity-250.json').assembly.length;
    expect(find(problems, 'layer-repeat-incomplete').pointer).toBe(`/assembly/${n}/repeat_x_m`);
    problems = await validateBundle(edit('profiles/profile-cavity-250.json', (d) => { d.assembly.push(region({ repeat_x_m: 0.2 })); }));
    expect(find(problems, 'layer-repeat-incomplete').pointer).toBe(`/assembly/${n}/depth_m`);
    problems = await validateBundle(edit('profiles/profile-cavity-250.json', (d) => { d.assembly.push(region({ depth_m: 0.2, repeat_x_m: 0.1, repeat_y_m: 0.05 })); }));
    expect(problems.filter(p => p.code === 'layer-repeat-overlap').map(p => p.pointer))
      .toEqual([`/assembly/${n}/repeat_x_m`, `/assembly/${n}/repeat_y_m`]);
  });

  test('a layer joint material missing from the library is material-missing', async () => {
    const problems = await validateBundle(edit('profiles/profile-cavity-250.json', (d) => { d.assembly[0].joint_material_id = 'mat-no-mortar'; }));
    const p = find(problems, 'material-missing', 'profiles/profile-cavity-250.json');
    expect(p.pointer).toBe('/assembly/0/joint_material_id');
    expect(p.message).toBe('layer joint material "mat-no-mortar" is not in the materials library');
  });





  test('problems are sorted by path, code and pointer', async () => {
    const problems = await validateBundle(edit('junctions/junction-ne-corner.json', (d) => { d.elements = ['x2', 'x1']; d.priority = []; }));
    const els = problems.filter(p => p.code === 'element-missing');
    expect(els.map(p => p.pointer)).toEqual(['/elements/0', '/elements/1']);
    const keys = problems.map(p => `${p.path}\u0000${p.code}\u0000${p.pointer}`);
    expect(keys).toEqual([...keys].sort());
  });

  test('pointerToken escapes ~ and /', () => {
    expect(pointerToken('a/b~c')).toBe('a~1b~0c');
  });
});

describe('catalogue and report', () => {
  const source = ['./aiValidate.js', './aiRules.js', './aiMemberOverlaps.js', '../detail-editor/detailEnds.js']
    .map((f) => fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')).join('\n');
  const emitted = new Set([...source.matchAll(/\badd\('([a-z-]+)'/g)].map(m => m[1]));

  test('every code the source emits is in the catalogue', () => {
    expect(emitted.size).toBeGreaterThan(30);
    for (const c of emitted) expect(CODES.codes, c).toHaveProperty(c);
  });

  test('every catalogue code except archive-invalid is emitted by the source, the design rules included', () => {
    for (const c of Object.keys(CODES.codes)) {
      if (c !== 'archive-invalid') expect(emitted.has(c), c).toBe(true);
    }
  });

  test('toJsonReport counts errors and warnings; ok means no errors', () => {
    const mk = (code) => ({ code, path: 'a', pointer: '', message: 'm', hint: 'h', severity: CODES.codes[code].severity });
    const warn = mk('layer-repeat-band');
    expect(toJsonReport([warn], 'b')).toEqual({ bundle: 'b', ok: true, errors: 0, warnings: 1, problems: [warn] });
    const both = [warn, mk('schema')];
    expect(toJsonReport(both, 'b')).toMatchObject({ ok: false, errors: 1, warnings: 1 });
    expect(toJsonReport([], 'b')).toEqual({ bundle: 'b', ok: true, errors: 0, warnings: 0, problems: [] });
  });

  test('formatProblem is compact and marks warnings', () => {
    const p = { code: 'schema', path: 'a.json', pointer: '/x', message: 'bad', hint: 'fix it', severity: 'error' };
    expect(formatProblem(p)).toBe('- schema  a.json#/x: bad (fix: fix it)');
    expect(formatProblem({ ...p, pointer: '', severity: 'warning' })).toBe('- schema  a.json: bad (warning; fix: fix it)');
  });
});

describe('slab openings (#258)', () => {
  const HOLE = 'openings/opening-slab-gf-soil-stack.json';
  const codes = (problems) => problems.filter(p => p.path === HOLE).map(p => p.code);

  test('the example slab opening passes the schema and the cross-references', async () => {
    const hole = readMap(loadFiles(), HOLE);
    expect(validateEntity(HOLE, hole)).toEqual([]);
    expect(codes(await validateBundle(memoryReader(loadFiles())))).toEqual([]);
  });

  test('a mixed opening (boundary_path_id with a wall opening field) fails the schema', () => {
    const hole = readMap(loadFiles(), HOLE);
    expect(validateEntity(HOLE, { ...hole, width_m: 0.3 }).length).toBeGreaterThan(0);
    const door = readMap(loadFiles(), 'openings/opening-door-south-gf.json');
    expect(validateEntity('openings/opening-door-south-gf.json', { ...door, boundary_path_id: 'path-x' }).length).toBeGreaterThan(0);
    const { path_id, ...noPath } = door;
    expect(path_id).toBeDefined();
    expect(validateEntity('openings/opening-door-south-gf.json', noPath).length).toBeGreaterThan(0);
  });

  test('a slab opening hosted by a wall is slab-missing; a missing or open outline is caught', async () => {
    let problems = await validateBundle(editedBundle(map => {
      const o = readMap(map, HOLE); o.host_element_id = 'element-wall-south-gf'; setJson(map, HOLE, o);
    }));
    expect(problems).toContainEqual(expect.objectContaining({ code: 'slab-missing', path: HOLE, pointer: '/host_element_id', message: expect.stringContaining('is an element, not a slab') }));
    problems = await validateBundle(editedBundle(map => map.delete('paths/path-opening-slab-gf-soil-stack.json')));
    expect(problems).toContainEqual(expect.objectContaining({ code: 'path-missing', path: HOLE, pointer: '/boundary_path_id' }));
    problems = await validateBundle(editedBundle(map => {
      const p = readMap(map, 'paths/path-opening-slab-gf-soil-stack.json'); p.closed = false; setJson(map, 'paths/path-opening-slab-gf-soil-stack.json', p);
    }));
    expect(codes(problems)).toEqual(['path-not-closed']);
  });

  test('a wall opening hosted by a slab says a slab opening needs boundary_path_id', async () => {
    const problems = await validateBundle(editedBundle(map => {
      const p = 'openings/opening-door-south-gf.json';
      const o = readMap(map, p); o.host_element_id = 'slab-gf'; setJson(map, p, o);
    }));
    expect(problems).toContainEqual(expect.objectContaining({ code: 'element-missing', message: expect.stringContaining('a slab opening needs boundary_path_id') }));
  });
});

describe('spaces (#302)', () => {
  const S = 'spaces/space-living-gf.json';
  const codesFor = (problems) => problems.filter(p => p.path === S).map(p => p.code);

  test('the example space is enclosed and on a storey', async () => {
    expect(codesFor(await validateBundle(editedBundle(() => {})))).toEqual([]);
  });

  test('a storey_id that names no storey is storey-missing (an error)', async () => {
    const problems = await validateBundle(editedBundle(map => setJson(map, S, { ...readMap(map, S), storey_id: 'storey-ghost' })));
    const p = problems.find(x => x.code === 'storey-missing');
    expect(p).toMatchObject({ path: S, pointer: '/storey_id', severity: 'error',
      message: 'storey "storey-ghost" is not a storey in model.json or a storey group' });
  });

  test('an assembly group (#324): a listed group with no file is missing-file; a parent_group_id that is no storey is storey-missing', async () => {
    const G = 'groups/group-external-doors.json';
    const problems = await validateBundle(editedBundle(map => {
      setJson(map, 'model.json', { ...readMap(map, 'model.json'), groups: ['group-ghost'] });
      setJson(map, G, { ...readMap(map, G), parent_group_id: 'storey-ghost' });
    }));
    expect(problems.find(x => x.code === 'missing-file' && x.path === 'model.json')).toMatchObject({
      pointer: '/groups/0', message: 'groups lists "group-ghost" but groups/group-ghost.json does not exist' });
    expect(problems.find(x => x.code === 'storey-missing' && x.path === G)).toMatchObject({
      pointer: '/parent_group_id', severity: 'error', message: 'parent group "storey-ghost" is not a storey or a site, building or facility in model.json' });
    const ok = await validateBundle(editedBundle(map => setJson(map, G, { ...readMap(map, G), parent_group_id: 'storey-gf' })));
    expect(ok.filter(x => x.path === G && x.code === 'storey-missing')).toEqual([]);
  });

  test('a group (#325) may list a space or an opening as a child; an unknown child is child-missing', async () => {
    const G = 'groups/group-external-doors.json';
    const childCodes = async (children) => (await validateBundle(editedBundle(map => {
      const { parent_group_id: _, ...g } = readMap(map, G);
      setJson(map, G, { ...g, ifc_type: 'IfcZone', children });
    }))).filter(x => x.path === G).map(x => x.code);
    expect(await childCodes(['space-living-gf', 'opening-door-south-gf'])).toEqual([]);
    expect(await childCodes(['space-ghost'])).toEqual(['child-missing']);
  });

  test('a seed outside the walls is space-not-enclosed (a warning)', async () => {
    const problems = await validateBundle(editedBundle(map => setJson(map, S, { ...readMap(map, S), seed: { x: -20, y: -20 } })));
    const p = problems.find(x => x.code === 'space-not-enclosed');
    expect(p).toMatchObject({ path: S, pointer: '/seed', severity: 'warning',
      message: 'the walls of storey "storey-gf" do not enclose the seed (-20, -20), so the space has no boundary or area' });
  });

  test('a seed on a wall path is space-seed-in-wall (a warning)', async () => {
    const map = loadFiles();
    const wall = readMap(map, 'elements/element-wall-south-gf.json');
    const { start, end } = readMap(map, `paths/${wall.path_id}.json`).segments[0];
    const x = (start.x + end.x) / 2, y = (start.y + end.y) / 2;
    setJson(map, S, { ...readMap(map, S), seed: { x, y } });
    const p = (await validateBundle(memoryReader(map))).find(x => x.code === 'space-seed-in-wall');
    expect(p).toMatchObject({ path: S, pointer: '/seed', severity: 'warning' });
    expect(p.message).toBe(`the seed (${x}, ${y}) lies inside a wall on storey "storey-gf"`);
  });
});

describe('design rules (#292)', () => {
  const DOOR = 'openings/opening-door-south-gf.json';

  test('validateBundle runs the design rules: an opening wider than its wall is opening-too-wide (an error)', async () => {
    const problems = await validateBundle(edit(DOOR, (d) => { d.width_m = 50; }));
    expect(problems).toContainEqual(expect.objectContaining({ code: 'opening-too-wide', path: DOOR, pointer: '/width_m', severity: 'error' }));
  });

  test('{ rules: false } runs the first tier only, as oebf validate without --rules', async () => {
    const problems = await validateBundle(edit(DOOR, (d) => { d.width_m = 50; }), { rules: false });
    expect(problems.map(p => p.code)).not.toContain('opening-too-wide');
  });

  test('a rule warning comes with its catalogue hint and severity', async () => {
    const problems = await validateBundle(edit(DOOR, (d) => { d.path_id = 'path-wall-east-gf'; }));
    const p = problems.find(x => x.code === 'opening-path-host');
    expect(p).toMatchObject({ path: DOOR, pointer: '/path_id', severity: 'warning', hint: CODES.codes['opening-path-host'].hint });
  });
});

describe('free-standing objects (#316)', () => {
  const POST = 'objects/object-post-free.json';
  const post = {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json', id: 'object-post-free', type: 'Object', symbol_id: 'symbol-fence-post',
    parent_group_id: 'storey-gf', position: { x: 1, y: -2, z: 0 }, rotation_deg: 45,
  };
  const withPost = (entity) => editedBundle((map) => {
    setJson(map, POST, entity);
    const model = readMap(map, 'model.json');
    model.objects = [...(model.objects ?? []), entity.id];
    setJson(map, 'model.json', model);
  });
  const codes = (problems) => problems.filter((p) => p.path === POST).map((p) => p.code);

  test('a free object with a position passes the schema and has no element-missing or path-missing', async () => {
    expect(validateEntity(POST, post)).toEqual([]);
    expect(codes(await validateBundle(withPost(post)))).toEqual([]);
  });

  test('a free object may not also name a host, and a hosted one still needs its host and path', async () => {
    expect(validateEntity(POST, { ...post, host_element_id: 'element-wall-south-gf' }).length).toBeGreaterThan(0);
    const { position, rotation_deg, ...hosted } = post;
    expect(position).toBeDefined();
    const found = codes(await validateBundle(withPost({ ...hosted, host_element_id: 'nope', path_id: 'nope', path_position: 1 })));
    expect(found).toEqual(expect.arrayContaining(['element-missing', 'path-missing']));
    expect(validateEntity(POST, hosted).length).toBeGreaterThan(0);   // neither a position nor a host
  });
});

describe('legacy oebf:// schema ids', () => {
  /** Rewrite the $schema of the files `pick` chooses to the oebf:// form, as bundles written before the https ids. */
  const legacy = (pick = () => true) => editedBundle((map) => {
    for (const [p, text] of map) {
      if (p.endsWith('.json') && !p.startsWith('schema/') && pick(p)) {
        map.set(p, text.replace(/https:\/\/al4st41r\.github\.io\/OpenEditableBimFormat\/schema\/0\.1\/([a-z-]+)\.schema\.json/g, 'oebf://schema/0.1/$1'));
      }
    }
  });
  const WALL = 'elements/element-wall-south-gf.json';

  test('a bundle wholly in the legacy form validates like the current one', async () => {
    const reader = legacy();
    expect((await reader.readJson(WALL)).$schema).toBe('oebf://schema/0.1/element');
    expect(await validateBundle(reader)).toEqual(await validateBundle(editedBundle(() => {})));
  });

  test('a bundle mixing both forms validates like the current one', async () => {
    const reader = legacy(p => p.startsWith('paths/'));
    expect((await reader.readJson(WALL)).$schema).toContain('https://');
    expect((await reader.readJson('paths/path-wall-south-gf.json')).$schema).toBe('oebf://schema/0.1/path');
    expect(await validateBundle(reader)).toEqual(await validateBundle(editedBundle(() => {})));
  });

  test('a legacy entity is still checked against its schema', async () => {
    const el = await legacy().readJson(WALL);
    expect(validateEntity(WALL, el)).toEqual([]);
    delete el.path_id;
    expect(validateEntity(WALL, el).join(' ')).toContain('path_id');
  });

  test.each(['oebf://schema/0.1/nonsense', 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/nonsense.schema.json'])(
    'an unknown id is reported as written: %s', async (sid) => {
      const reader = editedBundle(map => setJson(map, WALL, { ...readMap(map, WALL), $schema: sid }));
      const p = (await validateBundle(reader)).find(x => x.code === 'schema-unknown' && x.path === WALL);
      expect(p.message).toContain(sid);
    });

  test.each(['https://example.com/element.schema.json', 'oebf://schema/element'])('an id of neither form is a schema-field problem: %s', async (sid) => {
    const reader = editedBundle(map => setJson(map, WALL, { ...readMap(map, WALL), $schema: sid }));
    expect((await validateBundle(reader)).find(x => x.code === 'schema-field' && x.path === WALL)).toBeTruthy();
  });
});

describe('georeference (#352)', () => {
  const conv = { eastings: 1, northings: 2, orthogonal_height: 3 };
  const crs = { name: 'EPSG:27700' };
  const AXIS = [['georeference-axis-zero', '/georeference/map_conversion', 'error']];
  const NO_CRS = [['georeference-no-crs', '/georeference', 'warning']];

  test.each([
    ['default axis', { projected_crs: crs, map_conversion: conv }, []],
    ['non-unit axis', { projected_crs: crs, map_conversion: { ...conv, x_axis_abscissa: 3, x_axis_ordinate: 4 } }, []],
    ['axis along north', { projected_crs: crs, map_conversion: { ...conv, x_axis_abscissa: 0, x_axis_ordinate: 1 } }, []],
    ['zero abscissa, default ordinate', { projected_crs: crs, map_conversion: { ...conv, x_axis_abscissa: 0 } }, AXIS],
    ['zero axis', { projected_crs: crs, map_conversion: { ...conv, x_axis_abscissa: 0, x_axis_ordinate: 0 } }, AXIS],
    ['no CRS', { map_conversion: conv }, NO_CRS],
    ['empty CRS name', { projected_crs: { name: '' }, map_conversion: conv }, NO_CRS],
    ['CRS alone', { projected_crs: crs }, []],
    ['site alone', { site: { latitude_deg: 1 } }, []],
    ['wrong CRS and axis types', { projected_crs: 'EPSG:27700', map_conversion: { ...conv, x_axis_abscissa: false } }, []],
    ['string axis', { projected_crs: crs, map_conversion: { ...conv, x_axis_abscissa: '0' } }, []],
    ['conversion not an object', { map_conversion: [0, 0] }, []],
    ['block not an object', 'here', []],
  ])('%s', async (_name, georeference, expected) => {
    const problems = await validateBundle(edit('model.json', (m) => { m.georeference = georeference; }));
    expect(problems.filter(p => p.code.startsWith('georeference')).map(p => [p.code, p.pointer, p.severity])).toEqual(expected);
  });
});
