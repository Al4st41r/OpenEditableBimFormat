import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotFoundError } from './storageAdapter.js';
import { applyCommands, COMMAND_CATALOGUE } from './aiCommands.js';
import { validateBundle } from './aiValidate.js';
import CASES from '../../../spec/command-cases.json';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');

function seededStore() {
  const map = new Map();
  const walk = dir => {
    for (const ent of fs.readdirSync(path.join(BUNDLE, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(rel);
      else map.set(rel, fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));
    }
  };
  walk('');
  return {
    map,
    async readJson(p) { if (!map.has(p)) throw new NotFoundError(p); return JSON.parse(map.get(p)); },
    async readRaw(p) { if (!map.has(p)) throw new NotFoundError(p); return map.get(p); },
    async writeJson(p, d) { map.set(p, JSON.stringify(d, null, 2)); },
    async deleteFile(p) { map.delete(p); },
    async listDir(dir) {
      const prefix = `${dir}/`;
      return [...map.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map(k => k.slice(prefix.length));
    },
  };
}

const j = (store, p) => JSON.parse(store.map.get(p));

describe('applyCommands', () => {
  test('exports the catalogue', () => {
    expect(Object.keys(COMMAND_CATALOGUE.commands)).toEqual(['add_path', 'add_element', 'set_element_profile', 'remove_element', 'add_opening', 'add_object', 'place_object']);
  });

  test('add_path and add_element write what the Python tool writes', async () => {
    const store = seededStore();
    const { messages } = await applyCommands(store, [
      { command: 'add_path', id: 'path-wall-garden', description: 'Garden wall centreline', points: [[0, 8.5], [5.4, 8.5, 1]] },
      { command: 'add_path', id: 'path-closed', points: [[0, 0], [1, 0], [1, 1]], closed: true },
      { command: 'add_element', id: 'element-wall-garden', path_id: 'path-wall-garden', profile_id: 'profile-cavity-250', description: 'Garden wall' },
    ]);
    expect(messages).toEqual([
      'added path path-wall-garden (1 segment)',
      'added path path-closed (3 segments)',
      'added element element-wall-garden to storey-gf',
    ]);
    expect(j(store, 'paths/path-wall-garden.json')).toEqual({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json', id: 'path-wall-garden', type: 'Path', description: 'Garden wall centreline', closed: false,
      segments: [{ type: 'line', start: { x: 0, y: 8.5, z: 0 }, end: { x: 5.4, y: 8.5, z: 1 } }],
    });
    const closed = j(store, 'paths/path-closed.json');
    expect(closed.closed).toBe(true);
    expect('description' in closed).toBe(false);
    expect(Object.keys(closed)).toEqual(['$schema', 'id', 'type', 'closed', 'segments']);
    expect(closed.segments.at(-1)).toEqual({ type: 'line', start: { x: 1, y: 1, z: 0 }, end: { x: 0, y: 0, z: 0 } });
    const el = j(store, 'elements/element-wall-garden.json');
    expect(el).toEqual({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json', id: 'element-wall-garden', type: 'Element', description: 'Garden wall',
      ifc_type: 'IfcWall', path_id: 'path-wall-garden', profile_id: 'profile-cavity-250',
      sweep_mode: 'perpendicular', cap_start: 'junction', cap_end: 'junction',
      start_offset: 0, end_offset: 0, parent_group_id: 'storey-gf',
    });
    expect(Object.keys(el)).toEqual(['$schema', 'id', 'type', 'description', 'ifc_type', 'path_id', 'profile_id',
      'sweep_mode', 'cap_start', 'cap_end', 'start_offset', 'end_offset', 'parent_group_id']);
    const model = j(store, 'model.json');
    expect(model.elements.at(-1)).toBe('element-wall-garden');
    expect(JSON.stringify(model.hierarchy)).toContain('"element-wall-garden"');
    expect(await validateBundle(store)).toEqual([]);
  });

  test('set_element_profile', async () => {
    const store = seededStore();
    const { messages } = await applyCommands(store, [
      { command: 'set_element_profile', element_id: 'element-wall-south-gf', profile_id: 'profile-block-leaf-coursed' },
    ]);
    expect(messages).toEqual(['element-wall-south-gf now uses profile-block-leaf-coursed']);
    expect(j(store, 'elements/element-wall-south-gf.json').profile_id).toBe('profile-block-leaf-coursed');
  });

  test('remove_element takes the element out of the model tree', async () => {
    const store = seededStore();
    const { messages } = await applyCommands(store, { commands: [{ command: 'remove_element', element_id: 'element-wall-north-gf' }] });
    expect(messages).toEqual(['removed element element-wall-north-gf']);
    expect(store.map.has('elements/element-wall-north-gf.json')).toBe(false);
    const model = j(store, 'model.json');
    expect(model.elements).not.toContain('element-wall-north-gf');
    expect(JSON.stringify(model.hierarchy)).not.toContain('element-wall-north-gf');
  });

  test('bad commands throw', async () => {
    const store = seededStore();
    await expect(applyCommands(store, [{ command: 'explode' }])).rejects.toThrow("command 1: unknown command 'explode' (known: add_path");
    await expect(applyCommands(store, [])).rejects.toThrow('at least one command');
    await expect(applyCommands(store, [{ command: 'add_path', id: 'path-x' }])).rejects.toThrow('command 1 (add_path): missing points');
    await expect(applyCommands(store, [{ command: 'add_path', id: 'path-x', points: [[0, 0], [1, 1]], colour: 'red' }]))
      .rejects.toThrow('command 1 (add_path): unknown parameter colour');
    await expect(applyCommands(store, [{ command: 'add_path', id: 'Path X', points: [[0, 0], [1, 1]] }]))
      .rejects.toThrow('command 1 (add_path): id is not a valid slug');
    await expect(applyCommands(store, [{ command: 'add_path', id: 'path-x', points: [[0, 0]] }]))
      .rejects.toThrow('points is not a valid points');
    await expect(applyCommands(store, [{ command: 'add_path', id: 'path-x', points: [[0, 0], [1, 1]], closed: 'yes' }]))
      .rejects.toThrow('closed is not a valid boolean');
  });

  test('handler failures name the command', async () => {
    const store = seededStore();
    await expect(applyCommands(store, [{ command: 'remove_element', element_id: 'element-none' }]))
      .rejects.toThrow('command 1 (remove_element): element element-none does not exist');
    await expect(applyCommands(store, [{ command: 'add_path', id: 'path-wall-south-gf', points: [[0, 0], [1, 1]] }]))
      .rejects.toThrow('path path-wall-south-gf already exists');
    await expect(applyCommands(store, [{ command: 'add_element', id: 'element-new', path_id: 'path-none', profile_id: 'profile-cavity-250', description: 'x' }]))
      .rejects.toThrow('path_id path-none does not exist');
  });
});

describe('command conformance cases (spec/command-cases.json)', () => {
  test.each(CASES.cases.map(c => [c.name, c]))('%s', async (_name, kase) => {
    const store = seededStore();
    for (const [file, data] of Object.entries(kase.setup ?? {})) await store.writeJson(file, data);
    const expected = kase.expected;
    if ('error' in expected) {
      await expect(applyCommands(store, kase.commands)).rejects.toThrow(new RegExp(`^${expected.error.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
      return;
    }
    const { messages } = await applyCommands(store, kase.commands);
    expect(messages).toEqual(expected.messages);
    for (const [file, data] of Object.entries(expected.files ?? {})) expect(j(store, file)).toEqual(data);
    const model = j(store, 'model.json');
    for (const [key, list] of Object.entries(expected.model ?? {})) {
      for (const id of list) expect(model[key]).toContain(id);
    }
  });
});
