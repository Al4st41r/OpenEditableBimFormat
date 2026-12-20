/**
 * importOutcomes.test.js — the browser importer's import report against the Python importer's, per IFC class, for the
 * nine buildingSMART Simple-Scene files (#317). ifc-tools/tests/fixtures/buildingsmart/outcomes.json is what the
 * Python importer's report gives (ifc-tools/tests/test_import_outcomes.py keeps it in step); both importers must give
 * the same count found, imported per OEBF kind, folded and skipped (with the reasons) for every class.
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';

const DIR = fileURLToPath(new URL('../../../ifc-tools/tests/fixtures/buildingsmart/', import.meta.url));
const EXPECTED = JSON.parse(readFileSync(`${DIR}outcomes.json`, 'utf8')).files;

function memoryAdapter() {
  const store = new Map();
  return {
    store,
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
}

/** The report's classes in the shape of outcomes.json: class -> {found, imported, folded, skipped, reasons}. */
function outcomes(report) {
  return Object.fromEntries(report.classes.map(({ ifc_class, folded_into, ...row }) => [ifc_class, row]));
}

describe('browser import report matches the Python one per class (#317)', () => {
  test.each(Object.keys(EXPECTED))('%s', async (name) => {
    const adapter = memoryAdapter();
    const res = await importIfcText(readFileSync(`${DIR}${name}`, 'utf8'), adapter, { sourceFile: name });
    expect(outcomes(res.report)).toEqual(EXPECTED[name]);
    // every product accounted for once, and the totals add up
    const t = res.report.totals;
    expect(t.imported + t.folded + t.skipped).toBe(t.found);
    expect(res.report.products).toHaveLength(t.found);
    // what the report says was imported was written; a site, building or facility (#326) is a hierarchy node
    const model = JSON.parse(adapter.store.get('model.json') ?? 'null');
    const nodeIds = new Set();
    const walk = (n) => { if (n && typeof n === 'object') { nodeIds.add(n.id); (n.children ?? []).forEach(walk); } };
    walk(res.hierarchy ?? model?.hierarchy);
    for (const p of res.report.products.filter((o) => o.outcome === 'imported' && o.as === 'spatial')) {
      expect(nodeIds.has(p.id), `${p.ifc_class} ${p.id}`).toBe(true);
    }
    for (const p of res.report.products.filter((o) => o.outcome === 'imported' && o.as !== 'spatial')) {
      const dir = { element: 'elements', slab: 'slabs', object: 'objects', opening: 'openings', space: 'spaces', group: 'groups' }[p.as];
      expect(adapter.store.has(`${dir}/${p.id}.json`), `${p.ifc_class} ${p.id}`).toBe(true);
    }
  }, 30000);
});
