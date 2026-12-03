/**
 * aiAgent.js — The agent loop behind the AI command palette (Ctrl+K).
 *
 * One instruction runs as a manual tool-use loop over the Claude Messages API: stream a turn, run the tools it asks
 * for (read, list, write, delete, apply — aiTools.js), send their results back, and repeat until the model answers
 * without a tool call. Writes go to a staging store, never to the bundle; the palette shows the diffs and the user
 * confirms. The loop is capped by a number of tool calls and is cancelled through an AbortSignal (Escape).
 *
 * The client is passed in, so tests drive the loop with a fake; the palette builds a real one with `createClient`.
 */

import Anthropic from '@anthropic-ai/sdk';

/** Models offered in the palette. Claude Opus 5.5 is the default. */
export const AI_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
];
export const DEFAULT_MODEL = AI_MODELS[0].id;

/** Where the user's own API key is kept in the browser until the desktop app (#10) moves it to the OS keychain. */
export const API_KEY_STORAGE = 'oebf-claude-api-key';
export const MODEL_STORAGE = 'oebf-claude-model';

/** Tool calls one instruction may make before the loop stops. A multi-step edit reads several files first. */
export const MAX_TOOL_CALLS = 30;

/** Models with a server-side refusal fallback (`fallbacks: "default"`); Claude Haiku 5.5 has none. */
const HAS_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * A browser client with the user's key. The key goes only to api.anthropic.com, which allows browser calls when the
 * client says so; that is why `dangerouslyAllowBrowser` is set: the key is the user's own and stays in their browser.
 */
export function createClient(apiKey) {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

/**
 * The request for one turn. Pure, so tests can check it.
 * The system prompt and tools are stable within an instruction, so the cache breakpoint on the system block lets
 * later turns read them from the prompt cache.
 */
export function buildRequest({ model, system, tools, messages }) {
  const params = {
    model,
    max_tokens: 64000,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    tools,
    messages,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium' },
  };
  if (HAS_FALLBACK.has(model)) {
    params.betas = [FALLBACK_BETA];
    params.fallbacks = 'default';
  }
  return params;
}

/** A short status line for a tool call, eg "Reading elements/element-wall-south-gf.json". */
export function describeToolCall(name, input = {}) {
  const p = typeof input?.path === 'string' ? input.path : '';
  switch (name) {
    case 'read_entity': return `Reading ${p}`;
    case 'list_entities': return `Listing ${input?.dir || 'the bundle'}`;
    case 'write_entity': return `Writing ${p}`;
    case 'delete_entity': return `Deleting ${p}`;
    case 'apply': {
      const cmds = Array.isArray(input?.commands) ? input.commands.map((c) => c?.command).filter(Boolean) : [];
      return `Applying ${cmds.length ? cmds.join(', ') : 'commands'}`;
    }
    default: return `Calling ${name}`;
  }
}

class StopError extends Error {}

const USAGE_FIELDS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

/** Add one turn's `usage` to the running total; a missing field counts 0. */
function addUsage(total, u) {
  for (const k of USAGE_FIELDS) total[k] += Number(u?.[k]) || 0;
  total.turns += 1;
}

/**
 * Run one instruction to the end.
 *
 * @param {object} o
 * @param {{ beta: { messages: { stream: Function } } }} o.client
 * @param {string} o.model
 * @param {string} o.system
 * @param {object[]} o.tools - Claude tool definitions
 * @param {object[]} o.messages - the conversation so far; the instruction and every turn are appended to it, so a
 *   follow-up instruction in the same palette session continues it
 * @param {string} o.prompt - the user's instruction
 * @param {(name: string, input: object) => Promise<{ content: string, isError: boolean }>} o.execute
 * @param {AbortSignal} [o.signal]
 * @param {(delta: string) => void} [o.onText] - streamed answer text
 * @param {(line: { name: string, input: object, label: string }) => void} [o.onToolStart]
 * @param {(line: { name: string, input: object, label: string, isError: boolean, content: string }) => void} [o.onToolDone]
 * @param {(status: string) => void} [o.onStatus] - "Thinking", "Writing"
 * @param {number} [o.maxToolCalls]
 * @returns {Promise<{ text: string, stopReason: string, toolCalls: number, usage: object }>} `usage` is summed over
 *   every turn: input, output, cache write and cache read tokens, and the number of turns
 */
export async function runAgent({
  client, model, system, tools, messages, prompt, execute, signal,
  onText = () => {}, onToolStart = () => {}, onToolDone = () => {}, onStatus = () => {},
  maxToolCalls = MAX_TOOL_CALLS,
}) {
  messages.push({ role: 'user', content: prompt });
  let toolCalls = 0;
  let text = '';
  let retries = 0;
  const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, turns: 0 };
  for (;;) {
    if (signal?.aborted) throw abortError();
    onStatus('Thinking');
    const stream = client.beta.messages.stream(buildRequest({ model, system, tools, messages }), { signal });
    stream.on?.('text', (delta) => { text += delta; onText(delta); });
    stream.on?.('streamEvent', (event) => {
      if (event?.type === 'content_block_start' && event.content_block?.type === 'tool_use') onStatus(`Preparing ${event.content_block.name}`);
    });
    let message;
    try {
      message = await stream.finalMessage();
      retries = 0;
    } catch (err) {
      // An API error (and a cancel) is final. A tool input that could not be parsed, or a dropped connection, is
      // retried twice: the failed turn was never appended, so nothing runs twice.
      if (signal?.aborted || err instanceof Anthropic.APIError || retries++ >= 2) throw err;
      onStatus('Retrying the last turn');
      continue;
    }

    addUsage(usage, message.usage);
    const stop = message.stop_reason;
    if (stop === 'refusal') {
      messages.push({ role: 'assistant', content: message.content });
      return { text, stopReason: stop, toolCalls, usage };
    }
    if (stop === 'pause_turn') { messages.push({ role: 'assistant', content: message.content }); continue; }

    const uses = message.content.filter((b) => b.type === 'tool_use');
    messages.push({ role: 'assistant', content: message.content });
    if (uses.length === 0) return { text, stopReason: stop, toolCalls, usage };
    if (stop === 'max_tokens') throw Object.assign(new StopError('The reply was cut off in the middle of a tool call; nothing from that turn was run.'), { usage });

    // every result of one turn goes back in one user message
    const results = [];
    for (const use of uses) {
      const label = describeToolCall(use.name, use.input);
      if (++toolCalls > maxToolCalls) {
        results.push({ type: 'tool_result', tool_use_id: use.id, is_error: true, content: `Tool call limit (${maxToolCalls}) reached. Stop and summarise what you staged.` });
        onToolDone({ name: use.name, input: use.input, label, isError: true, content: 'limit reached' });
        continue;
      }
      onToolStart({ name: use.name, input: use.input, label });
      let r;
      try { r = await execute(use.name, use.input ?? {}); }
      catch (err) { r = { content: `The tool failed: ${err.message}`, isError: true }; }
      results.push({ type: 'tool_result', tool_use_id: use.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
      onToolDone({ name: use.name, input: use.input, label, isError: !!r.isError, content: r.content });
    }
    messages.push({ role: 'user', content: results });
    if (toolCalls > maxToolCalls + 2) throw Object.assign(new StopError(`Stopped after ${maxToolCalls} tool calls.`), { usage });
    if (text && !text.endsWith('\n')) { text += '\n'; onText('\n'); }
  }
}

function abortError() {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

/** Whether an error is the user cancelling (Escape), from the SDK or the loop. */
export function isCancel(err) {
  return err?.name === 'AbortError' || err instanceof Anthropic.APIUserAbortError;
}

/** A readable message for an error from the API: a bad key and rate limits are the common ones. */
export function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'The API key was not accepted. Check it under Settings in the palette.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'This API key may not use that model.';
  if (err instanceof Anthropic.NotFoundError) return 'The model was not found for this API key.';
  if (err instanceof Anthropic.RateLimitError) return 'Rate limited by the API. Wait a moment and try again.';
  if (err instanceof Anthropic.APIConnectionError) return 'Could not reach api.anthropic.com. Check the connection.';
  if (err instanceof Anthropic.APIError) return `The API returned an error: ${err.message}`;
  return err?.message ?? String(err);
}
