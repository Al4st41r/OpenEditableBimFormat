/**
 * ifcRoofRead371.test.js — a roof with edge slopes read back from its IFC solids, else kept as a mesh (#371, #390).
 * The foreign files are shared with ifc-tools/tests/test_roof_read_371.py.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exportBundleToIfc } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
import { parseStep } from './stepParser.js';
import CASES from '../../../fixtures/roof-slopes/cases.json';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/roof-slopes/', import.meta.url));
const foreign = (name) => readFileSync(`${FIXTURES}foreign-${name}-mm.ifc`, 'utf8');

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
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

const pathOf = (poly) => ({
  id: 'p1', type: 'Path', closed: true,
  segments: poly.map(([x, y], i) => {
    const [qx, qy] = poly[(i + 1) % poly.length];
    return { type: 'line', start: { x, y, z: 0 }, end: { x: qx, y: qy, z: 0 } };
  }),
});

const PROFILE = { id: 'pr1', type: 'Profile', name: 'Roof build-up', profile_type: 'slab', alignment: 'top-face', width: 1,
  assembly: [{ layer: 1, name: 'Tiles', material_id: 'mat-a', thickness: 0.05, function: 'finish' },
    { layer: 2, name: 'Deck', material_id: 'mat-a', thickness: 0.15, function: 'structure' }] };

async function exported(outline, slab = {}, mapping = null) {
  const step = await exportBundleToIfc(memoryAdapter({
    'manifest.json': { project_name: 'Roof' },
    'model.json': { elements: [], slabs: ['s1'] },
    'materials/library.json': { materials: [{ id: 'mat-a', name: 'A' }] },
    'slabs/s1.json': { id: 's1', type: 'Slab', description: 'Roof', ifc_type: 'IfcSlab', boundary_path_id: 'p1',
      thickness_m: 0.2, elevation_m: 3, material_id: 'mat-a', ...slab },
    'paths/p1.json': pathOf(outline),
    'profiles/pr1.json': PROFILE,
    ...(mapping ? { 'ifc/mapping.json': mapping } : {}),
  }));
  return typeof step === 'string' ? step : step.ifc;
}

/** The file as another tool would write it: nothing for the importer to restore from. */
const stripped = (step) => step.replace(/OEBF_/g, 'Other_');

async function imported(step) {
  const adapter = memoryAdapter({ 'model.json': {} });
  const got = await importIfcText(step, adapter, { sourceFile: 'in.ifc' });
  const docs = (folder) => [...adapter.store.keys()].filter(k => k.startsWith(`${folder}/`)).map(k => JSON.parse(adapter.store.get(k)));
  const outlineOf = (slab) => JSON.parse(adapter.store.get(`paths/${slab.boundary_path_id}.json`)).segments.map(s => [s.start.x, s.start.y]);
  return { ...got, docs, outlineOf };
}

/** Anticlockwise, with neighbouring edges in one line and of one slope made one. */
function normal(outline, slopes) {
  let pts = outline.map(p => [...p]), s = [...slopes];
  const twice = pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);
  if (twice < 0) {
    const n = pts.length;
    pts = pts.map((_, i) => pts[n - 1 - i]);
    s = s.map((_, i) => slopes[(2 * n - 2 - i) % n]);
  }
  for (let i = 0; i < pts.length;) {
    const n = pts.length, a = pts[(i + n - 1) % n], p = pts[i], b = pts[(i + 1) % n];
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (Math.abs(cross) < 1e-6 && s[(i + n - 1) % n] === s[i]) { pts.splice(i, 1); s.splice(i, 1); i = 0; } else i++;
  }
  return { pts, s };
}

function expectRoof({ docs, outlineOf }, outline, slopes, thickness = 0.2, elevation = 3) {
  const slabs = docs('slabs');
  expect(slabs).toHaveLength(1);
  expect(docs('elements')).toEqual([]);
  const [slab] = slabs;
  expect(slab.thickness_m).toBeCloseTo(thickness, 4);
  expect(slab.elevation_m).toBeCloseTo(elevation, 4);
  const got = normal(outlineOf(slab), slab.edge_slopes_deg), want = normal(outline, slopes);
  expect(got.pts).toHaveLength(want.pts.length);
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 2e-4;
  const k = got.pts.findIndex(p => near(p, want.pts[0]));
  expect(k).toBeGreaterThanOrEqual(0);
  want.pts.forEach((p, i) => {
    expect(near(got.pts[(k + i) % got.pts.length], p)).toBe(true);
    expect(got.s[(k + i) % got.s.length]).toBe(want.s[i]);
  });
  return slab;
}

describe('a roof the browser exporter wrote comes back with its edge slopes (#371)', () => {
  const cases = CASES.cases.filter(c => !c.expected.error);
  it.each(cases.map(c => [c.name, c]))('%s', async (_, c) => {
    const got = await imported(stripped(await exported(c.outline, { edge_slopes_deg: c.edge_slopes_deg })));
    expectRoof(got, c.outline, c.edge_slopes_deg);
    expect(got.warnings.join()).not.toMatch(/not level|mesh/);
  });

  const RECT = [[0, 0], [10, 0], [10, 6], [0, 6]];
  it('with a stacked profile: one face from its bands', async () => {
    const got = await imported(stripped(await exported(RECT, { edge_slopes_deg: [35, null, 35, null], profile_id: 'pr1' })));
    expectRoof(got, RECT, [35, null, 35, null]);
  });
});

describe('foreign tilted bodies (#371, #390)', () => {
  it('reads a gable in millimetres with a turned and moved placement', async () => {
    const got = await imported(foreign('gable'));
    expectRoof(got, [[20, 5], [20, 15], [14, 15], [14, 5]], [45, null, 45, null]);
  });

  it('reads one face extruded vertically as a mono-pitch, not a level slab', async () => {
    const got = await imported(foreign('mono'));
    expectRoof(got, [[0, 0], [4, 0], [4, 5], [0, 5]], [Math.round(Math.atan(0.2) * 180 / Math.PI * 1e4) / 1e4, null, null, null], 0.25);
  });

  it('keeps faces no roof gives as a closed mesh of the same volume', async () => {
    const got = await imported(foreign('skew'));
    expect(got.docs('slabs')).toEqual([]);
    expect(got.docs('elements')).toEqual([]);
    const [object] = got.docs('objects');
    const [symbol] = got.docs('symbols');
    expect(object.symbol_id).toBe(symbol.id);
    const { vertices: v, triangles } = symbol.mesh;
    // outward and closed: the signed volume is that of the body
    const volume = triangles.reduce((sum, t) => {
      const [a, b, c] = t.map(i => v[i]);
      return sum + (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }, 0);
    expect(volume).toBeCloseTo(11 * 0.2, 3);
    const edges = new Set(triangles.flatMap(t => t.map((a, i) => `${a},${t[(i + 1) % 3]}`)));
    expect([...edges].every(e => edges.has(e.split(',').reverse().join()))).toBe(true);
    expect(got.warnings.join()).toContain('its body is tilted solids that give no roof; it was kept as a mesh');
  });
});

describe('PredefinedType of an exported slab (#371)', () => {
  const RECT = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const product = (step) => [...parseStep(step).values()].find(e => /^IFC(SLAB|ROOF|COVERING)$/.test(e.type));
  const value = async (slab, mapping) => {
    const e = product(await exported(RECT, slab, mapping));
    return [e.type, e.attrs.length, e.attrs[8]?.value ?? e.attrs[8]];
  };

  it('is FLOOR, ROOF or unset by the slab and its class', async () => {
    expect(await value({})).toEqual(['IFCSLAB', 9, 'FLOOR']);
    expect(await value({ edge_slopes_deg: [30, null, 30, null] })).toEqual(['IFCSLAB', 9, 'ROOF']);
    expect(await value({ edge_slopes_deg: [30, null, 30, null], profile_id: 'pr1' })).toEqual(['IFCSLAB', 9, 'ROOF']);
    expect(await value({ edge_slopes_deg: [30, 30] })).toEqual(['IFCSLAB', 9, 'FLOOR']);   // gives no roof
    expect(await value({ ifc_type: 'IfcRoof', edge_slopes_deg: [30, null, 30, null] })).toEqual(['IFCROOF', 9, null]);
    expect(await value({ ifc_type: 'IfcCovering' })).toEqual(['IFCCOVERING', 9, null]);
    expect(await value({ function: 'membrane' })).toEqual(['IFCCOVERING', 9, 'MEMBRANE']);
    expect(await exported(RECT)).not.toContain('$.FLOOR.$');
  });
});

it('a pitched slab the bundle already holds is kept on a second import, with its edge slopes (#327, #371)', async () => {
  const outline = [[0, 0], [10, 0], [10, 6], [0, 6]], slopes = [35, null, 35, null];
  const step = stripped(await exported(outline, { edge_slopes_deg: slopes }));
  const adapter = memoryAdapter({ 'model.json': {} });
  adapter.listDir = async (dir) => [...adapter.store.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1));
  const first = await importIfcText(step, adapter, { sourceFile: 'in.ifc' });
  await adapter.writeJson('model.json', { elements: [], slabs: first.slabIds });
  const before = adapter.store.get(`slabs/${first.slabIds[0]}.json`);
  const second = await importIfcText(step, adapter, { sourceFile: 'in.ifc' });
  expect(second.slabIds).toEqual([]);
  expect([...adapter.store.keys()].filter(k => k.startsWith('slabs/'))).toEqual([`slabs/${first.slabIds[0]}.json`]);
  expect(adapter.store.get(`slabs/${first.slabIds[0]}.json`)).toBe(before);
  const docs = (folder) => [...adapter.store.keys()].filter(k => k.startsWith(`${folder}/`)).map(k => JSON.parse(adapter.store.get(k)));
  const outlineOf = (slab) => JSON.parse(adapter.store.get(`paths/${slab.boundary_path_id}.json`)).segments.map(s => [s.start.x, s.start.y]);
  expectRoof({ docs, outlineOf }, outline, slopes);
});
