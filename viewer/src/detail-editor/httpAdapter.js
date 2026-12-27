/**
 * httpAdapter.js
 *
 * Opens a bundle folder served next to the viewer (public/<name>.oebf) in the detail editor. Files are fetched when
 * first read; saves go into memory only, so the served files are never touched. This is what makes a link such as
 *   detail-editor.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section
 * open straight on a detail.
 */

import { MemoryAdapter, NotFoundError } from '../editor/storageAdapter.js';

/** A served bundle folder name: letters, digits, dot, dash and underscore, ending .oebf. No paths. */
export const BUNDLE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.oebf$/;

export class HttpAdapter extends MemoryAdapter {
  /** @param {string} base - URL of the bundle folder, ending in "/" */
  constructor(base, name, profileNames = [], symbolNames = []) {
    super(new Map(), name);
    this.type = 'http';
    this.base = base;
    this._profileNames = profileNames;
    this._symbolNames = symbolNames;
  }

  /**
   * List the profile and symbol folders, which a web server cannot list. The index file the viewer's server and build
   * write next to each served bundle (<name>.oebf.index.json, #244) lists every file, so a profile that nothing uses
   * shows too. The details, elements and objects are read as well, for a server that has no index file.
   * @param {string} base
   * @param {string} name
   */
  static async open(base, name) {
    const a = new HttpAdapter(base, name);
    const model = await a.readJson('model.json');
    const read = (dir, id) => a.readJson(`${dir}/${id}.json`).catch(() => null);
    const [index, details, elements, objects] = await Promise.all([
      HttpAdapter.readIndex(base),
      Promise.all((model.details ?? []).map((id) => read('details', id))),
      Promise.all((model.elements ?? []).map((id) => read('elements', id))),
      Promise.all((model.objects ?? []).map((id) => read('objects', id))),
    ]);
    const ids = new Set();
    for (const d of details) {
      for (const m of d?.members ?? []) if (m.profile_id) ids.add(m.profile_id);
      // a region that stands for a layer of a profile the detail has no member of (#343): needed to check it
      for (const r of d?.geometry?.regions ?? []) if (r?.stands_for?.profile_id) ids.add(r.stands_for.profile_id);
    }
    for (const e of elements) if (e?.profile_id) ids.add(e.profile_id);
    const listed = (dir) => (Array.isArray(index?.dirs?.[dir]) ? index.dirs[dir].filter((f) => typeof f === 'string' && f.endsWith('.json')) : []);
    a._profileNames = [...new Set([...listed('profiles'), ...[...ids].map((id) => `${id}.json`)])];
    const symbols = objects.map((o) => o?.symbol_id).filter(Boolean).map((id) => `${id}.json`);
    a._symbolNames = [...new Set([...listed('symbols'), ...symbols])];
    return a;
  }

  /**
   * The index file next to a served bundle folder, or null when there is none (another server, or an HTML fallback).
   * @param {string} base - URL of the bundle folder, ending in "/"
   */
  static async readIndex(base) {
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}.index.json`);
      if (!res.ok || /text\/html/.test(res.headers?.get?.('content-type') ?? '')) return null;
      return JSON.parse(await res.text());
    } catch {
      return null;
    }
  }

  async readJson(path) {
    if (!this._map.has(path)) {
      const res = await fetch(this.base + path);
      // a development server answers a missing file with its index page: that is a missing file too (#225: a profile
      // made in the workspace on a served example is written where nothing was before)
      const page = /text\/html/.test(res.headers?.get?.('content-type') ?? '');
      if (res.status === 404 || (res.ok && page)) throw new NotFoundError(path, `Missing file in bundle: ${path}`);
      if (!res.ok) throw new Error(`${path}: server answered ${res.status}`);
      this._map.set(path, await res.text());
    }
    return super.readJson(path);
  }

  async listDir(path) {
    const own = await super.listDir(path);
    const dir = path.replace(/\/$/, '');
    return dir === 'profiles' ? [...new Set([...own, ...this._profileNames])]
      : dir === 'symbols' ? [...new Set([...own, ...this._symbolNames])] : own;
  }
}
