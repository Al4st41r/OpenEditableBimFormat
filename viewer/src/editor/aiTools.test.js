import { describe, test, expect, vi } from 'vitest';
import { AI_TOOLS, safeBundlePath, createStagingStore, createToolExecutor } from './aiTools.js';
import { NotFoundError } from './storageAdapter.js';

function memoryBase(files) {
  const map = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v, null, 2)]));
  const base = {
    map,
    writeJson: vi.fn(), writeRaw: vi.fn(), deleteFile: vi.fn(),
    async readRaw(p) { if (!map.has(p)) throw new NotFoundError(p); return map.get(p); },
    async readJson(p) { return JSON.parse(await base.readRaw(p)); },
    async listDir(d) { return [...map.keys()].filter((k) => k.startsWith(`${d}/`) && !k.slice(d.length + 1).includes('/')).map((k) => k.slice(d.length + 1)); },
  };
  return base;
}

const baseFiles = () => ({
  'elements/a.json': { id: 'a', type: 'Element' },
  'elements/b.json': { id: 'b', type: 'Element' },
  'OEBF-GUIDE.md': '# guide',
});

describe('staging store', () => {
  test('never touches the base; reads and lists see staged changes', async () => {
    const base = memoryBase(baseFiles());
    const s = createStagingStore(base);
    await s.writeJson('elements/c.json', { id: 'c' });
    await s.deleteFile('elements/a.json');
    await s.writeJson('elements/b.json', { id: 'b', type: 'Element', x: 1 });
    expect(base.writeJson).not.toHaveBeenCalled();
    expect(base.writeRaw).not.toHaveBeenCalled();
    expect(base.deleteFile).not.toHaveBeenCalled();
    expect(base.map.has('elements/c.json')).toBe(false);
    expect(await s.listDir('elements')).toEqual(['b.json', 'c.json']);
    expect((await s.readJson('elements/b.json')).x).toBe(1);
    await expect(s.readJson('elements/a.json')).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(await s.readRaw('OEBF-GUIDE.md')).toBe('# guide');
  });

  test('changes() reports new, changed and deleted; unchanged writes are omitted', async () => {
    const s = createStagingStore(memoryBase(baseFiles()));
    await s.writeJson('elements/c.json', { id: 'c' });
    await s.writeJson('elements/b.json', { id: 'b', type: 'Element', x: 1 });
    await s.deleteFile('elements/a.json');
    await s.writeJson('elements/same.json', { id: 'same' });
    await s.deleteFile('elements/same.json');   // new then deleted: no net change
    const ch = await s.changes();
    expect(ch.map((c) => c.path)).toEqual(['elements/a.json', 'elements/b.json', 'elements/c.json']);
    expect(ch[0]).toMatchObject({ before: JSON.stringify({ id: 'a', type: 'Element' }, null, 2), after: null });
    expect(ch[1].before).toContain('"b"');
    expect(ch[1].after).toContain('"x": 1');
    expect(ch[2]).toMatchObject({ before: null });
    expect(await s.hasChanges()).toBe(true);
  });

  test('a file put back to its original text is omitted; snapshot/restore rolls back', async () => {
    const s = createStagingStore(memoryBase(baseFiles()));
    const snap = s.snapshot();
    await s.writeJson('elements/a.json', { id: 'a', type: 'Element', y: 2 });
    expect(await s.hasChanges()).toBe(true);
    await s.writeJson('elements/a.json', { id: 'a', type: 'Element' });
    expect(await s.changes()).toEqual([]);
    await s.writeJson('elements/z.json', {});
    s.restore(snap);
    expect(await s.hasChanges()).toBe(false);
    expect(await s.listDir('elements')).toEqual(['a.json', 'b.json']);
  });
});

describe('staging store base-read cache', () => {
  function spyBase(files) {
    const base = memoryBase(files);
    const raw = base.readRaw, json = base.readJson, list = base.listDir;
    base.readRaw = vi.fn(raw);
    base.readJson = vi.fn(json);
    base.listDir = vi.fn(list);
    return base;
  }

  test('base reads hit the base once across repeated reads and listings', async () => {
    const base = spyBase(baseFiles());
    const s = createStagingStore(base);
    for (let i = 0; i < 3; i++) {
      await s.readRaw('elements/a.json');
      await s.readJson('elements/a.json');
      await s.listDir('elements');
    }
    await s.writeJson('elements/a.json', { id: 'a', type: 'Element', x: 1 });
    await s.changes();
    await s.changes();
    expect(base.readRaw).toHaveBeenCalledTimes(1);
    expect(base.readJson).not.toHaveBeenCalled();
    expect(base.listDir).toHaveBeenCalledTimes(1);
  });

  test('readJson returns copies: mutating one does not change a later read', async () => {
    const s = createStagingStore(spyBase(baseFiles()));
    const first = await s.readJson('elements/a.json');
    first.id = 'changed';
    first.extra = true;
    expect(await s.readJson('elements/a.json')).toEqual({ id: 'a', type: 'Element' });
  });

  test('readJson caches too when the base has no readRaw', async () => {
    const base = spyBase(baseFiles());
    base.readJson = vi.fn(async (p) => JSON.parse(base.map.get(p)));
    delete base.readRaw;
    const s = createStagingStore(base);
    const a = await s.readJson('elements/a.json');
    a.id = 'changed';
    expect((await s.readJson('elements/a.json')).id).toBe('a');
    expect(await s.readRaw('elements/a.json')).toContain('"a"');
    expect(base.readJson).toHaveBeenCalledTimes(1);
  });

  test('a missing file stays missing without re-hitting the base', async () => {
    const base = spyBase(baseFiles());
    const s = createStagingStore(base);
    await expect(s.readRaw('elements/nope.json')).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(s.readJson('elements/nope.json')).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(s.readRaw('elements/nope.json')).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(base.readRaw).toHaveBeenCalledTimes(1);
    expect((await s.changes())).toEqual([]);
  });

  test('listDir still reflects staged writes and deletes while the base listing is cached', async () => {
    const base = spyBase(baseFiles());
    const s = createStagingStore(base);
    expect(await s.listDir('elements')).toEqual(['a.json', 'b.json']);
    await s.writeJson('elements/c.json', { id: 'c' });
    await s.deleteFile('elements/a.json');
    expect(await s.listDir('elements')).toEqual(['b.json', 'c.json']);
    s.restore(new Map());
    expect(await s.listDir('elements')).toEqual(['a.json', 'b.json']);
    expect(base.listDir).toHaveBeenCalledTimes(1);
  });

  test('clearCache makes the next read go back to the base', async () => {
    const base = spyBase(baseFiles());
    const s = createStagingStore(base);
    await s.readRaw('OEBF-GUIDE.md');
    base.map.set('OEBF-GUIDE.md', '# new');
    expect(await s.readRaw('OEBF-GUIDE.md')).toBe('# guide');
    s.clearCache();
    expect(await s.readRaw('OEBF-GUIDE.md')).toBe('# new');
  });
});

describe('safeBundlePath', () => {
  test('accepts and normalises plain relative paths', () => {
    expect(safeBundlePath('elements/a.json')).toBe('elements/a.json');
    expect(safeBundlePath('OEBF-GUIDE.md')).toBe('OEBF-GUIDE.md');
    expect(safeBundlePath('profiles/p.svg')).toBe('profiles/p.svg');
  });
  test('rejects traversal, absolute, backslash, empty segments and wrong types', () => {
    for (const p of ['../x.json', 'a/../b.json', '/etc/x.json', 'a\\b.json', 'a//b.json', './a.json', '', 'a/b/', 'x.exe']) {
      expect(() => safeBundlePath(p), p).toThrow();
    }
    expect(() => safeBundlePath('a.md', { write: true })).toThrow(/only .json/);
    expect(() => safeBundlePath('a.json', { write: true })).not.toThrow();
  });
});

describe('tool definitions', () => {
  test('are well formed', () => {
    expect(AI_TOOLS.map((t) => t.name)).toEqual(['list_entities', 'read_entity', 'write_entity', 'delete_entity', 'apply']);
    for (const t of AI_TOOLS) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.input_schema.type).toBe('object');
      expect(Array.isArray(t.input_schema.required)).toBe(true);
      expect(t.input_schema.additionalProperties).toBe(false);
      expect(t.eager_input_streaming).toBe(true);
    }
    expect(AI_TOOLS.find((t) => t.name === 'apply').description).toContain('add_element');
  });
});

describe('tool executor', () => {
  function setup(over = {}) {
    const base = memoryBase(baseFiles());
    const store = createStagingStore(base);
    const deps = {
      store,
      validateEntity: vi.fn(() => []),
      validateBundle: vi.fn(async () => []),
      applyCommands: vi.fn(async (st) => { await st.writeJson('paths/p.json', { id: 'p' }); return { messages: ['added p'] }; }),
      newProblems: (before, after) => after.filter((a) => !before.some((b) => b.code === a.code && b.path === a.path)),
      baseline: Promise.resolve([{ code: 'old', path: 'x', message: 'existing' }]),
      ...over,
    };
    return { base, store, ex: createToolExecutor(deps), deps };
  }

  test('write_entity stages a new and a changed file', async () => {
    const { ex, store } = setup();
    expect(await ex.execute('write_entity', { path: 'elements/n.json', content: { id: 'n' } }))
      .toEqual({ content: 'Staged elements/n.json (new). Not saved until the user confirms.', isError: false });
    expect((await ex.execute('write_entity', { path: 'elements/a.json', content: { id: 'a', z: 1 } })).content).toContain('(changed)');
    expect((await store.changes()).length).toBe(2);
  });

  test('a write failing validateEntity is not staged', async () => {
    const { ex, store, deps } = setup({ validateEntity: vi.fn(() => ['missing "type"']) });
    const r = await ex.execute('write_entity', { path: 'elements/n.json', content: { id: 'n' } });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('missing "type"');
    expect(await store.hasChanges()).toBe(false);
    expect(deps.validateBundle).not.toHaveBeenCalled();
  });

  test('a write introducing a new bundle problem is rolled back; old problems are tolerated', async () => {
    let bad = false;
    const { ex, store } = setup({
      validateBundle: async () => [{ code: 'old', path: 'x', message: 'existing' }, ...(bad ? [{ code: 'profile-missing', path: 'elements/n.json', message: 'no such profile' }] : [])],
    });
    expect((await ex.execute('write_entity', { path: 'elements/ok.json', content: { id: 'ok' } })).isError).toBe(false);
    bad = true;
    const r = await ex.execute('write_entity', { path: 'elements/n.json', content: { id: 'n' } });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('profile-missing');
    expect(r.content).toContain('no such profile');
    expect((await store.changes()).map((c) => c.path)).toEqual(['elements/ok.json']);
  });

  test('a new warning does not block a write, delete or apply, and is reported', async () => {
    let warn = false;
    const w = { code: 'layer-repeat-band', path: 'profiles/p.json', pointer: '/assembly/0', message: 'ignored', hint: 'remove it', severity: 'warning' };
    const { ex, store } = setup({ validateBundle: async () => (warn ? [w] : []) });
    warn = true;
    const r = await ex.execute('write_entity', { path: 'elements/n.json', content: { id: 'n' } });
    expect(r.isError).toBe(false);
    expect(r.content).toContain('Staged elements/n.json');
    expect(r.content).toContain('- layer-repeat-band  profiles/p.json#/assembly/0: ignored (warning; fix: remove it)');
    expect((await ex.execute('delete_entity', { path: 'elements/a.json' })).isError).toBe(false);
    const a = await ex.execute('apply', { commands: [{ command: 'add_path' }] });
    expect(a.isError).toBe(false);
    expect(a.content).toContain('layer-repeat-band');
    expect((await store.changes()).length).toBe(3);
  });

  test('an error beside a warning still blocks, and lists both', async () => {
    const { ex, store } = setup({ validateBundle: async () => [
      { code: 'layer-repeat-band', path: 'p', pointer: '', message: 'w', hint: 'h', severity: 'warning' },
      { code: 'schema', path: 'q', pointer: '/id', message: 'e', hint: 'h', severity: 'error' },
    ] });
    const r = await ex.execute('write_entity', { path: 'elements/n.json', content: { id: 'n' } });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('- schema  q#/id: e (fix: h)');
    expect(await store.hasChanges()).toBe(false);
  });

  test('delete_entity stages, and rolls back on new problems', async () => {
    let bad = false;
    const { ex, store } = setup({ validateBundle: async () => (bad ? [{ code: 'missing-file', path: 'model.json', message: 'lists a.json' }] : []) });
    expect((await ex.execute('delete_entity', { path: 'elements/a.json' })).isError).toBe(false);
    expect((await store.changes())[0]).toMatchObject({ path: 'elements/a.json', after: null });
    bad = true;
    const r = await ex.execute('delete_entity', { path: 'elements/b.json' });
    expect(r.isError).toBe(true);
    expect((await store.changes()).length).toBe(1);
    expect((await ex.execute('delete_entity', { path: 'elements/none.json' })).content).toBe('No file at elements/none.json');
  });

  test('apply stages and returns messages; rolls back on throw and on problems', async () => {
    const a = setup();
    expect(await a.ex.execute('apply', { commands: [{ command: 'add_path' }] })).toEqual({ content: 'added p', isError: false });
    expect((await a.store.changes()).map((c) => c.path)).toEqual(['paths/p.json']);

    const t = setup({ applyCommands: async (st) => { await st.writeJson('paths/q.json', { id: 'q' }); throw new Error('unknown command "foo"'); } });
    const r = await t.ex.execute('apply', { commands: [{ command: 'foo' }] });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('unknown command "foo"');
    expect(await t.store.hasChanges()).toBe(false);

    const p = setup({ validateBundle: async () => [{ code: 'schema', path: 'paths/p.json', message: 'bad' }] });
    expect((await p.ex.execute('apply', { commands: [{ command: 'add_path' }] })).isError).toBe(true);
    expect(await p.store.hasChanges()).toBe(false);

    const v = setup({ validateEntity: () => ['nope'] });
    expect((await v.ex.execute('apply', { commands: [{ command: 'add_path' }] })).content).toContain('nope');
    expect(await v.store.hasChanges()).toBe(false);
  });

  test('rejects path traversal and bad input shapes', async () => {
    const { ex, store } = setup();
    for (const [name, input] of [
      ['write_entity', { path: '../evil.json', content: {} }],
      ['write_entity', { path: 'a.md', content: {} }],
      ['write_entity', { path: 'elements/n.json', content: [] }],
      ['write_entity', { path: 'elements/n.json' }],
      ['write_entity', { content: {} }],
      ['read_entity', { path: '/etc/passwd' }],
      ['read_entity', {}],
      ['delete_entity', { path: 'a/../../b.json' }],
      ['list_entities', { dir: '../..' }],
      ['list_entities', { dir: 5 }],
      ['apply', { commands: 'x' }],
      ['apply', { commands: [] }],
      ['apply', { commands: [{ foo: 1 }] }],
      ['nope', {}],
    ]) {
      const r = await ex.execute(name, input);
      expect(r.isError, `${name} ${JSON.stringify(input)}`).toBe(true);
    }
    expect(await store.hasChanges()).toBe(false);
  });

  test('read_entity and list_entities read through the store', async () => {
    const { ex } = setup();
    await ex.execute('write_entity', { path: 'elements/n.json', content: { id: 'n' } });
    expect((await ex.execute('read_entity', { path: 'elements/n.json' })).content).toBe(JSON.stringify({ id: 'n' }, null, 2));
    expect((await ex.execute('read_entity', { path: 'OEBF-GUIDE.md' })).content).toBe('# guide');
    expect((await ex.execute('read_entity', { path: 'elements/zz.json' }))).toEqual({ content: 'No file at elements/zz.json', isError: true });
    expect((await ex.execute('list_entities', { dir: 'elements' })).content.split('\n')).toEqual(['elements/a.json', 'elements/b.json', 'elements/n.json']);
    expect((await ex.execute('list_entities', {})).content).toContain('elements/');
  });
});
