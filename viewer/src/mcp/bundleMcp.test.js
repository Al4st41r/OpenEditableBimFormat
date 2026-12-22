import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBundleMcp, BUNDLE_MCP_TOOLS } from './bundleMcp.js';
import { createNodeFolderAdapter } from './nodeFolderAdapter.js';
import { MemoryAdapter } from '../editor/storageAdapter.js';
import { createNodeHistoryStore } from './nodeHistoryStore.js';

const EXAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');

/** Every file under a folder as relative path -> text. */
function tree(root) {
  const out = new Map();
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else out.set(r, fs.readFileSync(path.join(root, r), 'utf8'));
    }
  };
  walk('');
  return out;
}

/** Files equal as JSON (for .json) or as text; the paths must match too. */
function expectSameBundle(actual, expected) {
  expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
  for (const [p, text] of expected) {
    if (p.endsWith('.json')) expect(JSON.parse(actual.get(p)), p).toEqual(JSON.parse(text));
    else expect(actual.get(p), p).toBe(text);
  }
}

let dir;
let original;
let mcp;
const call = async (name, args = {}) => mcp.call(name, args);
const onDisk = (rel) => fs.existsSync(path.join(dir, rel));
const readDisk = (rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-mcp-'));
  fs.cpSync(EXAMPLE, dir, { recursive: true });
  original = tree(dir);
  mcp = createBundleMcp({ adapter: createNodeFolderAdapter(dir) });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A valid new path entity, copied from one in the bundle. */
function newPath(id = 'path-wall-garden') {
  return { ...readDisk('paths/path-wall-south-gf.json'), id, description: 'Garden wall centreline' };
}

const ADD_GARDEN_WALL = [
  { command: 'add_path', id: 'path-wall-garden', points: [[0, 8.5], [5.4, 8.5]] },
  { command: 'add_element', id: 'element-wall-garden', path_id: 'path-wall-garden', profile_id: 'profile-cavity-250', description: 'Garden wall' },
];

describe('bundleMcp tools', () => {
  it('offers the palette tools and its own, with no wording about a user confirming', () => {
    expect(BUNDLE_MCP_TOOLS.map((t) => t.name)).toEqual([
      'list_entities', 'read_entity', 'write_entity', 'delete_entity', 'apply', 'validate', 'diff', 'commit', 'undo', 'redo', 'discard',
    ]);
    for (const t of BUNDLE_MCP_TOOLS) {
      expect(t.description, t.name).not.toMatch(/the user/i);
      expect(t.inputSchema.type).toBe('object');
    }
    expect(BUNDLE_MCP_TOOLS.find((t) => t.name === 'write_entity').description).toMatch(/until you call commit/);
  });

  it('diff reports staged changes in model terms, and says when nothing is staged', async () => {
    expect((await call('diff')).content).toBe('Nothing is staged.');
    const moved = newPath('path-wall-south-gf');
    const orig = readDisk('paths/path-wall-south-gf.json');
    const shift = (pt) => ({ ...pt, x: pt.x + 0.6 });
    moved.segments = orig.segments.map((s) => ({ ...s, start: shift(s.start), end: shift(s.end) }));
    moved.description = orig.description;
    expect((await call('write_entity', { path: 'paths/path-wall-south-gf.json', content: moved })).isError).toBe(false);
    await call('write_entity', { path: 'paths/path-wall-garden.json', content: newPath() });
    const d = await call('diff');
    expect(d.isError).toBe(false);
    expect(d.content).toContain('~ Path path-wall-south-gf  paths/path-wall-south-gf.json');
    expect(d.content).toContain('    moved 0.6 m east');
    expect(d.content).toContain('/segments/0/start/x: ');
    expect(d.content).toContain('+ Path path-wall-garden  paths/path-wall-garden.json');
    expect(d.content).toMatch(/1 changed, 1 added, 0 removed\n$/);
    expect(onDisk('paths/path-wall-garden.json')).toBe(false);
  });

  it('answers initialize with instructions that mention the guide and commit', async () => {
    const r = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(r.result.instructions).toMatch(/OEBF-GUIDE\.md/);
    expect(r.result.instructions).toMatch(/commit/);
    const list = await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.result.tools).toHaveLength(11);
  });
});

describe('bundleMcp staging and commit', () => {
  it('stages a write without touching the disk, and commit writes it as one undo step', async () => {
    const w = await call('write_entity', { path: 'paths/path-wall-garden.json', content: newPath() });
    expect(w.isError).toBe(false);
    expect(w.content).toMatch(/Not written to disk until commit/);
    expect(onDisk('paths/path-wall-garden.json')).toBe(false);
    expect((await call('read_entity', { path: 'paths/path-wall-garden.json' })).content).toMatch(/Garden wall centreline/);
    expect((await call('list_entities', { dir: 'paths' })).content).toMatch(/paths\/path-wall-garden\.json/);

    const c = await call('commit', { message: 'garden wall' });
    expect(c.isError).toBe(false);
    expect(c.content).toMatch(/paths\/path-wall-garden\.json \(added\)/);
    expect(c.content).toMatch(/Undo step: add path-wall-garden/);
    expect(c.content).toMatch(/no problems/);
    expect(readDisk('paths/path-wall-garden.json').description).toBe('Garden wall centreline');
    expect(fs.readFileSync(path.join(dir, 'paths/path-wall-garden.json'), 'utf8')).toMatch(/^\{\n {2}"/);
    expect(fs.readFileSync(path.join(dir, 'paths/path-wall-garden.json'), 'utf8').endsWith('}\n')).toBe(true);
    expect(mcp.journal.canUndo()).toBe(true);

    expect((await call('commit')).content).toBe('Nothing is staged; nothing was written.');
  });

  it('runs apply, and commit updates model.json; undo restores the bundle and redo writes it again', async () => {
    const a = await call('apply', { commands: ADD_GARDEN_WALL });
    expect(a.isError).toBe(false);
    expect(a.content).toMatch(/Not written to disk until commit/);
    expect(onDisk('elements/element-wall-garden.json')).toBe(false);

    const c = await call('commit');
    expect(c.isError).toBe(false);
    expect(c.content).toMatch(/model\.json \(changed\)/);
    expect(JSON.stringify(readDisk('model.json'))).toMatch(/element-wall-garden/);
    expect(onDisk('elements/element-wall-garden.json')).toBe(true);
    expect(onDisk('paths/path-wall-garden.json')).toBe(true);
    const committed = tree(dir);

    const u = await call('undo');
    expect(u.isError).toBe(false);
    expect(u.content).toMatch(/elements\/element-wall-garden\.json \(removed\)/);
    expectSameBundle(tree(dir), original);
    // files the commit did not touch are byte for byte as they were
    for (const [p, text] of tree(dir)) if (p !== 'model.json') expect(text, p).toBe(original.get(p));
    expect((await call('undo')).content).toBe('Nothing to undo.');

    const r = await call('redo');
    expect(r.isError).toBe(false);
    expectSameBundle(tree(dir), committed);
    expect((await call('redo')).content).toBe('Nothing to redo.');
  });

  it('refuses to commit when a staged file changed on disk after it was read, and writes nothing', async () => {
    const rel = 'elements/element-wall-south-gf.json';
    const el = readDisk(rel);
    expect((await call('write_entity', { path: rel, content: { ...el, description: 'Staged edit' } })).isError).toBe(false);
    expect((await call('write_entity', { path: 'paths/path-wall-garden.json', content: newPath() })).isError).toBe(false);
    fs.writeFileSync(path.join(dir, rel), `${JSON.stringify({ ...el, description: 'Edited elsewhere' }, null, 2)}\n`);

    const c = await call('commit');
    expect(c.isError).toBe(true);
    expect(c.content).toMatch(/changed on disk/);
    expect(c.content).toContain(rel);
    expect(c.content).not.toContain('paths/path-wall-garden.json');
    expect(readDisk(rel).description).toBe('Edited elsewhere');
    expect(onDisk('paths/path-wall-garden.json')).toBe(false);
    expect(mcp.journal.canUndo()).toBe(false);
    // still staged until discarded
    expect((await call('validate')).content).toMatch(/Staged files \(2\)/);
  });

  it('commits when a file was changed on disk with the same content in another layout', async () => {
    const rel = 'elements/element-wall-south-gf.json';
    const el = readDisk(rel);
    await call('write_entity', { path: rel, content: { ...el, description: 'Staged edit' } });
    fs.writeFileSync(path.join(dir, rel), JSON.stringify(el));   // same JSON, no indent
    expect((await call('commit')).isError).toBe(false);
    expect(readDisk(rel).description).toBe('Staged edit');
  });

  it('discards staged changes without touching the disk', async () => {
    await call('apply', { commands: ADD_GARDEN_WALL });
    const d = await call('discard');
    expect(d.isError).toBe(false);
    expect(d.content).toMatch(/Dropped 3 staged changes/);
    expect(d.content).toMatch(/model\.json \(changed\)/);
    expect((await call('read_entity', { path: 'elements/element-wall-garden.json' })).isError).toBe(true);
    expect((await call('commit')).content).toMatch(/Nothing is staged/);
    expect((await call('discard')).content).toBe('Nothing was staged.');
    expectSameBundle(tree(dir), original);
  });

  it('rejects an invalid write and stages nothing', async () => {
    const { $schema, ...noSchema } = newPath();
    const w = await call('write_entity', { path: 'paths/path-wall-garden.json', content: noSchema });
    expect(w.isError).toBe(true);
    expect(w.content).toMatch(/nothing was staged/);
    // a reference to a path that does not exist
    const el = readDisk('elements/element-wall-south-gf.json');
    const w2 = await call('write_entity', { path: 'elements/element-wall-south-gf.json', content: { ...el, path_id: 'path-missing' } });
    expect(w2.isError).toBe(true);
    expect((await call('validate')).content).toMatch(/Nothing is staged/);
  });

  it('refuses undo and redo while changes are staged', async () => {
    await call('write_entity', { path: 'paths/path-wall-garden.json', content: newPath() });
    await call('commit');
    await call('write_entity', { path: 'paths/path-wall-other.json', content: newPath('path-wall-other') });
    const u = await call('undo');
    expect(u.isError).toBe(true);
    expect(u.content).toMatch(/Commit or discard/);
    expect(onDisk('paths/path-wall-garden.json')).toBe(true);
    expect((await call('redo')).isError).toBe(true);
  });

  it('refuses undo when a committed file has changed on disk since, and keeps the step', async () => {
    await call('write_entity', { path: 'paths/path-wall-garden.json', content: newPath() });
    await call('commit');
    fs.writeFileSync(path.join(dir, 'paths/path-wall-garden.json'), JSON.stringify({ ...newPath(), description: 'Later edit' }));
    const u = await call('undo');
    expect(u.isError).toBe(true);
    expect(u.content).toContain('paths/path-wall-garden.json');
    expect(readDisk('paths/path-wall-garden.json').description).toBe('Later edit');
    expect(mcp.journal.canUndo()).toBe(true);
    expect(mcp.journal.canRedo()).toBe(false);
  });

  it('sees edits made on disk while nothing is staged', async () => {
    const rel = 'elements/element-wall-south-gf.json';
    await call('read_entity', { path: rel });
    fs.writeFileSync(path.join(dir, rel), JSON.stringify({ ...readDisk(rel), description: 'Edited elsewhere' }));
    expect((await call('read_entity', { path: rel })).content).toMatch(/Edited elsewhere/);
  });
});

describe('bundleMcp validate', () => {
  it('reports the staged files and the problems they introduce or the bundle had', async () => {
    let v = await call('validate');
    expect(v.isError).toBe(false);
    expect(v.content).toMatch(/Nothing is staged/);
    expect(v.content).toMatch(/introduce no problems/);
    await call('apply', { commands: ADD_GARDEN_WALL });
    v = await call('validate');
    expect(v.content).toMatch(/Staged files \(3\):/);
    expect(v.content).toMatch(/- elements\/element-wall-garden\.json \(added\)/);
    expect(v.content).toMatch(/introduce no problems/);
  });

  it('lists problems the bundle already had', async () => {
    const rel = 'elements/element-wall-south-gf.json';
    const { $schema, ...el } = readDisk(rel);
    fs.writeFileSync(path.join(dir, rel), JSON.stringify(el));
    const v = await call('validate');
    expect(v.content).toMatch(/Problems the bundle already had \(1\):\n- schema-field {2}elements\/element-wall-south-gf\.json/);
  });

  it('lists a problem with its pointer and fix, and a warning does not block a write', async () => {
    const rel = 'elements/element-wall-south-gf.json';
    const { $schema, ...el } = readDisk(rel);
    fs.writeFileSync(path.join(dir, rel), JSON.stringify(el));
    const v = await call('validate');
    expect(v.content).toMatch(/- schema-field {2}elements\/element-wall-south-gf\.json#\/\$schema: .*\(fix: Add "\$schema"/);

    const prof = readDisk('profiles/profile-cavity-250.json');
    prof.assembly[2].repeat_x_m = 0.5;   // a band layer ignores it: a warning
    const w = await call('write_entity', { path: 'profiles/profile-cavity-250.json', content: prof });
    expect(w.isError).toBe(false);
    expect(w.content).toMatch(/layer-repeat-band {2}profiles\/profile-cavity-250\.json#\/assembly\/2: .*\(warning; fix:/);
    expect((await call('validate')).content).toMatch(/Problems the staged changes introduce \(1\):/);
  });

  it('checks one file, staged or on disk', async () => {
    expect((await call('validate', { path: 'elements/element-wall-south-gf.json' })).content).toMatch(/exists, valid against its schema/);
    expect((await call('validate', { path: 'paths/nope.json' })).content).toMatch(/no such file/);
    await call('write_entity', { path: 'paths/path-wall-garden.json', content: newPath() });
    expect((await call('validate', { path: 'paths/path-wall-garden.json' })).content).toMatch(/staged: added/);
    expect((await call('validate', { path: '../x.json' })).isError).toBe(true);
    expect((await call('validate', { path: 3 })).isError).toBe(true);
  });
});

describe('bundleMcp over a MemoryAdapter', () => {
  it('commits into the adapter', async () => {
    const files = tree(EXAMPLE);
    const adapter = new MemoryAdapter(files, 'mem');
    const m = createBundleMcp({ adapter, name: 'mem' });
    expect((await m.call('apply', { commands: ADD_GARDEN_WALL })).isError).toBe(false);
    expect(files.has('elements/element-wall-garden.json')).toBe(false);
    expect((await m.call('commit')).isError).toBe(false);
    expect(files.has('elements/element-wall-garden.json')).toBe(true);
  });
});

describe('bundleMcp query tool (#303)', () => {
  const make = (runQuery) => createBundleMcp({ adapter: new MemoryAdapter(tree(EXAMPLE), 'mem'), runQuery });

  it('is absent without runQuery', async () => {
    const m = make(undefined);
    expect(m.tools.some((t) => t.name === 'query')).toBe(false);
    const list = await m.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(list.result.tools.some((t) => t.name === 'query')).toBe(false);
    expect((await m.call('query', { sql: 'SELECT 1' })).isError).toBe(true);
  });

  it('is listed and formats a result', async () => {
    const runQuery = vi.fn(async () => ({ columns: ['id', 'len'], rows: [['a', 1.5], ['b', null]], row_count: 2, notes: ['gross'] }));
    const m = make(runQuery);
    const list = await m.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(list.result.tools.some((t) => t.name === 'query')).toBe(true);
    const r = await m.call('query', { sql: 'SELECT id, len FROM paths' });
    expect(r.isError).toBe(false);
    expect(r.content).toContain('id\tlen\na\t1.5\nb\t');
    expect(r.content).toContain('2 rows');
    expect(r.content).toContain('- gross');
    expect(runQuery).toHaveBeenCalledWith({ sql: 'SELECT id, len FROM paths', limit: 200, schema: false, changes: [] });
    expect(r.content).not.toContain('staged');
  });

  it('passes the staged changes to the query and says they are included (#340)', async () => {
    const runQuery = vi.fn(async () => ({ columns: ['n'], rows: [[1]], row_count: 1, notes: ['gross'] }));
    const m = make(runQuery);
    expect((await m.call('write_entity', { path: 'paths/path-wall-garden.json', content: newPath() })).isError).toBe(false);
    let r = await m.call('query', { sql: 'SELECT 1' });
    expect(r.content).toContain('- includes 1 staged change not yet committed\n- gross');
    const [change] = runQuery.mock.lastCall[0].changes;
    expect(change.path).toBe('paths/path-wall-garden.json');
    expect(JSON.parse(change.after).id).toBe('path-wall-garden');

    await m.call('discard', {});
    await m.store.deleteFile('OEBF-GUIDE.md');
    r = await m.call('query', { sql: 'SELECT 1' });
    expect(runQuery.mock.lastCall[0].changes).toEqual([{ path: 'OEBF-GUIDE.md', after: null }]);

    await m.call('discard', {});
    r = await m.call('query', { sql: 'SELECT 1' });
    expect(runQuery.mock.lastCall[0].changes).toEqual([]);
    expect(r.content).not.toContain('staged');
  });

  it('turns an error document into a tool error', async () => {
    const r = await make(async () => ({ error: 'no such table: x' })).call('query', { sql: 'SELECT * FROM x' });
    expect(r.isError).toBe(true);
    expect(r.content).toBe('no such table: x');
  });

  it('lists the tables for schema, and refuses no sql without schema', async () => {
    const runQuery = vi.fn(async () => ({ tables: { elements: { description: 'Elements', columns: [['id', 'TEXT']] } }, notes: [] }));
    const m = make(runQuery);
    expect((await m.call('query', {})).isError).toBe(true);
    expect(runQuery).not.toHaveBeenCalled();
    const r = await m.call('query', { schema: true });
    expect(r.isError).toBe(false);
    expect(r.content).toContain('elements: Elements');
    expect((await m.call('query', { sql: 'SELECT 1', limit: 9999 })).isError).toBe(true);
  });
});

describe('bundleMcp undo history (#283)', () => {
  let parent;
  let bundle;
  const open = () => {
    const history = createNodeHistoryStore(bundle);
    return { history, mcp: createBundleMcp({ adapter: createNodeFolderAdapter(bundle), history }) };
  };
  const commitGardenWall = async (m) => {
    expect((await m.call('apply', { commands: ADD_GARDEN_WALL })).isError).toBe(false);
    const c = await m.call('commit');
    expect(c.isError).toBe(false);
    return c;
  };

  beforeEach(() => {
    // the bundle sits in its own parent so that .oebf-history lands in a temp folder that is removed afterwards
    parent = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-mcp-hist-'));
    bundle = path.join(parent, 'house.oebf');
    fs.cpSync(EXAMPLE, bundle, { recursive: true });
  });
  afterEach(() => fs.rmSync(parent, { recursive: true, force: true }));

  it('undo after a commit restores model.json byte for byte, whatever its layout', async () => {
    const file = path.join(bundle, 'model.json');
    // a layout the commit will not reproduce: four spaces, no final newline
    const odd = JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')), null, 4);
    fs.writeFileSync(file, odd);
    const { mcp: m } = open();
    await commitGardenWall(m);
    expect(fs.readFileSync(file, 'utf8')).not.toBe(odd);
    expect((await m.call('undo')).isError).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(odd);
    expect(fs.existsSync(path.join(bundle, 'elements/element-wall-garden.json'))).toBe(false);
  });

  it('writes the history beside the bundle with a .gitignore, and nothing inside the bundle', async () => {
    const { mcp: m, history } = open();
    const before = tree(bundle);
    await commitGardenWall(m);
    expect(history.file).toBe(path.join(parent, '.oebf-history', 'house.oebf.undo.json'));
    expect(fs.existsSync(history.file)).toBe(true);
    expect(fs.readFileSync(path.join(parent, '.oebf-history', '.gitignore'), 'utf8')).toBe('*\n');
    expect([...tree(bundle).keys()].filter((p) => !before.has(p)).sort()).toEqual(['elements/element-wall-garden.json', 'paths/path-wall-garden.json']);
  });

  it('a second server over the same folder can undo a commit of the first, and redo it', async () => {
    const first = open().mcp;
    await commitGardenWall(first);
    const committed = tree(bundle);

    const second = open().mcp;
    const u = await second.call('undo');
    expect(u.isError).toBe(false);
    expect(u.content).toMatch(/element-wall-garden\.json \(removed\)/);
    expectSameBundle(tree(bundle), original);
    for (const [p, text] of tree(bundle)) if (p !== 'model.json') expect(text, p).toBe(original.get(p));

    // a third server sees the redo step the second saved
    const third = open().mcp;
    const r = await third.call('redo');
    expect(r.isError).toBe(false);
    expectSameBundle(tree(bundle), committed);
    expect((await third.call('redo')).content).toBe('Nothing to redo.');
  });

  it('keeps the redo step in the history file after an undo', async () => {
    const { mcp: m, history } = open();
    await commitGardenWall(m);
    await m.call('undo');
    expect(JSON.parse(fs.readFileSync(history.file, 'utf8')).redo).toHaveLength(1);
  });

  it('starts with an empty history, not a failure, when the history file is corrupt', async () => {
    const { history } = open();
    fs.mkdirSync(path.dirname(history.file), { recursive: true });
    fs.writeFileSync(history.file, '{ this is not json');
    const errors = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.join(' ')));
    try {
      const m = open().mcp;
      const u = await m.call('undo');
      expect(u.isError).toBe(false);
      expect(u.content).toBe('Nothing to undo.');
      expect(errors.join('\n')).toMatch(/undo history could not be read/);
      // it still works, and the next commit replaces the bad file
      await commitGardenWall(m);
      expect(JSON.parse(fs.readFileSync(history.file, 'utf8')).undo).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });

  it('ignores a history file that belongs to another bundle', async () => {
    const { history } = open();
    await commitGardenWall(open().mcp);
    const data = JSON.parse(fs.readFileSync(history.file, 'utf8'));
    fs.writeFileSync(history.file, JSON.stringify({ ...data, bundle: '/elsewhere/house.oebf' }));
    expect((await open().mcp.call('undo')).content).toBe('Nothing to undo.');
  });

  it('a failure to save the history is noted in the reply but the commit still succeeds', async () => {
    const failing = { load: async () => null, save: async () => { throw new Error('disk full'); } };
    const m = createBundleMcp({ adapter: createNodeFolderAdapter(bundle), history: failing });
    const c = await commitGardenWall(m);
    expect(c.content).toMatch(/undo history could not be saved \(disk full\)/);
    expect(fs.existsSync(path.join(bundle, 'elements/element-wall-garden.json'))).toBe(true);
    const u = await m.call('undo');
    expect(u.isError).toBe(false);
    expect(u.content).toMatch(/could not be saved/);
  });
});
