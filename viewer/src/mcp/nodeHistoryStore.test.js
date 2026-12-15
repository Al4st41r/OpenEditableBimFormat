import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNodeHistoryStore, historyPath, HISTORY_DIR } from './nodeHistoryStore.js';

const STATE = { undo: [[['model.json', { before: '{"a":1}', after: null }]]], redo: [] };

let parent;
let bundle;
beforeEach(() => {
  parent = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-hist-'));
  bundle = path.join(parent, 'house.oebf');
  fs.mkdirSync(bundle);
});
afterEach(() => fs.rmSync(parent, { recursive: true, force: true }));

describe('nodeHistoryStore', () => {
  it('keeps the history beside the bundle, not in it', () => {
    const expected = path.join(parent, HISTORY_DIR, 'house.oebf.undo.json');
    expect(historyPath(bundle)).toBe(expected);
    expect(createNodeHistoryStore(bundle).file).toBe(expected);
    expect(historyPath(`${bundle}/`)).toBe(expected);
  });

  it('loads null when there is no file', async () => {
    expect(await createNodeHistoryStore(bundle).load()).toBeNull();
  });

  it('saves and loads a state, and writes a .gitignore of * in the folder', async () => {
    const store = createNodeHistoryStore(bundle);
    await store.save(STATE);
    expect(await store.load()).toEqual(STATE);
    expect(fs.readFileSync(path.join(parent, HISTORY_DIR, '.gitignore'), 'utf8')).toBe('*\n');
    expect(fs.readdirSync(bundle)).toEqual([]);
    expect(fs.readdirSync(path.join(parent, HISTORY_DIR)).sort()).toEqual(['.gitignore', 'house.oebf.undo.json']);   // no temp file left
  });

  it('does not overwrite an existing .gitignore', async () => {
    fs.mkdirSync(path.join(parent, HISTORY_DIR));
    fs.writeFileSync(path.join(parent, HISTORY_DIR, '.gitignore'), 'custom\n');
    await createNodeHistoryStore(bundle).save(STATE);
    expect(fs.readFileSync(path.join(parent, HISTORY_DIR, '.gitignore'), 'utf8')).toBe('custom\n');
  });

  it('records the absolute bundle path, and ignores a file that belongs to another bundle', async () => {
    const store = createNodeHistoryStore(bundle);
    await store.save(STATE);
    const data = JSON.parse(fs.readFileSync(store.file, 'utf8'));
    expect(data.bundle).toBe(bundle);
    expect(data.version).toBe(1);
    fs.writeFileSync(store.file, JSON.stringify({ ...data, bundle: '/elsewhere/house.oebf' }));
    expect(await store.load()).toBeNull();
  });

  it('keeps the history of two bundles with different names apart', async () => {
    const other = path.join(parent, 'other.oebf');
    await createNodeHistoryStore(bundle).save(STATE);
    expect(await createNodeHistoryStore(other).load()).toBeNull();
  });

  it('throws on a bad version or on text that is not JSON', async () => {
    const store = createNodeHistoryStore(bundle);
    await store.save(STATE);
    fs.writeFileSync(store.file, JSON.stringify({ version: 2, bundle, ...STATE }));
    await expect(store.load()).rejects.toThrow(/unknown version/);
    fs.writeFileSync(store.file, '{ not json');
    await expect(store.load()).rejects.toThrow();
  });

  it('removes the file when both stacks are empty, and does not mind it being absent', async () => {
    const store = createNodeHistoryStore(bundle);
    await store.save(STATE);
    await store.save({ undo: [], redo: [] });
    expect(fs.existsSync(store.file)).toBe(false);
    await store.save({ undo: [], redo: [] });
    expect(await store.load()).toBeNull();
  });

  it('keeps the file while only redo steps remain', async () => {
    const store = createNodeHistoryStore(bundle);
    await store.save({ undo: [], redo: STATE.undo });
    expect(await store.load()).toEqual({ undo: [], redo: STATE.undo });
  });
});
