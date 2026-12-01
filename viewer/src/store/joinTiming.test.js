/**
 * Timing the stages of a join (#240): each ask, the answer, the store built, and the page's own stages, logged as one
 * line.
 */
import { describe, it, expect, vi } from 'vitest';
import { MemoryAdapter } from '../editor/storageAdapter.js';
import { createFakeChannelHub } from './bundleSync.js';
import { hostSession, joinSession } from './session.js';
import { createJoinTimer } from './joinTiming.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('createJoinTimer (#240)', () => {
  it('records each stage with the time since the last and logs one summary line once', () => {
    let t = 800;
    const log = vi.fn();
    const timer = createJoinTimer({ now: () => t, log, label: 'test join' });
    timer.mark('page');
    t = 805; timer.mark('hello', 'attempt 1');
    t = 1200; timer.mark('snapshot');
    t = 3200;
    const line = timer.finish('drawn');
    expect(timer.stages.map((s) => [s.stage, s.at, s.sinceLast])).toEqual([['page', 800, 800], ['hello', 805, 5], ['snapshot', 1200, 395], ['drawn', 3200, 2000]]);
    expect(line).toBe('[OEBF] test join 3200 ms: page 800, hello (attempt 1) +5, snapshot +395, drawn +2000');
    expect(timer.finish('failed')).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('joinSession: stage timing (#240)', () => {
  it('marks each ask, the answer and the joined store', async () => {
    const hub = createFakeChannelHub();
    const host = hostSession(new MemoryAdapter(new Map([['model.json', '{"a":1}']]), 'b'), { id: 's-t', channelFor: () => hub.channel(), windowRef: null });
    const timer = createJoinTimer({ log: () => {} });
    const joined = await joinSession('s-t', { channelFor: () => hub.channel(), windowRef: null, timer });
    expect(timer.stages.map((s) => s.stage)).toEqual(['hello', 'snapshot', 'joined']);
    expect(timer.stages[2].detail).toBe('memory');
    host.close(); joined.close();
  });

  it('logs the stages with "failed" when no window answers', async () => {
    const hub = createFakeChannelHub();
    const log = vi.fn();
    const timer = createJoinTimer({ log });
    await expect(joinSession('nobody', { channelFor: () => hub.channel(), windowRef: null, timeoutMs: 5, attempts: 2, timer })).rejects.toThrow(/No other window/);
    await settle();
    expect(timer.stages.map((s) => s.stage)).toEqual(['hello', 'hello', 'failed']);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/failed \(No other window/);
  });
});
