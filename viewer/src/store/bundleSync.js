/**
 * bundleSync.js — Live sync of a bundle store between windows (#223).
 *
 * Every window with the bundle open joins one channel (a BroadcastChannel named after the session, see session.js).
 * The channel is passed in, so tests use a fake. Messages:
 *
 *   { type: 'op', op }                          an edit made in the sender's window (bundleStore op)
 *   { type: 'hello', from }                     a window joining: asks for the state
 *   { type: 'snapshot', to, from, snapshot, base }   the answer: the store's records and unsaved state, and how to
 *                                               read the bundle (see session.js describeBase)
 *   { type: 'saved', from, vector, paths }      the sender wrote every unsaved change up to `vector`
 *   { type: 'app', from, name, payload }        anything else a page wants to tell the others (eg show a junction)
 *
 * BroadcastChannel delivers each sender's messages in order and never to the sender, so a window applies another's
 * ops in the order they were made; the store's clocks make the result the same in every window regardless.
 */

/**
 * Join a session: ask the other windows for the state and wait for the first answer. Ops that arrive before it are
 * kept and returned, to apply once the store is built.
 *
 * @param {{ postMessage: Function, addEventListener: Function, removeEventListener: Function }} channel
 * @param {{ windowId: string, timeoutMs?: number }} opts
 * @returns {Promise<{ snapshot: object, base: object, early: object[] }>}
 */
export function requestSnapshot(channel, { windowId, timeoutMs = 4000 }) {
  return new Promise((resolve, reject) => {
    const early = [];
    let timer = null;
    const onMessage = (e) => {
      const m = e.data;
      if (m?.type === 'op') { early.push(m.op); return; }
      if (m?.type !== 'snapshot' || m.to !== windowId) return;
      channel.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve({ snapshot: m.snapshot, base: m.base, from: m.from, early });
    };
    channel.addEventListener('message', onMessage);
    timer = setTimeout(() => {
      channel.removeEventListener('message', onMessage);
      reject(new Error('No other window has this bundle open any more. Open the bundle again.'));
    }, timeoutMs);
    channel.postMessage({ type: 'hello', from: windowId });
  });
}

/**
 * Connect a store to a channel: send its edits, apply the others', answer joining windows and share saves.
 *
 * @param {object} opts
 * @param {object} opts.store - from createBundleStore
 * @param {object} opts.channel
 * @param {() => object} opts.describeBase - how a joining window reads the bundle (structured-clone safe)
 * @param {(paths: string[]) => Promise<void>} [opts.mirrorSave] - a peer's save: write these paths to this window's
 *   own copy (memory bundles keep one copy per window)
 * @param {object[]} [opts.early] - ops that arrived while joining
 */
export function createBundleSync({ store, channel, describeBase, mirrorSave = null, early = [] }) {
  const windowId = store.windowId;
  const appListeners = new Map();
  const savedListeners = new Set();
  let closed = false;

  const post = (msg) => { if (!closed) channel.postMessage(msg); };

  const offLocal = store.onLocalOp((op) => post({ type: 'op', op }));

  /** Answer a joining window. A base that cannot be cloned (a folder handle in a browser that cannot send one) goes
   * without it: the joining window then asks the window that opened it (session.js). */
  function answer(to) {
    const msg = { type: 'snapshot', to, from: windowId, snapshot: store.snapshot(), base: describeBase() };
    try { post(msg); } catch (err) {
      if (err?.name !== 'DataCloneError') throw err;
      post({ ...msg, base: { ...msg.base, handle: null, handleUnsent: true } });
    }
  }

  const onMessage = async (e) => {
    const m = e.data;
    if (!m || closed) return;
    if (m.type === 'op') store.applyRemote(m.op);
    else if (m.type === 'hello' && m.from !== windowId) answer(m.from);
    else if (m.type === 'saved' && m.from !== windowId) {
      if (mirrorSave) { try { await mirrorSave(m.paths); } catch (err) { console.error('[OEBF] mirror save', err); } }
      store.markSaved(m.vector);
      for (const fn of savedListeners) fn(m);
    } else if (m.type === 'app' && m.from !== windowId) {
      for (const fn of appListeners.get(m.name) ?? []) fn(m.payload, m.from);
    }
  };
  channel.addEventListener('message', onMessage);
  for (const op of early) store.applyRemote(op);

  return {
    windowId,
    /**
     * Shared Save: write every unsaved change, from every window, to the base. `commit` runs after the files are
     * written (eg the archive picker of a memory bundle) and may return false to leave the changes unsaved.
     * @returns {Promise<{ paths: string[], committed: boolean }>}
     */
    async save(commit = null) {
      const { vector, paths } = await store.flush();
      const ok = commit ? (await commit()) !== false : true;
      if (!ok) return { paths, committed: false };
      store.markSaved(vector);
      post({ type: 'saved', from: windowId, vector, paths });
      return { paths, committed: true };
    },
    /** Tell the other windows something (not an edit). */
    send(name, payload) { post({ type: 'app', from: windowId, name, payload }); },
    on(name, fn) {
      if (!appListeners.has(name)) appListeners.set(name, new Set());
      appListeners.get(name).add(fn);
      return () => appListeners.get(name).delete(fn);
    },
    onSaved(fn) { savedListeners.add(fn); return () => savedListeners.delete(fn); },
    close() {
      if (closed) return;
      closed = true;
      offLocal();
      channel.removeEventListener('message', onMessage);
      channel.close?.();
    },
  };
}

/**
 * A pair of in-process channels for tests and for windows in one page: what one posts the others receive, as
 * BroadcastChannel does (never the sender, asynchronously, structured-cloned).
 */
export function createFakeChannelHub() {
  const members = new Set();
  return {
    channel() {
      const listeners = new Set();
      const ch = {
        postMessage(data) {
          const copy = structuredClone(data);
          for (const other of members) {
            if (other === ch) continue;
            queueMicrotask(() => { for (const fn of other._listeners) fn({ data: copy }); });
          }
        },
        addEventListener(type, fn) { if (type === 'message') listeners.add(fn); },
        removeEventListener(type, fn) { listeners.delete(fn); },
        close() { members.delete(ch); },
        _listeners: listeners,
      };
      members.add(ch);
      return ch;
    },
  };
}
