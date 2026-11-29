import { describe, it, expect, vi } from 'vitest';
import { MemoryAdapter } from '../editor/storageAdapter.js';
import { createBundleStore } from './bundleStore.js';
import { createBundleSync, createFakeChannelHub } from './bundleSync.js';
import { MSG, ROLES, windowName, createPresence, openOrReuse, createUsageStepper } from './windowLinks.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Windows on one session, each with its own store and sync (as session.js wires them). */
function windows(...ids) {
  const hub = createFakeChannelHub();
  return ids.map((id) => {
    const store = createBundleStore({ base: new MemoryAdapter(new Map(), 'test'), windowId: id });
    return createBundleSync({ store, channel: hub.channel(), describeBase: () => ({ kind: 'memory', files: new Map() }) });
  });
}

describe('window names', () => {
  it('name a role on a session', () => {
    expect(windowName(ROLES.WORKSPACE, 'abc-123')).toBe('oebf-workspace-abc-123');
    expect(windowName(ROLES.MODEL, 'abc-123')).toBe('oebf-model-abc-123');
  });
});

describe('presence', () => {
  it('a window learns of the windows already there and of those that join after it, and forgets one that closes', async () => {
    const [model, ws, other] = windows('M', 'W', 'O');
    const pm = createPresence(model, ROLES.MODEL);
    await tick();
    expect(pm.has(ROLES.WORKSPACE)).toBe(false);
    const pw = createPresence(ws, ROLES.WORKSPACE);   // joins after: says hello, the model answers
    await tick(); await tick();
    expect(pm.has(ROLES.WORKSPACE)).toBe(true);
    expect(pw.has(ROLES.MODEL)).toBe(true);
    expect(pw.has(ROLES.WORKSPACE)).toBe(false);   // not itself
    const po = createPresence(other, ROLES.MODEL);
    await tick(); await tick();
    expect(pw.count(ROLES.MODEL)).toBe(2);
    pw.close();
    await tick();
    expect(pm.has(ROLES.WORKSPACE)).toBe(false);
    expect(po.has(ROLES.WORKSPACE)).toBe(false);
  });

  it('app messages reach the other windows: workspace-open, model-show and its answer', async () => {
    const [model, ws] = windows('M', 'W');
    const opened = vi.fn();
    const shown = vi.fn();
    ws.on(MSG.WORKSPACE_OPEN, opened);
    ws.on(MSG.MODEL_SHOWN, shown);
    model.on(MSG.MODEL_SHOW, (p) => model.send(MSG.MODEL_SHOWN, { ...p, count: 3 }));
    model.send(MSG.WORKSPACE_OPEN, { kind: 'detail', id: 'd1', mode: 'review' });
    ws.send(MSG.MODEL_SHOW, { kind: 'profile', id: 'p1' });
    await tick(); await tick();
    expect(opened).toHaveBeenCalledWith({ kind: 'detail', id: 'd1', mode: 'review' }, 'M');
    expect(shown).toHaveBeenCalledWith({ kind: 'profile', id: 'p1', count: 3 }, 'M');
  });
});

/** A window.open stand-in: named windows that exist, and blank ones it makes. */
function fakeOpener(existing = {}) {
  const made = [];
  return {
    made,
    open: vi.fn((url, name) => {
      if (existing[name]) return existing[name];
      const w = { location: { href: 'about:blank' }, close: vi.fn(), focus: vi.fn() };
      made.push(w);
      return w;
    }),
  };
}
const ws = (href) => ({ location: { href }, close: vi.fn(), focus: vi.fn() });
const URL_ = '/oebf/workspace.html?session=s1&detail=d1';

describe('openOrReuse', () => {
  it('a window of that name on the page is reused: the message switches it and it comes forward, nothing is navigated', () => {
    const existing = ws('http://h/oebf/workspace.html?session=s1&profile=p1');
    const opener = fakeOpener({ 'oebf-workspace-s1': existing });
    const message = vi.fn();
    expect(openOrReuse({ windowRef: opener, name: 'oebf-workspace-s1', url: URL_, page: 'workspace.html', message })).toBe('reused');
    expect(opener.open).toHaveBeenCalledWith('', 'oebf-workspace-s1');   // an empty URL never reloads it
    expect(message).toHaveBeenCalledOnce();
    expect(existing.focus).toHaveBeenCalled();
    expect(existing.location.href).toContain('profile=p1');
  });

  it('with none, the blank window opened by name is sent to the URL', () => {
    const opener = fakeOpener();
    const message = vi.fn();
    expect(openOrReuse({ windowRef: opener, name: 'n', url: URL_, page: 'workspace.html', message })).toBe('opened');
    expect(opener.made[0].location.href).toBe(URL_);
    expect(message).not.toHaveBeenCalled();
  });

  it('when the session knows one the name cannot reach, the blank window closes and the message switches the other', () => {
    const opener = fakeOpener();
    const message = vi.fn();
    expect(openOrReuse({ windowRef: opener, name: 'n', url: URL_, page: 'workspace.html', known: true, message })).toBe('messaged');
    expect(opener.made[0].close).toHaveBeenCalled();
    expect(message).toHaveBeenCalledOnce();
  });

  it('a window of that name on another page is sent to the URL', () => {
    const existing = ws('http://h/oebf/launch.html');
    const opener = fakeOpener({ n: existing });
    expect(openOrReuse({ windowRef: opener, name: 'n', url: URL_, page: 'workspace.html', message: vi.fn() })).toBe('opened');
    expect(existing.location.href).toBe(URL_);
  });

  it('a blocked pop-up: the message alone if the session has one, otherwise blocked', () => {
    const message = vi.fn();
    const blocked = { open: () => null };
    expect(openOrReuse({ windowRef: blocked, name: 'n', url: URL_, page: 'workspace.html', known: true, message })).toBe('messaged');
    expect(openOrReuse({ windowRef: blocked, name: 'n', url: URL_, page: 'workspace.html', known: false, message })).toBe('blocked');
    expect(message).toHaveBeenCalledOnce();
  });
});

describe('usage stepper', () => {
  it('steps through a detail\'s junctions, wrapping at both ends', () => {
    const st = createUsageStepper([{ id: 'j1' }, { id: 'j2' }, { id: 'j3' }]);
    expect(st.current().id).toBe('j1');
    expect(st.next().id).toBe('j2');
    expect(st.next().id).toBe('j3');
    expect(st.next().id).toBe('j1');
    expect(st.previous().id).toBe('j3');
    expect(st.go(1).id).toBe('j2');
    expect(st.go(9).id).toBe('j2');
    expect(st.index).toBe(1);
  });
  it('with no usages there is nothing to show', () => {
    const st = createUsageStepper([]);
    expect(st.current()).toBeNull();
    expect(st.next()).toBeNull();
    expect(st.index).toBe(-1);
  });
});
