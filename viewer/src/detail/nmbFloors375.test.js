/**
 * #375: the NMB floor and ground slab sections against the book: the slab runs through under an upstand, the DPC
 * turns down it, and the editor canvas draws a wall below the floor as well as above it.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCanvasModel } from '../detail-editor/canvasModel.js';
import { overlapArea } from '../editor/aiRules.js';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const readDir = (dir) => fs.readdirSync(path.join(BUNDLE, dir)).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(BUNDLE, dir, f), 'utf8')));
const profiles = Object.fromEntries(readDir('profiles').map((p) => [p.id, p]));
const details = readDir('details');
const byId = (id) => details.find((d) => d.id === `detail-nmb-${id}`);

const box = (r) => {
  const xs = r.vertices.map((p) => p.x), ys = r.vertices.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const of = (id, mat) => byId(id).geometry.regions.filter((r) => r.material_id === `mat-nmb-${mat}`);
const boxes = (id, mat) => of(id, mat).map(box);
const one = (id, mat) => { const b = boxes(id, mat); expect(b.length, mat).toBe(1); return b[0]; };

describe.each([['gs-glulam-column-section', 'glulam'], ['gs-clt-wall-section', 'clt']])('%s (#375)', (id, timber) => {
  test('the slab layers run through under the upstand', () => {
    for (const mat of ['concrete', 'waterproofing', 'ground-insulation']) {
      const b = one(id, mat);
      expect([b.x0, b.x1]).toEqual([-0.6, 0.6]);
    }
    expect(one(id, 'upstand-masonry').y0).toBeCloseTo(one(id, 'concrete').y1);
  });

  test('the DPC turns down both sides of the upstand, 100 mm or more beyond the timber, inside the boards', () => {
    const dpc = one(id, 'dpc'), column = one(id, timber);
    expect(dpc.y1 - dpc.y0).toBeGreaterThanOrEqual(0.1);
    for (const side of [-1, 1]) {
      const legs = of(id, 'dpc')[0].vertices.filter((p) => Math.sign(p.x) === side && Math.abs(p.y - dpc.y0) < 1e-9);
      expect(legs.length).toBe(2);
    }
    for (const b of boxes(id, 'wall-lining-board')) expect(Math.max(dpc.x0 - b.x1, b.x0 - dpc.x1)).toBeGreaterThanOrEqual(0);
    expect(column.y0).toBeGreaterThan(dpc.y1);
  });

  test('end-grain sealer under the timber, and nothing overlaps', () => {
    expect(one(id, 'end-grain-sealer').y1).toBeCloseTo(one(id, timber).y0);
    const rs = byId(id).geometry.regions;
    rs.forEach((a, i) => rs.slice(i + 1).forEach((b) => expect(overlapArea(a.vertices, b.vertices),
      `${a.material_id} x ${b.material_id}`).toBeLessThan(1e-9)));
  });

  test('each acoustic strip is an L with a foot under the floor build-up', () => {
    const strips = of(id, 'acoustic-strip');
    expect(strips.length).toBe(2);
    for (const s of strips) {
      expect(s.vertices.length).toBe(6);
      expect(box(s).y1).toBeCloseTo(0);
    }
  });
});

describe('ground slab brackets (#375)', () => {
  test('the glulam brackets reach 435 mm; the CLT pair differ', () => {
    const tops = (id) => boxes(id, 'steel-bracket').filter((b) => b.y1 > 0.1).map((b) => b.y1).sort();
    expect(tops('gs-glulam-column-section')).toEqual([0.435, 0.435]);
    expect(tops('gs-clt-wall-section')).toEqual([0.3, 0.435]);
  });
});

describe('penetration-party-wall-section (#375)', () => {
  const id = 'penetration-party-wall-section';

  test('the CLT floor runs through the wall, jointed on the centre line', () => {
    const [left, right] = boxes(id, 'clt').sort((a, b) => a.x0 - b.x0);
    expect(left.x1).toBe(0);
    expect(right.x0).toBe(0);
  });

  test('soffit boards run over the wall lining boards, with gap sealer at their head', () => {
    const half = profiles['profile-nmb-iw-01-a'].width / 2;
    const soffit = boxes(id, 'wall-lining-board');
    for (const s of soffit) expect(Math.min(Math.abs(s.x0), Math.abs(s.x1))).toBeLessThan(half);
    const head = boxes(id, 'gap-sealer').filter((g) => Math.abs(g.y1 - soffit[0].y0) < 1e-9);
    expect(head.length).toBe(2);
    for (const g of head) expect(Math.max(-g.x0, g.x1)).toBeCloseTo(half);
  });

  test('each acoustic strip has a foot', () => {
    for (const s of of(id, 'acoustic-strip')) expect(s.vertices.length).toBe(6);
  });
});

describe('wall sections: the editor canvas draws the wall above and below the floor (#375)', () => {
  test.each(['penetration-party-wall-section', 'core-floor-section', 'penetration-shaft-section'])('%s', (id) => {
    const doc = byId(id);
    const wall = doc.members.find((m) => m.kind === 'wall');
    const ys = buildCanvasModel(doc, { profiles }).primitives
      .filter((p) => !p.reference && p.ref.role === wall.role).flatMap((p) => p.points.map((q) => q.y));
    expect(Math.min(...ys)).toBeLessThanOrEqual(-0.6);
    expect(Math.max(...ys)).toBeGreaterThan(0.5);
  });

  test('the gs-clt wall is drawn by regions that stop above the slab', () => {
    const doc = byId('gs-clt-wall-section');
    expect(doc.members.find((m) => m.role === 'wall').draw).toBe(false);
    expect(Math.min(...boxes('gs-clt-wall-section', 'clt').map((b) => b.y0))).toBeGreaterThan(0);
    expect(Math.min(...boxes('gs-clt-wall-section', 'wall-lining-board').map((b) => b.y0))).toBeCloseTo(-0.12);
  });
});
