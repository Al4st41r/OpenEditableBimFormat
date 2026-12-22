#!/usr/bin/env node
/**
 * oebf-mcp.mjs — `oebf mcp`: an MCP server over one bundle folder, on stdio (#283).
 *
 *   node viewer/scripts/mcp/oebf-mcp.mjs <bundle-folder>
 *   npm run mcp -- <bundle-folder>          (from viewer/)
 *
 * For Claude Code:  claude mcp add oebf -- node /path/to/viewer/scripts/mcp/oebf-mcp.mjs /path/to/model.oebf
 *
 * Messages are newline-delimited JSON-RPC on stdin and stdout; stdout carries nothing else, so console output goes
 * to stderr. The tools (src/mcp/bundleMcp.js) need Vite's transforms, so they are loaded through a Vite server in
 * middleware mode with nothing served.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const VIEWER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const USAGE = `Usage: oebf-mcp <bundle-folder>

Runs an MCP server (stdio transport) over an OEBF bundle folder, so an MCP client can read and edit it.
Writes are staged and validated; the client calls the commit tool to write them to disk.

  <bundle-folder>  a folder holding model.json or manifest.json, eg example/terraced-house.oebf
                   The undo history is kept beside it, in .oebf-history/<name>.undo.json (git-ignored).
  --help           show this message
`;

// stdout is the protocol channel only
for (const level of ['log', 'info', 'warn', 'debug']) console[level] = (...args) => console.error(...args);

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(USAGE);
  process.exit(0);
}
if (args.length !== 1) {
  process.stderr.write(USAGE);
  process.exit(2);
}

const bundleDir = path.resolve(args[0]);
const isBundle = fs.existsSync(bundleDir) && fs.statSync(bundleDir).isDirectory()
  && ['model.json', 'manifest.json'].some((f) => fs.existsSync(path.join(bundleDir, f)));
if (!isBundle) {
  process.stderr.write(`oebf-mcp: ${bundleDir} is not a bundle folder (no model.json or manifest.json).\n`);
  process.exit(2);
}

const REPO_DIR = path.resolve(VIEWER_DIR, '..');

/** Run `oebf query` on a bundle folder; resolves to its JSON document, or { error }. */
function queryFolder(dir, { sql, limit, schema }) {
  const python = process.env.OEBF_PYTHON;
  const [cmd, ...head] = python
    ? [python, '-m', 'oebf.cli', 'query']
    : ['uv', 'run', '--quiet', '--project', path.join(REPO_DIR, 'ifc-tools'), 'oebf', 'query'];
  const tail = ['--json', '--limit', String(limit), ...(schema ? ['--schema'] : []), '--', dir, ...(schema ? [] : [sql])];
  const env = { ...process.env, OEBF_NODE: process.execPath };   // the net figures are worked out by node (#340)
  return new Promise((resolve) => {
    execFile(cmd, [...head, ...tail], { maxBuffer: 16 * 1024 * 1024, timeout: 120000, encoding: 'utf8', env }, (err, stdout, stderr) => {
      try { resolve(JSON.parse(stdout)); return; } catch { /* not JSON: report below */ }
      resolve({ error: String(stderr ?? '').trim() || err?.message || 'The query produced no output.' });
    });
  });
}

/** Run a query on the bundle on disk, or, with staged changes, on a temporary copy that has them. */
async function runQuery({ changes = [], ...q }) {
  if (!changes.length) return queryFolder(bundleDir, q);
  return withStagedCopy(bundleDir, changes, async (dir) => {
    const doc = await queryFolder(dir, q);
    const real = (text) => String(text).replaceAll(dir, bundleDir);   // messages name the bundle, not its copy
    if (doc?.error) doc.error = real(doc.error);
    if (Array.isArray(doc?.notes)) doc.notes = doc.notes.map(real);
    return doc;
  });
}

const { createServer } = await import('vite');
const vite = await createServer({
  root: VIEWER_DIR,
  configFile: false,
  logLevel: 'silent',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

let closing = false;
async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  try { await vite.close(); } catch { /* exiting anyway */ }
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

let server;
let withStagedCopy;
try {
  const { createBundleMcp } = await vite.ssrLoadModule('/src/mcp/bundleMcp.js');
  const { createNodeFolderAdapter } = await vite.ssrLoadModule('/src/mcp/nodeFolderAdapter.js');
  ({ withStagedCopy } = await vite.ssrLoadModule('/src/mcp/stagedCopy.js'));
  const { createNodeHistoryStore } = await vite.ssrLoadModule('/src/mcp/nodeHistoryStore.js');
  const { parseErrorReply } = await vite.ssrLoadModule('/src/mcp/mcpProtocol.js');
  const adapter = createNodeFolderAdapter(bundleDir);
  const history = createNodeHistoryStore(bundleDir);
  server = { mcp: createBundleMcp({ adapter, name: adapter.name, history, runQuery }), parseErrorReply };
} catch (err) {
  process.stderr.write(`oebf-mcp: could not load the server: ${err?.stack ?? err}\n`);
  await shutdown(1);
}

const send = (msg) => { process.stdout.write(`${JSON.stringify(msg)}\n`); };
const pending = new Set();

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); }
  catch { send(server.parseErrorReply()); return; }
  const p = server.mcp.handle(msg)
    .then((reply) => { if (reply !== null) send(reply); })
    .catch((err) => send({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: err?.message ?? String(err) } }))
    .finally(() => pending.delete(p));
  pending.add(p);
});
rl.on('close', async () => {
  await Promise.allSettled([...pending]);
  await shutdown(0);
});

process.stderr.write(`oebf-mcp: serving ${bundleDir}\n`);
