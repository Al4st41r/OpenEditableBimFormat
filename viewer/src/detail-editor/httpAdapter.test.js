import { describe, test, expect, vi, afterEach } from 'vitest';
import { HttpAdapter, BUNDLE_NAME } from './httpAdapter.js';

const files = {
  'model.json': { details: ['d1'], elements: ['e1'] },
  'details/d1.json': { id: 'd1', members: [{ profile_id: 'p-a' }, { profile_id: 'p-b' }] },
  'elements/e1.json': { id: 'e1', profile_id: 'p-b' },
  'profiles/p-a.json': { id: 'p-a' },
};
const stub = () => vi.fn(async (url) => {
  const key = url.replace('http://x/b.oebf/', '');
  return key in files ? { ok: true, text: async () => JSON.stringify(files[key]) } : { ok: false, status: 404 };
});
afterEach(() => vi.unstubAllGlobals());

describe('BUNDLE_NAME', () => {
  test('accepts a plain folder name and refuses paths and other names', () => {
    expect(BUNDLE_NAME.test('nmb-two-storey.oebf')).toBe(true);
    expect(BUNDLE_NAME.test('terraced-house.oebf')).toBe(true);
    for (const bad of ['../x.oebf', 'a/b.oebf', 'x.json', '.oebf', '/etc/passwd', 'x.oebf/..']) expect(BUNDLE_NAME.test(bad)).toBe(false);
  });
});

describe('HttpAdapter', () => {
  test('fetches a file once and serves it from memory after', async () => {
    const f = stub(); vi.stubGlobal('fetch', f);
    const a = new HttpAdapter('http://x/b.oebf/', 'b');
    expect(await a.readJson('model.json')).toEqual(files['model.json']);
    await a.readJson('model.json');
    expect(f).toHaveBeenCalledTimes(1);
  });
  test('a missing file is an error naming the path', async () => {
    vi.stubGlobal('fetch', stub());
    await expect(new HttpAdapter('http://x/b.oebf/', 'b').readJson('nope.json')).rejects.toThrow('Missing file in bundle: nope.json');
  });
  test('an HTML page in place of a file (a development server\'s fallback) is a missing file', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Map([['content-type', 'text/html']]), text: async () => '<!DOCTYPE html>' })));
    await expect(new HttpAdapter('http://x/b.oebf/', 'b').readJson('profiles/new.json')).rejects.toMatchObject({ name: 'NotFoundError' });
  });
  test('open() lists the profiles used by details and elements, without duplicates', async () => {
    vi.stubGlobal('fetch', stub());
    const a = await HttpAdapter.open('http://x/b.oebf/', 'b');
    expect((await a.listDir('profiles')).sort()).toEqual(['p-a.json', 'p-b.json']);
    expect(await a.listDir('details')).toContain('d1.json');   // files already read show up as listed
  });
  test('open() lists the symbols that objects use, and a symbol written later too', async () => {
    files['model.json'] = { ...files['model.json'], objects: ['o1'] };
    files['objects/o1.json'] = { id: 'o1', symbol_id: 's-tie' };
    vi.stubGlobal('fetch', stub());
    const a = await HttpAdapter.open('http://x/b.oebf/', 'b');
    expect(await a.listDir('symbols')).toEqual(['s-tie.json']);
    await a.writeJson('symbols/s-new.json', { id: 's-new' });
    expect((await a.listDir('symbols')).sort()).toEqual(['s-new.json', 's-tie.json']);
    delete files['model.json'].objects; delete files['objects/o1.json'];
  });
  test('writes stay in memory and are read back; the server is not written to', async () => {
    const f = stub(); vi.stubGlobal('fetch', f);
    const a = new HttpAdapter('http://x/b.oebf/', 'b');
    await a.writeJson('details/d1.json', { id: 'd1', edited: true });
    expect((await a.readJson('details/d1.json')).edited).toBe(true);
    expect(f).not.toHaveBeenCalled();
  });
  test('open() lists every profile and symbol in the index file next to the bundle, used or not (#244)', async () => {
    const f = stub();
    const index = { dirs: { profiles: ['p-flat-roof.json', 'p-a.json', 'notes.txt'], symbols: ['s-unused.json'] } };
    vi.stubGlobal('fetch', vi.fn(async (url) => (url === 'http://x/b.oebf.index.json'
      ? { ok: true, headers: new Map([['content-type', 'application/json']]), text: async () => JSON.stringify(index) }
      : f(url))));
    const a = await HttpAdapter.open('http://x/b.oebf/', 'b');
    expect((await a.listDir('profiles')).sort()).toEqual(['p-a.json', 'p-b.json', 'p-flat-roof.json']);
    expect(await a.listDir('symbols')).toEqual(['s-unused.json']);
  });
  test('open() falls back to the profiles in use when the index file is an HTML page or the fetch fails', async () => {
    const f = stub();
    const page = { ok: true, headers: new Map([['content-type', 'text/html']]), text: async () => '<!DOCTYPE html>' };
    vi.stubGlobal('fetch', vi.fn(async (url) => (url.endsWith('.index.json') ? page : f(url))));
    expect((await (await HttpAdapter.open('http://x/b.oebf/', 'b')).listDir('profiles')).sort()).toEqual(['p-a.json', 'p-b.json']);
    vi.stubGlobal('fetch', vi.fn(async (url) => { if (url.endsWith('.index.json')) throw new TypeError('offline'); return f(url); }));
    expect((await (await HttpAdapter.open('http://x/b.oebf/', 'b')).listDir('profiles')).sort()).toEqual(['p-a.json', 'p-b.json']);
  });
});
