/**
 * mcpServer.js — a minimal MCP server over Streamable HTTP (JSON responses only) that exposes the palette's tools
 * (AI_TOOLS) and runs them through a session's executor. Only what `claude -p` needs: initialize,
 * notifications/initialized, tools/list, tools/call and ping. Listens on 127.0.0.1 on a random port.
 *
 * @modelcontextprotocol/sdk is not installed in viewer/, so the JSON-RPC is written out here.
 */

import http from 'node:http';
import { AI_TOOLS } from '../../src/editor/aiTools.js';

const PROTOCOL = '2025-06-18';

/** The palette's tools as MCP tool definitions. */
export const MCP_TOOLS = AI_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));

/**
 * @param {(name: string, input: object) => Promise<{content: string, isError: boolean}>} execute
 * @returns {Promise<{ url: string, close: () => Promise<void>, log: object[] }>}
 */
export async function startMcpServer(execute) {
  const log = [];   // every JSON-RPC method seen, for debugging the harness

  async function handle(msg) {
    const { id, method, params } = msg ?? {};
    log.push(method);
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (id === undefined || id === null) return null;   // a notification: no reply
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'oebf', version: '0.1.0' },
        });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: MCP_TOOLS });
      case 'tools/call': {
        const name = params?.name;
        if (!MCP_TOOLS.some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
        const r = await execute(name, params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: String(r.content) }], isError: !!r.isError });
      }
      default:
        return error(-32601, `Method not found: ${method}`);
    }
  }

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(body); }
      catch {
        res.writeHead(400, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }
      try {
        const out = Array.isArray(msg) ? (await Promise.all(msg.map(handle))).filter(Boolean) : await handle(msg);
        if (out === null || (Array.isArray(out) && out.length === 0)) { res.writeHead(202).end(); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: err.message } }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    log,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
