/**
 * Joining a session when the answer is slow or never comes (#240): requestSnapshot asks again, does not count a wait
 * that a long task held back, and gives up with a message.
 */
import { describe, it, expect, vi } from 'vitest';
import { MemoryAdapter } from '../editor/storageAdapter.js';
import { createBundleStore } from './bundleStore.js';
import { createBundleSync, createFakeChannelHub, requestSnapshot, NO_PEER_MESSAGE } from './bundleSync.js';
import { hostSession, joinSession } from './session.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

/** A clock the test moves on by hand. `hold(ms)` moves the time on without running timers (a long task). */
function fakeClock() {
  let t = 0;
  let timers = [];
  let next = 1;
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = next++; timers.push({ id, at: t + ms, fn }); return id; },
    clearTimer: (id) => { timers = timers.filter((x) => x.id !== id); },
    hold(ms) { t += ms; },
    /** Move on `ms`, running each timer that falls due. */
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((x) => x !== due);
        t = Math.max(t, due.at);
        due.fn();
      }
      t = end;
    },
    /** Run the timers already due (the event loop catching up after a long task). */
    runDue() { this.advance(0); },
    get pending() { return timers.length; },
  };
}

/** A channel on the hub that records what it posts. */
function recorder(hub) {
  const ch = hub.channel();
  const sent = [];
  const post = ch.postMessage.bind(ch);
  ch.postMessage = (m) => { sent.push(m); post(m); };
  return { ch, sent };
}

function hostOn(hub, files = { 'model.json': '{}' }) {
  const store = createBundleStore({ base: new MemoryAdapter(new Map(Object.entries(files)), 'b') });
  return createBundleSync({ store, channel: hub.channel(), describeBase: () => ({ kind: 'memory', name: 'b', files: new Map() }) });
}

describe('requestSnapshot: retry and timeout (#240)', () => {
  it('asks again when the first ask is not answered (the host was not listening yet) and joins on the second', async () => {
    const hub = createFakeChannelHub();
    const clock = fakeClock();
    const { ch, sent } = recorder(hub);
    const onRetry = vi.fn();
    const joined = requestSnapshot(ch, { windowId: 'w-join', timeoutMs: 100, clock, onRetry });
    await settle();
    expect(sent.filter((m) => m.type === 'hello')).toHaveLength(1);
    const host = hostOn(hub);           // the window with the bundle starts listening after the first ask
    clock.advance(100);
    expect(onRetry).toHaveBeenCalledWith(2, 3);
    expect(sent.filter((m) => m.type === 'hello')).toHaveLength(2);
    await settle();
    const answer = await joined;
    expect(answer.from).toBe(host.windowId);
    expect(answer.attempts).toBe(2);
    expect(clock.pending).toBe(0);      // no timer left behind
    host.close();
  });

  it('gives up with a clear message after the last attempt, each wait twice the last', async () => {
    const hub = createFakeChannelHub();
    const clock = fakeClock();
    const { ch, sent } = recorder(hub);
    const onRetry = vi.fn();
    const joined = requestSnapshot(ch, { windowId: 'w', timeoutMs: 100, attempts: 3, clock, onRetry });
    const failed = expect(joined).rejects.toThrow(NO_PEER_MESSAGE);
    clock.advance(100);                 // attempt 2 asks
    clock.advance(199);
    expect(sent.filter((m) => m.type === 'hello')).toHaveLength(2);
    clock.advance(1);                   // 200 ms: attempt 3 asks
    expect(sent.filter((m) => m.type === 'hello')).toHaveLength(3);
    clock.advance(399);
    expect(clock.pending).toBe(1);
    clock.advance(1);                   // 400 ms: gives up
    await failed;
    expect(onRetry.mock.calls).toEqual([[2, 3], [3, 3]]);
    expect(clock.pending).toBe(0);
  });

  it('does not count a wait whose timer a long task held back: it asks again without spending the attempt', async () => {
    const hub = createFakeChannelHub();
    const clock = fakeClock();
    const { ch, sent } = recorder(hub);
    const onRetry = vi.fn();
    const joined = requestSnapshot(ch, { windowId: 'w-join', timeoutMs: 100, attempts: 1, lateMs: 50, clock, onRetry });
    // a frame drawn in software GL in the window that shares this event loop: 5 s pass, the timer is long overdue
    clock.hold(5000);
    clock.runDue();
    expect(onRetry).not.toHaveBeenCalled();
    expect(sent.filter((m) => m.type === 'hello')).toHaveLength(2);   // asked again, the attempt not spent
    const host = hostOn(hub);
    clock.advance(100);                 // on time: the one attempt is now spent and it gives up...
    await expect(joined).rejects.toThrow(NO_PEER_MESSAGE);
    host.close();
  });

  it('a held-back join still gets the answer when the host replies to the repeated ask', async () => {
    const hub = createFakeChannelHub();
    const clock = fakeClock();
    const { ch } = recorder(hub);
    const joined = requestSnapshot(ch, { windowId: 'w-join', timeoutMs: 100, attempts: 1, lateMs: 50, clock });
    const host = hostOn(hub);
    clock.hold(5000);
    clock.runDue();                     // late: asks again instead of failing
    await settle();
    const answer = await joined;
    expect(answer.from).toBe(host.windowId);
    host.close();
  });

  it('gives up after maxWaitMs however often the timers are held back', async () => {
    const clock = fakeClock();
    const ch = createFakeChannelHub().channel();
    const joined = requestSnapshot(ch, { windowId: 'w', timeoutMs: 100, lateMs: 50, maxWaitMs: 1000, clock });
    const failed = expect(joined).rejects.toThrow(NO_PEER_MESSAGE);
    for (let i = 0; i < 5; i++) { clock.hold(300); clock.runDue(); }
    await failed;
  });

  it('keeps the ops that arrive before the answer, and ignores an answer meant for another window', async () => {
    const hub = createFakeChannelHub();
    const clock = fakeClock();
    const { ch } = recorder(hub);
    const other = hub.channel();
    const joined = requestSnapshot(ch, { windowId: 'me', timeoutMs: 100, clock });
    other.postMessage({ type: 'op', op: { n: 1 } });
    other.postMessage({ type: 'snapshot', to: 'someone-else', from: 'x', snapshot: {}, base: {} });
    other.postMessage({ type: 'snapshot', to: 'me', from: 'x', snapshot: { s: 1 }, base: { kind: 'memory' } });
    await settle();
    const answer = await joined;
    expect(answer.early).toEqual([{ n: 1 }]);
    expect(answer.snapshot).toEqual({ s: 1 });
  });
});

describe('joinSession: retry (#240)', () => {
  it('joins a host that opened its channel after the first ask, and reports the retry', async () => {
    const hub = createFakeChannelHub();
    const clock = fakeClock();
    const onRetry = vi.fn();
    const join = joinSession('s-late', { channelFor: () => hub.channel(), windowRef: null, timeoutMs: 100, clock, onRetry });
    await settle();
    const host = hostSession(new MemoryAdapter(new Map([['model.json', '{"a":1}']]), 'b'), { id: 's-late', channelFor: () => hub.channel(), windowRef: null });
    clock.advance(100);
    await settle();
    const joined = await join;
    expect(onRetry).toHaveBeenCalledWith(2, 3);
    expect(await joined.adapter.readJson('model.json')).toEqual({ a: 1 });
    host.close(); joined.close();
  });

  it('fails with the message when no window answers', async () => {
    const hub = createFakeChannelHub();
    const clock = fakeClock();
    const join = joinSession('nobody', { channelFor: () => hub.channel(), windowRef: null, timeoutMs: 100, clock });
    const failed = expect(join).rejects.toThrow(/No other window has this bundle open/);
    clock.advance(100); clock.advance(200); clock.advance(400);
    await failed;
  });
});
