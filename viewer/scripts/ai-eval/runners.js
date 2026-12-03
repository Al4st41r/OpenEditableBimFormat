/**
 * runners.js — run one instruction against a session, either through the palette's own agent loop on the API
 * ("api", needs ANTHROPIC_API_KEY) or through headless Claude Code on the signed-in login ("cli").
 *
 * The cli path is not the palette: Claude Code wraps the request in its own framing, names the tools
 * mcp__oebf__<name>, sends them over MCP, and sets its own thinking and cache breakpoints. The system prompt and the
 * tools (names aside) are the palette's.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { runAgent } from '../../src/editor/aiAgent.js';
import { AI_TOOLS } from '../../src/editor/aiTools.js';
import { startMcpServer } from './mcpServer.js';

/**
 * US$ per million tokens (Claude API list prices, from the claude-api skill, cached 2026-11-03). Cache writes are the
 * 5-minute writes at 1.25 x input; cache reads 0.1 x input (Opus 5.5's $0.20 is stated). Haiku 5.5 is priced for
 * prompts up to 100K tokens.
 */
export const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cache_write: 5, cache_read: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cache_write: 2.5, cache_read: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cache_write: 0.125, cache_read: 0.01 },
};

/** Cost in US$ of a usage total at list prices, or null for an unknown model. */
export function costOf(model, u) {
  const p = PRICES[model];
  if (!p || !u) return null;
  return ((u.input_tokens || 0) * p.input + (u.output_tokens || 0) * p.output
    + (u.cache_creation_input_tokens || 0) * p.cache_write + (u.cache_read_input_tokens || 0) * p.cache_read) / 1e6;
}

/** The account's usage limit was reached: stop the whole run, nothing is wrong with the model. */
export class UsageLimit extends Error {}
const LIMIT_MARKERS = ['hit your', 'usage limit', 'rate limit', 'rate_limit', 'overloaded', 'credit balance'];

const pickUsage = (u = {}) => ({
  input_tokens: u.input_tokens ?? 0,
  output_tokens: u.output_tokens ?? 0,
  cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
  cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
});

// ── api ──────────────────────────────────────────────────────────────────────

export async function runApi({ session, model, prompt }) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 });
  const t0 = Date.now();
  try {
    const r = await runAgent({ client, model, system: session.system, tools: AI_TOOLS, messages: [], prompt, execute: session.execute });
    const usage = pickUsage(r.usage);
    return {
      text: r.text, stopReason: r.stopReason, numTurns: r.usage.turns, durationMs: Date.now() - t0, usage,
      costUsd: costOf(model, usage), costSource: 'computed from usage at list prices',
    };
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) throw new UsageLimit(err.message);
    const usage = err.usage ? pickUsage(err.usage) : null;
    return { error: err.message, durationMs: Date.now() - t0, usage, costUsd: usage ? costOf(model, usage) : null, costSource: 'computed' };
  }
}

// ── cli ──────────────────────────────────────────────────────────────────────

export const CLI_TIMEOUT_MS = 10 * 60 * 1000;

function runProcess(cmd, args, { input, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5000); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: `${stderr}${err.message}`, timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    child.stdin.end(input);
  });
}

export async function runCli({ session, model, prompt, effort = 'medium' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oebf-ai-eval-'));   // an empty cwd: no CLAUDE.md, no project files
  const server = await startMcpServer(session.execute);
  const t0 = Date.now();
  try {
    const systemFile = path.join(dir, 'system.md');
    const mcpFile = path.join(dir, 'mcp.json');
    fs.writeFileSync(systemFile, session.system);
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { oebf: { type: 'http', url: server.url } } }));
    const allowed = AI_TOOLS.map((t) => `mcp__oebf__${t.name}`).join(',');
    const args = [
      '-p', '--model', model, '--effort', effort, '--output-format', 'json',
      '--system-prompt-file', systemFile,
      '--strict-mcp-config', '--mcp-config', mcpFile,
      '--tools', '', '--allowedTools', allowed,
      '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
    ];
    const env = { ...process.env, MAX_MCP_OUTPUT_TOKENS: '60000', MCP_TOOL_TIMEOUT: '300000' };
    const p = await runProcess('claude', args, { input: prompt, cwd: dir, env, timeoutMs: CLI_TIMEOUT_MS });
    const durationMs = Date.now() - t0;
    if (p.timedOut) return { error: `claude -p timed out after ${CLI_TIMEOUT_MS / 60000} min`, durationMs, mcpLog: server.log };
    let d;
    try { d = JSON.parse(p.stdout); }
    catch { return { error: `claude -p exit ${p.code}: ${(p.stderr || p.stdout).slice(0, 500)}`, durationMs, mcpLog: server.log }; }
    const usage = pickUsage(d.usage);
    const out = {
      text: typeof d.result === 'string' ? d.result : '', stopReason: d.stop_reason ?? d.subtype, numTurns: d.num_turns,
      durationMs: d.duration_ms ?? durationMs, wallMs: durationMs, usage, costUsd: d.total_cost_usd ?? null,
      costSource: 'claude -p total_cost_usd', computedCostUsd: costOf(model, usage),
      modelUsage: d.modelUsage, subtype: d.subtype, isError: !!d.is_error, mcpLog: server.log,
      permissionDenials: d.permission_denials,
    };
    if (d.is_error && LIMIT_MARKERS.some((m) => String(d.result).toLowerCase().includes(m))) throw new UsageLimit(String(d.result).slice(0, 300));
    if (d.is_error) out.error = String(d.result ?? d.subtype).slice(0, 500);
    return out;
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
