/**
 * bundleIndex.mjs
 *
 * A web server cannot list a folder, so a bundle served next to the viewer (public/<name>.oebf) gets an index file
 * beside it, <name>.oebf.index.json, that lists the files in the folders the editors list (#244). The Vite dev server
 * answers it from the folder as it stands; the build writes one for each served bundle into dist/. Nothing is checked
 * in, so the index cannot drift from the bundle.
 */

import { readdirSync, existsSync, statSync } from 'fs';
import { join } from 'path';

/** Folders the editors list with listDir. */
export const INDEXED_DIRS = ['profiles', 'symbols'];

/** @param {string} bundleDir - path of a .oebf folder @returns {{ dirs: Record<string, string[]> }} */
export function bundleIndex(bundleDir) {
  const dirs = {};
  for (const d of INDEXED_DIRS) {
    const p = join(bundleDir, d);
    dirs[d] = existsSync(p) ? readdirSync(p).filter((f) => f.endsWith('.json')).sort() : [];
  }
  return { dirs };
}

/** Names of the .oebf folders in publicDir (symlinks followed). */
export function servedBundles(publicDir) {
  if (!existsSync(publicDir)) return [];
  return readdirSync(publicDir).filter((f) => f.endsWith('.oebf') && statSync(join(publicDir, f)).isDirectory()).sort();
}

const INDEX_URL = /\/([A-Za-z0-9_-][A-Za-z0-9._-]*\.oebf)\.index\.json(?:\?.*)?$/;

/** Vite plugin: serve <name>.oebf.index.json in development and write it into the build. */
export function servedBundleIndex(publicDir) {
  return {
    name: 'oebf-served-bundle-index',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = INDEX_URL.exec(req.url ?? '');
        if (!m || !servedBundles(publicDir).includes(m[1])) return next();
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(bundleIndex(join(publicDir, m[1]))));
      });
    },
    generateBundle() {
      for (const name of servedBundles(publicDir)) {
        this.emitFile({ type: 'asset', fileName: `${name}.index.json`, source: `${JSON.stringify(bundleIndex(join(publicDir, name)), null, 2)}\n` });
      }
    },
  };
}
