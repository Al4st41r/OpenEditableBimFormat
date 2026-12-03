/**
 * run.eval.js — the live evaluation of the AI palette (#246). Run with `npm run ai-eval` (Vitest, so the Vite
 * transforms the palette code uses work). Not part of `npm test`.
 *
 * Environment:
 *   AI_EVAL_MODE      cli (default: headless `claude -p` on the signed-in login) | api (ANTHROPIC_API_KEY)
 *                     | reference (no model: checks pass on each task's reference answer and fail on the bundle as is)
 *   AI_EVAL_MODELS    comma list, default claude-opus-5-5
 *   AI_EVAL_BUNDLES   comma list, default terraced-house,nmb-two-storey
 *   AI_EVAL_TASKS     comma list of task ids, or "issue" / "bench"; default all
 *   AI_EVAL_GUIDE     full (default) | capped (condensed guide lines cut to 200 characters, the prompt before #246)
 *   AI_EVAL_REPEATS   default 1
 *   AI_EVAL_CONCURRENCY  runs at once, default 2
 *   AI_EVAL_LABEL     added to the results file name
 *
 * Writes viewer/scripts/ai-eval/results/<UTC stamp>[-label].jsonl and .md (the summary table, also printed).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from 'vitest';
import { createSession } from './session.js';
import { selectTasks } from './tasks.js';
import { runApi, runCli, UsageLimit } from './runners.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const list = (v, d) => String(v ?? d).split(',').map((x) => x.trim()).filter(Boolean);

const MODE = env.AI_EVAL_MODE || 'cli';
const MODELS = list(env.AI_EVAL_MODELS, 'claude-opus-5-5');
const BUNDLES = list(env.AI_EVAL_BUNDLES, 'terraced-house,nmb-two-storey');
const TASKS = selectTasks(env.AI_EVAL_TASKS);
const GUIDE = env.AI_EVAL_GUIDE || 'full';
const REPEATS = Number(env.AI_EVAL_REPEATS || 1);
const CONCURRENCY = Number(env.AI_EVAL_CONCURRENCY || 2);

/** Checks rows for a finished session: the task's own, then the harness's validation row. */
async function score(session, task, variant, answer) {
  let rows;
  try { rows = await variant.check(session, answer); }
  catch (err) { rows = [['check ran', false, err.message]]; }
  const changes = await session.store.changes();
  if (task.edit) {
    const np = await session.introducedProblems();
    rows.push(['no new validation problems', np.length === 0, np.slice(0, 5).map((p) => `${p.code} ${p.path}: ${p.message}`)]);
  } else {
    rows.push(['nothing staged', changes.length === 0, changes.map((c) => c.path)]);
  }
  return {
    rows: rows.map(([label, ok, detail]) => ({ label, ok: !!ok, detail: detail ?? null })),
    pass: rows.every((r) => r[1]),
    filesChanged: changes.map((c) => ({ path: c.path, kind: c.before === null ? 'added' : c.after === null ? 'deleted' : 'changed' })),
  };
}

async function runJob({ bundle, task, model, repeat }) {
  const variant = task.bundles[bundle];
  const session = await createSession({ bundle, guide: GUIDE });
  const rec = {
    stamp: new Date().toISOString(), bundle, task: task.id, source: task.source, model, mode: MODE, guide: GUIDE, repeat,
    instruction: variant.instruction, systemTokensEstimate: session.systemTokensEstimate,
    baselineProblems: session.baselineProblems.length, baselineValidationMs: Math.round(session.baselineValidationMs),
  };
  let out;
  if (MODE === 'api') out = await runApi({ session, model, prompt: variant.instruction });
  else out = await runCli({ session, model, prompt: variant.instruction });
  Object.assign(rec, {
    result: out.text ?? null, error: out.error ?? null, stopReason: out.stopReason ?? null, numTurns: out.numTurns ?? null,
    durationMs: out.durationMs ?? null, wallMs: out.wallMs ?? null, usage: out.usage ?? null,
    costUsd: out.costUsd ?? null, costSource: out.costSource ?? null, computedCostUsd: out.computedCostUsd ?? out.costUsd ?? null,
    modelUsage: out.modelUsage ?? null, permissionDenials: out.permissionDenials ?? null, mcpMethods: out.mcpLog ? [...new Set(out.mcpLog)] : null,
  });
  const calls = session.calls;
  rec.toolCalls = calls;
  rec.toolCallCount = calls.length;
  rec.guideReads = calls.filter((c) => c.name === 'read_entity' && /OEBF-GUIDE\.md$/.test(c.target)).length;
  rec.rejectedWrites = calls.filter((c) => session.isWrite(c.name) && c.isError).map((c) => ({ name: c.name, target: c.target, error: c.error }));
  rec.writeValidationMs = calls.filter((c) => session.isWrite(c.name)).map((c) => c.ms);
  Object.assign(rec, await score(session, task, variant, out.text ?? ''));
  if (rec.error) rec.pass = false;
  return rec;
}

/** Offline: each reference answer passes its checks, and the bundle as it is does not. */
async function runReference({ bundle, task }) {
  const variant = task.bundles[bundle];
  const s0 = await createSession({ bundle, guide: 'full' });
  const before = await score(s0, task, variant, '');
  const s1 = await createSession({ bundle, guide: 'full' });
  if (variant.reference) await variant.reference(s1.store);
  const after = await score(s1, task, variant, variant.answer ?? '');
  return {
    bundle, task: task.id, mode: 'reference', pass: after.pass && !before.pass,
    referencePass: after.pass, untouchedPass: before.pass,
    failedOnReference: after.rows.filter((r) => !r.ok), filesChanged: after.filesChanged,
  };
}

const fmt = (n, d = 0) => (n == null ? '' : Number(n).toLocaleString('en-GB', { maximumFractionDigits: d, minimumFractionDigits: d }));

function summary(recs) {
  const head = '| bundle | task | model | guide | pass | tools | guide reads | rejected | input | output | cache read | cache write | cost US$ | time s | failed checks |';
  const lines = [head, head.replace(/[^|]+/g, '---')];
  for (const r of recs) {
    const u = r.usage ?? {};
    const failed = (r.rows ?? []).filter((x) => !x.ok).map((x) => x.label).join('; ') + (r.error ? ` ERROR: ${r.error}` : '');
    lines.push(`| ${r.bundle} | ${r.task} | ${r.model} | ${r.guide} | ${r.pass ? 'yes' : 'no'} | ${r.toolCallCount} | ${r.guideReads} | ${r.rejectedWrites?.length ?? 0} | ${fmt(u.input_tokens)} | ${fmt(u.output_tokens)} | ${fmt(u.cache_read_input_tokens)} | ${fmt(u.cache_creation_input_tokens)} | ${fmt(r.costUsd, 3)} | ${fmt((r.durationMs ?? 0) / 1000, 0)} | ${failed} |`);
  }
  const cost = recs.reduce((a, r) => a + (r.costUsd ?? 0), 0);
  const passed = recs.filter((r) => r.pass).length;
  const ms = recs.flatMap((r) => r.writeValidationMs ?? []);
  const med = ms.length ? [...ms].sort((a, b) => a - b)[Math.floor(ms.length / 2)] : null;
  lines.push('', `${passed} of ${recs.length} passed; total cost US$ ${fmt(cost, 2)}; write calls ${ms.length}, validation time median ${fmt(med, 0)} ms, max ${fmt(ms.length ? Math.max(...ms) : null, 0)} ms.`);
  return lines.join('\n');
}

test('AI palette live evaluation', async () => {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const dir = path.join(HERE, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${stamp}${MODE === 'reference' ? '-reference' : ''}${env.AI_EVAL_LABEL ? `-${env.AI_EVAL_LABEL}` : ''}`);

  const jobs = [];
  for (let repeat = 1; repeat <= REPEATS; repeat++) {
    for (const model of (MODE === 'reference' ? ['-'] : MODELS)) {
      for (const bundle of BUNDLES) for (const task of TASKS) if (task.bundles[bundle]) jobs.push({ bundle, task, model, repeat });
    }
  }
  if (MODE === 'reference') {
    const recs = [];
    for (const j of jobs) recs.push(await runReference(j));
    fs.writeFileSync(`${base}.jsonl`, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    for (const r of recs) console.log(`${r.pass ? 'ok  ' : 'FAIL'} ${r.bundle} ${r.task}  reference ${r.referencePass} untouched ${r.untouchedPass} ${JSON.stringify(r.failedOnReference)} ${r.filesChanged.map((f) => f.path).join(' ')}`);
    expect(recs.filter((r) => !r.pass).map((r) => `${r.bundle} ${r.task}`)).toEqual([]);
    return;
  }

  console.log(`ai-eval: ${jobs.length} runs, mode ${MODE}, guide ${GUIDE}, concurrency ${CONCURRENCY} -> ${base}.jsonl`);
  const recs = [];
  let stopped = null;
  let next = 0;
  async function worker() {
    while (!stopped && next < jobs.length) {
      const j = jobs[next++];
      try {
        const rec = await runJob(j);
        recs.push(rec);
        fs.appendFileSync(`${base}.jsonl`, `${JSON.stringify(rec)}\n`);
        console.log(`${rec.pass ? 'pass' : 'FAIL'}  ${j.bundle} ${j.task.id} ${j.model}  tools ${rec.toolCallCount}  $${fmt(rec.costUsd, 3)}  ${fmt((rec.durationMs ?? 0) / 1000)} s${rec.error ? `  ERROR ${rec.error}` : ''}`);
      } catch (err) {
        if (err instanceof UsageLimit) { stopped = err.message; console.log(`usage limit reached; stopping: ${err.message}`); return; }
        const rec = { bundle: j.bundle, task: j.task.id, model: j.model, mode: MODE, guide: GUIDE, pass: false, harnessError: err.stack };
        recs.push(rec);
        fs.appendFileSync(`${base}.jsonl`, `${JSON.stringify(rec)}\n`);
        console.log(`HARNESS ERROR ${j.bundle} ${j.task.id} ${j.model}: ${err.stack}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, CONCURRENCY) }, worker));
  const order = (r) => jobs.findIndex((j) => j.bundle === r.bundle && j.task.id === r.task && j.model === r.model);
  recs.sort((a, b) => order(a) - order(b));
  const md = `${summary(recs)}${stopped ? `\n\nStopped early: ${stopped}` : ''}\n`;
  fs.writeFileSync(`${base}.md`, md);
  console.log(`\n${md}`);
}, 24 * 60 * 60 * 1000);
