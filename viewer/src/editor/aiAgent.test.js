import { describe, it, expect, vi } from 'vitest';
import { runAgent, buildRequest, describeToolCall, isCancel, DEFAULT_MODEL } from './aiAgent.js';

/** A fake client whose stream() returns the scripted messages in turn and records each request. */
function fakeClient(turns) {
  const requests = [];
  return {
    requests,
    beta: { messages: { stream(params) {
      requests.push(structuredClone(params));
      const msg = turns.shift();
      const handlers = {};
      return {
        on(ev, fn) { handlers[ev] = fn; return this; },
        async finalMessage() {
          if (msg instanceof Error) throw msg;
          for (const b of msg.content) if (b.type === 'text') handlers.text?.(b.text);
          return msg;
        },
      };
    } } },
  };
}
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });

describe('buildRequest', () => {
  it('uses adaptive thinking, a cached system block and the default refusal fallback on Opus 5.5', () => {
    const r = buildRequest({ model: DEFAULT_MODEL, system: 'S', tools: [], messages: [] });
    expect(r.model).toBe('claude-opus-5-5');
    expect(r.thinking).toEqual({ type: 'adaptive' });
    expect(r.system[0]).toEqual({ type: 'text', text: 'S', cache_control: { type: 'ephemeral' } });
    expect(r.fallbacks).toBe('default');
    expect(r.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(r).not.toHaveProperty('temperature');
  });
  it('sends no fallback for Haiku 5.5, which has none', () => {
    const r = buildRequest({ model: 'claude-haiku-5-5', system: 'S', tools: [], messages: [] });
    expect(r).not.toHaveProperty('fallbacks');
    expect(r).not.toHaveProperty('betas');
  });
});

describe('describeToolCall', () => {
  it('names the file or the commands', () => {
    expect(describeToolCall('read_entity', { path: 'paths/p.json' })).toBe('Reading paths/p.json');
    expect(describeToolCall('apply', { commands: [{ command: 'add_path' }, { command: 'add_element' }] })).toBe('Applying add_path, add_element');
  });
});

describe('runAgent', () => {
  it('runs tools until the model answers, sending every result of a turn in one message', async () => {
    const client = fakeClient([
      { stop_reason: 'tool_use', content: [toolUse('t1', 'read_entity', { path: 'a.json' }), toolUse('t2', 'read_entity', { path: 'b.json' })] },
      { stop_reason: 'tool_use', content: [toolUse('t3', 'write_entity', { path: 'a.json', content: {} })] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] },
    ]);
    const execute = vi.fn(async (name) => (name === 'write_entity' ? { content: 'bad', isError: true } : { content: '{}', isError: false }));
    const started = [];
    const messages = [];
    const r = await runAgent({ client, model: DEFAULT_MODEL, system: 'S', tools: [], messages, prompt: 'go', execute, onToolStart: (l) => started.push(l.label) });
    expect(r).toMatchObject({ text: 'Done.', stopReason: 'end_turn', toolCalls: 3 });
    expect(started).toEqual(['Reading a.json', 'Reading b.json', 'Writing a.json']);
    expect(messages[0]).toEqual({ role: 'user', content: 'go' });
    expect(messages[2].content.map((b) => b.tool_use_id)).toEqual(['t1', 't2']);
    expect(messages[4].content[0]).toMatchObject({ tool_use_id: 't3', is_error: true, content: 'bad' });
    expect(client.requests).toHaveLength(3);
  });

  it('sums usage over every turn, counting a missing field as 0', async () => {
    const client = fakeClient([
      { stop_reason: 'tool_use', content: [toolUse('t1', 'read_entity', { path: 'a.json' })],
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0 } },
      { stop_reason: 'tool_use', content: [toolUse('t2', 'read_entity', { path: 'b.json' })],
        usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 1000 } },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] },
    ]);
    const execute = vi.fn(async () => ({ content: '{}', isError: false }));
    const r = await runAgent({ client, model: DEFAULT_MODEL, system: 'S', tools: [], messages: [], prompt: 'go', execute });
    expect(r.usage).toEqual({ input_tokens: 17, output_tokens: 8, cache_creation_input_tokens: 1000, cache_read_input_tokens: 1000, turns: 3 });
  });

  it('does not run the tools of a turn cut off at max_tokens', async () => {
    const client = fakeClient([{ stop_reason: 'max_tokens', content: [toolUse('t1', 'write_entity', { path: 'a.json' })] }]);
    const execute = vi.fn();
    await expect(runAgent({ client, model: DEFAULT_MODEL, system: 'S', tools: [], messages: [], prompt: 'go', execute })).rejects.toThrow(/cut off/);
    expect(execute).not.toHaveBeenCalled();
  });

  it('stops on a refusal without running tools', async () => {
    const client = fakeClient([{ stop_reason: 'refusal', content: [] }]);
    const execute = vi.fn();
    const r = await runAgent({ client, model: DEFAULT_MODEL, system: 'S', tools: [], messages: [], prompt: 'go', execute });
    expect(r.stopReason).toBe('refusal');
    expect(execute).not.toHaveBeenCalled();
  });

  it('retries a turn that failed outside the API (a broken stream) and then carries on', async () => {
    const client = fakeClient([new Error('stream dropped'), { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }]);
    const r = await runAgent({ client, model: DEFAULT_MODEL, system: 'S', tools: [], messages: [], prompt: 'go', execute: vi.fn() });
    expect(r.text).toBe('ok');
  });

  it('refuses further tool calls past the limit', async () => {
    const turn = () => ({ stop_reason: 'tool_use', content: [toolUse(`t${Math.random()}`, 'read_entity', { path: 'a.json' })] });
    const client = fakeClient([turn(), turn(), turn(), { stop_reason: 'end_turn', content: [] }]);
    const execute = vi.fn(async () => ({ content: '{}', isError: false }));
    const r = await runAgent({ client, model: DEFAULT_MODEL, system: 'S', tools: [], messages: [], prompt: 'go', execute, maxToolCalls: 2 });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(r.toolCalls).toBe(3);
  });

  it('stops before the next turn once cancelled', async () => {
    const ctl = new AbortController(); ctl.abort();
    const err = await runAgent({ client: fakeClient([]), model: DEFAULT_MODEL, system: 'S', tools: [], messages: [], prompt: 'go', execute: vi.fn(), signal: ctl.signal }).catch((e) => e);
    expect(isCancel(err)).toBe(true);
  });
});
