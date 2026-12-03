import { describe, test, expect } from 'vitest';
import { buildSnapScene } from './snapScene.js';
import { snapPoint } from '../snap/snapEngine.js';
import { buildCanvasModel } from './canvasModel.js';
import { exampleDetail, readExample, deepFreeze } from './testUtils.js';

const PROFILES = () => ({ 'profile-cavity-250': readExample('profiles/profile-cavity-250.json') });
const MATERIALS = () => Object.fromEntries(readExample('materials/library.json').materials.map((m) => [m.id, m]));
const model = (doc = exampleDetail(), values) => buildCanvasModel(doc, { profiles: PROFILES(), materials: MATERIALS(), values });
const close = (a, b) => expect(a).toBeCloseTo(b, 9);

describe('buildSnapScene', () => {
  test('points are the vertices of every drawn shape; segments are their edges', () => {
    const s = buildSnapScene(model());
    // 8 member layers and 1 region, 4 vertices and 4 edges each
    expect(s.points).toHaveLength(36);
    expect(s.segments).toHaveLength(36);
    for (const seg of s.segments) { expect(Number.isFinite(seg.a.x + seg.a.y + seg.b.x + seg.b.y)).toBe(true); }
  });

  test('a region vertex appears at its evaluated position', () => {
    const s = buildSnapScene(model());
    expect(s.points.some((p) => Math.abs(p.x - 0.05) < 1e-9 && Math.abs(p.y - 0.195) < 1e-9)).toBe(true);
  });

  test('parameter preview values move the bound vertices in the scene', () => {
    const s = buildSnapScene(model(exampleDetail(), { cavity_closer_width_m: 0.1 }));
    expect(s.points.some((p) => Math.abs(p.x - 0.05) < 1e-9 && Math.abs(p.y - 0.245) < 1e-9)).toBe(true);
  });

  test('the origin axes are always there', () => {
    const s = buildSnapScene(model());
    expect(s.axes).toEqual([
      { orientation: 'vertical', offset: 0, label: 'origin' },
      { orientation: 'horizontal', offset: 0, label: 'origin' },
    ]);
  });

  test('excluding a region removes its vertices and edges (so a drag does not snap to itself)', () => {
    const s = buildSnapScene(model(), { exclude: { regionIndex: 0 } });
    expect(s.points).toHaveLength(32); expect(s.segments).toHaveLength(32);
    expect(s.points.some((p) => Math.abs(p.x - 0.05) < 1e-9 && Math.abs(p.y - 0.195) < 1e-9)).toBe(false);
  });

  test('excluding a member removes its layers', () => {
    const s = buildSnapScene(model(), { exclude: { memberRole: 'butting-wall' } });
    expect(s.points).toHaveLength(36 - 16); expect(s.segments).toHaveLength(36 - 16);
  });

  test('the last point and the step are passed through', () => {
    const s = buildSnapScene(model(), { lastPoint: { x: 1, y: 2 }, step: 0.005 });
    expect(s.lastPoint).toEqual({ x: 1, y: 2 }); expect(s.step).toBe(0.005);
  });

  test('defaults: no last point, no step', () => {
    const s = buildSnapScene(model());
    expect(s.lastPoint).toBeNull(); expect(s.step).toBe(0);
  });

  test('an empty drawing has only the axes', () => {
    const d = exampleDetail(); delete d.geometry;
    const m = buildCanvasModel(d, { profiles: {}, materials: {} });
    const s = buildSnapScene(m);
    expect(s.points).toEqual([]); expect(s.segments).toEqual([]); expect(s.axes).toHaveLength(2);
  });

  test('the result is plain data and the model is not mutated', () => {
    const m = deepFreeze(model());
    expect(() => buildSnapScene(m, { exclude: { regionIndex: 0 } })).not.toThrow();
    expect(() => structuredClone(buildSnapScene(m))).not.toThrow();
  });

  test('works with the snap engine: a point near a region corner snaps to it', async () => {
    const { snapPoint } = await import('../snap/snapEngine.js');
    const r = snapPoint({ x: 0.052, y: 0.196 }, buildSnapScene(model()), { tolerance: 0.01, kinds: ['endpoint'] });
    expect(r.kind).toBe('endpoint'); close(r.point.x, 0.05); close(r.point.y, 0.195);
  });

  describe('own region points (#263)', () => {
    const rect = (r, x0, y0, x1, y1) => ({ ref: { type: 'region', index: r }, points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });
    const fake = { primitives: [rect(0, 0, 0, 1, 1), rect(1, 2, 2, 3, 3)] };

    test('a whole-region drag still excludes the whole region', () => {
      const s = buildSnapScene(fake, { exclude: { regionIndex: 0 } });
      expect(s.points).toHaveLength(4); expect(s.segments).toHaveLength(4);
      expect(s.points.some((p) => p.own)).toBe(false);
    });

    test('dragging one vertex leaves out only that vertex and its two edges', () => {
      const s = buildSnapScene(fake, { exclude: { regionIndex: 0, vertexIndex: 2 } });
      const own = s.points.filter((p) => p.own);
      expect(own).toHaveLength(3);
      expect(own.some((p) => p.x === 1 && p.y === 1)).toBe(false);
      const ownSegs = s.segments.filter((g) => g.own);
      expect(ownSegs).toHaveLength(2);                      // the edges 0-1 and 3-0
      expect(ownSegs.every((g) => ![g.a, g.b].some((p) => p.x === 1 && p.y === 1))).toBe(true);
      expect(s.points).toHaveLength(7);                     // 3 own + 4 of the other region
      // its two neighbours (1,0) and (0,1) are alignment targets only
      expect(own.filter((p) => p.alignOnly).map((p) => [p.x, p.y]).sort()).toEqual([[0, 1], [1, 0]]);
    });

    test('the dragged vertex aligns with its own neighbour but never lands on it', () => {
      const scene = buildSnapScene(fake, { exclude: { regionIndex: 0, vertexIndex: 2 } });
      const kinds = ['endpoint', 'alignment'];   // without the origin's axes, which run along this rectangle's edges
      const a = snapPoint({ x: 1.01, y: 0.02 }, scene, { tolerance: 0.05, kinds });
      expect(a.kind).toBe('alignment'); expect(a.point).toEqual({ x: 1, y: 0.02 });   // the nearer axis only
      const onto = snapPoint({ x: 1.001, y: 0.001 }, scene, { tolerance: 0.05, kinds });
      expect(onto.point).not.toEqual({ x: 1, y: 0 });
      // nor by an intersection: another region's edge crossing the own far edge exactly at the neighbour
      const crossing = { primitives: [rect(0, 0, 0, 1, 1), { ref: { type: 'region', index: 1 }, points: [{ x: -1, y: 0 }, { x: 3, y: 0 }, { x: 3, y: -1 }] }] };
      const hit = snapPoint({ x: 0.99, y: 0.001 }, buildSnapScene(crossing, { exclude: { regionIndex: 0, vertexIndex: 2 } }), { tolerance: 0.05 });
      expect(hit.point).not.toEqual({ x: 1, y: 0 });
      const b = snapPoint({ x: 0.5, y: 0.02 }, buildSnapScene(fake, { exclude: { regionIndex: 0, vertexIndex: 2 } }), { tolerance: 0.05, kinds: ['alignment'] });
      expect(b.kind).toBe('alignment'); expect(b.point.y).toBe(0);
    });

    test('an own vertex beats a competing point on another region at a similar distance', () => {
      // vertex 0 (0,0) is not a neighbour of the dragged vertex 2, so it is a point snap target
      const m = { primitives: [rect(0, 0, 0, 1, 1), { ref: { type: 'region', index: 1 }, points: [{ x: 0.001, y: 0 }, { x: 5, y: 5 }, { x: 5, y: 6 }] }] };
      const scene = buildSnapScene(m, { exclude: { regionIndex: 0, vertexIndex: 2 } });
      const r = snapPoint({ x: 0.0015, y: 0.001 }, scene, { tolerance: 0.05 });   // the other point is nearer, the own one wins
      expect(r.point).toEqual({ x: 0, y: 0 });
      // alignment: x aligns with own x = 0 though another point at x = 0.001 is nearer
      const m2 = { primitives: [rect(0, 0, 0, 1, 1), { ref: { type: 'region', index: 1 }, points: [{ x: 0.001, y: 5 }, { x: 4, y: 5 }, { x: 4, y: 6 }] }] };
      const sc2 = buildSnapScene(m2, { exclude: { regionIndex: 0, vertexIndex: 2 } });
      const al = snapPoint({ x: 0.002, y: 0.5 }, sc2, { tolerance: 0.05, kinds: ['alignment'] });
      expect(al.point.x).toBe(0);
    });
  });
});
