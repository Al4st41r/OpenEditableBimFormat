import { describe, it, expect, vi } from 'vitest';
import { getTauri, isDesktop, initialBundle, openBundle, readBundleJson, onBundleChanged } from './tauriBridge.js';

function fakeWin(invoke = vi.fn(), listen = vi.fn()) {
  return { __TAURI__: { core: { invoke }, event: { listen } } };
}

describe('tauriBridge', () => {
  it('detects the desktop app', () => {
    expect(isDesktop({})).toBe(false);
    expect(getTauri({})).toBeNull();
    expect(isDesktop(fakeWin())).toBe(true);
  });

  it('passes command names and argument names', async () => {
    const invoke = vi.fn(async () => null);
    const win = fakeWin(invoke);
    await initialBundle(win);
    await openBundle(undefined, win);
    await openBundle('/x/y.oebf', win);
    expect(invoke.mock.calls[0][0]).toBe('initial_bundle');
    expect(invoke.mock.calls[1]).toEqual(['open_bundle', { path: null }]);
    expect(invoke.mock.calls[2]).toEqual(['open_bundle', { path: '/x/y.oebf' }]);
  });

  it('reads and parses bundle JSON', async () => {
    const invoke = vi.fn(async () => '{"id":"w1"}');
    expect(await readBundleJson('elements/w1.json', fakeWin(invoke))).toEqual({ id: 'w1' });
    expect(invoke).toHaveBeenCalledWith('read_bundle_file', { rel: 'elements/w1.json' });
  });

  it('wraps string rejections in Error and keeps Error instances', async () => {
    const win = fakeWin(vi.fn().mockRejectedValue('no manifest.json'));
    await expect(openBundle(null, win)).rejects.toThrow('no manifest.json');
    await expect(openBundle(null, win)).rejects.toBeInstanceOf(Error);
    const err = new TypeError('x');
    await expect(initialBundle(fakeWin(vi.fn().mockRejectedValue(err)))).rejects.toBe(err);
  });

  it('unwraps the listen payload', async () => {
    const unlisten = vi.fn();
    let handler;
    const listen = vi.fn(async (name, h) => { handler = h; return unlisten; });
    const cb = vi.fn();
    const result = await onBundleChanged(cb, fakeWin(vi.fn(), listen));
    expect(listen.mock.calls[0][0]).toBe('bundle-changed');
    expect(result).toBe(unlisten);
    handler({ payload: { paths: ['a.json'] } });
    handler({});
    expect(cb.mock.calls).toEqual([[['a.json']], [[]]]);
  });
});
