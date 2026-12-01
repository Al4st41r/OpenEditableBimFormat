/**
 * session.js — A bundle open in one or more windows: the store, its sync channel, and how pages open one another.
 *
 * The one handoff route between the pages (#223). A page that opens a bundle hosts a session on it; a page it opens
 * (or any page given the URL) joins with ?session=<id> and is sent the state by a window that has it:
 *
 *   hostSession(adapter)          the bundle this window opened (a folder, an archive, a blank bundle, the live copy,
 *                                 a served example)
 *   joinSession(id)               the bundle another window has open
 *   sessionUrl(page, id, params)  the URL that opens `page` on the session
 *
 * How a joining window reads the bundle (describeBase / baseFromDescriptor):
 *   fsa     the folder handle itself. Chromium sends a FileSystemDirectoryHandle over BroadcastChannel (checked in
 *           Chromium 1234, #223). Where a browser cannot, the handle is asked for from the opener by postMessage.
 *   server  the live copy's URL
 *   http    a served example's URL (read-only; edits stay in the windows)
 *   memory  a copy of the files (an archive or a blank bundle has no file on disk until Save writes an .oebfz)
 */

import { FsaAdapter, MemoryAdapter, ServerAdapter } from '../editor/storageAdapter.js';
import { HttpAdapter } from '../detail-editor/httpAdapter.js';
import { createBundleStore, newWindowId } from './bundleStore.js';
import { createBundleSync, requestSnapshot } from './bundleSync.js';

export const SESSION_PARAM = 'session';
const CHANNEL_PREFIX = 'oebf-bundle:';
const HANDLE_REQUEST = 'oebf-session-handle-request';
const HANDLE_REPLY = 'oebf-session-handle';

const defaultChannel = (id) => new BroadcastChannel(CHANNEL_PREFIX + id);

/** A new session id. */
export function newSessionId() { return newWindowId(); }

/** The session id in this page's URL, or null. */
export function sessionIdFromUrl(search = globalThis.location?.search ?? '') {
  const id = new URLSearchParams(search).get(SESSION_PARAM);
  return id && /^[A-Za-z0-9-]{4,80}$/.test(id) ? id : null;
}

/** `page` (eg 'detail-editor.html') opened on a session, with other query parameters. */
export function sessionUrl(page, sessionId, params = {}) {
  const q = new URLSearchParams({ [SESSION_PARAM]: sessionId });
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, v);
  return `${page}?${q}`;
}

/** How another window reads the base adapter: structured-clone data. */
export function describeBase(adapter) {
  const name = adapter.name;
  if (adapter.type === 'fsa') return { kind: 'fsa', name, handle: adapter.dirHandle };
  if (adapter.type === 'server') return { kind: 'server', name, base: adapter.base };
  if (adapter.type === 'http') {
    return { kind: 'http', name, base: adapter.base, profileNames: adapter._profileNames ?? [], symbolNames: adapter._symbolNames ?? [], files: new Map(adapter._map) };
  }
  if (adapter._map) return { kind: 'memory', name, files: new Map(adapter._map) };
  throw new Error(`A ${adapter.type ?? 'unknown'} bundle cannot be shared with another window`);
}

/** The base adapter for a descriptor from describeBase. */
export function baseFromDescriptor(d) {
  if (d.kind === 'fsa') {
    if (!d.handle) throw new Error('The folder could not be passed to this window');
    return new FsaAdapter(d.handle);
  }
  if (d.kind === 'server') return new ServerAdapter(d.base, d.name);
  if (d.kind === 'http') {
    const a = new HttpAdapter(d.base, d.name, d.profileNames, d.symbolNames);
    for (const [k, v] of toMap(d.files)) a._map.set(k, v);
    return a;
  }
  if (d.kind === 'memory') return new MemoryAdapter(new Map(toMap(d.files)), d.name);
  throw new Error(`Unknown bundle kind "${d.kind}"`);
}
const toMap = (files) => (files instanceof Map ? files : new Map(Object.entries(files ?? {})));

/**
 * What Save does with a bundle of each kind (#229). Every window's Save and its note on the open bundle use this, so
 * the model editor and the workspace tell the same story about the same bundle.
 *   files    a folder or the live copy: Save writes the changes into it
 *   archive  a bundle in memory (an archive, a blank bundle): Save keeps it as an .oebfz
 *   windows  a served example: nothing is written; the changes stay in the open windows
 * @param {string} kind - the base adapter's type: 'fsa', 'server', 'memory' or 'http'
 * @returns {'files'|'archive'|'windows'}
 */
export function saveTarget(kind) {
  if (kind === 'fsa' || kind === 'server') return 'files';
  if (kind === 'memory') return 'archive';
  return 'windows';
}

/** The status after Save on a bundle that is never written (saveTarget 'windows'). Pages add how to keep the work. */
export const SAVED_IN_WINDOWS = 'Saved in the open windows only.';

/**
 * A line saying what Save does with the bundle open, for a page's status bar. Never says "Folder open" without a
 * folder (#229).
 * @param {string} kind - as saveTarget
 */
export function saveNote(kind) {
  if (kind === 'server') return 'Live copy on the server: changes are stored as you make them';
  if (kind === 'fsa') return 'Folder open: Save writes the changes from every window on this bundle into it';
  if (kind === 'memory') return 'In memory: Save writes the bundle as a .oebfz file, or Save to folder keeps working on it as files';
  return 'Served example: nothing is written to it. Changes stay in the open windows until they are closed';
}

/** A memory copy (an archive, a blank bundle, a served example's cache) keeps one copy per window. */
const keepsOwnCopy = (adapter) => adapter.type === 'memory' || adapter.type === 'http';

/**
 * Wire a store and its channel into a session object.
 * @returns {Session}
 */
function makeSession({ id, store, channel, early = [], windowRef }) {
  const base = store.base;
  const sync = createBundleSync({
    store, channel, early,
    describeBase: () => describeBase(base),
    mirrorSave: keepsOwnCopy(base) ? (paths) => store.flush(paths) : null,
  });

  // where this browser cannot send a folder handle over the channel, the window that opened another answers it here
  const onWindowMessage = (e) => {
    if (e.origin !== windowRef.location.origin || e.data?.type !== HANDLE_REQUEST || e.data.session !== id) return;
    if (base.type === 'fsa') e.source?.postMessage({ type: HANDLE_REPLY, session: id, handle: base.dirHandle }, e.origin);
  };
  windowRef?.addEventListener?.('message', onWindowMessage);

  // the live copy keeps every edit as it is made, as it did before the store (ServerAdapter)
  let autoSaving = null;
  const offAuto = base.type === 'server' ? store.onChange(({ origin }) => {
    if (origin !== 'local' || autoSaving) return;
    autoSaving = Promise.resolve().then(() => sync.save()).catch((err) => console.error('[OEBF] live save', err))
      .finally(() => { autoSaving = null; });
  }) : () => {};

  return {
    id,
    store,
    sync,
    /** The store, which is the storage adapter pages read and write. */
    adapter: store,
    get kind() { return base.type; },
    get name() { return base.name; },
    /** What Save does with this bundle: see saveTarget. */
    get saveTarget() { return saveTarget(base.type); },
    /**
     * Save every unsaved change from every window. A folder or the live copy is written in place. A memory bundle is
     * written to its copy and then, with `archive`, saved as an .oebfz (a cancelled picker leaves it unsaved);
     * without `archive` its changes stay unsaved (the .oebfz is the only file there is). A served example is never
     * written.
     * @returns {Promise<'saved'|'picker'|'download'|'cancelled'|'unsaved'>}
     */
    async save({ archive = false } = {}) {
      const target = saveTarget(base.type);
      if (target === 'windows') { await store.flush(); return 'unsaved'; }
      if (target === 'archive') {
        if (!archive) { await store.flush(); return 'unsaved'; }
        let how = null;
        const r = await sync.save(async () => { how = await base.saveOebfz(); return how !== 'cancelled'; });
        return r.committed ? how : 'cancelled';
      }
      await sync.save();
      return 'saved';
    },
    /** `page` opened on this session. */
    url(page, params) { return sessionUrl(page, id, params); },
    close() {
      offAuto();
      windowRef?.removeEventListener?.('message', onWindowMessage);
      sync.close();
    },
  };
}

/**
 * Host a session on a bundle this window opened.
 * @param {object} adapter - FsaAdapter, MemoryAdapter, ServerAdapter or HttpAdapter
 * @param {{ id?: string, channelFor?: (id: string) => object, windowRef?: Window }} [opts]
 */
export function hostSession(adapter, { id = newSessionId(), channelFor = defaultChannel, windowRef = globalThis.window } = {}) {
  const store = createBundleStore({ base: adapter });
  return makeSession({ id, store, channel: channelFor(id), windowRef });
}

/**
 * Join a session another window has open.
 * The other windows are asked for the bundle again if none answers, and the join fails with a message after the last
 * attempt (requestSnapshot, #240). `onRetry(attempt, attempts)` is called before each new attempt, for a status.
 * `timer` (joinTiming.js createJoinTimer) is given the stages: each ask, the answer, and the store built.
 *
 * @param {string} id
 * @param {{ channelFor?: (id: string) => object, windowRef?: Window, timeoutMs?: number, attempts?: number,
 *   onRetry?: (attempt: number, attempts: number) => void, clock?: object, timer?: object }} [opts]
 */
export async function joinSession(id, { channelFor = defaultChannel, windowRef = globalThis.window, timeoutMs, attempts, onRetry, clock, timer } = {}) {
  const windowId = newWindowId();
  const channel = channelFor(id);
  const onStage = timer ? (stage, detail) => timer.mark(stage, detail) : null;
  let answer;
  try { answer = await requestSnapshot(channel, { windowId, timeoutMs, attempts, onRetry, onStage, clock }); }
  catch (err) { channel.close?.(); timer?.finish('failed', err.message); throw err; }
  const desc = answer.base;
  try {
    if (desc.kind === 'fsa' && !desc.handle) {
      desc.handle = await handleFromOpener(id, windowRef);
      timer?.mark('handle');
    }
  } catch (err) { channel.close?.(); timer?.finish('failed', err.message); throw err; }
  const store = createBundleStore({ base: baseFromDescriptor(desc), windowId });
  store.loadSnapshot(answer.snapshot);
  timer?.mark('joined', desc.kind);
  return makeSession({ id, store, channel, early: answer.early, windowRef });
}

/** The status a joining page shows while it asks again (joinSession's onRetry). */
export function joinRetryText(attempt, attempts) {
  return `No answer yet from the window that has the bundle open. Asking again (${attempt} of ${attempts})…`;
}

/** Ask the opener for the folder handle by postMessage (the fallback where BroadcastChannel cannot carry one). */
function handleFromOpener(id, windowRef) {
  const opener = windowRef?.opener;
  if (!opener) return Promise.reject(new Error('The folder could not be passed to this window: open it from the window that has the folder open.'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { windowRef.removeEventListener('message', on); reject(new Error('The window that opened this one did not send the folder.')); }, 5000);
    function on(e) {
      if (e.source !== opener || e.data?.type !== HANDLE_REPLY || e.data.session !== id) return;
      clearTimeout(timer);
      windowRef.removeEventListener('message', on);
      resolve(e.data.handle);
    }
    windowRef.addEventListener('message', on);
    opener.postMessage({ type: HANDLE_REQUEST, session: id }, windowRef.location.origin);
  });
}

/**
 * Debounce store changes from other windows into one call, with every path that changed. Changes made here are left
 * out: the page made them and already shows them.
 * @returns {() => void} stop listening
 */
export function onRemoteChange(store, fn, delayMs = 60) {
  let paths = new Set();
  let timer = null;
  return store.onChange((e) => {
    if (e.origin !== 'remote') return;
    for (const p of e.paths) paths.add(p);
    clearTimeout(timer);
    timer = setTimeout(() => { const all = [...paths]; paths = new Set(); fn(all); }, delayMs);
  });
}
