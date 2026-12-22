import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withStagedCopy } from './stagedCopy.js';

let parent;
let bundle;
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

beforeEach(() => {
  parent = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-copytest-'));
  bundle = path.join(parent, 'house.oebf');
  fs.mkdirSync(path.join(bundle, 'paths'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'model.json'), '{"v":1}');
  fs.writeFileSync(path.join(bundle, 'paths/a.json'), '{"a":1}');
});
afterEach(() => fs.rmSync(parent, { recursive: true, force: true }));

describe('withStagedCopy (#340)', () => {
  it('applies writes, new files and deletions to the copy only, then removes it', async () => {
    let seen;
    const result = await withStagedCopy(bundle, [
      { path: 'model.json', after: '{"v":2}' },
      { path: 'slabs/new.json', after: '{}' },
      { path: 'paths/a.json', after: null },
    ], async (dir) => {
      seen = dir;
      expect(path.basename(dir)).toBe('house.oebf');
      expect(read(dir, 'model.json')).toBe('{"v":2}');
      expect(read(dir, 'slabs/new.json')).toBe('{}');
      expect(fs.existsSync(path.join(dir, 'paths/a.json'))).toBe(false);
      return 'done';
    });
    expect(result).toBe('done');
    expect(fs.existsSync(path.dirname(seen))).toBe(false);
    expect(read(bundle, 'model.json')).toBe('{"v":1}');
    expect(read(bundle, 'paths/a.json')).toBe('{"a":1}');
    expect(fs.existsSync(path.join(bundle, 'slabs'))).toBe(false);
  });

  it('removes the copy when the work fails', async () => {
    let seen;
    await expect(withStagedCopy(bundle, [], async (dir) => { seen = dir; throw new Error('boom'); })).rejects.toThrow('boom');
    expect(fs.existsSync(path.dirname(seen))).toBe(false);
  });

  it('refuses a path outside the bundle', async () => {
    let ran = false;
    await expect(withStagedCopy(bundle, [{ path: '../x.json', after: '{}' }], async () => { ran = true; })).rejects.toThrow('outside the bundle');
    expect(ran).toBe(false);
  });

  it('never writes through a link back into the bundle', async () => {
    fs.writeFileSync(path.join(parent, 'real.json'), 'file');
    fs.symlinkSync(path.join(parent, 'real.json'), path.join(bundle, 'linked.json'));
    fs.symlinkSync(path.join(bundle, 'paths'), path.join(bundle, 'elements'));
    fs.symlinkSync(path.join(parent, 'nowhere'), path.join(bundle, 'dangling.json'));
    await withStagedCopy(bundle, [
      { path: 'linked.json', after: 'new' },
      { path: 'elements/a.json', after: 'new' },
    ], async (dir) => {
      expect(read(dir, 'linked.json')).toBe('new');
      expect(read(dir, 'elements/a.json')).toBe('new');
      expect(fs.lstatSync(path.join(dir, 'elements')).isSymbolicLink()).toBe(false);
    });
    expect(read(parent, 'real.json')).toBe('file');
    expect(read(bundle, 'paths/a.json')).toBe('{"a":1}');
  });
});
