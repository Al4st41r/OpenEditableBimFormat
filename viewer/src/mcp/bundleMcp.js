/**
 * bundleMcp.js — the OEBF bundle MCP server's tools, over any storage adapter (#283).
 *
 * The palette's five tools (aiTools.js) work on a staging store over the bundle: writes are validated and held in
 * memory. `commit` writes them all to the bundle as one undo step, after checking that no staged file has changed on
 * disk since it was read. `undo` and `redo` act on the commits recorded in the undo history; `discard` drops what
 * is staged; `validate` reports on one file or the whole staged bundle.
 *
 * The journal records the bytes each file held, so undo puts a file back exactly as it was laid out. With a
 * `history` store the steps are loaded on the first call and saved after each change, so they outlive the process
 * (nodeHistoryStore.js keeps them in a git-ignored file beside the bundle).
 *
 * No node: imports, so the tests can run it over a MemoryAdapter as well as a folder. aiValidate.js needs Vite
 * (import.meta.glob), so this module is loaded through Vite: Vitest, or ssrLoadModule in scripts/mcp/oebf-mcp.mjs.
 */

import pkg from '../../package.json';
import { AI_TOOLS, createStagingStore, createToolExecutor, safeBundlePath } from '../editor/aiTools.js';
import { validateEntity, validateBundle, newProblems, problemKey, formatProblem } from '../editor/aiValidate.js';
import { applyCommands } from '../editor/aiCommands.js';
import { createJournal, journalled } from '../editor/editJournal.js';
import { isNotFound } from '../editor/storageAdapter.js';
import { diffStaged, formatDiffText } from '../diff/bundleDiff.js';
import { createMcpHandler } from './mcpProtocol.js';

const QUERY_DEFAULT_LIMIT = 200;
const QUERY_MAX_LIMIT = 5000;

// ── Tool definitions ─────────────────────────────────────────────────────────

/** The palette's wording assumes a person confirms a diff; here the client calls commit. */
const REWORDINGS = [
  ['including files you have staged in this conversation', 'including files staged and not yet committed'],
  ['Reads include changes you have staged but the user has not yet saved.', 'Reads include staged changes that are not yet committed.'],
  ['The write is staged only: the user confirms the diff before anything is saved.', 'The write is staged only: nothing is written to disk until you call commit.'],
  ['(staged until the user confirms)', '(staged until you call commit)'],
  ['if any fails or the result has a new problem, none is staged.', 'if any fails or the result has a new problem, none is staged. What is staged is written by commit.'],
];

function reword(text) {
  let out = text;
  for (const [from, to] of REWORDINGS) out = out.replace(from, to);
  return out;
}

const PALETTE_TOOLS = AI_TOOLS.map((t) => ({ name: t.name, description: reword(t.description), inputSchema: t.input_schema }));

const OWN_TOOLS = [
  {
    name: 'validate',
    description: 'Check the bundle as staged. With path, check that one file against its schema. Without path, validate the '
      + 'whole staged bundle (schemas, cross-references and the design rules of oebf check) and list the staged files, the problems the staged changes '
      + 'introduce (there should be none) and the problems the bundle already had.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative path, for example "elements/element-wall-south-gf.json". Omit for the whole bundle.' } },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'diff',
    description: 'Show the staged changes in model terms: added, removed and changed entities by id and type, the changed '
      + 'fields as JSON pointers with old and new values, and geometry summaries (eg path moved 0.6 m east).',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'commit',
    description: 'Write every staged change to the bundle on disk, as one step that undo can reverse. Refused, with nothing '
      + 'written, if a staged file has been changed on disk since it was read. Replies with the files written and the '
      + 'problems found by validating the bundle afterwards.',
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string', description: 'A short note of what the change does.' } },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'undo',
    description: 'Reverse the last commit made through this server (in this or an earlier run), putting back the files it '
      + 'wrote exactly as they were. Refused while '
      + 'changes are staged (commit or discard them first), or if those files have been changed on disk since.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'redo',
    description: 'Write again the commit that undo last reversed. Refused while changes are staged.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'discard',
    description: 'Drop every staged change. Nothing on disk is touched.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
];

/** The query tool, offered only when the server is given a `runQuery` (it needs the Python tools). */
const QUERY_TOOL = {
  name: 'query',
  description: 'Answer a quantity or schedule question with one read-only SQL SELECT (SQLite dialect, json_extract works) '
    + 'over the bundle held in memory tables: storeys, paths, profiles, elements, slabs, openings, objects, junctions, '
    + 'spaces, materials, quantities, net_quantities, arrays, grids, details, groups, symbols. Every table has id and json columns. '
    + 'Derived columns include length_m, height_m, face_area_m2, net_face_area_m2, area_m2, volume_m3, mass_kg, '
    + 'carbon_kgco2e, storey_id and the bbox min_x..max_z. Call with schema: true (and no sql) for the exact tables '
    + 'and columns. One statement only. volume_m3, mass_kg and carbon_kgco2e (elements, slabs, quantities) are gross: '
    + 'walls are not trimmed at junctions. For net figures, trimmed at junctions as in the viewer\'s Quantities panel, use '
    + 'net_volume_m3, net_mass_kg, net_carbon_kgco2e and net_biogenic_kgco2e (elements, slabs, objects, arrays), '
    + 'net_area_m2 (slabs) or the table net_quantities (one row per entity, layer and material). Staged changes are included.',
  inputSchema: {
    type: 'object',
    properties: {
      sql: { type: 'string', description: 'One SELECT statement, eg "SELECT storey_id, SUM(net_face_area_m2) FROM elements GROUP BY storey_id".' },
      limit: { type: 'integer', minimum: 1, maximum: QUERY_MAX_LIMIT, description: `Most rows returned (default ${QUERY_DEFAULT_LIMIT}).` },
      schema: { type: 'boolean', description: 'When true and sql is omitted, list the tables and their columns.' },
    },
    required: [],
    additionalProperties: false,
  },
};

/** Every tool the server offers, as MCP tool definitions. */
export const BUNDLE_MCP_TOOLS = [...PALETTE_TOOLS, ...OWN_TOOLS];

export const INSTRUCTIONS = [
  'This server edits one OEBF bundle (Open Editable BIM Format): a folder of JSON entities and SVG profiles.',
  'Read OEBF-GUIDE.md first (read_entity "OEBF-GUIDE.md"): it explains the entities, ids and units (metres).',
  'write_entity, delete_entity and apply only stage changes. Each is validated against the schemas, the bundle\'s '
    + 'cross-references and the design rules of oebf check, and refused if it would introduce a problem. Call validate to review what is staged, then '
    + 'commit to write it to disk (one undo step), or discard to drop it. undo and redo act on the commits '
    + 'made through this server, including those of earlier runs.',
].join('\n');

// ── Helpers ──────────────────────────────────────────────────────────────────

const ok = (content) => ({ content, isError: false });
const fail = (content) => ({ content, isError: true });
const isJsonPath = (p) => /\.json$/i.test(p);
const MAX_LINES = 50;

/** JSON in the one format the staging store diffs in; other text as it is. */
function canonical(path, text) {
  if (text == null || !isJsonPath(path)) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

const kindOf = ({ before, after }) => (before === null ? 'added' : after === null ? 'deleted' : 'changed');
const fileLines = (changes) => changes.map((c) => `- ${c.path} (${kindOf(c)})`).join('\n');

function problemLines(ps, max = MAX_LINES) {
  const lines = ps.slice(0, max).map(formatProblem);
  if (ps.length > max) lines.push(`- ... and ${ps.length - max} more`);
  return lines.join('\n');
}

const STAGED_NOTE = 'Not written to disk until commit.';

/** The executor's palette wording, for a client that commits rather than a user who confirms. */
function rewordResult(toolName, r) {
  let text = String(r.content).replaceAll('Not saved until the user confirms.', STAGED_NOTE);
  if (toolName === 'apply' && !r.isError && !text.includes(STAGED_NOTE)) text += `\nStaged. ${STAGED_NOTE}`;
  return { content: text, isError: !!r.isError };
}

const cell = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
  .replace(/[\t\r\n]+/g, ' ');
const notesText = (doc) => (Array.isArray(doc.notes) && doc.notes.length ? `\n\nNotes:\n${doc.notes.map((n) => `- ${n}`).join('\n')}` : '');

/** A runQuery document as text for the client: tab-separated rows, or the table list. */
function formatQuery(doc) {
  if (doc.tables) {
    const lines = Object.entries(doc.tables).map(([t, d]) => `${t}: ${d.description ?? ''}\n  ${(d.columns ?? []).map(([n, ty]) => `${n} ${ty}`).join(', ')}`);
    return `${lines.join('\n')}${notesText(doc)}`;
  }
  const rows = doc.rows ?? [];
  const body = [(doc.columns ?? []).join('\t'), ...rows.map((r) => r.map(cell).join('\t'))].join('\n');
  return `${body}\n\n${doc.row_count ?? rows.length} row${(doc.row_count ?? rows.length) === 1 ? '' : 's'}${notesText(doc)}`;
}

// ── Server ───────────────────────────────────────────────────────────────────

/**
 * @param {object} o
 * @param {object} o.adapter - the bundle: readJson, readRaw, writeJson, writeRaw, deleteFile, listDir
 * @param {string} [o.name] - shown in serverInfo
 * @param {{ load(): Promise<object|null>, save(state: object): Promise<void> }} [o.history] - keeps the undo history
 *   between server runs; without it the history ends with the process
 * @param {(q: { sql?: string, limit: number, schema: boolean, changes: Array<{ path: string, after: string|null }> }) => Promise<object>} [o.runQuery] -
 *   runs a read-only SQL query over the bundle on disk with the staged `changes` applied (`after` null for a deletion)
 *   and returns the parsed JSON document; without it the query tool is not offered
 */
export function createBundleMcp({ adapter, name, history, runQuery }) {
  const tools = runQuery ? [...BUNDLE_MCP_TOOLS, QUERY_TOOL] : BUNDLE_MCP_TOOLS;
  const store = createStagingStore(adapter);
  const journal = createJournal();
  const writer = journalled(adapter, journal, { raw: true });

  // The undo history from an earlier run, loaded once before the first tool runs. An unreadable file starts afresh.
  let historyLoaded = null;
  const loadHistory = () => {
    historyLoaded ??= (async () => {
      if (!history) return;
      try {
        const state = await history.load();
        if (state) journal.load(state);
      } catch (err) {
        console.error(`oebf mcp: the undo history could not be read, so it starts empty: ${err?.message ?? err}`);
      }
    })();
    return historyLoaded;
  };
  /** Save the undo history; '' when saved (or nothing keeps it), else a sentence for the reply. */
  async function saveHistory() {
    if (!history) return '';
    try { await history.save(journal.toJSON()); return ''; }
    catch (err) { return `\nThe undo history could not be saved (${err?.message ?? err}); it lasts until the server stops.`; }
  }

  // Problems the bundle on disk has, worked out when first needed after each change on disk.
  let baselinePromise = null;
  const baseline = () => {
    baselinePromise ??= validateBundle(adapter).catch((err) => { baselinePromise = null; throw err; });
    return baselinePromise;
  };
  // a thenable, so the executor (which awaits deps.baseline on each check) always gets the current baseline
  const baselineThenable = { then: (res, rej) => baseline().then(res, rej) };
  const executor = createToolExecutor({ store, validateEntity, validateBundle, applyCommands, newProblems, baseline: baselineThenable });

  /** Forget what was read from disk (files and baseline): the bundle has changed, or may have. */
  function diskChanged() {
    store.clearCache();
    baselinePromise = null;
  }

  /** Text of a file on disk now, bypassing the store's cache, canonical for JSON; null when missing. */
  async function diskText(path) {
    try { return canonical(path, await adapter.readRaw(path)); }
    catch (err) { if (isNotFound(err)) return null; throw err; }
  }

  const stagedCount = () => store.snapshot().size;

  async function validate(input) {
    if (input.path !== undefined && typeof input.path !== 'string') return fail('path must be a string');
    if (input.path) {
      const path = safeBundlePath(input.path);
      const changes = await store.changes();
      const staged = changes.find((c) => c.path === path);
      const status = staged ? ` (staged: ${kindOf(staged)})` : '';
      let text;
      try { text = await store.readRaw(path); }
      catch (err) {
        if (isNotFound(err)) return ok(`${path}: no such file${status}.`);
        throw err;
      }
      if (!isJsonPath(path)) return ok(`${path}: exists${status}. Only .json files are checked against a schema.`);
      let data;
      try { data = JSON.parse(text); }
      catch (err) { return ok(`${path}: exists${status} but is not valid JSON: ${err.message}`); }
      const problems = validateEntity(path, data);
      return ok(problems.length
        ? `${path}: exists${status}, ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n${problems.map((p) => `- ${p}`).join('\n')}`
        : `${path}: exists${status}, valid against its schema.`);
    }

    const changes = await store.changes();
    const before = await baseline();
    const after = await validateBundle(store);
    const introduced = newProblems(before, after);
    const afterKeys = new Set(after.map(problemKey));
    const had = after.filter((p) => !introduced.includes(p));
    const fixed = before.filter((p) => !afterKeys.has(problemKey(p)));
    const parts = [];
    parts.push(changes.length ? `Staged files (${changes.length}):\n${fileLines(changes)}` : 'Nothing is staged.');
    parts.push(introduced.length
      ? `Problems the staged changes introduce (${introduced.length}):\n${problemLines(introduced)}`
      : 'The staged changes introduce no problems.');
    parts.push(had.length
      ? `Problems the bundle already had (${had.length}):\n${problemLines(had)}`
      : 'The bundle had no problems before these changes.');
    if (fixed.length) parts.push(`Problems the staged changes fix (${fixed.length}):\n${problemLines(fixed)}`);
    return ok(parts.join('\n\n'));
  }

  async function commit(input) {
    if (input.message !== undefined && typeof input.message !== 'string') return fail('message must be a string');
    const changes = await store.changes();
    if (!changes.length) {
      store.restore(new Map());
      return ok('Nothing is staged; nothing was written.');
    }
    const conflicts = [];
    for (const c of changes) if ((await diskText(c.path)) !== c.before) conflicts.push(c.path);
    if (conflicts.length) {
      return fail('These files have changed on disk since they were read, so nothing was written:\n'
        + `${conflicts.map((p) => `- ${p}`).join('\n')}\nCall discard, read the files again and stage the change again.`);
    }

    journal.begin();
    let recorded = 0;
    const stopCounting = journal.onChange((change) => { if (change?.path) recorded++; });
    try {
      for (const c of changes) {
        if (c.after === null) await writer.deleteFile(c.path);
        else if (isJsonPath(c.path)) await writer.writeJson(c.path, JSON.parse(c.after));
        else await writer.writeRaw(c.path, c.after);
      }
    } catch (err) {
      // put back what was written, and forget the half step (redo must not write it again); the changes stay staged
      let rollback = '';
      const ops = recorded ? journal.undo() : null;
      if (ops) {
        try { await writer.restore(ops); }
        catch (e) { rollback = ` Putting back the files already written also failed (${e.message}); check the bundle.`; }
        journal.clear();
        rollback += ' The undo history was cleared.';
        rollback += (await saveHistory()).replace('\n', ' ');
      }
      diskChanged();
      return fail(`The commit failed and the files written were put back: ${err.message}.${rollback} The changes are still staged.`);
    } finally {
      stopCounting();
    }
    const label = journal.undoLabel();
    store.restore(new Map());
    diskChanged();

    const problems = await baseline();
    const lines = [`Committed ${changes.length} file${changes.length === 1 ? '' : 's'}${input.message ? ` ("${input.message}")` : ''}:`, fileLines(changes), `Undo step: ${label}.`];
    lines.push(problems.length
      ? `The bundle on disk has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n${problemLines(problems, Infinity)}`
      : 'The bundle on disk has no problems.');
    return ok(lines.join('\n') + await saveHistory());
  }

  /** undo or redo: restore a journal step, if the files still hold what that step left. */
  async function step(which) {
    if ((await store.changes()).length) return fail(`Changes are staged. Commit or discard them before ${which}.`);
    const label = which === 'undo' ? journal.undoLabel() : journal.redoLabel();
    const ops = which === 'undo' ? journal.undo() : journal.redo();
    if (!ops) return ok(`Nothing to ${which}.`);
    const changed = [];
    for (const op of ops) {
      const expected = op.expected === undefined ? undefined : canonical(op.path, op.expected);
      if (expected !== undefined && (await diskText(op.path)) !== expected) changed.push(op.path);
    }
    if (changed.length) {
      if (which === 'undo') journal.redo(); else journal.undo();   // put the step back where it was
      return fail(`These files have changed on disk since that commit, so nothing was ${which === 'undo' ? 'undone' : 'redone'}:\n`
        + changed.map((p) => `- ${p}`).join('\n'));
    }
    try { await writer.restore(ops); }
    finally { diskChanged(); }
    const saveNote = await saveHistory();
    const files = ops.map((op) => `- ${op.path} (${op.content === null ? 'removed' : op.expected === null ? 'added' : 'rewritten'})`);
    return ok(`${which === 'undo' ? 'Undid' : 'Redid'} "${label}". Files ${which === 'undo' ? 'restored' : 'written'}:\n${files.join('\n')}${saveNote}`);
  }

  async function discard() {
    const changes = await store.changes();
    store.restore(new Map());
    diskChanged();
    return ok(changes.length ? `Dropped ${changes.length} staged change${changes.length === 1 ? '' : 's'}:\n${fileLines(changes)}` : 'Nothing was staged.');
  }

  async function diff() {
    const changes = await store.changes();
    return ok(changes.length ? formatDiffText(diffStaged(changes)) : 'Nothing is staged.');
  }

  async function query(input) {
    const { sql, limit = QUERY_DEFAULT_LIMIT, schema = false } = input;
    if (sql !== undefined && typeof sql !== 'string') return fail('sql must be a string');
    if (typeof schema !== 'boolean') return fail('schema must be true or false');
    if (!Number.isInteger(limit) || limit < 1 || limit > QUERY_MAX_LIMIT) return fail(`limit must be an integer from 1 to ${QUERY_MAX_LIMIT}`);
    if (!sql?.trim() && !schema) return fail('Give sql, or set schema to true to list the tables.');
    const changes = (await store.changes()).map(({ path, after }) => ({ path, after }));
    let doc;
    try { doc = await runQuery(sql?.trim() ? { sql, limit, schema: false, changes } : { limit, schema: true, changes }); }
    catch (err) { return fail(`The query could not be run: ${err?.message ?? err}`); }
    if (!doc || typeof doc !== 'object') return fail('The query returned nothing readable.');
    if (doc.error) return fail(String(doc.error));
    if (!changes.length) return ok(formatQuery(doc));
    const note = `includes ${changes.length} staged change${changes.length === 1 ? '' : 's'} not yet committed`;
    return ok(formatQuery({ ...doc, notes: [note, ...(Array.isArray(doc.notes) ? doc.notes : [])] }));
  }

  const own = { validate, diff, commit, undo: () => step('undo'), redo: () => step('redo'), discard, ...(runQuery ? { query } : {}) };

  async function run(toolName, args) {
    await loadHistory();
    // nothing staged: read the disk afresh, so edits made outside this server are seen
    if (stagedCount() === 0) diskChanged();
    if (Object.hasOwn(own, toolName)) {
      if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) return fail('Tool input must be an object');
      return own[toolName](args ?? {});
    }
    if (!PALETTE_TOOLS.some((t) => t.name === toolName)) return fail(`Unknown tool: ${toolName}`);
    return rewordResult(toolName, await executor.execute(toolName, args ?? {}));
  }

  // one call at a time: the executor's snapshot/restore and the commit's checks assume it
  let queue = Promise.resolve();
  function call(toolName, args) {
    const go = async () => {
      try { return await run(toolName, args); }
      catch (err) { return fail(`The tool failed: ${err?.message ?? err}`); }
    };
    const p = queue.then(go, go);
    queue = p.catch(() => {});
    return p;
  }

  const rpc = createMcpHandler({
    tools,
    call,
    serverInfo: { name: name ? `oebf (${name})` : 'oebf', version: pkg.version },
    instructions: INSTRUCTIONS,
  });

  return { tools, call, handle: rpc.handle, store, journal };
}
