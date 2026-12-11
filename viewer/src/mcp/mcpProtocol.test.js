import { describe, it, expect, vi } from 'vitest';
import { createMcpHandler, parseErrorReply, PROTOCOL_VERSION } from './mcpProtocol.js';

const tools = [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } }];

function handler(call = async (name, args) => ({ content: JSON.stringify(args), isError: false }), extra = {}) {
  return createMcpHandler({ tools, call, serverInfo: { name: 't', version: '1' }, ...extra });
}

describe('createMcpHandler', () => {
  it('answers initialize with the client\'s protocol version, the server info and the instructions', async () => {
    const { handle } = handler(undefined, { instructions: 'Read the guide.' });
    const r = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    expect(r).toEqual({ jsonrpc: '2.0', id: 1, result: {
      protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 't', version: '1' }, instructions: 'Read the guide.',
    } });
    const r2 = await handler().handle({ jsonrpc: '2.0', id: 2, method: 'initialize' });
    expect(r2.result.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(r2.result).not.toHaveProperty('instructions');
  });

  it('answers ping and tools/list', async () => {
    const { handle } = handler();
    expect(await handle({ jsonrpc: '2.0', id: 'a', method: 'ping' })).toEqual({ jsonrpc: '2.0', id: 'a', result: {} });
    expect((await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).result.tools).toEqual(tools);
  });

  it('runs tools/call and wraps the result as text content', async () => {
    const call = vi.fn(async () => ({ content: 'done', isError: true }));
    const r = await handler(call).handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'echo', arguments: { x: 1 } } });
    expect(call).toHaveBeenCalledWith('echo', { x: 1 });
    expect(r.result).toEqual({ content: [{ type: 'text', text: 'done' }], isError: true });
  });

  it('gives no reply to a notification', async () => {
    expect(await handler().handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  });

  it('answers unknown methods with -32601 and unknown tools or bad arguments with -32602', async () => {
    const { handle } = handler();
    expect((await handle({ jsonrpc: '2.0', id: 5, method: 'resources/list' })).error.code).toBe(-32601);
    expect((await handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope' } })).error).toEqual({ code: -32602, message: 'Unknown tool: nope' });
    expect((await handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'echo', arguments: [1] } })).error.code).toBe(-32602);
  });

  it('answers a tool that throws with -32603', async () => {
    const r = await handler(async () => { throw new Error('boom'); }).handle({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'echo' } });
    expect(r.error).toEqual({ code: -32603, message: 'boom' });
  });

  it('answers a batch, leaving out notifications, and null for a batch of notifications only', async () => {
    const { handle } = handler();
    const r = await handle([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ]);
    expect(r.map((m) => m.id)).toEqual([1, 2]);
    expect(await handle([{ jsonrpc: '2.0', method: 'notifications/initialized' }])).toBeNull();
    expect((await handle([])).error.code).toBe(-32600);
  });

  it('answers a message that is not an object with -32600, and has a parse error reply', async () => {
    expect((await handler().handle(42)).error.code).toBe(-32600);
    expect(parseErrorReply()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  });
});
