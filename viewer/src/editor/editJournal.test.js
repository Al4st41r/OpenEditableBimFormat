import { describe, it, test, expect } from 'vitest';
import { createJournal, journalled, describeStep, pathOnlyRefresh } from './editJournal.js';
import { MemoryAdapter, ServerAdapter } from './storageAdapter.js';

const bundle = () => new MemoryAdapter(new Map([['paths/p.json', JSON.stringify({ x: 1 }, null, 2)], ['model.json', JSON.stringify({ elements: [] }, null, 2)]]), 'b');

describe('createJournal', () => {
  it('groups the writes of one gesture into one step', () => {
    const j = createJournal();
    j.begin();
    j.record({ path: 'a', before: null, after: '1' });
    j.record({ path: 'b', before: 'x', after: 'y' });
    j.begin();
    j.record({ path: 'a', before: '1', after: '2' });
    expect(j.undo()).toEqual([{ path: 'a', content: '1', expected: '2' }]);
    expect(j.undo()).toEqual([{ path: 'b', content: 'x', expected: 'y' }, { path: 'a', content: null, expected: '1' }]);   // newest write first
    expect(j.undo()).toBeNull();
  });
  it('keeps the first before and the last after when a file is written twice in a step', () => {
    const j = createJournal();
    j.begin();
    j.record({ path: 'a', before: '0', after: '1' });
    j.record({ path: 'a', before: '1', after: '2' });
    expect(j.undo()).toEqual([{ path: 'a', content: '0', expected: '2' }]);
    expect(j.redo()).toEqual([{ path: 'a', content: '2', expected: '0' }]);
  });
  it('ignores a write that changes nothing, and a step that ends where it began', () => {
    const j = createJournal();
    j.begin();
    j.record({ path: 'a', before: '1', after: '1' });
    expect(j.canUndo()).toBe(false);
    j.record({ path: 'a', before: '1', after: '2' });
    j.record({ path: 'a', before: '2', after: '1' });
    expect(j.canUndo()).toBe(false);
  });
  it('a new change clears redo', () => {
    const j = createJournal();
    j.begin(); j.record({ path: 'a', before: null, after: '1' });
    j.undo();
    expect(j.canRedo()).toBe(true);
    j.begin(); j.record({ path: 'b', before: null, after: '1' });
    expect(j.canRedo()).toBe(false);
  });
  it('knows whether there is unsaved work, including after an undo', () => {
    const j = createJournal();
    expect(j.isDirty()).toBe(false);
    j.begin(); j.record({ path: 'a', before: null, after: '1' });
    expect(j.isDirty()).toBe(true);
    j.markSaved();
    expect(j.isDirty()).toBe(false);
    j.undo();
    expect(j.isDirty()).toBe(true);
  });
  it('records nothing while suspended, and keeps redo', () => {
    const j = createJournal();
    j.begin(); j.record({ path: 'a', before: null, after: '1' });
    j.undo();
    j.setSuspended(true);
    j.record({ path: 'model.json', before: 'x', after: 'y' });
    j.setSuspended(false);
    expect(j.canUndo()).toBe(false);
    expect(j.canRedo()).toBe(true);
  });
  it('forgets the oldest steps past the limit, and tells listeners of changes', () => {
    const j = createJournal(2);
    let calls = 0; j.onChange(() => calls++);
    for (const v of ['1', '2', '3']) { j.begin(); j.record({ path: 'a', before: null, after: v }); }
    expect(calls).toBe(3);
    j.undo(); j.undo();
    expect(j.undo()).toBeNull();
  });
});

describe('journalled adapter', () => {
  it('undoes a write, a new file and a delete, and redoes them', async () => {
    const inner = bundle(); const j = createJournal(); const a = journalled(inner, j);
    j.begin();
    await a.writeJson('paths/p.json', { x: 2 });
    await a.writeJson('paths/new.json', { y: 1 });
    await a.deleteFile('model.json');
    expect(await inner.readJson('paths/p.json')).toEqual({ x: 2 });
    await a.restore(j.undo());
    expect(await inner.readJson('paths/p.json')).toEqual({ x: 1 });
    await expect(inner.readJson('paths/new.json')).rejects.toThrow();
    expect(await inner.readJson('model.json')).toEqual({ elements: [] });
    await a.restore(j.redo());
    expect(await inner.readJson('paths/new.json')).toEqual({ y: 1 });
    await expect(inner.readJson('model.json')).rejects.toThrow();
  });
  it('restoring does not add to the journal', async () => {
    const inner = bundle(); const j = createJournal(); const a = journalled(inner, j);
    j.begin(); await a.writeJson('paths/p.json', { x: 2 });
    await a.restore(j.undo());
    expect(j.canUndo()).toBe(false);
    expect(j.canRedo()).toBe(true);
  });
  it('journals raw text files too, and still reads and lists like the adapter it wraps', async () => {
    const inner = bundle(); const j = createJournal(); const a = journalled(inner, j);
    j.begin(); await a.writeRaw('profiles/p.svg', '<svg/>');
    expect(await a.listDir('profiles')).toEqual(['p.svg']);
    await a.restore(j.undo());
    expect(await a.listDir('profiles')).toEqual([]);
    expect(a.type).toBe('memory');
    expect(a.name).toBe('b');
  });
});


describe('describeStep', () => {
  const step = (entries) => new Map(entries);

  test('one changed file is named by its entity', () => {
    expect(describeStep(step([['paths/path-wall-a.json', { before: '{}', after: '{"x":1}' }]]))).toBe('edit path-wall-a');
  });

  test('a new file is an add and a deleted one a remove', () => {
    expect(describeStep(step([['openings/opening-d1.json', { before: null, after: '{}' }]]))).toBe('add opening-d1');
    expect(describeStep(step([['objects/object-w.json', { before: '{}', after: null }]]))).toBe('remove object-w');
  });

  test('model.json and a profile svg do not count as separate files', () => {
    expect(describeStep(step([
      ['profiles/profile-a.json', { before: null, after: '{}' }],
      ['profiles/profile-a.svg', { before: null, after: '<svg/>' }],
      ['model.json', { before: '{}', after: '{"a":1}' }],
    ]))).toBe('add profile-a');
  });

  test('several files are named by the first one added and a count', () => {
    expect(describeStep(step([
      ['paths/path-w3.json', { before: null, after: '{}' }],
      ['elements/element-w3.json', { before: null, after: '{}' }],
    ]))).toBe('add path-w3 and 1 more');
  });

  test('a step that only touched model.json says so', () => {
    expect(describeStep(step([['model.json', { before: '{}', after: '{"a":1}' }]]))).toBe('edit the model index');
  });
});

describe('journal labels', () => {
  test('undoLabel and redoLabel name the next step each way', () => {
    const j = createJournal();
    expect(j.undoLabel()).toBeNull();
    j.begin();
    j.record({ path: 'paths/path-a.json', before: '{}', after: '{"x":1}' });
    expect(j.undoLabel()).toBe('edit path-a');
    j.undo();
    expect(j.undoLabel()).toBeNull();
    expect(j.redoLabel()).toBe('edit path-a');
  });
});

describe('pathOnlyRefresh', () => {
  const owners = new Set(['path-wall-a', 'path-slab-b']);

  test('changed paths that elements in the scene use are redrawn along', () => {
    const ops = [{ path: 'paths/path-wall-a.json', content: '{"id":"path-wall-a"}' }];
    expect(pathOnlyRefresh(ops, owners)).toEqual([{ pathId: 'path-wall-a', pathData: { id: 'path-wall-a' } }]);
  });

  test('anything other than an owned, changed path needs a full reload', () => {
    expect(pathOnlyRefresh([{ path: 'elements/element-wall-a.json', content: '{}' }], owners)).toBeNull();
    expect(pathOnlyRefresh([{ path: 'paths/path-guide.json', content: '{}' }], owners)).toBeNull();
    expect(pathOnlyRefresh([{ path: 'paths/path-wall-a.json', content: null }], owners)).toBeNull();
    expect(pathOnlyRefresh([
      { path: 'paths/path-wall-a.json', content: '{}' },
      { path: 'model.json', content: '{}' },
    ], owners)).toBeNull();
    expect(pathOnlyRefresh([], owners)).toBeNull();
  });
});

describe('journalled adapter: a failed read is not "no file" (#142)', () => {
  // A live-copy server holding model.json, whose GETs answer `getStatus` (eg 502 while the service restarts).
  const server = (getStatus) => {
    const files = new Map([['model.json', '{"elements":["e1"]}']]);
    const status = { get: getStatus };
    const fetchFn = async (url, opts = {}) => {
      const rel = decodeURIComponent(url.replace(/^.*\/files\//, ''));
      if (opts.method === 'PUT') { files.set(rel, opts.body); return new Response(null, { status: 204 }); }
      if (opts.method === 'DELETE') { files.delete(rel); return new Response(null, { status: 204 }); }
      if (status.get !== 200) return new Response('', { status: status.get });
      return files.has(rel) ? new Response(files.get(rel), { status: 200 }) : new Response('not found', { status: 404 });
    };
    return { files, status, adapter: new ServerAdapter('/oebf-live/api/', 'live', fetchFn) };
  };

  it('a 502 on the before-read fails the write, records nothing, and leaves the file', async () => {
    const { files, adapter } = server(502);
    const j = createJournal(); const a = journalled(adapter, j);
    j.begin();
    await expect(a.writeJson('model.json', { elements: [] })).rejects.toThrow(/502/);
    expect(j.canUndo()).toBe(false);
    expect(files.get('model.json')).toBe('{"elements":["e1"]}');
  });

  it('undo after a write whose before-read worked puts the file back, not deletes it', async () => {
    const { files, status, adapter } = server(200);
    const j = createJournal(); const a = journalled(adapter, j);
    j.begin(); await a.writeJson('model.json', { elements: [] });
    status.get = 502;   // the server fails later: the restore does not read, so undo still works
    await a.restore(j.undo());
    expect(JSON.parse(files.get('model.json'))).toEqual({ elements: ['e1'] });
  });

  it('a 404 on the before-read is a new file, which undo deletes', async () => {
    const { files, adapter } = server(200);
    const j = createJournal(); const a = journalled(adapter, j);
    j.begin(); await a.writeJson('paths/new.json', { id: 'new' });
    await a.restore(j.undo());
    expect(files.has('paths/new.json')).toBe(false);
  });

  it('a JSON file that does not parse is kept as it was, and undo writes it back', async () => {
    const inner = new MemoryAdapter(new Map([['model.json', '{oops']]), 'b');
    const j = createJournal(); const a = journalled(inner, j);
    j.begin(); await a.writeJson('model.json', { elements: [] });
    await a.restore(j.undo());
    expect(await inner.readRaw('model.json')).toBe('{oops');
  });
});

describe('journal.track: an add is one step with its model.json entry (#230)', () => {
  const STOREY = { id: 'storey-review-floor', type: 'Group', z_m: 6.5 };
  /** An add as the editor makes it: the entity, then (after other awaits) its entry in model.json. */
  async function addStorey(a, gestureMidway) {
    await a.writeJson('groups/storey-review-floor.json', STOREY);
    await Promise.resolve();
    gestureMidway?.();                     // eg a click elsewhere while the add is still writing
    const m = await a.readJson('model.json');
    await a.writeJson('model.json', { ...m, storeys: [...(m.storeys ?? []), STOREY.id] });
  }

  it('without tracking, a gesture in the middle splits the add (the gap #230 found)', async () => {
    const j = createJournal();
    const a = journalled(bundle(), j);
    j.begin();
    await addStorey(a, () => j.begin());
    expect(j.undo().map((o) => o.path)).toEqual(['model.json']);
  });

  it('a gesture while a tracked add runs waits: undo puts back the entity and model.json together, redo both', async () => {
    const j = createJournal();
    const inner = bundle();
    const a = journalled(inner, j);
    j.begin();
    await j.track(addStorey(a, () => j.begin()));
    expect(j.undoLabel()).toBe('add storey-review-floor');
    await a.restore(j.undo());
    expect(await inner.readJson('model.json')).toEqual({ elements: [] });
    await expect(inner.readJson('groups/storey-review-floor.json')).rejects.toThrow();
    expect(j.canUndo()).toBe(false);
    await a.restore(j.redo());
    expect((await inner.readJson('model.json')).storeys).toEqual(['storey-review-floor']);
    expect(await inner.readJson('groups/storey-review-floor.json')).toEqual(STOREY);
  });

  it('the gesture that came during the add starts the next step once the add has finished', async () => {
    const j = createJournal();
    const a = journalled(bundle(), j);
    j.begin();
    await j.track(addStorey(a, () => j.begin()));
    await a.writeJson('paths/p.json', { x: 2 });
    expect(j.undo().map((o) => o.path)).toEqual(['paths/p.json']);
    expect(j.undo().map((o) => o.path)).toEqual(['model.json', 'groups/storey-review-floor.json']);
  });

  it('idle() waits for every tracked action, and a failed one still ends', async () => {
    const j = createJournal();
    let done = false;
    let release;
    j.track(new Promise((r) => { release = r; }));
    j.track(Promise.reject(new Error('no'))).catch(() => {});
    const waiting = j.idle().then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    release();
    await waiting;
    expect(done).toBe(true);
    await j.idle();   // nothing running: resolves at once
  });

  it('tells its listeners which file a recorded write changed', () => {
    const j = createJournal();
    const seen = [];
    j.onChange((c) => seen.push(c?.path ?? null));
    j.record({ path: 'grids/g.json', before: null, after: '{}' });
    j.markSaved();
    expect(seen).toEqual(['grids/g.json', null]);
  });
});

describe('raw journal and persisted steps (#283)', () => {
  const FOUR = `${JSON.stringify({ a: 1, b: [1, 2] }, null, 4)}`;   // 4-space layout, no final newline
  const ONE_LINE = '{"a":1,"b":[1,2]}\n';

  it('raw mode records and restores the exact bytes of a JSON file', async () => {
    for (const layout of [FOUR, ONE_LINE]) {
      const inner = new MemoryAdapter(new Map([['paths/p.json', layout]]), 'b');
      const j = createJournal();
      const a = journalled(inner, j, { raw: true });
      j.begin();
      await a.writeJson('paths/p.json', { a: 2 });
      await a.writeJson('paths/new.json', { n: 1 });
      expect(await inner.readRaw('paths/p.json')).toBe('{\n  "a": 2\n}');
      await a.restore(j.undo());
      expect(await inner.readRaw('paths/p.json')).toBe(layout);
      await expect(inner.readRaw('paths/new.json')).rejects.toThrow();
      await a.restore(j.redo());
      expect(await inner.readRaw('paths/p.json')).toBe('{\n  "a": 2\n}');
    }
  });

  it('without raw, a JSON file comes back in 2-space layout (the default is unchanged)', async () => {
    const inner = new MemoryAdapter(new Map([['p.json', FOUR]]), 'b');
    const j = createJournal();
    const a = journalled(inner, j);
    j.begin();
    await a.writeJson('p.json', { a: 2 });
    await a.restore(j.undo());
    expect(await inner.readRaw('p.json')).toBe(JSON.stringify({ a: 1, b: [1, 2] }, null, 2));
  });

  it('toJSON and load round trip: undo and redo work on a new journal', async () => {
    const inner = new MemoryAdapter(new Map([['p.json', FOUR]]), 'b');
    const j1 = createJournal();
    const a1 = journalled(inner, j1, { raw: true });
    j1.begin(); await a1.writeJson('p.json', { a: 2 });
    j1.begin(); await a1.writeJson('p.json', { a: 3 });
    j1.undo();   // one undo step and one redo step
    const state = JSON.parse(JSON.stringify(j1.toJSON()));
    expect(state.undo).toHaveLength(1);
    expect(state.redo).toHaveLength(1);
    expect(state.undo[0][0][0]).toBe('p.json');

    const j2 = createJournal();
    j2.load(state);
    expect(j2.canUndo()).toBe(true);
    expect(j2.canRedo()).toBe(true);
    expect(j2.toJSON()).toEqual(state);
    const a2 = journalled(inner, j2, { raw: true });
    await a2.restore(j2.redo());
    expect(JSON.parse(await inner.readRaw('p.json'))).toEqual({ a: 3 });
    await a2.restore(j2.undo());
    await a2.restore(j2.undo());
    expect(await inner.readRaw('p.json')).toBe(FOUR);
    expect(j2.canUndo()).toBe(false);
  });

  it('load rejects a malformed state and leaves the existing steps alone', () => {
    const j = createJournal();
    j.begin(); j.record({ path: 'a', before: null, after: '1' });
    j.begin(); j.record({ path: 'b', before: null, after: '2' });
    j.undo();
    const before = j.toJSON();
    const bad = [
      null, {}, { undo: 'x', redo: [] }, { undo: [], redo: null },
      { undo: [[]], redo: [] },
      { undo: [[['a', { before: 1, after: null }]]], redo: [] },
      { undo: [], redo: [[['a', { before: null }]]] },
      { undo: [[[7, { before: null, after: 'x' }]]], redo: [] },
      { undo: [[['ok', { before: null, after: 'x' }]]], redo: [[['a']]] },   // good undo, bad redo: nothing changes
    ];
    for (const state of bad) expect(() => j.load(state), JSON.stringify(state)).toThrow(/undo history/);
    expect(j.toJSON()).toEqual(before);
    expect(j.canRedo()).toBe(true);
  });

  it('load keeps only the last `limit` undo steps and resets the unsaved flag', () => {
    const j = createJournal(2);
    const step = (v) => [['a', { before: null, after: v }]];
    j.begin(); j.record({ path: 'z', before: null, after: '1' });
    expect(j.isDirty()).toBe(true);
    j.load({ undo: [step('1'), step('2'), step('3')], redo: [] });
    expect(j.isDirty()).toBe(false);
    expect(j.toJSON().undo.map((s) => s[0][1].after)).toEqual(['2', '3']);
  });
});
