/**
 * editJournal.js — Undo and redo for the editor, as a journal of file writes.
 *
 * The editor changes a model by writing bundle files. The journal wraps the storage adapter and records, for every
 * write or delete, what the file held before and after. One user gesture (a click, a key, a changed field) is one
 * step, however many files it touched: `begin()` is called on each gesture and the writes that follow share a step.
 * Undo puts the "before" contents back, newest first; redo puts the "after" contents back. The editor then reloads
 * the scene from the bundle, so the 3D view always matches the files.
 *
 * An action whose writes are spread over several awaits (an add writes its entity, then model.json) is passed to
 * `track(promise)`: while it runs, a new gesture does not start a step, so every file the action touched is one
 * step and its undo puts all of them back (#230). `idle()` waits for the tracked actions to finish.
 *
 * No DOM and no adapter specifics: contents are strings (null for "no file").
 *
 * By default a JSON file is recorded as parsed content in 2-space layout. `journalled(inner, journal, { raw: true })`
 * records the bytes the file held instead, so undo puts back a file laid out in any way exactly as it was (the MCP
 * server, #283). `toJSON()` and `load()` let the steps be kept between sessions.
 */

import { isNotFound } from './storageAdapter.js';

export function createJournal(limit = 100) {
  let undoStack = [];      // steps: Map<path, { before, after }>
  let redoStack = [];
  let fresh = true;        // the next record starts a new step
  let revision = 0;        // counts changes, for the unsaved flag
  let saved = 0;
  let suspended = false;   // writes made while a bundle is being read are bookkeeping, not edits
  let busy = 0;            // tracked actions still running
  let beginLater = false;  // a gesture came while one ran: the next step starts when they have finished
  let waiters = [];
  const listeners = new Set();
  const changed = (change) => { for (const fn of listeners) fn(change); };
  const settle = () => {
    if (--busy > 0) return;
    if (beginLater) { fresh = true; beginLater = false; }
    const w = waiters; waiters = [];
    for (const r of w) r();
  };

  return {
    /** A new user gesture: the writes that follow belong to one step (once any tracked action has finished). */
    begin() { if (busy > 0) beginLater = true; else fresh = true; },

    /**
     * Keep the writes of an action that is still running in one step: `begin()` waits until it settles.
     * @template T
     * @param {Promise<T>} promise
     * @returns {Promise<T>} the same promise
     */
    track(promise) {
      busy++;
      Promise.resolve(promise).then(settle, settle);
      return promise;
    },

    /** Resolves when no tracked action is running. */
    idle() { return busy === 0 ? Promise.resolve() : new Promise((r) => waiters.push(r)); },

    /** @param {{ path: string, before: string|null, after: string|null }} change */
    record({ path, before, after }) {
      if (suspended || before === after) return;
      if (fresh || undoStack.length === 0) { undoStack.push(new Map()); fresh = false; if (undoStack.length > limit) undoStack.shift(); }
      const step = undoStack.at(-1);
      const seen = step.get(path);
      if (seen) seen.after = after; else step.set(path, { before, after });
      if (seen && seen.before === seen.after) step.delete(path);     // written and put back within one step
      if (step.size === 0) { undoStack.pop(); fresh = true; }
      redoStack = [];
      revision++;
      changed({ path });
    },

    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,

    /** A short name for the step undo or redo would act on, eg "move path-wall-south-gf", or null. */
    undoLabel: () => (undoStack.length ? describeStep(undoStack.at(-1)) : null),
    redoLabel: () => (redoStack.length ? describeStep(redoStack.at(-1)) : null),

    /**
     * The files to restore to undo the last step, newest write first: [{ path, content, expected }], or null.
     * `expected` is what the file held after the step, so a shared bundle store can put back only the fields that
     * still hold it (another window's later edits are kept, #223).
     */
    undo() {
      const step = undoStack.pop();
      if (!step) return null;
      redoStack.push(step);
      fresh = true; revision++; changed();
      return [...step].reverse().map(([path, c]) => ({ path, content: c.before, expected: c.after }));
    },

    redo() {
      const step = redoStack.pop();
      if (!step) return null;
      undoStack.push(step);
      fresh = true; revision++; changed();
      return [...step].map(([path, c]) => ({ path, content: c.after, expected: c.before }));
    },

    /**
     * The undo and redo steps as plain data, for keeping them in a file: `{ undo, redo }`, each a list of steps, a
     * step a list of `[path, { before, after }]`, oldest first.
     */
    toJSON() {
      const out = (stack) => stack.map((step) => [...step].map(([path, c]) => [path, { before: c.before, after: c.after }]));
      return { undo: out(undoStack), redo: out(redoStack) };
    },

    /**
     * Replace the steps with ones from `toJSON()`. Throws, changing nothing, when `state` is not in that shape.
     * @param {{ undo: Array, redo: Array }} state
     */
    load(state) {
      const text = (v) => v === null || typeof v === 'string';
      const steps = (list) => {
        if (!Array.isArray(list)) throw new Error('undo history: expected a list of steps');
        return list.map((step) => {
          if (!Array.isArray(step) || step.length === 0) throw new Error('undo history: a step must list its files');
          return new Map(step.map((entry) => {
            const [path, c] = Array.isArray(entry) ? entry : [];
            if (typeof path !== 'string' || !c || !text(c.before) || !text(c.after)) throw new Error('undo history: a file entry is not { before, after }');
            return [path, { before: c.before, after: c.after }];
          }));
        });
      };
      const u = steps(state?.undo);
      const r = steps(state?.redo);
      undoStack = u.slice(-limit); redoStack = r; fresh = true; revision = 0; saved = 0; changed();
    },

    /** Forget everything (a different bundle was opened). */
    clear() { undoStack = []; redoStack = []; fresh = true; revision = 0; saved = 0; changed(); },

    /** Stop or resume recording. While suspended, writes go through but are not steps and do not clear redo. */
    setSuspended(on) { suspended = on; },

    markSaved() { saved = revision; changed(); },
    isDirty: () => revision !== saved,
    /** `fn(change)` on every change; `change` is `{ path }` when a write was recorded, undefined otherwise. */
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

const isJson = (path) => path.endsWith('.json');
const parses = (text) => { try { JSON.parse(text); return true; } catch { return false; } };

/** The entity id a bundle path holds: "paths/path-a.json" → "path-a". */
const entityOf = (path) => path.replace(/^.*\//, '').replace(/\.(json|svg)$/, '');

/**
 * Name a step from the files it changed. Pure. model.json is bookkeeping and is left out unless it is all there is;
 * a profile's .svg goes with its .json.
 *
 * @param {Map<string, { before: string|null, after: string|null }>} step
 * @returns {string}
 */
export function describeStep(step) {
  const all = [...step];
  const files = all.filter(([path]) => path !== 'model.json' && !path.endsWith('.svg'));
  if (files.length === 0) return all.length ? 'edit the model index' : 'no change';
  const verb = ({ before, after }) => (before === null ? 'add' : after === null ? 'remove' : 'edit');
  if (files.length === 1) {
    const [path, c] = files[0];
    return `${verb(c)} ${entityOf(path)}`;
  }
  const verbs = new Set(files.map(([, c]) => verb(c)));
  const first = entityOf(files.find(([, c]) => verb(c) !== 'edit')?.[0] ?? files[0][0]);
  const v = verbs.has('add') ? 'add' : verbs.has('remove') ? 'remove' : 'edit';
  return `${v} ${first} and ${files.length - 1} more`;
}

/**
 * Whether a restore can be shown by redrawing single elements instead of reloading the bundle. Pure.
 * True when every file restored is a path that elements in the scene are swept along, being changed (not made or
 * removed).
 *
 * @param {{ path: string, content: string|null }[]} ops - from journal.undo() or redo()
 * @param {Set<string>} ownedPaths - ids of the paths that elements in the scene use
 * @returns {{ pathId: string, pathData: object }[]|null} the paths to redraw along, or null for a full reload
 */
export function pathOnlyRefresh(ops, ownedPaths) {
  if (!ops.length) return null;
  const out = [];
  for (const { path, content } of ops) {
    const m = /^paths\/(.+)\.json$/.exec(path);
    if (!m || content === null || !ownedPaths.has(m[1])) return null;
    let pathData;
    try { pathData = JSON.parse(content); } catch { return null; }
    out.push({ pathId: m[1], pathData });
  }
  return out;
}

/**
 * An adapter that behaves like `inner` and records every write and delete in `journal`. `restore(ops)` writes a list
 * from journal.undo() or journal.redo() straight to `inner`, without recording it.
 *
 * With `raw`, every file is recorded as the text it holds, read back after each write, and restored with writeRaw,
 * so undo and redo are byte-exact. Without it, JSON is recorded and restored as content in 2-space layout.
 *
 * @param {object} inner
 * @param {ReturnType<typeof createJournal>} journal
 * @param {{ raw?: boolean }} [opts]
 */
export function journalled(inner, journal, { raw = false } = {}) {
  // What a file holds before a write: null only when it is not there. Any other failure (a server error) fails the
  // write, since recording it as 'no file' would make undo delete a file that existed (#142).
  const read = async (path) => {
    try {
      if (raw || !isJson(path)) return await inner.readRaw(path);
      try { return JSON.stringify(await inner.readJson(path), null, 2); }
      catch (err) { if (err instanceof SyntaxError) return await inner.readRaw(path); throw err; }   // kept as it was
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  };
  const a = Object.create(inner);
  a.inner = inner;
  a.writeJson = async (path, data) => {
    const before = await read(path);
    await inner.writeJson(path, data);
    journal.record({ path, before, after: raw ? await read(path) : JSON.stringify(data, null, 2) });
  };
  a.writeRaw = async (path, text) => {
    const before = await read(path);
    await inner.writeRaw(path, text);
    journal.record({ path, before, after: raw ? await read(path) : text });
  };
  a.deleteFile = async (path) => {
    const before = await read(path);
    await inner.deleteFile(path);
    journal.record({ path, before, after: null });
  };
  a.restore = async (ops) => {
    for (const { path, content, expected } of ops) {
      // a shared bundle store (#223): field by field, leaving what another window has changed since
      if (inner.revert && expected !== undefined) { await inner.revert(path, content, expected); continue; }
      if (content === null) {
        try { await inner.deleteFile(path); } catch (err) { if (!isNotFound(err)) throw err; }   // already gone
      } else if (!raw && isJson(path) && parses(content)) await inner.writeJson(path, JSON.parse(content));
      else await inner.writeRaw(path, content);
    }
  };
  return a;
}
