/**
 * mcpServer.js — a minimal MCP server over Streamable HTTP (JSON responses only) that exposes the palette's tools
 * (AI_TOOLS) and runs them through a session's executor. Only what `claude -p` needs: initialize,
 * notifications/initialized, tools/list, tools/call and ping. Listens on 127.0.0.1 on a random port.
 *
 * The JSON-RPC is shared with the stdio server (src/mcp/mcpProtocol.js).
 */

import http from 'node:http';
import { AI_TOOLS } from '../../src/editor/aiTools.js';
import { createMcpHandler, parseErrorReply } from '../../src/mcp/mcpProtocol.js';

/** The palette's tools as MCP tool definitions. */
export const MCP_TOOLS = AI_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));

/**
 * @param {(name: string, input: object) => Promise<{content: string, isError: boolean}>} execute
 * @returns {Promise<{ url: string, close: () => Promise<void>, log: object[] }>}
 */
export async function startMcpServer(execute) {
  const log = [];   // every JSON-RPC method seen, for debugging the harness
  const rpc = createMcpHandler({ tools: MCP_TOOLS, call: execute, serverInfo: { name: 'oebf', version: '0.1.0' } });
  const handle = (msg) => {
    for (const m of Array.isArray(msg) ? msg : [msg]) log.push(m?.method);
    return rpc.handle(msg);
  };

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(body); }
      catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(parseErrorReply()));
        return;
      }
      try {
        const out = await handle(msg);
        if (out === null) { res.writeHead(202).end(); return; }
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
