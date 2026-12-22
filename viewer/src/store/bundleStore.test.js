import { describe, it, expect } from 'vitest';
import { MemoryAdapter, isNotFound } from '../editor/storageAdapter.js';
import { createBundleStore, newer } from './bundleStore.js';
import { createBundleSync, createFakeChannelHub } from './bundleSync.js';
import { hostSession, joinSession, describeBase, baseFromDescriptor, sessionUrl, sessionIdFromUrl, saveTarget, saveNote } from './session.js';
import { HttpAdapter } from '../detail-editor/httpAdapter.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

function memBundle(files = {}) {
  const map = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v, null, 2)]));
  return new MemoryAdapter(map, 'test');
}

const PROFILE = { $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json', id: 'p1', type: 'Profile', width: 0.2, layers: [{ t: 0.1 }], description: 'a' };

/** Two windows on one bundle, each with its own copy of the files (as for an archive), joined by a fake channel. */
function twoWindows(files = { 'profiles/p1.json': PROFILE, 'model.json': { elements: [] } }) {
  const hub = createFakeChannelHub();
  const a = createBundleStore({ base: memBundle(files), windowId: 'A' });
  const b = createBundleStore({ base: memBundle(files), windowId: 'B' });
  const mirror = (store) => (paths) => store.flush(paths);
  const sa = createBundleSync({ store: a, channel: hub.channel(), describeBase: () => describeBase(a.base), mirrorSave: mirror(a) });
  const sb = createBundleSync({ store: b, channel: hub.channel(), describeBase: () => describeBase(b.base), mirrorSave: mirror(b) });
  return { a, b, sa, sb, hub };
}

describe('bundleStore: reads and writes', () => {
  it('reads the base until a file is changed, then the change', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.json': PROFILE }) });
    expect(await s.readJson('profiles/p1.json')).toEqual(PROFILE);
    await s.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    expect((await s.readJson('profiles/p1.json')).width).toBe(0.3);
    expect(JSON.parse(await s.base.readRaw('profiles/p1.json')).width).toBe(0.2);   // nothing written before Save
    expect(s.isDirty()).toBe(true);
    expect(s.dirtyPaths()).toEqual(['profiles/p1.json']);
  });

  it('an unchanged write is not an edit', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.json': PROFILE }) });
    await s.writeJson('profiles/p1.json', structuredClone(PROFILE));
    expect(s.isDirty()).toBe(false);
    expect(s.canUndo()).toBe(false);
  });

  it('only the fields that differ go into the op', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.json': PROFILE }) });
    const ops = [];
    s.onLocalOp((op) => ops.push(op));
    const { description, ...rest } = PROFILE;
    await s.writeJson('profiles/p1.json', { ...rest, width: 0.25 });
    expect(Object.keys(ops[0].fields).sort()).toEqual(['description', 'width']);
    expect(ops[0].fields.description).toEqual({ del: true });
    expect(description).toBe('a');
  });

  it('creates, lists and deletes files; text files are kept as text', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.json': PROFILE, 'profiles/p1.svg': '<svg/>' }) });
    await s.writeJson('profiles/p2.json', { id: 'p2' });
    await s.writeRaw('profiles/p2.svg', '<svg id="2"/>');
    await s.deleteFile('profiles/p1.svg');
    expect((await s.listDir('profiles')).sort()).toEqual(['p1.json', 'p2.json', 'p2.svg']);
    expect(await s.readRaw('profiles/p2.svg')).toBe('<svg id="2"/>');
    await expect(s.readRaw('profiles/p1.svg')).rejects.toSatisfy(isNotFound);
    // a JSON file written as text is a JSON entity
    await s.writeRaw('profiles/p3.json', JSON.stringify({ id: 'p3', a: 1 }));
    expect(await s.readJson('profiles/p3.json')).toEqual({ id: 'p3', a: 1 });
  });

  it('a file deleted and written again holds only the new fields', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.json': PROFILE }) });
    await s.deleteFile('profiles/p1.json');
    await expect(s.readJson('profiles/p1.json')).rejects.toSatisfy(isNotFound);
    await s.writeJson('profiles/p1.json', { id: 'p1', width: 1 });
    expect(await s.readJson('profiles/p1.json')).toEqual({ id: 'p1', width: 1 });
  });

  it('clocks: the higher time wins, then the higher window id', () => {
    expect(newer({ t: 2, w: 'A' }, { t: 1, w: 'B' })).toBe(true);
    expect(newer({ t: 1, w: 'B' }, { t: 1, w: 'A' })).toBe(true);
    expect(newer({ t: 1, w: 'A' }, { t: 1, w: 'B' })).toBe(false);
    expect(newer({ t: 1, w: 'A' }, null)).toBe(true);
  });
});

describe('bundleStore: merge between windows', () => {
  it('edits to different fields of one entity are both kept (field by field)', async () => {
    const { a, b } = twoWindows();
    // each window writes the whole entity from the copy it had, before hearing of the other's edit
    await Promise.all([
      a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 }),
      b.writeJson('profiles/p1.json', { ...PROFILE, description: 'from B' }),
    ]);
    await settle();
    for (const s of [a, b]) {
      const p = await s.readJson('profiles/p1.json');
      expect(p.width).toBe(0.3);
      expect(p.description).toBe('from B');
    }
  });

  it('concurrent edits to one field converge on the same value in both windows (last edit wins)', async () => {
    const { a, b } = twoWindows();
    // both edit before either has heard of the other: equal Lamport times, window id breaks the tie
    await Promise.all([
      a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.31 }),
      b.writeJson('profiles/p1.json', { ...PROFILE, width: 0.32 }),
    ]);
    await settle();
    const wa = (await a.readJson('profiles/p1.json')).width, wb = (await b.readJson('profiles/p1.json')).width;
    expect(wa).toBe(wb);
    expect(wa).toBe(0.32);   // 'B' > 'A'
    // a later edit (seen the other's) wins whoever made it
    await a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.4 });
    await settle();
    expect((await b.readJson('profiles/p1.json')).width).toBe(0.4);
  });

  it('ops applied in any order give the same result', async () => {
    const base = { 'x.json': { id: 'x', a: 0, b: 0 } };
    const src = createBundleStore({ base: memBundle(base), windowId: 'S' });
    const ops = [];
    src.onLocalOp((op) => ops.push(op));
    await src.writeJson('x.json', { id: 'x', a: 1, b: 0 });
    await src.writeJson('x.json', { id: 'x', a: 2, b: 5 });
    await src.deleteFile('x.json');
    await src.writeJson('x.json', { id: 'x', a: 3 });
    const forward = createBundleStore({ base: memBundle(base), windowId: 'F' });
    const backward = createBundleStore({ base: memBundle(base), windowId: 'R' });
    ops.forEach((op) => forward.applyRemote(op));
    [...ops].reverse().forEach((op) => backward.applyRemote(op));
    expect(await forward.readJson('x.json')).toEqual({ id: 'x', a: 3 });
    expect(await backward.readJson('x.json')).toEqual({ id: 'x', a: 3 });
  });

  it('a change made in one window reaches the other, with its change event', async () => {
    const { a, b } = twoWindows();
    const seen = [];
    b.onChange((e) => seen.push(e));
    await a.writeJson('profiles/p2.json', { id: 'p2' });
    await settle();
    expect(seen).toEqual([{ paths: ['profiles/p2.json'], origin: 'remote' }]);
    expect(await b.listDir('profiles')).toContain('p2.json');
    expect(b.isDirty()).toBe(true);
  });
});

describe('bundleStore: per-window undo', () => {
  it('undo in one window puts back only that window\'s edit, and syncs', async () => {
    const { a, b } = twoWindows();
    a.begin();
    await a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    await settle();
    b.begin();
    await b.writeJson('profiles/p1.json', { ...(await b.readJson('profiles/p1.json')), description: 'B' });
    await settle();
    expect(b.canUndo()).toBe(true);
    await a.undo();
    await settle();
    for (const s of [a, b]) {
      const p = await s.readJson('profiles/p1.json');
      expect(p.width).toBe(0.2);          // A's edit undone
      expect(p.description).toBe('B');    // B's edit kept
    }
    expect(a.canUndo()).toBe(false);
    await a.redo();
    await settle();
    expect((await b.readJson('profiles/p1.json')).width).toBe(0.3);
  });

  it('undo leaves a field another window has changed since', async () => {
    const { a, b } = twoWindows();
    a.begin();
    await a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    await settle();
    await b.writeJson('profiles/p1.json', { ...PROFILE, width: 0.5 });
    await settle();
    await a.undo();
    await settle();
    expect((await a.readJson('profiles/p1.json')).width).toBe(0.5);
    expect((await b.readJson('profiles/p1.json')).width).toBe(0.5);
  });

  it('an undo step groups the writes of one gesture, and undoes a created file', async () => {
    const s = createBundleStore({ base: memBundle({ 'model.json': { elements: [] } }) });
    s.begin();
    await s.writeJson('elements/e1.json', { id: 'e1' });
    await s.writeJson('model.json', { elements: ['e1'] });
    await s.undo();
    await expect(s.readJson('elements/e1.json')).rejects.toSatisfy(isNotFound);
    expect(await s.readJson('model.json')).toEqual({ elements: [] });
    await s.redo();
    expect(await s.readJson('model.json')).toEqual({ elements: ['e1'] });
  });

  it('revert with whole-file text, as the editor\'s journal records it', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.json': PROFILE }) });
    const before = JSON.stringify(PROFILE, null, 2);
    await s.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3, layers: [] });
    const after = await s.readRaw('profiles/p1.json');
    await s.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3, layers: [{ t: 9 }] });   // "another window" changed layers
    expect(await s.revert('profiles/p1.json', before, after)).toBe(true);
    const p = await s.readJson('profiles/p1.json');
    expect(p.width).toBe(0.2);
    expect(p.layers).toEqual([{ t: 9 }]);
  });
});

describe('bundleStore: shared save', () => {
  it('save in one window writes both windows\' edits, and both are clean after', async () => {
    const { a, b, sa } = twoWindows();
    await a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    await b.writeJson('profiles/p2.json', { id: 'p2' });
    await settle();
    expect(a.dirtyPaths().sort()).toEqual(['profiles/p1.json', 'profiles/p2.json']);
    await sa.save();
    await settle();
    expect(a.isDirty()).toBe(false);
    expect(b.isDirty()).toBe(false);
    expect(JSON.parse(await a.base.readRaw('profiles/p1.json')).width).toBe(0.3);
    expect(JSON.parse(await a.base.readRaw('profiles/p2.json'))).toEqual({ id: 'p2' });
    // B's own copy (a memory bundle) was written too, so an archive saved from B later holds both
    expect(JSON.parse(await b.base.readRaw('profiles/p1.json')).width).toBe(0.3);
  });

  it('an edit the saving window had not seen stays unsaved', async () => {
    const { a, b, sa } = twoWindows();
    await a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    await settle();
    const saving = sa.save();
    await b.writeJson('profiles/p1.json', { ...(await b.readJson('profiles/p1.json')), description: 'late' });   // in flight
    await saving;
    await settle();
    expect(b.isPathDirty('profiles/p1.json')).toBe(true);
    expect(a.isPathDirty('profiles/p1.json')).toBe(true);
  });

  it('a commit that returns false (a cancelled picker) leaves everything unsaved', async () => {
    const { a, b, sa } = twoWindows();
    await a.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    await settle();
    const r = await sa.save(() => false);
    await settle();
    expect(r.committed).toBe(false);
    expect(a.isDirty()).toBe(true);
    expect(b.isDirty()).toBe(true);
  });

  it('a deleted file is removed from the base on save', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.svg': '<svg/>' }) });
    await s.deleteFile('profiles/p1.svg');
    const { vector } = await s.flush();
    s.markSaved(vector);
    await expect(s.base.readRaw('profiles/p1.svg')).rejects.toSatisfy(isNotFound);
    expect(s.isDirty()).toBe(false);
  });
});

describe('session: joining', () => {
  it('a window that joins gets the bundle and the unsaved edits from a peer (memory bundle)', async () => {
    const hub = createFakeChannelHub();
    const channelFor = () => hub.channel();
    const host = hostSession(memBundle({ 'profiles/p1.json': PROFILE, 'model.json': {} }), { id: 'sess-1', channelFor, windowRef: null });
    await host.adapter.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    const joined = await joinSession('sess-1', { channelFor, windowRef: null });
    expect(joined.kind).toBe('memory');
    expect((await joined.adapter.readJson('profiles/p1.json')).width).toBe(0.3);
    expect(joined.store.isPathDirty('profiles/p1.json')).toBe(true);
    // and from then on edits flow both ways
    await joined.adapter.writeJson('profiles/p1.json', { ...PROFILE, width: 0.4 });
    await settle();
    expect((await host.adapter.readJson('profiles/p1.json')).width).toBe(0.4);
    // shared save from the joined window clears both
    await joined.save({ archive: false });   // a memory bundle without the archive: written to the copies, still unsaved
    expect(host.store.isDirty()).toBe(true);
    host.close(); joined.close();
  });

  it('joining with no other window fails with a message', async () => {
    const hub = createFakeChannelHub();
    await expect(joinSession('nobody', { channelFor: () => hub.channel(), windowRef: null, timeoutMs: 20 })).rejects.toThrow(/No other window/);
  });

  it('describes and rebuilds each kind of base', () => {
    const mem = memBundle({ 'a.json': {} });
    const back = baseFromDescriptor(structuredClone(describeBase(mem)));
    expect(back.type).toBe('memory');
    expect(back._map.get('a.json')).toBe('{}');
    expect(describeBase({ type: 'server', name: 'n', base: '/x/' })).toEqual({ kind: 'server', name: 'n', base: '/x/' });
    expect(() => baseFromDescriptor({ kind: 'fsa', handle: null })).toThrow(/folder/);
  });

  it('session URLs carry the id', () => {
    const url = sessionUrl('detail-editor.html', 'abcd-1234', { detail: 'd1', none: null });
    expect(url).toBe('detail-editor.html?session=abcd-1234&detail=d1');
    expect(sessionIdFromUrl('?session=abcd-1234')).toBe('abcd-1234');
    expect(sessionIdFromUrl('?session=../x')).toBe(null);
  });
});

describe('bundleStore: the files of a memory bundle as they are now', () => {
  it('_map shows the base with the unsaved edits, read-only', async () => {
    const s = createBundleStore({ base: memBundle({ 'profiles/p1.json': PROFILE, 'profiles/p1.svg': '<svg/>' }) });
    await s.writeJson('profiles/p1.json', { ...PROFILE, width: 0.3 });
    await s.writeJson('profiles/p2.json', { id: 'p2' });
    await s.deleteFile('profiles/p1.svg');
    expect(JSON.parse(s._map.get('profiles/p1.json')).width).toBe(0.3);
    expect(s._map.has('profiles/p1.svg')).toBe(false);
    expect([...s._map.keys()].sort()).toEqual(['profiles/p1.json', 'profiles/p2.json']);
    expect(createBundleStore({ base: { type: 'fsa', readJson() {}, listDir() {} } })._map).toBeUndefined();
  });
});

describe('bundleStore: key order', () => {
  it('a write with the same fields in another order is not an edit, and undo of a creation still applies', async () => {
    const s = createBundleStore({ base: memBundle({ 'a.json': { x: 1, y: { p: 1, q: 2 } } }) });
    await s.writeJson('a.json', { y: { q: 2, p: 1 }, x: 1 });
    expect(s.isDirty()).toBe(false);
    s.begin();
    await s.writeJson('b.json', { id: 'b', n: 1 });
    expect(await s.revert('b.json', null, JSON.stringify({ n: 1, id: 'b' }))).toBe(true);
    await expect(s.readJson('b.json')).rejects.toSatisfy(isNotFound);
  });
});

describe('session: what Save does with each kind of bundle (#229)', () => {
  it('a folder or the live copy is written, a bundle in memory becomes an .oebfz, a served example stays in the windows', () => {
    expect(saveTarget('fsa')).toBe('files');
    expect(saveTarget('server')).toBe('files');
    expect(saveTarget('memory')).toBe('archive');
    expect(saveTarget('http')).toBe('windows');
    expect(saveTarget(undefined)).toBe('windows');   // unknown: never claim a write
  });

  it('says "Folder open" only for a folder', () => {
    expect(saveNote('fsa')).toMatch(/^Folder open/);
    for (const kind of ['http', 'memory', 'server', undefined]) expect(saveNote(kind)).not.toMatch(/Folder open/);
    expect(saveNote('http')).toMatch(/Served example/);
  });

  it('Save on a served example writes nothing and leaves the changes unsaved in every window', async () => {
    const base = new HttpAdapter('http://example.invalid/b.oebf/', 'b');
    base._map.set('model.json', JSON.stringify({ elements: [] }));
    const writes = [];
    const write = base.writeJson.bind(base);
    base.writeJson = async (p, d) => { writes.push(p); return write(p, d); };   // the window's own copy, not the server
    const s = hostSession(base, { id: 'sess-http', channelFor: () => createFakeChannelHub().channel(), windowRef: null });
    expect(s.saveTarget).toBe('windows');
    await s.adapter.writeJson('model.json', { elements: ['element-a'] });
    expect(await s.save()).toBe('unsaved');
    expect(s.store.isDirty()).toBe(true);
    expect(writes).toEqual(['model.json']);   // into this window's memory copy only
    s.close();
  });
});
