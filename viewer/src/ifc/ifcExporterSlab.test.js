/**
 * ifcExporterSlab.test.js — a slab laid up from a face-aligned slab profile (#221, as the Python exporter's
 * slab_profile.assign_stacked_slab_body): a solid per band and per region piece, each keeping its material.
 */

import { describe, it, expect, vi } from 'vitest';
import { exportBundleToIfc, SLAB_CUT_MARGIN } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';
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

function bundle({ prof = profile(), slab = {}, poly = rect(2, 1), hole = null } = {}) {
  return memoryAdapter({
    'manifest.json': { project_name: 'Slab' },
    'model.json': { elements: [], slabs: ['s1'], ...(hole ? { openings: ['o1'] } : {}) },
    'materials/library.json': { materials: [
      { id: 'mat-deck', name: 'Deck board' }, { id: 'mat-fill', name: 'Fill' }, { id: 'mat-timber', name: 'Timber' },
      { id: 'mat-concrete', name: 'Concrete' }] },
    'slabs/s1.json': { id: 's1', type: 'Slab', description: 'Floor', ifc_type: 'IfcSlab', boundary_path_id: 'p1',
      thickness_m: 0.15, elevation_m: 3, material_id: 'mat-concrete', ...slab },
    'paths/p1.json': pathOf(poly),
    ...(hole ? { 'openings/o1.json': { id: 'o1', type: 'Opening', host_element_id: 's1', boundary_path_id: 'p2' }, 'paths/p2.json': { ...pathOf(hole), id: 'p2' } } : {}),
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

describe('exporting a slab with edge slopes (#338)', () => {
  const SLOPES = [45, null, 30, 60];
  const roof = { edge_slopes_deg: SLOPES, thickness_m: 0.2 };

  /** An IFCEXTRUDEDAREASOLID in the slab's frame: its first and last faces' corners, and its volume. */
  function solid(ents, item) {
    const [profRef, posRef, dirRef, depth] = item.attrs;
    const pts = at(ents, at(ents, profRef).attrs[2]).attrs[0].slice(0, -1).map(r => coords(ents, r));
    const pos = at(ents, posRef), o = coords(ents, pos.attrs[0]);
    const Z = pos.attrs[1] ? coords(ents, pos.attrs[1]) : [0, 0, 1], X = pos.attrs[2] ? coords(ents, pos.attrs[2]) : [1, 0, 0], Y = cross(Z, X);
    const d = coords(ents, dirRef);
    const world = (x, y, z) => [0, 1, 2].map(k => X[k] * x + Y[k] * y + Z[k] * z);
    const first = pts.map(([x, y]) => world(x, y, 0).map((v, k) => v + o[k]));
    const down = world(...d).map(v => v * depth);
    const area = pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
    return { first, down, Z, X, area, volume: area * depth * Math.abs(d[2]) };
  }

  it('writes one solid per face, drawn in its own plane and extruded straight down by the thickness', async () => {
    const { ents, slab, items } = slabBody(await exportBundleToIfc(bundle({ poly: rect(10, 6), slab: roof })));
    expect(items).toHaveLength(3);
    const body = at(ents, at(ents, slab.attrs[6]).attrs[2][0]);
    expect(body.attrs[2]).toBe('SweptSolid');
    expect(coords(ents, at(ents, at(ents, slab.attrs[5]).attrs[1]).attrs[0])).toEqual([0, 0, 3]);   // the eaves
    const tan = (deg) => Math.tan(deg * Math.PI / 180);
    const top = (x, y) => Math.min(y * tan(45), (6 - y) * tan(30), x * tan(60));
    let volume = 0;
    for (const item of items) {
      const s = solid(ents, item);
      near(s.down, [0, 0, -0.2]);
      expect(Math.hypot(...s.Z)).toBeCloseTo(1, 9);
      expect(s.Z[2]).toBeGreaterThan(0);
      expect(s.X[2]).toBe(0);
      expect(s.area).toBeGreaterThan(0);   // anticlockwise from above
      for (const [x, y, z] of s.first) expect(z).toBeCloseTo(top(x, y), 6);
      volume += s.volume;
    }
    expect(volume).toBeCloseTo(60 * 0.2, 6);
  });

  it('writes each band of a stacked profile as one solid per face at its depth, with its layer set', async () => {
    const { ents, items } = slabBody(await exportBundleToIfc(bundle({ poly: rect(10, 6), prof: profile('top-face', []), slab: { ...roof, thickness_m: 0.15, profile_id: 'pr1' } })));
    expect(items).toHaveLength(6);
    const solids = items.map(i => solid(ents, i));
    expect(solids.map(s => Math.min(...s.first.map(p => p[2])))).toEqual([0, 0, 0, -0.05, -0.05, -0.05].map(z => expect.closeTo(z, 6)));
    expect(solids.map(s => s.down[2])).toEqual([-0.05, -0.05, -0.05, -0.1, -0.1, -0.1].map(z => expect.closeTo(z, 6)));
    expect(solids.reduce((v, s) => v + s.volume, 0)).toBeCloseTo(60 * 0.15, 6);
    expect(of(ents, 'IFCMATERIALLAYERSETUSAGE')).toHaveLength(1);
  });

  it('leaves the regions of a stacked profile out, with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { items } = slabBody(await exportBundleToIfc(bundle({ poly: rect(10, 6), slab: { ...roof, thickness_m: 0.15, profile_id: 'pr1' } })));
    expect(items).toHaveLength(6);
    expect(warn.mock.calls.flat().join()).toContain('cannot be laid on a slab with edge slopes');
    warn.mockRestore();
  });

  it('is read back as a slab with the same edge slopes when the file records no bundle (#371)', async () => {
    const step = await exportBundleToIfc(bundle({ poly: rect(10, 6), slab: roof }));
    const files = {};
    const got = await importIfcText((typeof step === 'string' ? step : step.ifc).replace(/OEBF_/g, 'Other_'), {
      readJson: async (p) => { if (!(p in files)) throw new Error(p); return files[p]; },
      writeJson: async (p, d) => { files[p] = d; }, writeText: async () => {}, listDir: async () => [],
    });
    expect(got.slabIds).toHaveLength(1);
    // the outline may start at another corner
    const read = files[`slabs/${got.slabIds[0]}.json`].edge_slopes_deg;
    expect(SLOPES.map((_, k) => JSON.stringify([...read.slice(k), ...read.slice(0, k)]))).toContain(JSON.stringify(SLOPES));
  });

  it('exports the slab flat, with a warning, when its slopes give no roof', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { items } = slabBody(await exportBundleToIfc(bundle({ poly: rect(10, 6), slab: { edge_slopes_deg: [45, 45] } })));
    expect(items).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/slab s1: edge slopes give no roof .*exported flat/));
    warn.mockRestore();
  });

  it('cuts an opening from above the ridge to below the eaves', async () => {
    const poly = rect(10, 6), hole = [[4, 1], [5, 1], [5, 2], [4, 2]];
    const { ents } = slabBody(await exportBundleToIfc(bundle({ poly, hole, slab: { edge_slopes_deg: [45, null, 45, null], thickness_m: 0.2 } })));
    const opening = of(ents, 'IFCOPENINGELEMENT')[0];
    near(coords(ents, at(ents, at(ents, opening.attrs[5]).attrs[1]).attrs[0]), [0, 0, 3 + SLAB_CUT_MARGIN]);   // relative to the eaves
    const item = at(ents, at(ents, at(ents, opening.attrs[6]).attrs[2][0]).attrs[3][0]);
    expect(item.attrs[3]).toBeCloseTo(3.2 + 2 * SLAB_CUT_MARGIN, 9);
  });
});
