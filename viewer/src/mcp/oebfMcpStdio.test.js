import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEWER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(VIEWER, 'scripts/mcp/oebf-mcp.mjs');
const EXAMPLE = path.resolve(VIEWER, '../example/terraced-house.oebf');

let dir;
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = null; });

/** Run the server over `bundle`, send `lines` on stdin, close it and collect stdout lines, stderr and the exit code. */
function run(args, lines, { wantReplies = 0 } = {}) {
  return new Promise((resolve, reject) => {
    // from another folder, to show the script finds its modules from its own location
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (wantReplies && out.split('\n').filter(Boolean).length >= wantReplies) child.stdin.end();
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, replies: out.split('\n').filter(Boolean), stderr: err }));
    for (const l of lines) child.stdin.write(`${l}\n`);
    if (!wantReplies) child.stdin.end();
  });
}

describe('oebf-mcp.mjs (stdio)', () => {
  it('answers initialize, tools/list and tools/call as one JSON message per line', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-mcp-stdio-'));
    fs.cpSync(EXAMPLE, dir, { recursive: true });
    const msgs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_entity', arguments: { path: 'manifest.json' } } },
    ];
    const { code, replies } = await run([dir], [...msgs.map((m) => JSON.stringify(m)), 'not json'], { wantReplies: 4 });
    expect(code).toBe(0);
    const parsed = replies.map((l) => JSON.parse(l));   // every stdout line is a JSON message
    const byId = Object.fromEntries(parsed.filter((m) => m.id !== null).map((m) => [m.id, m]));
    expect(parsed.find((m) => m.id === null).error.code).toBe(-32700);
    expect(byId[1].result.serverInfo.name).toMatch(/^oebf/);
    expect(byId[1].result.instructions).toMatch(/commit/);
    expect(byId[2].result.tools.map((t) => t.name)).toContain('commit');
    expect(byId[3].result.isError).toBe(false);
    expect(JSON.parse(byId[3].result.content[0].text)).toEqual(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')));
  }, 60000);

  it('prints help, and refuses a folder that is not a bundle', async () => {
    const help = await run(['--help'], []);
    expect(help.code).toBe(0);
    expect(help.replies.join('\n')).toMatch(/Usage: oebf-mcp <bundle-folder>/);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-mcp-empty-'));
    const bad = await run([dir], []);
    expect(bad.code).toBe(2);
    expect(bad.replies).toEqual([]);
    expect(bad.stderr).toMatch(/not a bundle folder/);
  }, 30000);
});
