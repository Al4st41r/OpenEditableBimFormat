/**
 * #375: the NMB roof junction with a core wall, and the two roof pipe penetrations, traced against the source book.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { overlapArea } from '../editor/aiRules.js';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const byId = (id) => JSON.parse(fs.readFileSync(path.join(BUNDLE, `details/detail-nmb-${id}.json`), 'utf8'));
const EPS = 1e-6;
const FINISH = 0.35; // the roof build-up of profile-nmb-rf-01

const box = (r) => {
  const xs = r.vertices.map((p) => p.x), ys = r.vertices.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const of = (d, mat) => d.geometry.regions.filter((r) => r.material_id === `mat-nmb-${mat}`);
const boxes = (d, mat) => of(d, mat).map(box);
const overlapping = (d) => {
  const found = [];
  const rs = d.geometry.regions;
  rs.forEach((a, i) => rs.slice(i + 1).forEach((b) => {
    if (overlapArea(a.vertices, b.vertices) > 1e-7) found.push(`${a.material_id} x ${b.material_id}`);
  }));
  return found;
};

describe('NMB roof with core wall (#375)', () => {
  const d = byId('roof-core-section');

  test('no wall member is drawn, and no region overlaps another', () => {
    expect(d.members.map((m) => m.draw)).toEqual([false, false, false]);
    expect(overlapping(d)).toEqual([]);
  });

  test('the CLT wall stops at the roof structure top, sealed, with the steel frame standing on it', () => {
    const [clt] = boxes(d, 'clt'), [seal] = boxes(d, 'end-grain-sealer'), [lsf] = boxes(d, 'lsf');
    expect(clt.y1).toBeCloseTo(seal.y0);
    expect(seal.y1).toBeCloseTo(0);
    expect(lsf.y0).toBeCloseTo(0);
  });

  test('one internal lining runs continuously past the roof', () => {
    const inner = d.geometry.regions.filter((r) => box(r).x0 >= 0.09 - EPS);
    expect(inner.length).toBe(4);
    for (const b of inner.map(box)) {
      expect(b.y0).toBeLessThan(-0.5);
      expect(b.y1).toBeGreaterThan(0.9);
    }
  });

  test('the waterproofing goes 150 mm or more above the finish; the facade starts above it', () => {
    const [wp] = boxes(d, 'waterproofing'), [barrier] = boxes(d, 'cavity-barrier-horizontal');
    expect(wp.y1).toBeGreaterThanOrEqual(FINISH + 0.15);
    for (const mat of ['cladding', 'fixing-system']) {
      for (const b of boxes(d, mat)) expect(b.y0).toBeGreaterThanOrEqual(FINISH + 0.15 - EPS);
    }
    for (const b of boxes(d, 'rainscreen-insulation')) expect(b.y0).toBeCloseTo(barrier.y1);
    expect(barrier.x0).toBeCloseTo(boxes(d, 'cladding')[0].x1);
  });

  test('gravel and green roof sit on the waterproofing, inside the build-up', () => {
    const [gravel] = boxes(d, 'roof-gravel'), [green] = boxes(d, 'roof-green');
    expect(gravel.y1).toBeCloseTo(FINISH);
    expect(gravel.y0).toBeCloseTo(0.185);
    expect(green.y0).toBeCloseTo(gravel.y0);
    expect(green.y1).toBeGreaterThan(FINISH);
  });
});

describe('NMB roof pipes (#375)', () => {
  test.each(['penetration-roof-svp-section', 'penetration-roof-rwp-section'])('%s: gravel in the build-up', (id) => {
    const d = byId(id);
    for (const g of boxes(d, 'roof-gravel')) expect(g.y1).toBeCloseTo(FINISH);
    for (const g of boxes(d, 'roof-green')) expect(g.y0).toBeLessThan(FINISH);
    // fire collars and sealers are drawn over the ceiling lining, as before
    const above = { ...d, geometry: { regions: d.geometry.regions.filter((r) => box(r).y0 >= -0.022 - EPS) } };
    expect(overlapping(above)).toEqual([]);
  });

  test('soil vent pipe: the upturn stands clear of the pipe under an apron flashing bonded to it', () => {
    const d = byId('penetration-roof-svp-section');
    const [pipe] = boxes(d, 'pipe');
    const right = (mat) => boxes(d, mat).filter((b) => (b.x0 + b.x1) > 0);
    const [wp] = right('waterproofing');
    expect(wp.x0 - pipe.x1).toBeCloseTo(0.077);
    expect(wp.y1).toBeCloseTo(FINISH + 0.15);
    const apron = right('epdm').reduce((a, b) => (b.y1 > a.y1 ? b : a));
    expect(apron.x0).toBeCloseTo(pipe.x1);
    expect(apron.x1).toBeGreaterThan(wp.x0 + 0.005);
    expect(apron.y0).toBeLessThan(wp.y1);
    expect(pipe.y1).toBeGreaterThan(apron.y1);
    for (const g of right('roof-gravel')) expect(g.x1 - g.x0).toBeCloseTo(0.13);
  });

  test('soil vent pipe: a gap sealer between the pipe and the deck board, above the wool', () => {
    const d = byId('penetration-roof-svp-section');
    const [pipe] = boxes(d, 'pipe');
    const deck = boxes(d, 'gap-sealer').filter((s) => Math.abs(s.y1 + 0.004) < EPS);
    expect(deck.length).toBe(2);
    for (const s of deck) expect(Math.min(Math.abs(s.x0 - pipe.x1), Math.abs(s.x1 - pipe.x0))).toBeCloseTo(0);
  });

  test('rainwater outlet: the waterproofing falls at about 45 degrees to the deck', () => {
    const d = byId('penetration-roof-rwp-section');
    const right = of(d, 'waterproofing').find((r) => box(r).x1 > 1);
    const [, foot, head] = right.vertices;
    expect((head.y - foot.y) / (head.x - foot.x)).toBeCloseTo(1, 1);
    expect(foot.y).toBeCloseTo(0);
    expect(head.y).toBeGreaterThan(0.15);
    for (const g of boxes(d, 'roof-gravel')) expect(Math.min(Math.abs(g.x0), Math.abs(g.x1))).toBeGreaterThan(0.3);
  });
});
