/**
 * bundleStore.js — One bundle shared by every window that has it open (#223).
 *
 * The store sits in front of a storage adapter (the "base": a folder, an archive in memory, the live copy on the
 * server or a served example) and holds what has been changed since the bundle was opened. It is itself a storage
 * adapter (readJson, writeJson, readRaw, writeRaw, deleteFile, listDir), so a page that reads and writes an adapter
 * can be given the store unchanged.
 *
 *   records   path -> the fields this session has changed, each with a logical clock. A file never changed here is
 *             read from the base as it is.
 *   dirty     the paths changed since the last Save, from every window (one shared unsaved state).
 *   undo      the edits made in this window, step by step. Undo is itself an edit, so it syncs like any other.
 *
 * Merge rule. A JSON entity is merged field by field (top-level keys): each field keeps the value with the newest
 * clock, a Lamport timestamp with the window id as tiebreak, so two windows that have seen the same edits hold the
 * same value whatever order they arrived in. A text file (eg a profile's SVG) is one field. Whether the file exists
 * is one more field, so a delete and a later write also converge.
 *
 * Edits are entity-level: a write is compared with the value as it is now and only the fields that differ become an
 * edit (an op). Ops go to `onLocalOp` listeners (the sync layer sends them to the other windows) and arrive from
 * other windows through `applyRemote`.
 *
 * No DOM and no BroadcastChannel here: see bundleSync.js and session.js.
 */

import { NotFoundError, isNotFound } from '../editor/storageAdapter.js';

const isJsonPath = (path) => path.endsWith('.json');
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
/** Deep equality of JSON values, whatever the order of their keys. */
function same(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}
const NONE = Symbol('none');   // "no such file" in a merged read

/** Whether clock a = { t, w } is newer than clock b. */
export function newer(a, b) {
  if (!b) return true;
  return a.t > b.t || (a.t === b.t && a.w > b.w);
}

/** A short random id for a window. */
export function newWindowId() {
  const c = globalThis.crypto;
  return c?.randomUUID ? c.randomUUID() : `w-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

/**
 * @param {object} opts
 * @param {object} opts.base - the storage adapter the bundle is read from and saved to
 * @param {string} [opts.windowId]
 * @param {number} [opts.undoLimit]
 */
export function createBundleStore({ base, windowId = newWindowId(), undoLimit = 100 } = {}) {
  if (!base) throw new Error('A bundle store needs a base adapter');

  /** @type {Map<string, { exists: object|null, raw: object|null, fields: Map<string, object> }>} */
  const records = new Map();
  /** @type {Map<string, Map<string, number>>} path -> window -> the newest op seq from that window not yet saved */
  const dirty = new Map();
  /** @type {Map<string, number>} window -> the newest op seq applied here */
  const applied = new Map();
  let lamport = 0;
  let seq = 0;

  let undoStack = [];        // steps: Map<path, { before, after }>, whole values (object, text or null)
  let redoStack = [];
  let fresh = true;

  const localListeners = new Set();
  const changeListeners = new Set();
  const emitChange = (paths, origin) => { for (const fn of changeListeners) fn({ paths, origin }); };

  const recordOf = (path) => {
    let r = records.get(path);
    if (!r) { r = { exists: null, raw: null, fields: new Map() }; records.set(path, r); }
    return r;
  };

  // ── base reads ──────────────────────────────────────────────────────────────
  async function baseJson(path) {
    try { return await base.readJson(path); } catch (err) { if (isNotFound(err)) return NONE; throw err; }
  }
  async function baseRaw(path) {
    try { return await base.readRaw(path); } catch (err) { if (isNotFound(err)) return NONE; throw err; }
  }

  // ── merged values (synchronous once the base value is known) ────────────────
  /** The fields of a JSON entity as merged, ignoring whether it exists. */
  function liveFields(path, baseVal) {
    const obj = baseVal === NONE || baseVal === null || typeof baseVal !== 'object' ? {} : clone(baseVal);
    const r = records.get(path);
    if (r) for (const [k, f] of r.fields) { if (f.del) delete obj[k]; else obj[k] = clone(f.v); }
    return obj;
  }
  function existsNow(path, baseVal) {
    const r = records.get(path);
    if (r?.exists) return r.exists.v === true;
    if (baseVal !== NONE) return true;
    return !!r && ([...r.fields.values()].some((f) => !f.del) || (r.raw && !r.raw.del));
  }
  function mergedJson(path, baseVal) { return existsNow(path, baseVal) ? liveFields(path, baseVal) : NONE; }
  function mergedRaw(path, baseVal) {
    if (!existsNow(path, baseVal)) return NONE;
    const r = records.get(path);
    if (r?.raw) return r.raw.del ? NONE : r.raw.v;
    return baseVal;
  }

  // ── ops ─────────────────────────────────────────────────────────────────────
  /**
   * Apply an op: { w, seq, t, path, exists?, raw?: { v } | { del }, fields?: { key: { v } | { del } } }.
   * Each part is taken only when its clock is newer than what is held.
   */
  function applyOp(op) {
    lamport = Math.max(lamport, op.t);
    const clock = { t: op.t, w: op.w };
    const r = recordOf(op.path);
    if (op.exists !== undefined && newer(clock, r.exists)) r.exists = { ...clock, v: op.exists };
    if (op.raw && newer(clock, r.raw)) r.raw = { ...clock, ...(op.raw.del ? { del: true } : { v: op.raw.v }) };
    for (const [k, f] of Object.entries(op.fields ?? {})) {
      if (newer(clock, r.fields.get(k))) r.fields.set(k, { ...clock, ...(f.del ? { del: true } : { v: clone(f.v) }) });
    }
    let byWindow = dirty.get(op.path);
    if (!byWindow) { byWindow = new Map(); dirty.set(op.path, byWindow); }
    byWindow.set(op.w, Math.max(byWindow.get(op.w) ?? 0, op.seq));
    applied.set(op.w, Math.max(applied.get(op.w) ?? 0, op.seq));
  }

  function makeOp(path, parts) {
    seq++;
    lamport++;
    return { w: windowId, seq, t: lamport, path, ...parts };
  }

  function recordUndo(path, before, after) {
    if (same(before, after)) return;
    if (fresh || undoStack.length === 0) {
      undoStack.push(new Map()); fresh = false;
      if (undoStack.length > undoLimit) undoStack.shift();
    }
    const step = undoStack.at(-1);
    const seen = step.get(path);
    if (seen) seen.after = after; else step.set(path, { before, after });
    if (seen && same(seen.before, seen.after)) step.delete(path);
    if (step.size === 0) { undoStack.pop(); fresh = true; }
    redoStack = [];
  }

  function commitLocal(op, undo) {
    applyOp(op);
    if (undo) recordUndo(op.path, undo.before, undo.after);
    for (const fn of localListeners) fn(op);
    emitChange([op.path], 'local');
  }

  /** The op that turns `cur` (merged fields) into `next` (an object, or NONE to delete). Null when nothing changes. */
  function jsonDiff(path, baseVal, next) {
    const was = existsNow(path, baseVal);
    const live = liveFields(path, baseVal);
    const parts = { fields: {} };
    if (next === NONE) {
      if (!was) return null;
      parts.exists = false;
      for (const k of Object.keys(live)) parts.fields[k] = { del: true };
      return parts;
    }
    if (!was) parts.exists = true;
    for (const [k, v] of Object.entries(next)) if (!same(live[k], v)) parts.fields[k] = { v };
    for (const k of Object.keys(live)) if (!(k in next)) parts.fields[k] = { del: true };
    if (parts.exists === undefined && Object.keys(parts.fields).length === 0) return null;
    return parts;
  }

  function rawDiff(path, baseVal, next) {
    const cur = mergedRaw(path, baseVal);
    if (cur === next) return null;
    if (next === NONE) return { exists: false, raw: { del: true } };
    return { ...(cur === NONE ? { exists: true } : {}), raw: { v: next } };
  }

  const toUndoValue = (v) => (v === NONE ? null : v);

  async function setJson(path, next, { undo = true } = {}) {
    const baseVal = await baseJson(path);
    const before = mergedJson(path, baseVal);
    const parts = jsonDiff(path, baseVal, next);
    if (!parts) return false;
    commitLocal(makeOp(path, parts), undo && { before: toUndoValue(before), after: toUndoValue(next) });
    return true;
  }

  async function setRaw(path, next, { undo = true } = {}) {
    const baseVal = await baseRaw(path);
    const before = mergedRaw(path, baseVal);
    const parts = rawDiff(path, baseVal, next);
    if (!parts) return false;
    commitLocal(makeOp(path, parts), undo && { before: toUndoValue(before), after: toUndoValue(next) });
    return true;
  }

  /**
   * Put back `target` where the entity still holds `expected`, field by field: a field another window has changed
   * since is left as it is. Values are objects (JSON), text, or null for "no file". Returns whether anything changed.
   */
  async function revert(path, target, expected, { undo = false } = {}) {
    if (!isJsonPath(path) || (typeof target === 'string') || (typeof expected === 'string')) {
      const parse = (v) => (typeof v === 'string' && isJsonPath(path) ? safeParse(v) : v);
      const t = parse(target), e = parse(expected);
      if (isJsonPath(path) && (t === undefined || e === undefined)) return revertRaw(path, target, expected, undo);
      if (isJsonPath(path)) return revertJson(path, t, e, undo);
      return revertRaw(path, target, expected, undo);
    }
    return revertJson(path, target, expected, undo);
  }

  async function revertRaw(path, target, expected, undo) {
    const baseVal = await baseRaw(path);
    const cur = toUndoValue(mergedRaw(path, baseVal));
    if (cur !== expected) return false;
    const next = target === null ? NONE : target;
    const parts = rawDiff(path, baseVal, next);
    if (!parts) return false;
    commitLocal(makeOp(path, parts), undo && { before: cur, after: target });
    return true;
  }

  async function revertJson(path, target, expected, undo) {
    const baseVal = await baseJson(path);
    const was = existsNow(path, baseVal);
    const live = liveFields(path, baseVal);
    const before = toUndoValue(mergedJson(path, baseVal));
    const parts = { fields: {} };
    if (target === null) {
      // a delete is undone or redone only when the entity is still as it was left
      if (!was || expected === null || !same(before, expected)) return false;
      parts.exists = false;
      for (const k of Object.keys(live)) parts.fields[k] = { del: true };
    } else {
      if (!was) parts.exists = true;
      const exp = expected ?? {};
      for (const k of new Set([...Object.keys(target), ...Object.keys(exp)])) {
        if (!was) { if (k in target) parts.fields[k] = { v: target[k] }; continue; }   // made again whole
        if (same(target[k], exp[k])) continue;
        if (!same(live[k], exp[k])) continue;        // changed elsewhere since: keep that edit
        parts.fields[k] = k in target ? { v: target[k] } : { del: true };
      }
      if (parts.exists === undefined && Object.keys(parts.fields).length === 0) return false;
    }
    commitLocal(makeOp(path, parts), undo && { before, after: target });
    return true;
  }

  // ── listing ────────────────────────────────────────────────────────────────
  async function listDir(dir) {
    const prefix = dir.endsWith('/') ? dir : `${dir}/`;
    const names = new Set(await base.listDir(dir.replace(/\/$/, '')));
    for (const [path, r] of records) {
      if (!path.startsWith(prefix)) continue;
      const name = path.slice(prefix.length);
      if (name.includes('/')) continue;
      if (r.exists?.v === false) names.delete(name);
      else if (r.exists?.v === true) names.add(name);
    }
    return [...names];
  }

  // ── save ───────────────────────────────────────────────────────────────────
  /** The newest op seq applied from each window, as a plain object. */
  const vector = () => Object.fromEntries(applied);

  /**
   * Write every unsaved change (from every window) to the base, through its own write functions. Dirty state is not
   * cleared here: see markSaved, so that a cancelled archive save leaves the changes unsaved.
   * @param {string[]} [only] - write only these paths (a peer mirroring a save into its own memory copy)
   * @returns {Promise<{ vector: object, paths: string[] }>}
   */
  async function flush(only = null) {
    const vec = vector();
    const paths = only ?? [...dirty.keys()];
    for (const path of paths) {
      if (isJsonPath(path)) {
        const v = mergedJson(path, await baseJson(path));
        if (v === NONE) await deleteBase(path); else await base.writeJson(path, v);
      } else {
        const v = mergedRaw(path, await baseRaw(path));
        if (v === NONE) await deleteBase(path); else await base.writeRaw(path, v);
      }
    }
    return { vector: vec, paths };
  }
  async function deleteBase(path) {
    try { await base.deleteFile(path); } catch (err) { if (!isNotFound(err)) throw err; }
  }

  /** Clear the dirty state covered by a save: what each window had sent up to `vec` when the save began. */
  function markSaved(vec) {
    const cleared = [];
    for (const [path, byWindow] of dirty) {
      for (const [w, s] of byWindow) if (s <= (vec[w] ?? 0)) byWindow.delete(w);
      if (byWindow.size === 0) { dirty.delete(path); cleared.push(path); }
    }
    if (cleared.length) emitChange(cleared, 'saved');
  }

  // ── undo ───────────────────────────────────────────────────────────────────
  async function runStep(step, kind) {
    const entries = kind === 'undo' ? [...step].reverse() : [...step];
    const changed = [];
    for (const [path, { before, after }] of entries) {
      const ok = kind === 'undo' ? await revert(path, before, after) : await revert(path, after, before);
      if (ok) changed.push(path);
    }
    fresh = true;
    return changed;
  }

  const store = {
    windowId,
    base,
    get type() { return base.type; },
    get name() { return base.name; },
    get dirHandle() { return base.dirHandle; },

    /**
     * For a bundle held in memory: its files as they are now (unsaved edits included), path -> text, read-only and
     * synchronous, like MemoryAdapter._map. For headless checks and bug reports; pages use the adapter functions.
     */
    get _map() {
      const files = base._map;
      if (!files) return undefined;
      const text = (path) => {
        const raw = files.get(path);
        if (isJsonPath(path)) {
          const parsed = raw === undefined ? NONE : safeParse(raw);
          if (parsed === undefined) return raw;   // a file that does not parse is shown as it is
          const v = mergedJson(path, parsed);
          return v === NONE ? undefined : JSON.stringify(v, null, 2);
        }
        const v = mergedRaw(path, raw === undefined ? NONE : raw);
        return v === NONE ? undefined : v;
      };
      const paths = () => [...new Set([...files.keys(), ...records.keys()])].filter((p) => text(p) !== undefined);
      return {
        get: text,
        has: (path) => text(path) !== undefined,
        keys: () => paths()[Symbol.iterator](),
        values: () => paths().map(text)[Symbol.iterator](),
        entries: () => paths().map((p) => [p, text(p)])[Symbol.iterator](),
        forEach: (fn) => { for (const p of paths()) fn(text(p), p); },
        get size() { return paths().length; },
        [Symbol.iterator]() { return this.entries(); },
      };
    },

    // adapter interface
    async readJson(path) {
      const v = mergedJson(path, await baseJson(path));
      if (v === NONE) throw new NotFoundError(path);
      return v;
    },
    async readRaw(path) {
      if (isJsonPath(path)) {
        const v = mergedJson(path, await baseJson(path));
        if (v === NONE) throw new NotFoundError(path);
        return JSON.stringify(v, null, 2);
      }
      const v = mergedRaw(path, await baseRaw(path));
      if (v === NONE) throw new NotFoundError(path);
      return v;
    },
    async writeJson(path, data) { await setJson(path, clone(data)); },
    async writeRaw(path, text) {
      if (isJsonPath(path)) {
        const parsed = safeParse(text);
        if (parsed !== undefined) { await setJson(path, parsed); return; }
      }
      await setRaw(path, String(text));
    },
    async deleteFile(path) {
      if (isJsonPath(path)) await setJson(path, NONE); else await setRaw(path, NONE);
    },
    listDir,
    revert,

    // sync
    applyRemote(op) {
      if (op.w === windowId) return;
      applyOp(op);
      emitChange([op.path], 'remote');
    },
    onLocalOp(fn) { localListeners.add(fn); return () => localListeners.delete(fn); },
    onChange(fn) { changeListeners.add(fn); return () => changeListeners.delete(fn); },

    /** Everything a joining window needs, structured-clone safe: the records, the unsaved state and the clocks. */
    snapshot() {
      return {
        lamport,
        applied: [...applied],
        dirty: [...dirty].map(([path, m]) => [path, [...m]]),
        records: [...records].map(([path, r]) => [path, { exists: r.exists, raw: r.raw, fields: [...r.fields] }]),
      };
    },
    /** Take a peer's snapshot (on join, before any edit is made here). */
    loadSnapshot(snap) {
      lamport = Math.max(lamport, snap.lamport ?? 0);
      for (const [w, s] of snap.applied ?? []) applied.set(w, Math.max(applied.get(w) ?? 0, s));
      for (const [path, m] of snap.dirty ?? []) dirty.set(path, new Map(m));
      for (const [path, r] of snap.records ?? []) {
        records.set(path, { exists: r.exists ?? null, raw: r.raw ?? null, fields: new Map(r.fields ?? []) });
      }
      emitChange((snap.records ?? []).map(([p]) => p), 'remote');
    },

    // unsaved state and save
    isDirty: () => dirty.size > 0,
    dirtyPaths: () => [...dirty.keys()],
    isPathDirty: (path) => dirty.has(path),
    vector,
    flush,
    markSaved,

    // undo, this window only
    /** A new user gesture: the edits that follow are one undo step. */
    begin() { fresh = true; },
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    async undo() {
      const step = undoStack.pop();
      if (!step) return null;
      redoStack.push(step);
      return runStep(step, 'undo');
    },
    async redo() {
      const step = redoStack.pop();
      if (!step) return null;
      undoStack.push(step);
      return runStep(step, 'redo');
    },
    clearUndo() { undoStack = []; redoStack = []; fresh = true; },
  };
  return store;
}

function safeParse(text) { try { return JSON.parse(text); } catch { return undefined; } }
