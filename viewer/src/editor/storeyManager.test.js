import { describe, test, expect, vi } from 'vitest';

// Minimal Three.js stub — we only need to check rotation and position
vi.mock('three', () => {
  const DoubleSide = 2;
  class PlaneGeometry { constructor() {} dispose() {} }
  class MeshBasicMaterial { constructor() {} dispose() {} }
  class Mesh {
    constructor(geo, mat) {
      this.geometry = geo;
      this.material = mat;
      this.rotation = { x: 0, y: 0, z: 0 };
      this.position = { x: 0, y: 0, z: 0 };
      this.visible = true;
    }
  }
  class Group {
    constructor() { this.children = []; }
    add(o) { this.children.push(o); }
    remove(o) { this.children = this.children.filter(c => c !== o); }
  }
  return { PlaneGeometry, MeshBasicMaterial, Mesh, Group, DoubleSide };
});

// bundleWriter is imported by storeyManager — stub writeEntity, passing the write on to the adapter
vi.mock('./bundleWriter.js', () => ({
  writeEntity: vi.fn((adapter, path, data) => adapter.writeJson(path, data)),
}));

vi.mock('../ui/dialog.js', () => ({ askForm: vi.fn() }));

import * as THREE from 'three';
import { StoreyManager } from './storeyManager.js';
import { writeEntity } from './bundleWriter.js';
import { MemoryAdapter } from './storageAdapter.js';
import { askForm } from '../ui/dialog.js';

// Minimal document stub so _renderList can run in Node environment
global.document = {
  createElement: () => ({
    className: '',
    append: vi.fn(),
    appendChild: vi.fn(),
    addEventListener: vi.fn(),
    textContent: '',
  }),
};

function makeManager() {
  const group  = new THREE.Group();
  const listEl = { innerHTML: '', appendChild: vi.fn() };
  return new StoreyManager(group, listEl, () => {});
}

describe('StoreyManager storey plane orientation', () => {
  test('storey plane has no X rotation (horizontal in Z-up)', () => {
    const manager = makeManager();
    manager.loadFromBundle([{ id: 's1', name: 'Ground', z_m: 0 }]);
    const storey = manager.getAll()[0];
    expect(storey.plane.rotation.x).toBe(0);
  });

  test('storey plane Z position matches z_m', () => {
    const manager = makeManager();
    manager.loadFromBundle([{ id: 's2', name: 'First', z_m: 3 }]);
    const storey = manager.getAll()[0];
    expect(storey.plane.position.z).toBe(3);
  });
});

describe('StoreyManager storey group file', () => {
  test('declares its schema and keeps the editor fields (name, z_m)', async () => {
    writeEntity.mockClear();
    const manager = makeManager();
    manager.setAdapter(new MemoryAdapter(new Map(), 'test'));
    manager.loadFromBundle([{ id: 'storey-first', name: 'First', z_m: 3 }]);
    await manager._writeStorey('storey-first');
    const [, path, data] = writeEntity.mock.calls.at(-1);
    expect(path).toBe('groups/storey-first.json');
    expect(data).toMatchObject({ '$schema': 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json', id: 'storey-first', type: 'Group', ifc_type: 'IfcBuildingStorey', name: 'First', z_m: 3 });
    expect(typeof data.description).toBe('string');
  });
});

describe('StoreyManager rewriting a storey file (#380)', () => {
  const PATH = 'groups/storey-first.json';
  const FILE = {
    $schema: 'own-schema', id: 'storey-first', type: 'Group', ifc_type: 'IfcBuildingStorey',
    name: 'First', z_m: 3, description: 'First',
    children: ['element-wall-1'], properties: { use: 'office' },
    classifications: [{ system: 'Uniclass', code: 'SL_20' }], provenance: { source: 'ifc' },
  };

  function setup(file = FILE) {
    const adapter = new MemoryAdapter(new Map(file ? [[PATH, JSON.stringify(file)]] : []), 'test');
    const manager = makeManager();
    manager.setAdapter(adapter);
    manager.loadFromBundle([file ?? { id: 'storey-first', name: 'First', z_m: 3 }]);
    return { manager, adapter };
  }

  test('a rename keeps children, properties and other fields', async () => {
    const { manager, adapter } = setup();
    await manager.updateStorey('storey-first', { name: 'Level 1' });
    expect(await adapter.readJson(PATH)).toEqual({ ...FILE, name: 'Level 1', description: 'Level 1' });
  });

  test('a level change keeps children, properties and other fields', async () => {
    const { manager, adapter } = setup();
    await manager.updateStorey('storey-first', { z_m: 3.5 });
    expect(await adapter.readJson(PATH)).toEqual({ ...FILE, z_m: 3.5 });
  });

  test('a description of its own is kept', async () => {
    const { manager, adapter } = setup({ ...FILE, description: 'Offices above the shop' });
    await manager.updateStorey('storey-first', { name: 'Level 1' });
    expect((await adapter.readJson(PATH)).description).toBe('Offices above the shop');
  });

  test('an empty description takes the name', async () => {
    const { manager, adapter } = setup({ ...FILE, description: '' });
    await manager.updateStorey('storey-first', { name: 'Level 1' });
    expect((await adapter.readJson(PATH)).description).toBe('Level 1');
  });

  test('elevation_m is loaded as the level and kept in step', async () => {
    const { z_m, ...rest } = FILE;
    const { manager, adapter } = setup({ ...rest, elevation_m: 3 });
    expect(manager.getAll()[0].z_m).toBe(3);
    await manager.updateStorey('storey-first', { name: 'Level 1' });
    expect(await adapter.readJson(PATH)).toMatchObject({ z_m: 3, elevation_m: 3 });
    await manager.updateStorey('storey-first', { z_m: 4 });
    expect(await adapter.readJson(PATH)).toMatchObject({ z_m: 4, elevation_m: 4 });
  });

  test('a missing file is written whole', async () => {
    const { manager, adapter } = setup(null);
    await manager.updateStorey('storey-first', { z_m: 4 });
    const data = await adapter.readJson(PATH);
    expect(data).toMatchObject({ id: 'storey-first', type: 'Group', ifc_type: 'IfcBuildingStorey', name: 'First', z_m: 4, description: 'First' });
    expect(data.$schema).toMatch(/group\.schema\.json$/);
    expect(data).not.toHaveProperty('elevation_m');
  });

  test('a failed read rejects and writes nothing', async () => {
    const { manager, adapter } = setup();
    adapter.readJson = async () => { throw new Error('server answered 500'); };
    manager.onWritten = vi.fn();
    writeEntity.mockClear();
    await expect(manager.updateStorey('storey-first', { name: 'Level 1' })).rejects.toThrow('500');
    expect(writeEntity).not.toHaveBeenCalled();
    expect(manager.onWritten).not.toHaveBeenCalled();
  });

  test('a new storey does not take over a leftover file of the same id', async () => {
    const { manager, adapter } = setup();
    manager.loadFromBundle([]);
    askForm.mockResolvedValueOnce({ name: 'First', z: '0' });
    await manager.createStorey();
    const data = await adapter.readJson(PATH);
    expect(data.name).toBe('First');
    expect(data).not.toHaveProperty('children');
    expect(data).not.toHaveProperty('properties');
  });

  test('the queue wraps the read and the write, and onWritten runs after it', async () => {
    const { manager, adapter } = setup();
    const log = [];
    const { readJson, writeJson } = adapter;
    adapter.readJson = (...a) => { log.push('read'); return readJson.apply(adapter, a); };
    adapter.writeJson = (...a) => { log.push('write'); return writeJson.apply(adapter, a); };
    manager.queue = async (fn) => { log.push('start'); await fn(); log.push('end'); };
    manager.onWritten = async () => { log.push('written'); };
    await manager.updateStorey('storey-first', { name: 'Level 1' });
    expect(log).toEqual(['start', 'read', 'write', 'end', 'written']);
  });
});
