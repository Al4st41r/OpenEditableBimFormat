/**
 * aiTools.js — the tools the in-editor Claude agent can call, and the staging store they work on.
 *
 * Nothing the agent does touches the bundle directly. Writes go to a staging overlay (createStagingStore); the user
 * reviews changes() as a diff and only then are they saved. Validators and the command runner are injected, so this
 * module has no dependency on the validation or command code.
 */

import commandSpec from '../../../spec/commands.json';
import { isNotFound, NotFoundError } from './storageAdapter.js';
import { ENTITY_DIRS } from './aiContext.js';
import { isError, formatProblem } from './aiProblems.js';

// ── Tool definitions ─────────────────────────────────────────────────────────

function commandSummary() {
  return Object.entries(commandSpec.commands).map(([name, c]) => {
    const params = Object.entries(c.parameters ?? {})
      .map(([p, def]) => `${p}${def.required ? '' : '?'}: ${def.type}`).join(', ');
    return `${name}(${params}): ${c.description}`;
  }).join(' | ');
}

export const AI_TOOLS = [
  {
    name: 'list_entities',
    description: 'List the files in one folder of the bundle (for example "elements" or "paths"), including files you have '
      + 'staged in this conversation. Omit dir to get the top-level folders and files of the bundle. Returns one path per line.',
    input_schema: {
      type: 'object',
      properties: { dir: { type: 'string', description: 'Folder relative to the bundle root, for example "elements". Omit for the top level.' } },
      required: [],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  },
  {
    name: 'read_entity',
    description: 'Read one file of the bundle by its path relative to the bundle root, for example '
      + '"elements/element-wall-south-gf.json". JSON is returned pretty-printed; .md and .svg files (such as OEBF-GUIDE.md) '
      + 'are returned as text. Reads include changes you have staged but the user has not yet saved.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative path, for example "model.json".' } },
      required: ['path'],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  },
  {
    name: 'write_entity',
    description: 'Create or replace one whole JSON file of the bundle. content is the complete file as a JSON object, '
      + 'including "$schema", "id" and "type". The file is validated against spec/schema, the bundle cross-references and the design '
      + 'rules (an opening that does not fit its wall, a detail drawn for another build-up, a membrane that stops at a '
      + 'junction); if the write would introduce an error the bundle did not already have, it is rejected and nothing is '
      + 'staged, and new warnings are reported. '
      + 'The write is staged only: the user confirms the diff before anything is saved. This does not register a new entity in '
      + 'model.json; write model.json too, or use apply.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path ending in .json, for example "paths/path-wall-garden.json".' },
        content: { type: 'object', description: 'The whole JSON entity.', additionalProperties: true },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  },
  {
    name: 'delete_entity',
    description: 'Delete one JSON file from the bundle (staged until the user confirms). Rejected if the deletion would leave a '
      + 'new problem, such as an element that still refers to a deleted path or a model.json entry for a missing file.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative path ending in .json.' } },
      required: ['path'],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  },
  {
    name: 'apply',
    description: 'Run commands from the OEBF command language. They change the bundle and keep model.json in step, so prefer them for '
      + 'adding or removing paths and elements. Each command is an object with a "command" field plus its parameters. '
      + `Commands: ${commandSummary()}. All commands run together; if any fails or the result has a new problem, none is staged.`,
    input_schema: {
      type: 'object',
      properties: {
        commands: {
          type: 'array',
          description: 'The commands, run in order.',
          items: { type: 'object', properties: { command: { type: 'string', enum: Object.keys(commandSpec.commands) } }, required: ['command'], additionalProperties: true },
        },
      },
      required: ['commands'],
      additionalProperties: false,
    },
    eager_input_streaming: true,
  },
];

// ── Paths ────────────────────────────────────────────────────────────────────

/**
 * A bundle-relative path, normalised, or an Error. No absolute paths, backslashes, `.`/`..` or empty segments.
 * Writes must be .json; reads may also be .md or .svg.
 *
 * @param {string} path
 * @param {{ write?: boolean }} [opts]
 */
export function safeBundlePath(path, { write = false } = {}) {
  if (typeof path !== 'string' || !path) throw new Error('path must be a non-empty string');
  if (path.includes('\\')) throw new Error(`Unsafe path "${path}": backslashes are not allowed`);
  if (path.includes('\0')) throw new Error('Unsafe path: control characters are not allowed');
  if (path.startsWith('/')) throw new Error(`Unsafe path "${path}": use a path relative to the bundle root`);
  const segs = path.split('/');
  for (const s of segs) {
    if (s === '') throw new Error(`Unsafe path "${path}": empty path segment`);
    if (s === '.' || s === '..') throw new Error(`Unsafe path "${path}": "${s}" is not allowed`);
  }
  if (write && segs[0] === 'schema') throw new Error(`"${path}": the bundle's schemas are not edited by the agent`);
  const ok = write ? /\.json$/i.test(path) : /\.(json|md|svg)$/i.test(path);
  if (!ok) throw new Error(`Unsupported file type "${path}": ${write ? 'only .json files can be written' : 'only .json, .md and .svg files can be read'}`);
  return segs.join('/');
}

// ── Staging store ────────────────────────────────────────────────────────────

const isJsonPath = (p) => /\.json$/i.test(p);

/** JSON text in the one format diffs compare (2-space), anything else as given. */
function canonical(path, text) {
  if (text == null || !isJsonPath(path)) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

/**
 * An overlay over a reader/adapter. Writes and deletes are held in memory; reads see them. Never writes to `base`.
 * listDir returns an array of names, as every adapter does.
 *
 * Reads of `base` are cached for the life of the store (raw text, parsed JSON and directory listings, including
 * "not found"), because the validator re-reads the whole bundle after every staged change and a browser folder
 * adapter would hit the disk each time. The cache assumes the base is not changed while the store is in use (one
 * palette session); call clearCache() if it might have been.
 */
export function createStagingStore(base) {
  /** @type {Map<string, string|null>} path → staged text, or null for a staged delete */
  let staged = new Map();
  // Each cache holds promises of { value } or { missing: true }, so concurrent reads share one base call.
  // Only NotFound is cached as a result; any other error is rethrown and not remembered.
  const rawCache = new Map();
  const jsonCache = new Map();
  const dirCache = new Map();

  function cached(cache, key, load) {
    let p = cache.get(key);
    if (!p) {
      p = load().then(
        (value) => ({ value }),
        (err) => { if (isNotFound(err)) return { missing: true }; cache.delete(key); throw err; },
      );
      cache.set(key, p);
    }
    return p;
  }

  /** Base text of a file (JSON as the base gave it); throws a fresh NotFoundError when missing. */
  async function baseRaw(path) {
    const r = await cached(rawCache, path, async () => (typeof base.readRaw === 'function'
      ? base.readRaw(path)
      : JSON.stringify(await baseJson(path), null, 2)));
    if (r.missing) throw new NotFoundError(path);
    return r.value;
  }

  /** The cached parsed object; callers must copy it before handing it out. */
  async function baseJson(path) {
    const r = await cached(jsonCache, path, async () => (typeof base.readRaw === 'function'
      ? JSON.parse(await baseRaw(path))
      : base.readJson(path)));
    if (r.missing) throw new NotFoundError(path);
    return r.value;
  }

  async function baseText(path) {
    try {
      return canonical(path, await baseRaw(path));
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  const store = {
    type: 'staging',
    name: base.name,

    async readRaw(path) {
      if (staged.has(path)) {
        const t = staged.get(path);
        if (t === null) throw new NotFoundError(path);
        return t;
      }
      return baseRaw(path);
    },

    async readJson(path) {
      if (staged.has(path)) return JSON.parse(await store.readRaw(path));
      // a copy: a command that changes what it read must not change the bundle's own objects (a shared store may
      // hand out the objects it holds, and so does this cache)
      return structuredClone(await baseJson(path));
    },

    async writeJson(path, data) { staged.set(path, JSON.stringify(data, null, 2)); },
    async writeRaw(path, text) { staged.set(path, String(text)); },
    async deleteFile(path) { staged.set(path, null); },

    async listDir(dir) {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      const r = await cached(dirCache, dir, async () => (await base.listDir(dir)) ?? []);
      const names = r.missing ? [] : r.value;
      const set = new Set(names.map((n) => (typeof n === 'string' ? n : n?.name)).filter(Boolean));
      for (const [path, text] of staged) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.includes('/')) continue;
        if (text === null) set.delete(rest); else set.add(rest);
      }
      return [...set].sort();
    },

    /** Forget everything read from the base (not the staged changes). */
    clearCache() { rawCache.clear(); jsonCache.clear(); dirCache.clear(); },

    snapshot() { return new Map(staged); },
    restore(snap) { staged = new Map(snap); },

    /** Staged differences from base: [{ path, before, after }], sorted by path. */
    async changes() {
      const out = [];
      for (const [path, text] of [...staged].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const before = await baseText(path);
        const after = canonical(path, text);
        if (before === after) continue;
        out.push({ path, before, after });
      }
      return out;
    },

    async hasChanges() { return (await store.changes()).length > 0; },
  };
  return store;
}

// ── Executor ─────────────────────────────────────────────────────────────────

const ok = (content) => ({ content, isError: false });
const fail = (content) => ({ content, isError: true });
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listProblems = (ps) => ps.map(formatProblem).join('\n');
/** A note on the warnings a staged change introduces (they do not block it), or ''. */
const warningNote = (ps) => {
  const w = ps.filter((p) => !isError(p));
  return w.length ? `\nWarnings it introduces (${w.length}):\n${listProblems(w)}` : '';
};

/** Top-level names offered when list_entities has no dir. */
const TOP_LEVEL = [...ENTITY_DIRS, 'materials', 'ifc', 'schema'];

/**
 * @param {object} deps
 * @param {ReturnType<typeof createStagingStore>} deps.store
 * @param {(path: string, data: any) => string[]} deps.validateEntity
 * @param {(reader: object) => Promise<{code:string,path:string,pointer:string,message:string,hint:string,severity:string}[]>} deps.validateBundle
 * @param {(store: object, commands: object[]) => Promise<{messages: string[]}>} deps.applyCommands
 * @param {(before: object[], after: object[]) => object[]} deps.newProblems
 * @param {Promise<object[]>|object[]} deps.baseline  problems the bundle already had
 */
export function createToolExecutor({ store, validateEntity, validateBundle, applyCommands, newProblems, baseline }) {
  /** Problems in the staged bundle that the original did not have. */
  async function introduced() {
    const after = await validateBundle(store);
    return newProblems(await baseline, after);
  }

  async function exists(path) {
    try { await store.readRaw(path); return true; }
    catch (err) { if (isNotFound(err)) return false; throw err; }
  }

  const handlers = {
    async list_entities(input) {
      if (input.dir !== undefined && typeof input.dir !== 'string') return fail('dir must be a string');
      if (input.dir === undefined || input.dir === '') {
        const lines = ['model.json', 'manifest.json', 'OEBF-GUIDE.md'];
        for (const d of TOP_LEVEL) if ((await store.listDir(d)).length) lines.push(`${d}/`);
        return ok(lines.join('\n'));
      }
      const dir = input.dir.replace(/\/+$/, '');
      safeBundlePath(`${dir}/x.json`);   // same traversal rules; throws on a bad dir
      const names = await store.listDir(dir);
      return ok(names.length ? names.map((n) => `${dir}/${n}`).join('\n') : `No files in ${dir}`);
    },

    async read_entity(input) {
      if (typeof input.path !== 'string') return fail('path must be a string');
      const path = safeBundlePath(input.path);
      try {
        if (isJsonPath(path)) return ok(JSON.stringify(await store.readJson(path), null, 2));
        return ok(await store.readRaw(path));
      } catch (err) {
        if (isNotFound(err)) return fail(`No file at ${path}`);
        throw err;
      }
    },

    async write_entity(input) {
      if (typeof input.path !== 'string') return fail('path must be a string');
      if (!isPlainObject(input.content)) return fail('content must be a JSON object (the whole entity), not an array, string or null');
      const path = safeBundlePath(input.path, { write: true });
      const problems = validateEntity(path, input.content);
      if (problems.length) return fail(`${path} is not valid; nothing was staged:\n${problems.map((p) => `- ${p}`).join('\n')}`);
      const existed = await exists(path);
      const snap = store.snapshot();
      let np = [];
      try {
        await store.writeJson(path, input.content);
        np = await introduced();
        if (np.some(isError)) {
          store.restore(snap);
          return fail(`Writing ${path} would introduce problems in the bundle; nothing was staged:\n${listProblems(np)}`);
        }
      } catch (err) {
        store.restore(snap);
        throw err;
      }
      return ok(`Staged ${path} (${existed ? 'changed' : 'new'}). Not saved until the user confirms.${warningNote(np)}`);
    },

    async delete_entity(input) {
      if (typeof input.path !== 'string') return fail('path must be a string');
      const path = safeBundlePath(input.path, { write: true });
      if (!(await exists(path))) return fail(`No file at ${path}`);
      const snap = store.snapshot();
      let np = [];
      try {
        await store.deleteFile(path);
        np = await introduced();
        if (np.some(isError)) {
          store.restore(snap);
          return fail(`Deleting ${path} would introduce problems in the bundle; nothing was staged:\n${listProblems(np)}`);
        }
      } catch (err) {
        store.restore(snap);
        throw err;
      }
      return ok(`Staged deletion of ${path}. Not saved until the user confirms.${warningNote(np)}`);
    },

    async apply(input) {
      if (!Array.isArray(input.commands) || input.commands.length === 0) return fail('commands must be a non-empty array');
      const bad = input.commands.findIndex((c) => !isPlainObject(c) || typeof c.command !== 'string');
      if (bad >= 0) return fail(`commands[${bad}] must be an object with a "command" string`);
      const snap = store.snapshot();
      const before = new Map((await store.changes()).map((c) => [c.path, c.after]));
      try {
        const result = await applyCommands(store, input.commands);
        for (const c of await store.changes()) {
          if (c.after === null || !isJsonPath(c.path) || before.get(c.path) === c.after) continue;
          const problems = validateEntity(c.path, JSON.parse(c.after));
          if (problems.length) {
            store.restore(snap);
            return fail(`The commands produced an invalid ${c.path}; nothing was staged:\n${problems.map((p) => `- ${p}`).join('\n')}`);
          }
        }
        const np = await introduced();
        if (np.some(isError)) {
          store.restore(snap);
          return fail(`The commands would introduce problems in the bundle; nothing was staged:\n${listProblems(np)}`);
        }
        const messages = result?.messages ?? [];
        return ok((messages.length ? messages.join('\n') : 'Commands applied (staged). Not saved until the user confirms.') + warningNote(np));
      } catch (err) {
        store.restore(snap);
        return fail(`Commands failed; nothing was staged: ${err.message}`);
      }
    },
  };

  return {
    /** @returns {Promise<{content: string, isError: boolean}>} */
    async execute(name, input) {
      const handler = Object.hasOwn(handlers, name) ? handlers[name] : null;
      if (!handler) return fail(`Unknown tool: ${name}`);
      if (!isPlainObject(input ?? {})) return fail('Tool input must be an object');
      try { return await handler(input ?? {}); }
      catch (err) { return fail(err.message); }
    },
  };
}
