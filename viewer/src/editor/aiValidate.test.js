import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotFoundError } from './storageAdapter.js';
import { schemaFor, validateEntity, validateBundle, problemKey, newProblems } from './aiValidate.js';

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
    expect(schemaFor('paths/path-a.json')).toBe('oebf://schema/0.1/path');
    expect(schemaFor('elements/e.json')).toBe('oebf://schema/0.1/element');
    expect(schemaFor('profiles/p.json')).toBe('oebf://schema/0.1/profile');
    expect(schemaFor('junctions/j.json')).toBe('oebf://schema/0.1/junction');
    expect(schemaFor('model.json')).toBe('oebf://schema/0.1/model');
    expect(schemaFor('manifest.json')).toBe('oebf://schema/0.1/manifest');
    expect(schemaFor('materials/library.json')).toBe('oebf://schema/0.1/materials');
    expect(schemaFor('ifc/mapping.json')).toBe('oebf://schema/0.1/ifc-mapping');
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

  test('an element with a missing profile gives profile-missing', async () => {
    const reader = editedBundle(map => {
      const e = readMap(map, 'elements/element-wall-south-gf.json');
      e.profile_id = 'profile-nope';
      setJson(map, 'elements/element-wall-south-gf.json', e);
    });
    const problems = await validateBundle(reader);
    expect(problems).toContainEqual({
      code: 'profile-missing', path: 'elements/element-wall-south-gf.json',
      message: 'profile "profile-nope" does not exist',
    });
  });

  test('a slab profile_id is cross-checked (#221)', async () => {
    const withSlab = (edit) => editedBundle(map => {
      const sl = readMap(map, 'slabs/slab-gf.json');
      edit(sl, map);
      setJson(map, 'slabs/slab-gf.json', sl);
    });
    let problems = await validateBundle(withSlab(sl => { sl.profile_id = 'profile-nope'; }));
    expect(problems).toContainEqual({ code: 'profile-missing', path: 'slabs/slab-gf.json', message: 'profile "profile-nope" does not exist' });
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
    expect(await validateBundle(noModel)).toEqual([{ code: 'missing-file', path: 'model.json', message: 'required file is missing' }]);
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
