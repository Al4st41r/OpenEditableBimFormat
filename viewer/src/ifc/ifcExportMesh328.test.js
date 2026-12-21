/**
 * ifcExportMesh328.test.js — the browser exporter writes a mesh symbol's object (#328) as a tessellated body (an
 * IFCTRIANGULATEDFACESET, since the browser exporter writes IFC4), and the browser importer brings every such object
 * back as a mesh object at the same place.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc, symbolMesh } from './ifcExporter.js';
import { parseStep } from './stepParser.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FIXTURES = `${ROOT}ifc-tools/tests/fixtures/buildingsmart/`;

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    async readJson(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return JSON.parse(store.get(path)); },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeText(path, text) { store.set(path, text); },
    async writeRaw(path, text) { store.set(path, text); },
    async readText(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return store.get(path); },
  };
}
const read = (a, path) => JSON.parse(a.store.get(path));

/** Import `text` into a fresh bundle and list what it wrote in model.json, as the editor does. */
async function imported(text, file = 'a.ifc') {
  const adapter = memoryAdapter({ 'manifest.json': { project_name: 'A' }, 'model.json': { elements: [] } });
  const res = await importIfcText(text, adapter, { sourceFile: file });
  const model = read(adapter, 'model.json');
  adapter.store.set('model.json', JSON.stringify({
    ...model, elements: res.elementIds, slabs: res.slabIds, openings: res.openingIds, objects: res.objectIds,
    spaces: res.spaceIds, storeys: res.storeys.map(s => s.id),
  }));
  return { adapter, res, model: read(adapter, 'model.json') };
}

/** The bundle's objects whose symbol is a mesh, as [{ obj, symbol }]. */
function meshObjects(adapter, model) {
  return (model.objects ?? []).map(id => read(adapter, `objects/${id}.json`))
    .map(obj => ({ obj, symbol: read(adapter, `symbols/${obj.symbol_id}.json`) }))
    .filter(({ symbol }) => symbolMesh(symbol));
}

/** The world bounding box [min, max] of a mesh object's vertices: turned rotation_deg about z, then moved to position. */
function worldBox({ obj, symbol }) {
  const r = (Number(obj.rotation_deg ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const { x = 0, y = 0, z = 0 } = obj.position;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const [vx, vy, vz] of symbol.mesh.vertices) {
    const p = [x + vx * c - vy * s, y + vx * s + vy * c, z + vz];
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
  }
  return [min, max];
}

describe('mesh symbols through the browser exporter (#328)', () => {
  for (const file of ['ifc4-Building-Architecture.ifc', 'ifc2x3-Building-Architecture.ifc']) {
    it(`${file}: writes each mesh object as an IFCTRIANGULATEDFACESET and re-imports it as a mesh object`, async () => {
      const { adapter, model } = await imported(readFileSync(FIXTURES + file, 'utf8'), file);
      const before = meshObjects(adapter, model);
      expect(before.length).toBeGreaterThan(0);

      const text = await exportBundleToIfc(adapter);
      const entities = [...parseStep(text).values()];
      const faceSets = entities.filter(e => e.type === 'IFCTRIANGULATEDFACESET');
      expect(faceSets.length).toBeGreaterThanOrEqual(new Set(before.map(m => m.obj.symbol_id)).size);
      expect(text).toMatch(/IFCSHAPEREPRESENTATION\([^)]*'Body','Tessellation'/);

      const { adapter: again, model: againModel } = await imported(text, 'again.ifc');
      const after = meshObjects(again, againModel);
      expect(after.length).toBe(before.length);

      // one mesh object's world box is unchanged, matched by its description and ifc class
      const first = before[0];
      const match = after.find(m => m.obj.description === first.obj.description && m.obj.ifc_type === first.obj.ifc_type);
      expect(match).toBeTruthy();
      const [min0, max0] = worldBox(first), [min1, max1] = worldBox(match);
      for (let k = 0; k < 3; k++) {
        expect(Math.abs(min1[k] - min0[k])).toBeLessThan(1e-3);
        expect(Math.abs(max1[k] - max0[k])).toBeLessThan(1e-3);
      }
    });
  }
});
