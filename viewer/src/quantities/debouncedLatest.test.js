import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createDebouncedLatest } from './debouncedLatest.js';

describe('createDebouncedLatest', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs once after a burst of schedules', async () => {
    const run = vi.fn(async () => 1);
    const onResult = vi.fn();
    const s = createDebouncedLatest({ run, onResult, delay: 400 });
    s.schedule(); await vi.advanceTimersByTimeAsync(300);
    s.schedule(); await vi.advanceTimersByTimeAsync(300);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith(1);
  });

  it('drops the result of a run that a newer run has overtaken', async () => {
    const resolvers = [];
    const run = vi.fn(() => new Promise((r) => resolvers.push(r)));
    const onResult = vi.fn();
    const s = createDebouncedLatest({ run, onResult, delay: 10 });
    s.schedule(); await vi.advanceTimersByTimeAsync(10);
    s.schedule(); await vi.advanceTimersByTimeAsync(10);
    resolvers[1]('new'); await vi.advanceTimersByTimeAsync(0);
    resolvers[0]('old'); await vi.advanceTimersByTimeAsync(0);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith('new');
  });

  it('reports busy while pending and clear when settled', async () => {
    const onBusy = vi.fn();
    const s = createDebouncedLatest({ run: async () => 1, onResult() {}, onBusy, delay: 10 });
    s.schedule();
    expect(onBusy).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  it('cancel drops a pending run and an in-flight result', async () => {
    let resolve;
    const run = vi.fn(() => new Promise((r) => { resolve = r; }));
    const onResult = vi.fn();
    const s = createDebouncedLatest({ run, onResult, delay: 10 });
    s.schedule(); s.cancel();
    await vi.advanceTimersByTimeAsync(50);
    expect(run).not.toHaveBeenCalled();
    s.schedule(); await vi.advanceTimersByTimeAsync(10);
    s.cancel(); resolve(1); await vi.advanceTimersByTimeAsync(0);
    expect(onResult).not.toHaveBeenCalled();
  });

  it('passes a failure of the newest run to onError', async () => {
    const onError = vi.fn();
    const s = createDebouncedLatest({ run: async () => { throw new Error('x'); }, onResult() {}, onError, delay: 1 });
    s.schedule(); await vi.advanceTimersByTimeAsync(5);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
