/**
 * stagedCopy.js — run something on a temporary copy of a bundle folder with staged changes applied, for Node (the MCP
 * server's query tool, #340). The bundle itself is only read.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNodeFolderAdapter } from './nodeFolderAdapter.js';
import { isNotFound } from '../editor/storageAdapter.js';

/**
 * Copy the bundle, apply the changes to the copy, call `fn` with its folder, and remove the copy whatever happens.
 * Links are copied as the files they point to, so no write can follow one back into the bundle; a dangling link is
 * left out. A path outside the bundle is refused (nodeFolderAdapter.js).
 *
 * @template T
 * @param {string} bundleDir
 * @param {Array<{ path: string, after: string|null }>} changes - `after` null for a deletion
 * @param {(dir: string) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withStagedCopy(bundleDir, changes, fn) {
  const parent = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'oebf-staged-'));
  const removeNow = () => fs.rmSync(parent, { recursive: true, force: true });
  process.once('exit', removeNow);   // the server may be stopped during the query
  try {
    const dir = path.join(parent, path.basename(path.resolve(bundleDir)));
    await fs.promises.cp(bundleDir, dir, { recursive: true, dereference: true, filter: (src) => fs.existsSync(src) });
    const copy = createNodeFolderAdapter(dir);
    for (const { path: rel, after } of changes) {
      if (after !== null) { await copy.writeRaw(rel, after); continue; }
      try { await copy.deleteFile(rel); }
      catch (err) { if (!isNotFound(err)) throw err; }
    }
    return await fn(dir);
  } finally {
    process.off('exit', removeNow);
    await fs.promises.rm(parent, { recursive: true, force: true });
  }
}
