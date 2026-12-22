import { describe, test, expect, vi } from 'vitest';
import {
  stackedSlabLayers, slabRegionPieces, slabPolygon, slabProfileAxis, lineIntervals, usesStackedProfile,
  buildStackedSlabMeshes, MAX_SLAB_REGION_PIECES,
} from './slabProfile.js';

import { meshVolume } from '../quantities/meshVolume.js';

const rect = (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
const pathOf = (poly) => ({
  type: 'Path', closed: true,
  segments: poly.map((p, i) => {
    const q = poly[(i + 1) % poly.length];
    return { type: 'line', start: { x: p.x, y: p.y, z: 0 }, end: { x: q.x, y: q.y, z: 0 } };
  }),
});

const joist = { type: 'region', layer: 3, material_id: 'mat-timber', function: 'structure',
  vertices: [{ x: 0.2, y: 0.05 }, { x: 0.3, y: 0.05 }, { x: 0.3, y: 0.15 }, { x: 0.2, y: 0.15 }] };
const profile = (alignment = 'top-face', extra = []) => ({
  id: 'p', profile_type: 'slab', alignment, width: 0.6,
  assembly: [
    { layer: 1, material_id: 'mat-deck', thickness: 0.05, function: 'finish' },
    { layer: 2, material_id: 'mat-fill', thickness: 0.1, function: 'structure' },
    joist, ...extra,
  ],
});
const slab = (extra = {}) => ({ id: 's', type: 'Slab', elevation_m: 3, thickness_m: 0.15, boundary_path_id: 'x', material_id: 'm', ...extra });

describe('stackedSlabLayers', () => {
  test('top-face: bands run down from the top', () => {
    const l = stackedSlabLayers(slab(), profile('top-face'));
    expect(l.down).toBe(-1);
    expect(l.originZ).toBe(3);
    expect(l.bands.map(b => [b.d0, b.d1])).toEqual([[0, 0.05], [0.05, expect.closeTo(0.15, 9)]]);
    expect(l.total).toBeCloseTo(0.15);
    expect(l.regions).toHaveLength(1);
  });
  test('bottom-face: bands run up from the underside', () => {
    const l = stackedSlabLayers(slab(), profile('bottom-face'));
    expect(l.down).toBe(1);
    expect(l.originZ).toBeCloseTo(2.85);
  });
  test('band meshes span the right z ranges', () => {
    const poly = rect(2, 1);
    const zRange = (m) => { const z = []; for (let i = 2; i < m.vertices.length; i += 3) z.push(m.vertices[i]); return [Math.min(...z), Math.max(...z)]; };
    const top = buildStackedSlabMeshes(slab(), pathOf(poly), profile('top-face'));
    expect(zRange(top[0]).map(z => +z.toFixed(4))).toEqual([2.95, 3]);
    expect(zRange(top[1]).map(z => +z.toFixed(4))).toEqual([2.85, 2.95]);
    const bot = buildStackedSlabMeshes(slab(), pathOf(poly), profile('bottom-face'));
    expect(zRange(bot[0]).map(z => +z.toFixed(4))).toEqual([2.85, 2.9]);
    expect(zRange(bot[1]).map(z => +z.toFixed(4))).toEqual([2.9, 3]);
  });
});

describe('slabRegionPieces', () => {
  test('strips repeat at the profile width, default axis +x', () => {
    const r = slabRegionPieces(slab(), rect(2, 1), profile());
    expect(r.axis).toEqual({ x: 1, y: 0 });
    // strips at 0, 0.6, 1.2 (joist centres 0.25, 0.85, 1.45); the strip at 1.8 has its line at 2.05, outside
    expect(r.pieces.map(p => +p.start.x.toFixed(3))).toEqual([0, 0.6, 1.2]);
    for (const p of r.pieces) {
      expect(p.start.y).toBeCloseTo(0);
      expect(p.end.y).toBeCloseTo(1);
      expect(p.start.z).toBe(3);
    }
  });
  test('x = 0 is the least projection, not the origin', () => {
    const poly = rect(2, 1).map(p => ({ x: p.x + 10, y: p.y }));
    const r = slabRegionPieces(slab(), poly, profile());
    expect(r.xMin).toBe(10);
    expect(r.pieces[0].start.x).toBeCloseTo(10);
  });
  test('profile_x_axis {0,1} runs strips along y and the span along -x', () => {
    const r = slabRegionPieces(slab({ profile_x_axis: { x: 0, y: 2 } }), rect(2, 1), profile());
    expect(r.axis).toEqual({ x: 0, y: 1 });
    expect(r.span.x).toBeCloseTo(-1);
    // 1 m of y: strips at 0 and 0.6
    expect(r.pieces).toHaveLength(2);
    expect(r.pieces[0].start.y).toBeCloseTo(0);
    expect(r.pieces[1].start.y).toBeCloseTo(0.6);
    // the span runs the whole 2 m width
    expect(Math.abs(r.pieces[0].end.x - r.pieces[0].start.x)).toBeCloseTo(2);
  });
  test('an L-shaped outline: the middle line meets only the arm it crosses', () => {
    const L = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 3 }, { x: 0, y: 3 }];
    const r = slabRegionPieces(slab(), L, profile());
    const len = (p) => Math.abs(p.end.y - p.start.y);
    // lines at x = 0.25 and 0.85 cross the tall arm (3 m); 1.45, 2.05 and 2.65 only the foot (1 m)
    expect(r.pieces.map(len).map(v => +v.toFixed(3))).toEqual([3, 3, 1, 1, 1]);
  });
  test('a concave outline crossed twice by the middle line gives two pieces', () => {
    const U = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 3 }, { x: 2, y: 3 }, { x: 2, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 3 }, { x: 0, y: 3 }];
    // axis along y so the span runs along x: the line y = c crosses the arms twice when c > 1
    const s = slab({ profile_x_axis: { x: 0, y: 1 } });
    const prof = { ...profile(), width: 3 };
    prof.assembly = [{ layer: 1, material_id: 'a', thickness: 0.15 }, { type: 'region', layer: 2, material_id: 'b',
      vertices: [{ x: 1.9, y: 0.05 }, { x: 2.1, y: 0.05 }, { x: 2.1, y: 0.1 }, { x: 1.9, y: 0.1 }] }];
    const r = slabRegionPieces(s, U, prof);
    // middle line at y = 2: crosses x 0-1 and x 2-3
    expect(r.pieces).toHaveLength(2);
    const spans = r.pieces.map(p => [p.start.x, p.end.x].sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
    expect(spans[0][0]).toBeCloseTo(0); expect(spans[0][1]).toBeCloseTo(1);
    expect(spans[1][0]).toBeCloseTo(2); expect(spans[1][1]).toBeCloseTo(3);
  });
  test('a strip whose middle line misses the outline gives nothing', () => {
    // outline 0.2 wide: the joist line (x = 0.25) is outside it
    const r = slabRegionPieces(slab(), rect(0.2, 1), profile());
    expect(r.pieces).toHaveLength(0);
  });
  test('truncates with a warning past the piece limit', () => {
    const r = slabRegionPieces(slab(), rect(MAX_SLAB_REGION_PIECES * 0.6 + 60, 1), profile());
    expect(r.pieces).toHaveLength(MAX_SLAB_REGION_PIECES);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/region pieces/);
  });
});

describe('lineIntervals', () => {
  test('a line through a vertex is counted once per crossing', () => {
    const diamond = [{ x: 1, y: 0 }, { x: 2, y: 1 }, { x: 1, y: 2 }, { x: 0, y: 1 }];
    // y = 1 passes through two vertices
    const a = lineIntervals(diamond, { x: 0, y: 1 }, { x: 1, y: 0 });
    expect(a).toHaveLength(1);
    expect(a[0][0]).toBeCloseTo(0); expect(a[0][1]).toBeCloseTo(2);
    // x = 1 passes through the top and bottom vertices
    const b = lineIntervals(diamond, { x: 1, y: 0 }, { x: 0, y: 1 });
    expect(b).toHaveLength(1);
    expect(b[0][1] - b[0][0]).toBeCloseTo(2);
  });
});

describe('helpers', () => {
  test('slabProfileAxis normalises and defaults', () => {
    expect(slabProfileAxis({})).toEqual({ x: 1, y: 0 });
    expect(slabProfileAxis({ profile_x_axis: { x: 0, y: 0 } })).toEqual({ x: 1, y: 0 });
    expect(slabProfileAxis({ profile_x_axis: { x: 3, y: 4 } })).toEqual({ x: 0.6, y: 0.8 });
  });
  test('slabPolygon reads segment starts', () => {
    expect(slabPolygon(pathOf(rect(1, 2)))).toHaveLength(4);
  });
  test('usesStackedProfile needs a profile_id and a face-aligned slab profile', () => {
    expect(usesStackedProfile(slab(), profile())).toBe(false);
    expect(usesStackedProfile(slab({ profile_id: 'p' }), profile())).toBe(true);
    expect(usesStackedProfile(slab({ profile_id: 'p' }), profile('centre'))).toBe(false);
    expect(usesStackedProfile(slab({ profile_id: 'p' }), null)).toBe(false);
  });
});

describe('a slab with edge slopes (#338)', () => {
  const roof = slab({ profile_id: 'p', edge_slopes_deg: [45, null, 45, null] });
  test('gives no region pieces, with a warning; a profile of bands only gives none', () => {
    const r = slabRegionPieces(roof, rect(10, 6), profile());
    expect(r.pieces).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining('cannot be laid on a slab with edge slopes')]);
    const bands = { ...profile(), assembly: profile().assembly.slice(0, 2) };
    expect(slabRegionPieces(roof, rect(10, 6), bands).warnings).toEqual([]);
  });
  test.each(['top-face', 'bottom-face'])('%s: every band slopes with the roof, its depth vertical', (alignment) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const meshes = buildStackedSlabMeshes(roof, pathOf(rect(10, 6)), profile(alignment));
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(meshes.map((m) => m.materialId)).toEqual(['mat-deck', 'mat-fill']);
    const tops = alignment === 'top-face' ? [3, 2.95] : [2.9, 3];
    meshes.forEach((m, i) => {
      const t = [0.05, 0.1][i], zs = Array.from(m.vertices).filter((_, k) => k % 3 === 2);
      expect(meshVolume(m)).toBeCloseTo(60 * t, 4);
      expect(Math.max(...zs)).toBeCloseTo(tops[i] + 3, 5);
      expect(Math.min(...zs)).toBeCloseTo(tops[i] - t, 5);
    });
  });
});
