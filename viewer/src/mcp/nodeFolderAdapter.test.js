import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNodeFolderAdapter } from './nodeFolderAdapter.js';
import { isNotFound } from '../editor/storageAdapter.js';

let dir;
let a;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-node-adapter-'));
  fs.mkdirSync(path.join(dir, 'paths'));
  fs.writeFileSync(path.join(dir, 'model.json'), '{"a": 1}\n');
  fs.writeFileSync(path.join(dir, 'paths', 'b.json'), '{}');
  fs.writeFileSync(path.join(dir, 'paths', 'a.json'), '{}');
  fs.mkdirSync(path.join(dir, 'paths', 'sub'));
  a = createNodeFolderAdapter(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const notFound = async (p) => { try { await p; } catch (err) { return isNotFound(err); } return false; };

describe('createNodeFolderAdapter', () => {
  it('is named after the folder', () => {
    expect(a.name).toBe(path.basename(dir));
    expect(createNodeFolderAdapter(dir, { name: 'x' }).name).toBe('x');
  });

  it('reads JSON and raw text, and throws NotFoundError for a missing file', async () => {
    expect(await a.readJson('model.json')).toEqual({ a: 1 });
    expect(await a.readRaw('model.json')).toBe('{"a": 1}\n');
    expect(await notFound(a.readRaw('nope.json'))).toBe(true);
    expect(await notFound(a.readJson('model.json/x.json'))).toBe(true);
  });

  it('throws a SyntaxError for JSON that does not parse', async () => {
    fs.writeFileSync(path.join(dir, 'bad.json'), '{');
    await expect(a.readJson('bad.json')).rejects.toBeInstanceOf(SyntaxError);
  });

  it('writes JSON with a two-space indent and a final newline, making parent folders', async () => {
    await a.writeJson('elements/deep/e.json', { id: 'e', n: [1, 2] });
    expect(fs.readFileSync(path.join(dir, 'elements/deep/e.json'), 'utf8')).toBe('{\n  "id": "e",\n  "n": [\n    1,\n    2\n  ]\n}\n');
    await a.writeRaw('profiles/p.svg', '<svg/>');
    expect(fs.readFileSync(path.join(dir, 'profiles/p.svg'), 'utf8')).toBe('<svg/>');
    expect(fs.readdirSync(path.join(dir, 'elements/deep'))).toEqual(['e.json']);   // no temporary file left
  });

  it('deletes a file, and throws NotFoundError when it is not there', async () => {
    await a.deleteFile('paths/a.json');
    expect(fs.existsSync(path.join(dir, 'paths/a.json'))).toBe(false);
    expect(await notFound(a.deleteFile('paths/a.json'))).toBe(true);
  });

  it('lists the files directly inside a folder, sorted, and throws NotFoundError for a missing folder', async () => {
    expect(await a.listDir('paths')).toEqual(['a.json', 'b.json']);
    expect(await a.listDir('')).toEqual(['model.json']);
    expect(await notFound(a.listDir('elements'))).toBe(true);
    expect(await notFound(a.listDir('model.json'))).toBe(true);
  });

  it('refuses paths that leave the bundle', async () => {
    const outside = `${path.basename(dir)}-outside.json`;
    for (const p of [`../${outside}`, `paths/../../${outside}`, '/etc/passwd', 'paths\\a.json', '..', '.']) {
      await expect(a.readRaw(p), p).rejects.toThrow(/Unsafe path/);
    }
    await expect(a.writeJson(`../${outside}`, {})).rejects.toThrow(/outside the bundle/);
    await expect(a.deleteFile(`../${outside}`)).rejects.toThrow(/outside the bundle/);
    await expect(a.listDir('..')).rejects.toThrow(/outside the bundle/);
    expect(fs.existsSync(path.join(path.dirname(dir), outside))).toBe(false);
    // a path that goes out and back in stays inside
    expect(await a.readJson('paths/../model.json')).toEqual({ a: 1 });
  });
});
