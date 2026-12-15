/**
 * nodeHistoryStore.js — keeps the MCP server's undo history in a file beside the bundle, for Node (#283).
 *
 * The history of `<parent>/<name>` is `<parent>/.oebf-history/<name>.undo.json`. The folder holds a `.gitignore` of
 * `*`, so the history is never committed, whatever repository the bundle is in. It is beside the bundle, not in it,
 * so it is not packed, validated or listed as part of the model. The file names the bundle it belongs to; a file
 * for a different folder (eg one copied from elsewhere) is ignored.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

export const HISTORY_DIR = '.oebf-history';
const VERSION = 1;

/** The history file of a bundle folder. */
export function historyPath(bundleDir) {
  const base = path.resolve(bundleDir);
  return path.join(path.dirname(base), HISTORY_DIR, `${path.basename(base)}.undo.json`);
}

/**
 * @param {string} bundleDir
 * @returns {{ file: string, load(): Promise<object|null>, save(state: object): Promise<void> }}
 */
export function createNodeHistoryStore(bundleDir) {
  const bundle = path.resolve(bundleDir);
  const file = historyPath(bundle);
  const dir = path.dirname(file);

  return {
    file,

    /** The saved journal state, or null when there is none for this bundle. Throws when the file is unreadable. */
    async load() {
      let text;
      try { text = await fs.readFile(file, 'utf8'); }
      catch (err) { if (err?.code === 'ENOENT') return null; throw err; }
      const data = JSON.parse(text);
      if (data?.version !== VERSION) throw new Error(`${file}: unknown version ${JSON.stringify(data?.version)}`);
      if (data.bundle !== bundle) return null;
      return { undo: data.undo, redo: data.redo };
    },

    /** Write the journal state, through a temporary file and a rename. An empty history removes the file. */
    async save(state) {
      if (!state.undo.length && !state.redo.length) { await fs.rm(file, { force: true }); return; }
      await fs.mkdir(dir, { recursive: true });
      const ignore = path.join(dir, '.gitignore');
      await fs.writeFile(ignore, '*\n', { flag: 'wx' }).catch((err) => { if (err?.code !== 'EEXIST') throw err; });
      const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
      try {
        await fs.writeFile(tmp, JSON.stringify({ version: VERSION, bundle, undo: state.undo, redo: state.redo }), 'utf8');
        await fs.rename(tmp, file);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    },
  };
}
