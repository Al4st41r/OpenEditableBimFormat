/**
 * session.js — one palette session over a bundle folder, wired as editor.js `_loadAiPalette` wires it:
 * base reader → staging store → tool executor with baseline = validateBundle(base), and the system prompt from
 * buildContext. Every tool call is timed and recorded.
 *
 * Runs under Vitest only (aiValidate.js uses import.meta.glob and the guide template is imported with ?raw).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotFoundError } from '../../src/editor/storageAdapter.js';
import { buildContext, condenseGuide, estimateTokens } from '../../src/editor/aiContext.js';
import { createStagingStore, createToolExecutor } from '../../src/editor/aiTools.js';
import { validateEntity, validateBundle, newProblems } from '../../src/editor/aiValidate.js';
import { applyCommands } from '../../src/editor/aiCommands.js';
import guideTemplate from '../../../spec/OEBF-GUIDE-template.md?raw';

export const EXAMPLE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example');

/** Every file of a bundle folder as path -> text (the aiValidate.test.js pattern). */
export function loadFiles(bundleDir) {
  const map = new Map();
  const walk = (dir) => {
    for (const ent of fs.readdirSync(path.join(bundleDir, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(rel);
      else map.set(rel, fs.readFileSync(path.join(bundleDir, rel), 'utf8'));
    }
  };
  walk('');
  return map;
}

/** A read-only reader over a Map, with the adapters' listDir shape (file names directly inside the folder). */
export function memoryReader(map, name = 'bundle') {
  return {
    name,
    async readJson(p) { if (!map.has(p)) throw new NotFoundError(p); return JSON.parse(map.get(p)); },
    async readRaw(p) { if (!map.has(p)) throw new NotFoundError(p); return map.get(p); },
    async listDir(dir) {
      const prefix = `${dir}/`;
      const names = [];
      for (const k of map.keys()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) names.push(k.slice(prefix.length));
      }
      if (!names.length) throw new NotFoundError(dir);
      return names;
    },
  };
}

/** A short description of what a tool call touched: its path, its folder or its commands. */
export function callTarget(name, input = {}) {
  if (name === 'apply') return (Array.isArray(input.commands) ? input.commands : []).map((c) => c?.command).join(', ');
  if (name === 'list_entities') return input.dir || '(top level)';
  return typeof input.path === 'string' ? input.path : '';
}

const WRITES = new Set(['write_entity', 'delete_entity', 'apply']);

/**
 * @param {{ bundle: string, guide: 'full'|'capped' }} o - bundle is the folder name under example/ without .oebf
 */
export async function createSession({ bundle, guide = 'full' }) {
  const files = loadFiles(path.join(EXAMPLE_DIR, `${bundle}.oebf`));
  const base = memoryReader(files, bundle);
  const store = createStagingStore(base);
  const t0 = performance.now();
  const baselineProblems = await validateBundle(base).catch(() => []);
  const baselineValidationMs = performance.now() - t0;
  const executor = createToolExecutor({ store, validateEntity, validateBundle, applyCommands, newProblems, baseline: baselineProblems });

  let { system } = await buildContext(base, { guideFallback: guideTemplate });
  if (guide === 'capped') {
    // the prompt as it was before #246: kept lines cut to 200 characters
    const guideText = files.get('OEBF-GUIDE.md') ?? guideTemplate;
    const full = condenseGuide(guideText);
    const capped = condenseGuide(guideText, { maxLineChars: 200 });
    if (!system.includes(full)) throw new Error('could not find the condensed guide in the system prompt');
    system = system.replace(full, () => capped);
  }

  const calls = [];
  // tool calls run one at a time, as in runAgent: the executor's snapshot/restore assumes it
  let queue = Promise.resolve();
  function execute(name, input) {
    const run = async () => {
      const t = performance.now();
      let r;
      try { r = await executor.execute(name, input ?? {}); }
      catch (err) { r = { content: `The tool failed: ${err.message}`, isError: true }; }
      const ms = Math.round((performance.now() - t) * 10) / 10;
      const rec = { name, target: callTarget(name, input), isError: !!r.isError, ms };
      if (r.isError) rec.error = String(r.content).slice(0, 2000);
      if (name === 'apply') rec.commands = input?.commands;
      calls.push(rec);
      return r;
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  return {
    bundle, guide, base, store, files, system, systemTokensEstimate: estimateTokens(system),
    baselineProblems, baselineValidationMs, calls, execute,
    /** Problems the staged bundle has that the original did not. */
    async introducedProblems() { return newProblems(baselineProblems, await validateBundle(store)); },
    isWrite: (name) => WRITES.has(name),
  };
}
