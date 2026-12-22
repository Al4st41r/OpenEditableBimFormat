#!/usr/bin/env node
/**
 * quantities.mjs — the Quantities panel's net figures for a bundle folder, as one JSON document on stdout (#340).
 *
 *   node viewer/scripts/quantities.mjs <bundle-folder>
 *
 * Prints { parts, slabAreas, rows, totals, skipped, notes, overlaps } from computeQuantities
 * (src/quantities/quantities.js). `oebf query` runs it for its net columns. Read only. Console output goes to stderr;
 * a failure prints a message there, nothing on stdout, and exits with code 1.
 */

import path from 'node:path';

for (const level of ['log', 'info', 'warn', 'debug']) console[level] = (...args) => console.error(...args);

try {
  const [bundle, ...rest] = process.argv.slice(2);
  if (!bundle || rest.length) throw new Error('usage: quantities.mjs <bundle-folder>');
  const { computeQuantities, readQuantityInputs } = await import('../src/quantities/quantities.js');
  const { createNodeFolderAdapter } = await import('../src/mcp/nodeFolderAdapter.js');
  const adapter = createNodeFolderAdapter(path.resolve(bundle));
  await adapter.readJson('model.json');   // readQuantityInputs takes a bundle without one as empty
  const { parts, slabAreas, rows, totals, skipped, notes, overlaps } = computeQuantities(await readQuantityInputs(adapter));
  process.stdout.write(`${JSON.stringify({ parts, slabAreas, rows, totals, skipped, notes, overlaps })}\n`);
} catch (err) {
  console.error(`quantities: ${err?.message ?? err}`);
  process.exitCode = 1;
}
