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

/** Why a join gave up: no window answered. */
export const NO_PEER_MESSAGE = 'No other window has this bundle open any more, so it could not be shared with this one. '
  + 'Open the bundle again (Open, or a starter on the launch page).';

/**
 * Join a session: ask the other windows for the state and wait for the first answer. Ops that arrive before it are
 * kept and returned, to apply once the store is built.
 *
 * The ask ('hello') is sent again when no answer comes, up to `attempts` times, each wait twice the last (#240). A
 * window opened from another shares its event loop (same origin, with an opener), so a long task in either (a page
 * loading, a frame drawn with software WebGL) holds back both the answer and the timer. A wait whose timer fires well
 * after it was due was held back, not unanswered: it asks again without counting the attempt. `maxWaitMs` caps the
 * whole join however held back it is.
 *
 * @param {{ postMessage: Function, addEventListener: Function, removeEventListener: Function }} channel
 * @param {object} opts
 * @param {string} opts.windowId
 * @param {number} [opts.timeoutMs] - the first wait for an answer; each later one is twice as long
 * @param {number} [opts.attempts] - how many times to ask before giving up
 * @param {number} [opts.lateMs] - a timer this late was held back by a long task (the wait is not counted)
 * @param {number} [opts.maxWaitMs] - give up after this long in any case
 * @param {(attempt: number, attempts: number) => void} [opts.onRetry] - called before asking again (eg for a status)
 * @param {(stage: 'hello'|'snapshot', detail: string) => void} [opts.onStage] - each ask sent and the answer received,
 *   for timing the join (joinTiming.js)
 * @param {{ now?: () => number, setTimer?: Function, clearTimer?: Function }} [opts.clock] - for tests
 * @returns {Promise<{ snapshot: object, base: object, from: string, early: object[], attempts: number }>}
 */
export function requestSnapshot(channel, {
  windowId, timeoutMs = 2000, attempts = 3, lateMs = 1000, maxWaitMs = 60_000, onRetry = null, onStage = null, clock = {},
}) {
  const now = clock.now ?? (() => Date.now());
  const setTimer = clock.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = clock.clearTimer ?? ((id) => clearTimeout(id));
  return new Promise((resolve, reject) => {
    const early = [];
    const startedAt = now();
    let attempt = 1;
    let wait = timeoutMs;
    let timer = null;
    let done = false;
    const finish = () => { done = true; clearTimer(timer); channel.removeEventListener('message', onMessage); };
    const onMessage = (e) => {
      const m = e.data;
      if (done) return;
      if (m?.type === 'op') { early.push(m.op); return; }
      if (m?.type !== 'snapshot' || m.to !== windowId) return;
      finish();
      onStage?.('snapshot', `from ${m.from}, attempt ${attempt}`);
      resolve({ snapshot: m.snapshot, base: m.base, from: m.from, early, attempts: attempt });
    };
    const ask = () => {
      const due = now() + wait;
      timer = setTimer(() => {
        if (done) return;
        const late = now() - due > lateMs;
        if (now() - startedAt >= maxWaitMs || (!late && attempt >= attempts)) {
          finish();
          reject(new Error(NO_PEER_MESSAGE));
          return;
        }
        if (!late) { attempt++; wait *= 2; onRetry?.(attempt, attempts); }
        ask();
      }, wait);
      try { channel.postMessage({ type: 'hello', from: windowId }); onStage?.('hello', `attempt ${attempt}`); }
      catch (err) { finish(); reject(err); }
    };
    channel.addEventListener('message', onMessage);
    ask();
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
