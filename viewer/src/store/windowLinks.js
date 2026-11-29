/**
 * windowLinks.js — How the model editor and the workspace find, open and talk to each other on a session (#226).
 *
 * Two windows on one bundle: the model editor (editor.html) and the workspace (workspace.html). There is one workspace
 * per session; a jump from the model editor brings it forward and switches it to the item instead of opening another.
 *
 * Messages, sent with session.sync.send(name, payload) (store/bundleSync.js, type 'app'):
 *
 *   presence-hello { role }            a window joining the session says what it is; the others answer
 *   presence-here  { role }            the answer: "a <role> window is on this session"
 *   presence-bye   { role }            the window is closing
 *   workspace-open { kind, id, mode, action }  the workspace selects this item (kind 'profile' or 'detail', mode 'edit'
 *                                      or 'review') and comes forward; action 'new' (kind 'detail', no id) starts its
 *                                      New detail dialog (#227)
 *   model-show     { kind, id }        the model editor shows where an item is used (a profile: highlights and frames
 *                                      every element of it) and comes forward
 *   model-shown    { kind, id, count } its answer: how many elements it highlighted
 *   focus-junction { junctionId }      the model editor moves its camera to a junction (from #223)
 *
 * Window names: each window names itself `oebf-<role>-<session>`, so window.open('', name) from the other one finds it
 * (see openOrReuse). A window that cannot be found by name (opened by hand on the session URL) still gets the message.
 */

export const MSG = Object.freeze({
  HELLO: 'presence-hello',
  HERE: 'presence-here',
  BYE: 'presence-bye',
  WORKSPACE_OPEN: 'workspace-open',
  MODEL_SHOW: 'model-show',
  MODEL_SHOWN: 'model-shown',
  FOCUS_JUNCTION: 'focus-junction',
});

export const ROLES = Object.freeze({ MODEL: 'model', WORKSPACE: 'workspace' });

/** The page each role runs in. */
export const ROLE_PAGE = Object.freeze({ model: 'editor.html', workspace: 'workspace.html' });

/** The window name of a role on a session. */
export function windowName(role, sessionId) {
  return `oebf-${role}-${sessionId}`;
}

/**
 * Which other windows are on the session, by role. Announces this window when made, answers others' hellos and
 * forgets a window when it says goodbye.
 *
 * @param {{ send: Function, on: Function }} sync - session.sync
 * @param {string} role - this window's role
 * @returns {{ has: (role: string) => boolean, count: (role: string) => number, close: () => void }}
 */
export function createPresence(sync, role) {
  const peers = new Map();   // windowId → role
  const offs = [
    sync.on(MSG.HELLO, (p, from) => { if (p?.role) peers.set(from, p.role); sync.send(MSG.HERE, { role }); }),
    sync.on(MSG.HERE, (p, from) => { if (p?.role) peers.set(from, p.role); }),
    sync.on(MSG.BYE, (p, from) => { peers.delete(from); }),
  ];
  sync.send(MSG.HELLO, { role });
  let closed = false;
  return {
    has: (r) => [...peers.values()].includes(r),
    count: (r) => [...peers.values()].filter((x) => x === r).length,
    close() {
      if (closed) return;
      closed = true;
      try { sync.send(MSG.BYE, { role }); } catch { /* the channel is already closed */ }
      for (const off of offs) off();
    },
  };
}

/**
 * Bring forward the window called `name` and tell it what to show, or open it on `url` if there is none.
 *
 * window.open('', name) finds a window of that name without navigating it, and brings it forward (where the browser
 * allows a page to). Where there is none it opens a blank one, which is then sent to `url` — unless the session says
 * a window of that role is open (one the name cannot reach, eg opened by hand on the URL): then the blank one is closed
 * and the message alone switches the other.
 *
 * @param {object} opts
 * @param {Window} opts.windowRef - the window opening it (this page's)
 * @param {string} opts.name - windowName(role, session)
 * @param {string} opts.url - the page on the session with the item in its query
 * @param {string} opts.page - the page a found window must be on (eg 'workspace.html'); on another it is sent to `url`
 * @param {boolean} [opts.known] - the session has a window of this role (createPresence().has)
 * @param {() => void} opts.message - tells the window what to show (a session message)
 * @returns {'reused'|'messaged'|'opened'|'blocked'}
 */
export function openOrReuse({ windowRef, name, url, page, known = false, message }) {
  let w = null;
  try { w = windowRef.open('', name); } catch { w = null; }
  if (!w) {
    // a pop-up blocker: the message still reaches a window the session knows
    if (known) { message(); return 'messaged'; }
    return 'blocked';
  }
  let href = null;
  try { href = w.location.href; } catch { href = null; }
  const blank = !href || href === 'about:blank';
  if (!blank && pathOf(href).endsWith(page)) {
    message();
    try { w.focus(); } catch { /* not allowed */ }
    return 'reused';
  }
  if (blank && known) {
    try { w.close(); } catch { /* not allowed */ }
    message();
    return 'messaged';
  }
  w.location.href = url;
  return 'opened';
}

const pathOf = (href) => { try { return new URL(href).pathname; } catch { return String(href).split('?')[0]; } };

/**
 * Step through a detail's usages (usagesOf, detail-axo/detailAxo.js) one at a time: Show in model on a detail.
 * Pure: the index wraps at both ends.
 */
export function createUsageStepper(usages = []) {
  let i = usages.length ? 0 : -1;
  return {
    get list() { return usages; },
    get index() { return i; },
    current: () => (i >= 0 ? usages[i] : null),
    next() { if (usages.length) i = (i + 1) % usages.length; return i >= 0 ? usages[i] : null; },
    previous() { if (usages.length) i = (i - 1 + usages.length) % usages.length; return i >= 0 ? usages[i] : null; },
    go(index) { if (index >= 0 && index < usages.length) i = index; return i >= 0 ? usages[i] : null; },
  };
}
