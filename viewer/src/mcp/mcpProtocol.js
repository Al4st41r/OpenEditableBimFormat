/**
 * mcpProtocol.js — the JSON-RPC side of a Model Context Protocol server, with no transport (#283).
 *
 * Only what a tools-only server needs: initialize, ping, tools/list and tools/call. Notifications (messages without
 * an id) get no reply. The transport (stdio in scripts/mcp/oebf-mcp.mjs, HTTP in scripts/ai-eval/mcpServer.js) parses
 * each message and writes back what `handle` returns.
 *
 * @modelcontextprotocol/sdk is not installed in viewer/, so the protocol is written out here.
 */

export const PROTOCOL_VERSION = '2025-06-18';

/** JSON-RPC error codes used here. */
export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
};

/** The reply to a message that is not JSON: the transport sends it itself, as it has no id to answer. */
export const parseErrorReply = () => ({ jsonrpc: '2.0', id: null, error: { code: RPC_ERRORS.parse, message: 'Parse error' } });

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {object} o
 * @param {{ name: string, description: string, inputSchema: object }[]} o.tools - MCP tool definitions
 * @param {(name: string, args: object) => Promise<{ content: string, isError?: boolean }>} o.call
 * @param {{ name: string, version: string }} o.serverInfo
 * @param {string} [o.instructions] - sent in the initialize result, for the client to show its model
 * @returns {{ handle: (msg: any) => Promise<object|object[]|null> }}
 */
export function createMcpHandler({ tools, call, serverInfo, instructions }) {
  async function one(msg) {
    if (!isObj(msg)) return { jsonrpc: '2.0', id: null, error: { code: RPC_ERRORS.invalidRequest, message: 'Invalid Request' } };
    const { id, method, params } = msg;
    if (id === undefined || id === null) return null;   // a notification: no reply
    const reply = (result) => ({ jsonrpc: '2.0', id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
    if (typeof method !== 'string') return error(RPC_ERRORS.invalidRequest, 'Invalid Request: no method');
    switch (method) {
      case 'initialize': {
        const result = {
          protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
        };
        if (instructions) result.instructions = instructions;
        return reply(result);
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools });
      case 'tools/call': {
        const name = params?.name;
        if (!tools.some((t) => t.name === name)) return error(RPC_ERRORS.invalidParams, `Unknown tool: ${name}`);
        const args = params?.arguments ?? {};
        if (!isObj(args)) return error(RPC_ERRORS.invalidParams, 'arguments must be an object');
        try {
          const r = await call(name, args);
          return reply({ content: [{ type: 'text', text: String(r.content) }], isError: !!r.isError });
        } catch (err) {
          return error(RPC_ERRORS.internal, err?.message ?? String(err));
        }
      }
      default:
        return error(RPC_ERRORS.methodNotFound, `Method not found: ${method}`);
    }
  }

  return {
    /**
     * Answer one message or a batch. Returns the reply, an array of replies for a batch, or null when nothing is to
     * be sent (a notification, or a batch of notifications).
     */
    async handle(msg) {
      if (!Array.isArray(msg)) return one(msg);
      if (msg.length === 0) return { jsonrpc: '2.0', id: null, error: { code: RPC_ERRORS.invalidRequest, message: 'Invalid Request: empty batch' } };
      const out = (await Promise.all(msg.map(one))).filter(Boolean);
      return out.length ? out : null;
    },
  };
}
