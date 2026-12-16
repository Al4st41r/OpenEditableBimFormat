import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildAxoModel } from '../detail-axo/detailAxo.js';
import { loadDetailData } from '../detail-axo/loadDetailData.js';
import { buildParts, chooseAnchor, shuffle, polygonsTouch, scoreGame } from './detailGame.js';

const rect = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const part = (id, poly, extra = {}) => ({
  id, label: id, materialId: 'm', kind: 'member', polygons: [poly], centroid: { x: 0, y: 0 }, bbox: {},
  area: Math.abs((poly[2].x - poly[0].x) * (poly[2].y - poly[0].y)), tags: {}, barriers: [], sequence: null, colour: '#999', ...extra,
});

// A wall (1), a membrane touching its face (2) and a finish touching the membrane (3).
const wall = part('wall', rect(0, 0, 0.2, 2), { sequence: 1, barriers: ['air'] });
const memb = part('memb', rect(0.2, 0, 0.21, 2), { sequence: 2, barriers: ['air', 'water'] });
const fin = part('fin', rect(0.21, 0, 0.23, 2), { sequence: 3, barriers: ['water'] });
const parts = [wall, memb, fin];
const perfect = { memb: { dx: 0, dy: 0, order: 1 }, fin: { dx: 0, dy: 0, order: 2 } };

describe('polygonsTouch', () => {
  const a = rect(0, 0, 1, 1);
  test('overlap', () => expect(polygonsTouch(a, rect(0.5, 0.5, 2, 2), 0)).toBe(true));
  test('touching edge', () => expect(polygonsTouch(a, rect(1, 0, 2, 1), 0)).toBe(true));
  test('gap larger than eps', () => {
    expect(polygonsTouch(a, rect(1.01, 0, 2, 1), 0.002)).toBe(false);
    expect(polygonsTouch(a, rect(1.001, 0, 2, 1), 0.002)).toBe(true);
  });
  test('one inside the other', () => expect(polygonsTouch(a, rect(0.4, 0.4, 0.6, 0.6), 0)).toBe(true));
  test('crossing without vertices inside', () => expect(polygonsTouch(rect(0, 0.4, 1, 0.6), rect(0.4, 0, 0.6, 1), 0)).toBe(true));
});

describe('shuffle and anchor', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  test('deterministic, a permutation, input untouched', () => {
    expect(shuffle(ids, 7)).toEqual(shuffle(ids, 7));
    expect([...shuffle(ids, 7)].sort()).toEqual(ids);
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(shuffle(ids, 1)).not.toEqual(shuffle(ids, 2));
  });
  test('chooseAnchor: largest in the lowest sequence', () => {
    const p = [part('x', rect(0, 0, 1, 1), { sequence: 2 }), part('y', rect(0, 0, 1, 2), { sequence: 1 }), part('z', rect(0, 0, 3, 3), { sequence: 1 })];
    expect(chooseAnchor(p)).toBe('z');
  });
  test('chooseAnchor: no sequence tags gives the largest', () => {
    expect(chooseAnchor([part('x', rect(0, 0, 1, 1)), part('y', rect(0, 0, 2, 2))])).toBe('y');
  });
});

describe('scoreGame', () => {
  test('perfect placement scores 100', () => {
    const s = scoreGame(parts, perfect, { anchorId: 'wall' });
    expect(s.total).toBe(100);
    expect(s.complete).toBe(true);
    expect(s.order.scored).toBe(true);
    expect(s.barriers.air.breaks).toEqual([]);
  });
  test('a part moved 50 mm is wrong and breaks the barrier pair', () => {
    const s = scoreGame(parts, { ...perfect, memb: { dx: 0.05, dy: 0, order: 1 } }, { anchorId: 'wall' });
    expect(s.location.wrong).toEqual(['memb']);
    expect(s.barriers.air.breaks).toEqual([{ a: 'wall', b: 'memb' }]);
    expect(s.barriers.water.breaks).toEqual([{ a: 'memb', b: 'fin' }]);
    expect(s.total).toBeLessThan(100);
  });
  test('out of order placement', () => {
    const s = scoreGame(parts, { memb: { dx: 0, dy: 0, order: 2 }, fin: { dx: 0, dy: 0, order: 1 } }, { anchorId: 'wall' });
    expect(s.order.outOfOrder).toEqual([{ a: 'memb', b: 'fin' }]);
    expect(s.order.score).toBe(2);
    expect(s.order.max).toBe(3);
  });
  test('unplaced parts', () => {
    const s = scoreGame(parts, { memb: perfect.memb }, { anchorId: 'wall' });
    expect(s.location.unplaced).toEqual(['fin']);
    expect(s.complete).toBe(false);
    expect(s.barriers.water.breaks).toHaveLength(1);
  });
  test('no sequence tags: order not scored', () => {
    const p = parts.map((x) => ({ ...x, sequence: null }));
    const s = scoreGame(p, perfect, { anchorId: 'wall' });
    expect(s.order.scored).toBe(false);
    expect(s.total).toBe(100);
  });
  test('single-part barrier scores on location', () => {
    const p = [part('a', rect(0, 0, 1, 1)), part('b', rect(5, 5, 6, 6), { barriers: ['water'] })];
    expect(scoreGame(p, { b: { dx: 0, dy: 0.05, order: 1 } }, { anchorId: 'a' }).barriers.water).toMatchObject({ scored: true, max: 1, score: 0 });
    expect(scoreGame(p, { b: { dx: 0, dy: 0.005, order: 1 } }, { anchorId: 'a' }).barriers.water).toMatchObject({ max: 1, score: 1 });
    expect(scoreGame(p, {}, { anchorId: 'a' }).barriers.air.scored).toBe(false);
  });
});

describe('real bundles', () => {
  for (const name of ['nmb-two-storey', 'membrane-trial']) {
    test(`${name}: parts, unique ids, true placement scores 100`, async () => {
      const root = new URL(`../../../example/${name}.oebf/`, import.meta.url);
      const data = await loadDetailData(async (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8')));
      expect(data.details.length).toBeGreaterThan(0);
      const withBarrier = [];
      for (const detail of data.details) {
        const model = buildAxoModel(detail, { profiles: data.profiles });
        const { parts: ps } = buildParts(model, { materials: data.materials, profiles: data.profiles, detail });
        expect(ps.length, detail.id).toBeGreaterThan(0);
        expect(new Set(ps.map((p) => p.id)).size, detail.id).toBe(ps.length);
        expect(new Set(ps.map((p) => p.label)).size, `${detail.id}: labels`).toBe(ps.length);
        const placements = {};
        const anchorId = chooseAnchor(ps);
        ps.filter((p) => p.id !== anchorId).forEach((p, i) => { placements[p.id] = { dx: 0, dy: 0, order: i + 1 }; });
        const s = scoreGame(ps, placements, { anchorId });
        expect(s.total, detail.id).toBe(100);
        expect(s.complete, detail.id).toBe(true);
        if (['air', 'water'].some((b) => s.barriers[b].scored && s.barriers[b].max)) withBarrier.push(detail.id);
        if (name === 'nmb-two-storey' && s.barriers.water.scored) {
          expect(s.barriers.water.parts.length, detail.id).toBeGreaterThan(0);
        }
      }
      if (name === 'nmb-two-storey') {
        console.log('nmb details with scored barriers:', withBarrier);
        expect(withBarrier.length).toBeGreaterThan(0);
      }
    });
  }
});

describe('vapour and fire continuity, decoys', () => {
  const a = part('a', rect(0, 0, 1, 1));
  const v1 = part('v1', rect(1, 0, 1.1, 1), { barriers: ['vapour', 'fire'] });
  const v2 = part('v2', rect(1.1, 0, 1.2, 1), { barriers: ['vapour', 'fire'] });
  const ps = [a, v1, v2];
  const exact = { v1: { dx: 0, dy: 0, order: 1 }, v2: { dx: 0, dy: 0, order: 2 } };

  test('are scored like air and water', () => {
    const s = scoreGame(ps, exact, { anchorId: 'a' });
    for (const b of ['vapour', 'fire']) expect(s.barriers[b]).toMatchObject({ scored: true, max: 1, score: 1 });
    expect(s.total).toBe(100);
  });
  test('a gap breaks both', () => {
    const s = scoreGame(ps, { ...exact, v2: { dx: 0.05, dy: 0, order: 2 } }, { anchorId: 'a' });
    for (const b of ['vapour', 'fire']) expect(s.barriers[b].breaks).toEqual([{ a: 'v1', b: 'v2' }]);
  });
  test('a part with no such tag leaves the channel unscored', () => {
    expect(scoreGame([a, part('b', rect(1, 0, 2, 1))], {}, { anchorId: 'a' }).barriers.fire.scored).toBe(false);
  });
  test('a placed decoy costs location points; an unplaced one costs nothing', () => {
    const base = scoreGame(ps, exact, { anchorId: 'a', decoyIds: ['decoy:x'] });
    expect(base.total).toBe(100);
    const bad = scoreGame(ps, { ...exact, 'decoy:x': { dx: 0, dy: 0, order: 3 } }, { anchorId: 'a', decoyIds: ['decoy:x'] });
    expect(bad.location).toMatchObject({ score: 2, max: 3, wrong: ['decoy:x'] });
    expect(bad.total).toBeLessThan(100);
  });
});
