import { describe, test, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { axoOffsets } from './axoScene.js';
import { buildAxoModel } from './detailAxo.js';
import { loadDetailData } from './loadDetailData.js';
import { bbox, visibleArea, paintOrder } from '../detail-review/visibleArea.js';
import { signedArea } from '../detail/regionGeometry.js';
import { markMembranes, AXO_MEMBER_OFFSET, AXO_REGION_OFFSET, AXO_MEMBRANE_OFFSET, AXO_OVERLAP_STEP } from '../membrane.js';

const root = new URL('../../../example/terraced-house.oebf/', import.meta.url);
let data;
beforeAll(async () => { data = await loadDetailData((p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'))); });
const detail = () => structuredClone(data.details.find((d) => d.id === 'detail-corner-cavity-butt'));
const rect = (mat, x0, x1, y0, y1) => ({ material_id: mat, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });

/** Pairs of solids whose volumes overlap, by brute force. */
function overlappingPairs(prisms) {
  const pairs = [];
  for (let i = 0; i < prisms.length; i++) {
    for (let j = i + 1; j < prisms.length; j++) {
      const a = prisms[i], b = prisms[j], A = bbox(a.points), B = bbox(b.points);
      if (Math.min(a.w1, b.w1) - Math.max(a.w0, b.w0) <= 1e-9) continue;
      if (Math.min(A.maxX, B.maxX) - Math.max(A.minX, B.minX) <= 1e-9 || Math.min(A.maxY, B.maxY) - Math.max(A.minY, B.minY) <= 1e-9) continue;
      if (Math.abs(signedArea(a.points)) - visibleArea(a.points, [b.points]) > 1e-9) pairs.push([i, j]);
    }
  }
  return pairs;
}

describe('axoOffsets (#264): overlapping solids never share a depth offset', () => {
  test('detail-corner-cavity-butt as shipped: nothing overlaps, every solid keeps its class offset', () => {
    const model = buildAxoModel(detail(), { profiles: data.profiles });
    expect(overlappingPairs(model.prisms)).toEqual([]);
    const off = axoOffsets(model.prisms, markMembranes(model, data.materials));
    model.prisms.forEach((p, i) => expect(off[i]).toBe(p.kind === 'region' ? AXO_REGION_OFFSET : AXO_MEMBER_OFFSET));
  });

  test('a cavity barrier region drawn over the trim block and the brick leaf is drawn in front of both, steadily', () => {
    const d = detail();
    // the trim block runs 0..0.05 x 0.145..0.195; the barrier crosses it and runs into the through-wall's brick
    d.geometry.regions.push(rect('mat-mortar-general', 0.01, 0.03, 0.1, 0.17));
    const model = buildAxoModel(d, { profiles: data.profiles });
    const off = axoOffsets(model.prisms, markMembranes(model, data.materials));
    const pairs = overlappingPairs(model.prisms);
    const regions = model.prisms.map((p, i) => i).filter((i) => model.prisms[i].kind === 'region');
    expect(pairs.some(([i, j]) => regions.includes(i) && regions.includes(j))).toBe(true);
    const order = paintOrder(model.prisms);
    for (const [i, j] of pairs) {
      expect(off[i]).not.toBe(off[j]);
      // the solid painted on top in 2D is the nearer one in 3D (no membranes here)
      const [lower, upper] = order.indexOf(model.prisms[i]) < order.indexOf(model.prisms[j]) ? [i, j] : [j, i];
      expect(off[lower]).toBeGreaterThanOrEqual(off[upper] + AXO_OVERLAP_STEP);
    }
    // the barrier is the smaller region, so it is painted over the trim block, which goes back a step
    expect(off[regions[1]]).toBe(AXO_REGION_OFFSET);
    expect(off[regions[0]]).toBe(AXO_REGION_OFFSET + AXO_OVERLAP_STEP);
  });

  test('member layers that run into each other (a layer end dragged too far) get distinct offsets', () => {
    const d = detail();
    // the butting wall's block runs on into the through-wall's block
    d.members[1].layer_ends.find((e) => e.layer === 3).near_m = 0.113;
    const model = buildAxoModel(d, { profiles: data.profiles });
    const pairs = overlappingPairs(model.prisms);
    expect(pairs.length).toBeGreaterThan(0);
    const off = axoOffsets(model.prisms, markMembranes(model, data.materials));
    for (const [i, j] of pairs) expect(off[i]).not.toBe(off[j]);
  });

  test('a coursed brick leaf with a joint material: the mortar bed sits behind every brick (user screenshot, #264)', () => {
    const d = detail();
    d.members.find((m) => m.layer_units).layer_units[0].joint_material_id = 'mat-mortar';
    const { prisms } = buildAxoModel(d, { profiles: data.profiles });
    const off = axoOffsets(prisms);
    const bed = prisms.findIndex((p) => p.materialId === 'mat-mortar');
    const bricks = prisms.map((p, i) => i).filter((i) => i !== bed && prisms[i].role === prisms[bed].role && prisms[i].layer === prisms[bed].layer);
    expect(bed).toBeGreaterThanOrEqual(0);
    expect(bricks.length).toBeGreaterThan(100);
    for (const i of bricks) expect(off[bed]).toBeGreaterThan(off[i]);   // further back: the bricks show, not the mortar
  });

  test('a membrane stays nearest and solids overlapping nothing are unchanged', () => {
    const sq = (x) => [{ x, y: 0 }, { x: x + 1, y: 0 }, { x: x + 1, y: 1 }, { x, y: 1 }];
    const prisms = [
      { kind: 'member', points: sq(0), w0: 0, w1: 1 },
      { kind: 'member', points: sq(0), w0: 0, w1: 1 },
      { kind: 'region', points: sq(0), w0: 0, w1: 1 },
      { kind: 'region', points: sq(5), w0: 0, w1: 1 },
    ];
    expect(axoOffsets(prisms, [false, false, true, false])).toEqual([
      AXO_MEMBER_OFFSET + AXO_OVERLAP_STEP, AXO_MEMBER_OFFSET, AXO_MEMBRANE_OFFSET, AXO_REGION_OFFSET,
    ]);
  });

  const box = (size, x = 0) => [{ x, y: 0 }, { x: x + size, y: 0 }, { x: x + size, y: size }, { x, y: size }];
  const solid = (kind, size, extra = {}) => ({ kind, points: box(size), w0: 0, w1: 1, ...extra });

  test('a negative-priority region goes behind the member layer it overlaps (#374)', () => {
    const off = axoOffsets([solid('member', 2), solid('region', 1, { priority: -1 })]);
    expect(off).toEqual([AXO_MEMBER_OFFSET, AXO_MEMBER_OFFSET + AXO_OVERLAP_STEP]);
  });

  test('a larger region of equal priority goes behind a smaller member layer (#374)', () => {
    const off = axoOffsets([solid('member', 1), solid('region', 2)]);
    expect(off).toEqual([AXO_MEMBER_OFFSET, AXO_MEMBER_OFFSET + AXO_OVERLAP_STEP]);
  });

  test('a higher-priority larger region stays in front of a member layer (#374)', () => {
    const off = axoOffsets([solid('member', 1), solid('region', 2, { priority: 1 })]);
    expect(off).toEqual([AXO_REGION_OFFSET + AXO_OVERLAP_STEP, AXO_REGION_OFFSET]);
  });

  test('a membrane stays nearest, whatever the priority of what it overlaps (#374)', () => {
    const prisms = [solid('member', 1), solid('region', 2, { priority: -1 }), solid('region', 3, { priority: 5 })];
    const off = axoOffsets([...prisms, solid('region', 4, { priority: -5 })], [false, false, false, true]);
    expect(off[3]).toBe(AXO_MEMBRANE_OFFSET);
    for (const o of off.slice(0, 3)) expect(o).toBeGreaterThanOrEqual(AXO_MEMBRANE_OFFSET + AXO_OVERLAP_STEP);
  });
});
