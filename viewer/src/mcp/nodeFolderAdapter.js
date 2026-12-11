/**
 * nodeFolderAdapter.js — a storage adapter over a bundle folder on disk, for Node (the MCP server, #283).
 *
 * The same interface as the editor's adapters (storageAdapter.js): readJson, readRaw, writeJson, writeRaw,
 * deleteFile and listDir, with bundle-relative paths. A path that would leave the folder is refused. JSON is written
 * as the Python tools write it: two-space indent and a final newline. A missing file or folder throws NotFoundError.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { NotFoundError } from '../editor/storageAdapter.js';

const MISSING = new Set(['ENOENT', 'ENOTDIR']);

/**
 * @param {string} root - the bundle folder
 * @param {{ name?: string }} [opts]
 */
export function createNodeFolderAdapter(root, { name } = {}) {
  const base = path.resolve(root);

  /** The absolute path of a bundle-relative path, or an Error when it would leave the bundle. */
  function resolve(rel, { allowRoot = false } = {}) {
    if (typeof rel !== 'string') throw new Error('path must be a string');
    if (rel.includes('\0')) throw new Error('Unsafe path: control characters are not allowed');
    if (rel.includes('\\')) throw new Error(`Unsafe path "${rel}": backslashes are not allowed`);
    if (path.isAbsolute(rel)) throw new Error(`Unsafe path "${rel}": use a path relative to the bundle root`);
    const abs = path.resolve(base, rel);
    const back = path.relative(base, abs);
    if (back === '' ? !allowRoot : (back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back))) {
      throw new Error(`Unsafe path "${rel}": it is outside the bundle`);
    }
    return abs;
  }

  const notFound = (rel, err) => (MISSING.has(err?.code) ? new NotFoundError(rel) : err);

  /** Write through a temporary file and a rename, so a reader never sees half a file. */
  async function writeText(rel, text) {
    const abs = resolve(rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      await fs.writeFile(tmp, text, 'utf8');
      await fs.rename(tmp, abs);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  const adapter = {
    type: 'node-folder',
    name: name ?? path.basename(base),
    root: base,

    async readRaw(rel) {
      try { return await fs.readFile(resolve(rel), 'utf8'); }
      catch (err) { throw notFound(rel, err); }
    },

    async readJson(rel) {
      return JSON.parse(await adapter.readRaw(rel));
    },

    async writeJson(rel, data) {
      await writeText(rel, `${JSON.stringify(data, null, 2)}\n`);
    },

    async writeRaw(rel, text) {
      await writeText(rel, String(text));
    },

    async deleteFile(rel) {
      try { await fs.unlink(resolve(rel)); }
      catch (err) { throw notFound(rel, err); }
    },

    /** The names of the files directly inside a folder (not subfolders), sorted. */
    async listDir(dir) {
      const abs = resolve(dir ?? '', { allowRoot: true });
      let ents;
      try { ents = await fs.readdir(abs, { withFileTypes: true }); }
      catch (err) { throw notFound(dir, err); }
      return ents.filter((e) => e.isFile()).map((e) => e.name).sort();
    },
  };
  return adapter;
}
