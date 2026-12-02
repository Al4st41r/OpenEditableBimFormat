import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createLiveReload, formatLastUpdated, DEBOUNCE_MS } from './liveReload.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createLiveReload', () => {
  it('debounces a burst into one reload with the union of paths', async () => {
    const reload = vi.fn(async () => {});
    const onReloaded = vi.fn();
    const live = createLiveReload({ reload, onReloaded });
    live.notify(['a.json']);
    await vi.advanceTimersByTimeAsync(100);
    live.notify(['b.json', 'a.json']);
    await vi.advanceTimersByTimeAsync(100);
    live.notify(['c.json']);
    expect(live.pending()).toBe(true);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reload.mock.calls[0][0].sort()).toEqual(['a.json', 'b.json', 'c.json']);
    expect(onReloaded).toHaveBeenCalledTimes(1);
    expect(live.pending()).toBe(false);
  });

  it('reloads again for a notify after the debounce', async () => {
    const reload = vi.fn(async () => {});
    const live = createLiveReload({ reload });
    live.notify(['a']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    live.notify(['b']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(reload.mock.calls).toEqual([[['a']], [['b']]]);
  });

  it('never overlaps reloads and runs one more for paths gathered meanwhile', async () => {
    let release;
    let active = 0;
    let maxActive = 0;
    const reload = vi.fn(() => {
      active++; maxActive = Math.max(maxActive, active);
      return new Promise((res) => { release = () => { active--; res(); }; });
    });
    const live = createLiveReload({ reload });
    live.notify(['a']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(reload).toHaveBeenCalledTimes(1);
    live.notify(['b']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(reload).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(reload.mock.calls[1][0]).toEqual(['b']);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(maxActive).toBe(1);
  });

  it('reports errors and keeps working', async () => {
    const boom = new Error('bad json');
    const reload = vi.fn().mockRejectedValueOnce(boom).mockResolvedValue();
    const onError = vi.fn();
    const onReloaded = vi.fn();
    const live = createLiveReload({ reload, onError, onReloaded });
    live.notify(['a']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(onError).toHaveBeenCalledWith(boom, ['a']);
    expect(onReloaded).not.toHaveBeenCalled();
    live.notify(['b']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(onReloaded).toHaveBeenCalledTimes(1);
  });

  it('stops after dispose', async () => {
    const reload = vi.fn(async () => {});
    const live = createLiveReload({ reload });
    live.notify(['a']);
    live.dispose();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    live.notify(['b']);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('formatLastUpdated', () => {
  it('zero-pads in 24-hour local time', () => {
    expect(formatLastUpdated(new Date(2026, 0, 2, 4, 5, 6))).toBe('Last updated 04:05:06');
    expect(formatLastUpdated(new Date(2026, 0, 2, 14, 3, 7))).toBe('Last updated 14:03:07');
  });
});
