/**
 * ifcExporterSlab.test.js — a slab laid up from a face-aligned slab profile (#221, as the Python exporter's
 * slab_profile.assign_stacked_slab_body): a solid per band and per region piece, each keeping its material.
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';
import { parseStep } from './stepParser.js';

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
  };
}

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const pathOf = (poly) => ({
  id: 'p1', type: 'Path', closed: true,
  segments: poly.map(([x, y], i) => {
    const [qx, qy] = poly[(i + 1) % poly.length];
    return { type: 'line', start: { x, y, z: 0 }, end: { x: qx, y: qy, z: 0 } };
  }),
});

const JOIST = { type: 'region', layer: 3, name: 'Joist', material_id: 'mat-timber', function: 'structure',
  vertices: [{ x: 0.2, y: 0.05 }, { x: 0.3, y: 0.05 }, { x: 0.3, y: 0.15 }, { x: 0.2, y: 0.15 }] };
const profile = (alignment = 'top-face', regions = [JOIST]) => ({
  id: 'pr1', type: 'Profile', name: 'Floor', profile_type: 'slab', alignment, width: 0.6,
  assembly: [
    { layer: 1, name: 'Deck', material_id: 'mat-deck', thickness: 0.05, function: 'finish' },
    { layer: 2, name: 'Fill', material_id: 'mat-fill', thickness: 0.1, function: 'structure' },
    ...regions,
  ],
});

function bundle({ prof = profile(), slab = {}, poly = rect(2, 1) } = {}) {
  return memoryAdapter({
    'manifest.json': { project_name: 'Slab' },
    'model.json': { elements: [], slabs: ['s1'] },
    'materials/library.json': { materials: [
      { id: 'mat-deck', name: 'Deck board' }, { id: 'mat-fill', name: 'Fill' }, { id: 'mat-timber', name: 'Timber' },
      { id: 'mat-concrete', name: 'Concrete' }] },
    'slabs/s1.json': { id: 's1', type: 'Slab', description: 'Floor', ifc_type: 'IfcSlab', boundary_path_id: 'p1',
      thickness_m: 0.15, elevation_m: 3, material_id: 'mat-concrete', ...slab },
    'paths/p1.json': pathOf(poly),
    ...(prof ? { 'profiles/pr1.json': prof } : {}),
  });
}

const of = (ents, type) => [...ents.values()].filter(e => e.type === type);
const at = (ents, ref) => ents.get(ref.id);
const coords = (ents, ref) => at(ents, ref).attrs[0];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The slab's Body items, and a world bounding box for one of them (an IFCEXTRUDEDAREASOLID of a polyline). */
function slabBody(text) {
  const ents = parseStep(text);
  const slab = of(ents, 'IFCSLAB')[0];
  const placeZ = coords(ents, at(ents, at(ents, slab.attrs[5]).attrs[1]).attrs[0])[2];
  const shape = at(ents, slab.attrs[6]);
  const body = at(ents, shape.attrs[2][0]);
  const items = body.attrs[3].map(r => ({ ref: r, ...at(ents, r) }));
  const box = (item) => {
    const [profRef, posRef, dirRef, depth] = item.attrs;
    const curve = at(ents, at(ents, profRef).attrs[2]);
    const pts = curve.attrs[0].map(r => coords(ents, r));
    const pos = at(ents, posRef);
    const loc = coords(ents, pos.attrs[0]);
    const Z = pos.attrs[1] ? at(ents, pos.attrs[1]).attrs[0] : [0, 0, 1];
    const X = pos.attrs[2] ? at(ents, pos.attrs[2]).attrs[0] : [1, 0, 0];
    const Y = cross(Z, X);
    const d = at(ents, dirRef).attrs[0];
    const ext = [0, 1, 2].map(k => X[k] * d[0] + Y[k] * d[1] + Z[k] * d[2]);
    const corners = [];
    for (const [x, y] of pts) for (const t of [0, depth]) {
      corners.push([0, 1, 2].map(k => loc[k] + x * X[k] + y * Y[k] + t * ext[k] + (k === 2 ? placeZ : 0)));
    }
    const lo = [0, 1, 2].map(k => Math.min(...corners.map(c => c[k])));
    const hi = [0, 1, 2].map(k => Math.max(...corners.map(c => c[k])));
    return { lo, hi };
  };
  return { ents, slab, items, box };
}

const near = (a, b) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

describe('exporting a slab laid up from a slab profile (#221)', () => {
  it('leaves a slab with no profile_id as one extrusion with its own material', async () => {
    const { ents, items } = slabBody(await exportBundleToIfc(bundle()));
    expect(items).toHaveLength(1);
    expect(items[0].attrs[3]).toBeCloseTo(0.15);
    const rel = of(ents, 'IFCRELASSOCIATESMATERIAL')[0];
    expect(at(ents, rel.attrs[5]).attrs[0]).toBe('Concrete');
  });

  it('exports the plain slab when the profile is missing or not face-aligned', async () => {
    for (const prof of [null, profile('centre')]) {
      const { items } = slabBody(await exportBundleToIfc(bundle({ prof, slab: { profile_id: 'pr1' } })));
      expect(items).toHaveLength(1);
    }
  });

  it('writes bands only as a solid each, with an AXIS3 layer set down from the top', async () => {
    const { ents, items, box } = slabBody(await exportBundleToIfc(bundle({ prof: profile('top-face', []), slab: { profile_id: 'pr1' } })));
    expect(items).toHaveLength(2);
    expect(items.every(i => i.type === 'IFCEXTRUDEDAREASOLID')).toBe(true);
    near([...box(items[0]).lo.slice(2), ...box(items[0]).hi.slice(2)], [2.95, 3]);
    near([...box(items[1]).lo.slice(2), ...box(items[1]).hi.slice(2)], [2.85, 2.95]);
    const usage = of(ents, 'IFCMATERIALLAYERSETUSAGE')[0];
    expect(usage.attrs[1].value).toBe('AXIS3');
    expect(usage.attrs[2].value).toBe('NEGATIVE');
    // IFC4: ForLayerSet, LayerSetDirection, DirectionSense, OffsetFromReferenceLine, ReferenceExtent (#252)
    expect(usage.attrs).toHaveLength(5);
    const layers = at(ents, usage.attrs[0]).attrs[0].map(r => at(ents, r));
    expect(layers.map(l => [at(ents, l.attrs[0]).attrs[0], l.attrs[1], l.attrs[5]])).toEqual([
      ['Deck board', 0.05, 'Finish'], ['Fill', 0.1, 'LoadBearing']]);
  });

  it('stacks a bottom-face profile up from the underside', async () => {
    const { ents, items, box } = slabBody(await exportBundleToIfc(bundle({ prof: profile('bottom-face', []), slab: { profile_id: 'pr1' } })));
    near([box(items[0]).lo[2], box(items[0]).hi[2]], [2.85, 2.9]);
    const usage = of(ents, 'IFCMATERIALLAYERSETUSAGE')[0];
    expect(usage.attrs[2].value).toBe('POSITIVE');
    expect(usage.attrs[3]).toBeCloseTo(-0.15);
  });

  it('writes a band per layer and a joist per strip, each tied to its material by a shape aspect', async () => {
    const { ents, items, box } = slabBody(await exportBundleToIfc(bundle({ slab: { profile_id: 'pr1' } })));
    expect(items).toHaveLength(2 + 3);
    // the first joist: x 0.2-0.3 across, the whole 1 m span in y, 0.05-0.15 below the top
    const j = box(items[2]);
    near(j.lo, [0.2, 0, 2.85]);
    near(j.hi, [0.3, 1, 2.95]);
    near([box(items[4]).lo[0], box(items[4]).hi[0]], [1.4, 1.5]);

    const cset = of(ents, 'IFCMATERIALCONSTITUENTSET')[0];
    const constituents = cset.attrs[2].map(r => at(ents, r));
    expect(constituents.map(c => [c.attrs[0], at(ents, c.attrs[2]).attrs[0]])).toEqual([
      ['Deck', 'Deck board'], ['Fill', 'Fill'], ['Joist', 'Timber']]);
    const aspects = Object.fromEntries(of(ents, 'IFCSHAPEASPECT').map(a => [a.attrs[1], at(ents, a.attrs[0][0]).attrs[3]]));
    expect(Object.keys(aspects).sort()).toEqual(['Deck', 'Fill', 'Joist']);
    expect(aspects.Joist.map(r => r.id)).toEqual(items.slice(2).map(i => i.ref.id));
    expect(aspects.Deck.map(r => r.id)).toEqual([items[0].ref.id]);
  });

  it('lays the joists along x when the profile axis runs along y', async () => {
    const { items, box } = slabBody(await exportBundleToIfc(bundle({ slab: { profile_id: 'pr1', profile_x_axis: { x: 0, y: 1 } } })));
    expect(items).toHaveLength(2 + 2);
    const j = box(items[2]);
    near(j.lo, [0, 0.2, 2.85]);
    near(j.hi, [2, 0.3, 2.95]);
  });
});
