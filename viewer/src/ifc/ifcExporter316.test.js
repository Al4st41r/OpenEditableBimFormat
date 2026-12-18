/**
 * ifcExporter316.test.js — the browser IFC exporter writes a free-standing Object (#316): no host path, each instance
 * at its position (plus the array along the turned width and up), its local x along (cos r, sin r).
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';
import { parseStep } from './stepParser.js';

function memoryAdapter(files) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async readJson(p) {
      if (!store.has(p)) throw new Error(`Missing: ${p}`);
      return JSON.parse(store.get(p));
    },
  };
}

const symbol = { id: 'sym-stair', type: 'Symbol', ifc_type: 'IfcStair', parameters: { width_m: 1, depth_m: 3, height_m: 2.7 } };
const stair = { id: 'stair', type: 'Object', description: 'Stair', symbol_id: 'sym-stair', parent_group_id: 'storey-gf',
  position: { x: 2, y: 3, z: 0.5 }, rotation_deg: 90 };

function bundle(object) {
  return memoryAdapter({
    'manifest.json': { project_name: 'T316' },
    'materials/library.json': { materials: [] },
    'model.json': { objects: [object.id], storeys: [{ id: 'storey-gf', name: 'Ground', z_m: 0 }],
      hierarchy: { id: 'project', children: [{ id: 'site', children: [{ id: 'storey-gf', children: [object.id] }] }] } },
    'symbols/sym-stair.json': symbol,
    [`objects/${object.id}.json`]: object,
  });
}

/** Every exported stair (the bundle's only object), as { id, name, point, xAxis }. */
function placed(text) {
  const ents = parseStep(text);
  const ref = (r) => ents.get(r.id);
  const out = [];
  for (const [, rel] of ents) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const pset = ref(rel.attrs[5]);
    if (pset.attrs[2] !== 'OEBF_Element') continue;
    const product = ref(rel.attrs[4][0]);
    if (product.type !== 'IFCSTAIR') continue;
    const axes = ref(ref(product.attrs[5]).attrs[1]);
    out.push({ id: rel.attrs[4][0].id, name: product.attrs[2], point: ref(axes.attrs[0]).attrs[0], xAxis: ref(axes.attrs[2]).attrs[0] });
  }
  return out;
}

const close = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

describe('free-standing objects in the browser IFC exporter (#316)', () => {
  it('places a free object at its position, turned by rotation_deg, in its storey', async () => {
    const text = await exportBundleToIfc(bundle(stair));
    const [p] = placed(text);
    expect(p).toBeTruthy();
    expect(close(p.point, [2, 3, 0.5])).toBe(true);
    expect(close(p.xAxis.slice(0, 2), [0, 1])).toBe(true);
    const ents = parseStep(text);
    const contains = [...ents.values()].filter((e) => e.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE');
    expect(contains.some((r) => r.attrs[4].some((x) => x.id === p.id))).toBe(true);
  });

  it('repeats an array along the turned width and up Z', async () => {
    const text = await exportBundleToIfc(bundle({ ...stair, id: 'posts', rotation_deg: 0,
      array: { count_along: 2, spacing_along_m: 1.5, count_up: 2, spacing_up_m: 1 } }));
    const pts = placed(text).map((p) => p.point);
    expect(pts).toHaveLength(4);
    const want = [[2, 3, 0.5], [3.5, 3, 0.5], [2, 3, 1.5], [3.5, 3, 1.5]];
    for (const w of want) expect(pts.some((p) => close(p, w))).toBe(true);
  });

  it('is not skipped for having no path', async () => {
    const text = await exportBundleToIfc(bundle(stair));
    expect(text).toMatch(/IFCSTAIR\(/);
  });
});
