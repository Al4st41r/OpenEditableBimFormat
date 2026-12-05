#!/usr/bin/env node
/**
 * build-library.mjs — Generate viewer/public/library/materials/library.json
 * from docs/plans/materials-database.csv. The CSV is the single source of
 * truth: do not edit library.json by hand.
 *
 * Run:   node scripts/build-library.mjs
 * Check: node scripts/build-library.mjs --check   (exits 1 if library.json is stale; no writes)
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dir = dirname(fileURLToPath(import.meta.url));
const root  = resolve(__dir, '..');
const csvRel  = 'docs/plans/materials-database.csv';
// Prefer this checkout; fall back to the main checkout only when running inside .worktrees/<name>.
const csvPath = existsSync(resolve(root, csvRel))
  ? resolve(root, csvRel)
  : resolve(root, '..', '..', csvRel);
const outDir  = resolve(root, 'viewer/public/library/materials');
const outPath = resolve(outDir, 'library.json');
const check   = process.argv.includes('--check');

/** Split one CSV line into fields. Supports quoted fields with commas and "" escapes. */
function parseCsvLine(line) {
  const fields = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { fields.push(cur); cur = ''; }
    else cur += c;
  }
  fields.push(cur);
  return fields.map(f => f.trim());
}

const lines   = readFileSync(csvPath, 'utf-8').replace(/\r/g, '').trim().split('\n');
const headers = parseCsvLine(lines[0]);

function col(row, name) {
  const i = headers.indexOf(name);
  return i >= 0 ? (row[i] ?? '') : '';
}

const materials = lines.slice(1).filter(l => l.trim()).map(line => {
  const row = parseCsvLine(line);
  const m = {
    id:            col(row, 'id'),
    name:          col(row, 'name'),
    category:      col(row, 'category_id'),
    category_name: col(row, 'category_name'),
    colour_hex:    col(row, 'colour_hex'),
  };
  // Optional: written only when set (eg see-through Air).
  const opacity = col(row, 'opacity');
  if (opacity !== '') m.opacity = parseFloat(opacity);
  Object.assign(m, {
    carbon_kgCO2e_per_kg:      parseFloat(col(row, 'carbon_kgCO2e_per_kg')) || 0,
    density_kg_per_m3:         parseFloat(col(row, 'density_kg_per_m3')) || 0,
    thermal_conductivity_W_mK: parseFloat(col(row, 'thermal_conductivity_W_mK')) || 0,
    source:                    col(row, 'source'),
    notes:                     col(row, 'notes'),
  });
  return m;
}).filter(m => m.id);

const content = JSON.stringify({ version: '1.0', materials }, null, 2) + '\n';
const current = existsSync(outPath) ? readFileSync(outPath, 'utf-8') : null;

if (check) {
  if (current !== content) {
    console.error(`library.json is out of sync with ${csvRel} (run: node scripts/build-library.mjs)`);
    process.exit(1);
  }
  console.log(`library.json in sync (${materials.length} materials).`);
} else {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outPath, content);
  console.log(`Written ${materials.length} materials to ${outPath}`);
}
