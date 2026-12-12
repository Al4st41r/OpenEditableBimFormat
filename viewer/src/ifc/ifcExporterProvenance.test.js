/**
 * ifcExporterProvenance.test.js — IFC export reuses provenance.global_id as the product GlobalId (#295), as the
 * Python exporter does. Only the first product to claim an id takes it: a copied entity carries the same provenance.
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';

const GID = '2O2Fr$t4X7Zf8NOew3FLOH';

function makeAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
  };
}

const wall = (id, extra = {}) => ({
  id, type: 'Element', description: id, ifc_type: 'IfcWall', path_id: 'path-1', profile_id: null,
  sweep_mode: 'perpendicular', cap_start: 'flat', cap_end: 'flat', start_offset: 0, end_offset: 0,
  parent_group_id: '', properties: {}, ...extra,
});
const path = { id: 'path-1', type: 'Path', closed: false,
  segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 } }] };

function bundleWithWalls(walls) {
  return makeAdapter({
    'manifest.json': { project_name: 'Provenance' },
    'model.json': { elements: walls.map(w => w.id), slabs: [] },
    ...Object.fromEntries(walls.map(w => [`elements/${w.id}.json`, w])),
    'paths/path-1.json': path,
  });
}

/** The GlobalIds of every entity of this STEP type, in file order. */
const guidsOf = (text, type) =>
  [...text.matchAll(new RegExp(`=${type}\\('([^']*)'`, 'g'))].map(m => m[1]);

describe('export reuse of provenance.global_id (#295)', () => {
  it('writes the provenance GlobalId as the wall product GlobalId', async () => {
    const provenance = { format: 'ifc', file: 'in.ifc', global_id: GID, ifc_class: 'IfcWall' };
    const text = await exportBundleToIfc(bundleWithWalls([wall('w1', { provenance })]));
    expect(guidsOf(text, 'IFCWALL')).toEqual([GID]);
  });

  it('writes the provenance GlobalId as the slab product GlobalId', async () => {
    const slab = {
      id: 'slab-1', type: 'Slab', description: 'Ground Floor', ifc_type: 'IfcSlab',
      boundary_path_id: 'path-slab', thickness_m: 0.25, elevation_m: 0, material_id: '',
      parent_group_id: '', properties: {},
      provenance: { format: 'ifc', file: 'in.ifc', global_id: GID, ifc_class: 'IfcSlab' },
    };
    const slabPath = { id: 'path-slab', type: 'Path', closed: true, segments: [
      { type: 'line', start: { x: 0, y: 0 }, end: { x: 5, y: 0 } },
      { type: 'line', start: { x: 5, y: 0 }, end: { x: 5, y: 4 } },
      { type: 'line', start: { x: 5, y: 4 }, end: { x: 0, y: 4 } },
    ] };
    const text = await exportBundleToIfc(makeAdapter({
      'manifest.json': { project_name: 'Provenance' },
      'model.json': { elements: [], slabs: ['slab-1'] },
      'slabs/slab-1.json': slab,
      'paths/path-slab.json': slabPath,
    }));
    expect(guidsOf(text, 'IFCSLAB')).toEqual([GID]);
  });

  it('only the first of two walls sharing a GlobalId takes it', async () => {
    const provenance = { format: 'ifc', file: 'in.ifc', global_id: GID, ifc_class: 'IfcWall' };
    const text = await exportBundleToIfc(bundleWithWalls([
      wall('w1', { provenance }),
      wall('w2', { provenance }),   // a copy keeps its provenance
    ]));
    const gids = guidsOf(text, 'IFCWALL');
    expect(gids).toHaveLength(2);
    expect(gids[0]).toBe(GID);
    expect(gids[1]).not.toBe(GID);
    expect(gids[1]).toMatch(/^[0-9A-Za-z_$]{22}$/);
  });

  it('does not write a GlobalId that is not 22 characters', async () => {
    const provenance = { format: 'ifc', file: 'in.ifc', global_id: 'short', ifc_class: 'IfcWall' };
    const text = await exportBundleToIfc(bundleWithWalls([wall('w1', { provenance })]));
    const [gid] = guidsOf(text, 'IFCWALL');
    expect(gid).not.toBe('short');
    expect(gid).toMatch(/^[0-9A-Za-z_$]{22}$/);
  });

  it('writes a fresh GlobalId when there is no provenance', async () => {
    const text = await exportBundleToIfc(bundleWithWalls([wall('w1')]));
    expect(guidsOf(text, 'IFCWALL')[0]).toMatch(/^[0-9A-Za-z_$]{22}$/);
    expect(guidsOf(text, 'IFCWALL')[0]).not.toBe(GID);
  });
});
