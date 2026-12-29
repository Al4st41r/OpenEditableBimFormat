import { describe, test, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { followSlabSlopes, createEditQueue } from './slabSlopes.js';
import { PathEditTool } from './pathEditTool.js';

const P = (x, y) => ({ x, y, z: 0 });
const ring = () => {
  const pts = [[0, 0], [8, 0], [8, 6], [0, 6]];
  return { id: 'path-roof', closed: true, segments: pts.map((p, i) => ({ type: 'line', start: P(...p), end: P(...pts[(i + 1) % 4]) })) };
};

/** An adapter over a plain object whose reads and writes take a turn of the event loop. */
const memory = (files) => ({
  files,
  readJson: async (p) => { await new Promise((r) => setTimeout(r, 1)); return structuredClone(files[p]); },
  writeJson: async (p, data) => { await new Promise((r) => setTimeout(r, 1)); files[p] = structuredClone(data); },
});
const bundle = () => memory({
  'slabs/deck.json': { id: 'deck', edge_slopes_deg: [40, null, 30, null] },
  'slabs/finish.json': { id: 'finish', edge_slopes_deg: [40, null, 30, null] },
  'slabs/ceiling.json': { id: 'ceiling' },
  'slabs/short.json': { id: 'short', edge_slopes_deg: [40] },
});
const IDS = ['deck', 'finish', 'ceiling', 'short'];

/** A tool editing the ring, its commits passed on to the slabs one at a time, as editor.js wires it. */
function wired() {
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  const tool = new PathEditTool(new THREE.Group(), new THREE.Scene(), { addEventListener() {}, removeEventListener() {} }, () => null);
  const adapter = bundle();
  tool.setAdapter(adapter);
  tool.activate('path-roof', ring(), 'deck');
  const queue = createEditQueue(), done = [];
  tool.onEditCommitted = (change) => done.push(queue(() => followSlabSlopes(adapter, IDS, change.followSlopes)));
  return { tool, adapter, settle: () => Promise.all(done), slopes: (id) => adapter.files[`slabs/${id}.json`].edge_slopes_deg };
}

afterEach(() => vi.unstubAllGlobals());

describe('edge slopes follow boundary nodes (#371)', () => {
  test('rapid inserts are applied one after another to every slab on the path', async () => {
    const { tool, settle, slopes } = wired();
    tool._insertNode(0);
    tool._insertNode(3);   // the far 30 degree edge, one segment on after the first insert
    await settle();
    expect(slopes('deck')).toEqual([40, 40, null, 30, 30, null]);
    expect(slopes('finish')).toEqual(slopes('deck'));
    expect(tool._pathData.segments).toHaveLength(6);
  });

  test('a slab without slopes, or with a list that did not match, is left alone', async () => {
    const { tool, adapter, settle, slopes } = wired();
    tool._insertNode(0);
    await settle();
    expect(adapter.files['slabs/ceiling.json']).toEqual({ id: 'ceiling' });
    expect(slopes('short')).toEqual([40]);
  });

  test('deleting the node just inserted puts the list back', async () => {
    const { tool, settle, slopes } = wired();
    tool._insertNode(2);
    tool._selectHandle(tool._handles.findIndex((h) => h.segIdx === 2 && h.role === 'end'));
    tool._deleteSelectedNode();
    await settle();
    expect(slopes('deck')).toEqual([40, null, 30, null]);
  });

  test('the queue goes on after an edit that fails', async () => {
    const queue = createEditQueue(), ran = [];
    const bad = queue(async () => { throw new Error('no file'); });
    const good = queue(async () => ran.push(1));
    await expect(bad).rejects.toThrow('no file');
    await good;
    expect(ran).toEqual([1]);
  });
});
