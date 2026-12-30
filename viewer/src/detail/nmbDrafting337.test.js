/**
 * #337: drafting slips in the NMB details that the overlap checks exempt (pipes, sealers and collars are drawn on
 * top of what they cross, and two regions of one detail are not compared with their profiles).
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
const EPS = 1e-6;

const short = (r) => r.material_id.replace('mat-nmb-', '');
const box = (r) => {
  const xs = r.vertices.map((p) => p.x), ys = r.vertices.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const isRect = (r) => {
  const b = box(r);
  return r.vertices.length === 4 && r.vertices.every((p) => (p.x === b.x0 || p.x === b.x1) && (p.y === b.y0 || p.y === b.y1));
};
const inside = (a, b) => a.x0 >= b.x0 - EPS && a.x1 <= b.x1 + EPS && a.y0 >= b.y0 - EPS && a.y1 <= b.y1 + EPS;
const overlaps = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > EPS && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > EPS;
/** Clear distance between two boxes; 0 when they touch or overlap. */
const gap = (a, b) => Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1, 0);
const regionsOf = (d) => d.geometry?.regions ?? [];
const byId = (id) => details.find((d) => d.id === `detail-nmb-${id}`);

// A region wholly inside a rectangular one, on purpose (a stated region priority also marks one, #293)
const NESTED = new Set([
  'detail-nmb-penetration-internal-slab-plan: pipe in firestop-collar',        // a collar seen from above surrounds the pipe
  'detail-nmb-roof-core-section: cavity-tray in roof-buildup',                 // a membrane turned up within the build-up
  'detail-nmb-roof-external-wall-section: cavity-tray in roof-buildup',
  'detail-nmb-roof-parapet-section: cavity-tray in roof-buildup',
]);

describe('NMB details: drafting (#337)', () => {
  test('no region lies wholly inside another unless intended', () => {
    const found = [];
    for (const d of details) {
      for (const outer of regionsOf(d).filter(isRect)) {
        for (const r of regionsOf(d)) {
          if (r === outer || r.priority !== undefined || !inside(box(r), box(outer))) continue;
          const key = `${d.id}: ${short(r)} in ${short(outer)}`;
          if (!NESTED.has(key)) found.push(key);
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('a single-material upstand is as wide as its profile', () => {
    let checked = 0;
    for (const d of details.filter((x) => x.plane === 'section')) {
      for (const m of d.members.filter((x) => x.role === 'upstand' && profiles[x.profile_id].assembly.length === 1)) {
        for (const r of regionsOf(d).filter((x) => x.material_id === 'mat-nmb-upstand-masonry')) {
          const b = box(r);
          expect(b.x1 - b.x0, d.id).toBeCloseTo(profiles[m.profile_id].width);
          checked++;
        }
      }
    }
    expect(checked).toBe(2);
  });

  test('wraps and collars go round a pipe or duct, not through it', () => {
    const found = [];
    for (const d of details.filter((x) => x.plane === 'section')) {
      for (const p of regionsOf(d).filter((r) => ['mat-nmb-pipe', 'mat-nmb-fire-rated-duct'].includes(r.material_id))) {
        for (const r of regionsOf(d).filter((x) => ['mat-nmb-firestop-wrap', 'mat-nmb-firestop-collar'].includes(x.material_id))) {
          if (overlaps(box(p), box(r))) found.push(`${d.id}: ${short(r)}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('a gap sealer is clear of the collar or wrap it sits beside', () => {
    const found = [];
    for (const d of details) {
      for (const s of regionsOf(d).filter((r) => r.material_id === 'mat-nmb-gap-sealer')) {
        for (const c of regionsOf(d).filter((r) => ['mat-nmb-firestop-collar', 'mat-nmb-firestop-wrap'].includes(r.material_id))) {
          if (overlaps(box(s), box(c))) found.push(`${d.id}: sealer x ${short(c)}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('wool, wraps and collars leave no sliver beside a pipe', () => {
    const found = [];
    const around = ['mat-nmb-full-fill-insulation', 'mat-nmb-firestop-wrap', 'mat-nmb-firestop-collar'];
    for (const d of details) {
      for (const p of regionsOf(d).filter((r) => r.material_id === 'mat-nmb-pipe')) {
        for (const r of regionsOf(d).filter((x) => around.includes(x.material_id))) {
          const g = gap(box(p), box(r));
          if (g > EPS && g < 0.02) found.push(`${d.id}: ${short(r)} ${(g * 1000).toFixed(0)} mm`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('the roof pipe wool and collar meet the soil vent pipe', () => {
    const regions = regionsOf(byId('penetration-roof-svp-section'));
    const pipe = box(regions.find((r) => r.material_id === 'mat-nmb-pipe'));
    for (const mat of ['mat-nmb-full-fill-insulation', 'mat-nmb-firestop-collar']) {
      for (const r of regions.filter((x) => x.material_id === mat)) expect(gap(pipe, box(r)), mat).toBeCloseTo(0);
    }
  });

  test('no region runs past the field of a roof', () => {
    const found = [];
    for (const d of details.filter((x) => x.plane === 'section')) {
      const field = regionsOf(d).filter((r) => r.material_id === 'mat-nmb-roof-buildup').map(box);
      if (!field.length) continue;
      const lo = Math.min(...field.map((b) => b.x0)), hi = Math.max(...field.map((b) => b.x1));
      for (const r of regionsOf(d)) {
        const b = box(r);
        // only a side on which the roof field runs out to the edge of the detail
        if ((lo < -0.8 && b.x0 < lo - EPS) || (hi > 0.8 && b.x1 > hi + EPS)) found.push(`${d.id}: ${short(r)}`);
      }
    }
    expect(found).toEqual([]);
  });

  test('a roof pipe sealer fills the gap between the pipe and the ceiling lining, with the collar below', () => {
    for (const id of ['penetration-roof-rwp-section', 'penetration-roof-svp-section']) {
      const of = (mat) => regionsOf(byId(id)).filter((r) => r.material_id === `mat-nmb-${mat}`).map(box);
      const [pipe] = of('pipe'), collars = of('firestop-collar');
      // the ceiling lining and its sealers; the shaft lining and its sealers stop below them
      const lining = of('wall-lining-board').filter((b) => Math.abs(b.y1 + 0.212) < EPS);
      const sealers = of('gap-sealer').filter((b) => Math.abs(b.y1 + 0.212) < EPS);
      expect([sealers.length, lining.length, collars.length], id).toEqual([2, 2, 2]);
      for (const s of sealers) {
        expect(gap(s, pipe), id).toBeCloseTo(0);
        expect(lining.some((l) => gap(s, l) < EPS && l.y0 === s.y0 && l.y1 === s.y1), id).toBe(true);
      }
      for (const c of collars) expect(c.y1, id).toBeCloseTo(lining[0].y0);
    }
  });

  const ROOF_PIPES = ['penetration-roof-rwp-section', 'penetration-roof-svp-section'];
  const boxes = (id, mat) => regionsOf(byId(id)).filter((r) => r.material_id === `mat-nmb-${mat}`).map(box);
  /** The roof pipe's ceiling lining (the higher boards) and shaft lining (the boards below it). */
  const linings = (id) => {
    const boards = boxes(id, 'wall-lining-board');
    const top = Math.max(...boards.map((b) => b.y1));
    return { ceiling: boards.filter((b) => b.y1 > top - EPS), shaft: boards.filter((b) => b.y1 < top - EPS) };
  };

  test('roof pipe wool meets the ceiling lining (#370)', () => {
    for (const id of ROOF_PIPES) {
      const soffit = Math.max(...linings(id).ceiling.map((b) => b.y1));
      const wool = boxes(id, 'full-fill-insulation');
      expect(wool.length, id).toBe(2);
      for (const w of wool) expect(w.y0, id).toBeCloseTo(soffit);
    }
  });

  test('the shaft lining stops under the ceiling with a sealer at its head, clear of pipe and collar (#370)', () => {
    for (const id of ROOF_PIPES) {
      const { ceiling, shaft } = linings(id);
      const under = Math.min(...ceiling.map((b) => b.y0));
      expect(shaft.length, id).toBe(4);
      const heads = boxes(id, 'gap-sealer').filter((s) => shaft.some((b) => gap(s, b) < EPS && Math.abs(s.y0 - b.y1) < EPS));
      expect(heads.length, id).toBe(2);
      for (const h of heads) {
        expect(h.y1, id).toBeCloseTo(under);
        const boards = shaft.filter((b) => Math.min(h.x1, b.x1) - Math.max(h.x0, b.x0) > EPS);
        expect(boards.length, id).toBe(2);
        expect(Math.min(...boards.map((b) => b.x0)), id).toBeCloseTo(h.x0);
        expect(Math.max(...boards.map((b) => b.x1)), id).toBeCloseTo(h.x1);
      }
      for (const b of shaft) {
        for (const other of [...boxes(id, 'pipe'), ...boxes(id, 'firestop-collar')]) {
          expect(overlaps(b, other), id).toBe(false);
          expect(gap(b, other), id).toBeGreaterThan(EPS);
        }
      }
    }
  });

  test('the roof pipe wall is a reference member, drawn nowhere above the ceiling lining (#370)', () => {
    for (const id of ROOF_PIPES) {
      const doc = byId(id);
      expect(doc.members.find((m) => m.role === 'pipe-wall').draw, id).toBe(false);
      const drawn = buildCanvasModel(doc, { profiles }).primitives.filter((p) => p.ref.role === 'pipe-wall');
      expect(drawn.length, id).toBeGreaterThan(0);
      const under = Math.min(...linings(id).ceiling.map((b) => b.y0));
      for (const p of drawn) {
        expect(p.reference, id).toBe(true);
        for (const q of p.points) expect(q.y, id).toBeLessThan(under);
      }
    }
  });

  test('facade fire collar: the batt overlaps nothing on either side of the pipe, with collars at both faces (#370)', () => {
    const id = 'penetration-facade-fire-collar-section';
    const [pipe] = boxes(id, 'pipe');
    const batts = boxes(id, 'ablative-batt'), collars = boxes(id, 'firestop-collar');
    // they pass through the wall's layers: without a priority the smaller solid, a layer, would be drawn across them
    for (const r of regionsOf(byId(id)).filter((x) => ['mat-nmb-pipe', 'mat-nmb-ablative-batt'].includes(x.material_id))) {
      expect(r.priority, r.material_id).toBeGreaterThan(0);
    }
    expect(batts.map((b) => b.y0 >= pipe.y1 - EPS).sort()).toEqual([false, true]);
    for (const b of batts) {
      expect(gap(b, pipe)).toBeCloseTo(0);
      expect(regionsOf(byId(id)).map(box).filter((o) => overlaps(o, b) && JSON.stringify(o) !== JSON.stringify(b))).toEqual([]);
      // a collar on each face, the batt between them
      const same = collars.filter((c) => (c.y0 >= pipe.y1 - EPS) === (b.y0 >= pipe.y1 - EPS));
      expect(same.length).toBe(2);
      for (const c of same) expect(gap(c, pipe)).toBeCloseTo(0);
      expect(same.some((c) => c.x1 <= b.x0 + EPS)).toBe(true);
      expect(same.some((c) => Math.abs(c.x0 - b.x1) < EPS)).toBe(true);
    }
  });

  test('the vapour barrier crosses no other region', () => {
    const found = [];
    for (const d of details) {
      for (const v of regionsOf(d).filter((r) => r.material_id === 'mat-nmb-vapour-barrier')) {
        // by area, not bounding box: a layer turned up a slope or a wall shares a box with what it lies against
        for (const r of regionsOf(d)) {
          if (r !== v && overlapArea(v.vertices, r.vertices) > 1e-9) found.push(`${d.id}: ${short(r)}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  // the party wall pipe: s is stacked on r, on the side of r away from the pipe
  const partyWall = () => {
    const regions = regionsOf(byId('penetration-party-wall-section'));
    const of = (mat) => regions.filter((r) => r.material_id === `mat-nmb-${mat}`).map(box);
    const [pipe] = of('pipe');
    const above = (b) => b.y0 >= pipe.y1 - EPS;
    const beyond = (s, r) => Math.min(s.x1, r.x1) - Math.max(s.x0, r.x0) > EPS
      && above(s) === above(r) && Math.abs(above(r) ? s.y0 - r.y1 : r.y0 - s.y1) < EPS;
    const wall = profiles['profile-nmb-iw-01-a'];
    // left wraps first
    const wraps = of('firestop-wrap').sort((a, b) => a.x0 - b.x0);
    return { of, pipe, above, beyond, wall, half: wall.width / 2, wraps };
  };

  test('party wall pipe: wraps at both faces, with mineral wool between them (#369)', () => {
    const { of, pipe, above, half, wraps } = partyWall();
    expect(wraps.length).toBe(4);
    for (const w of wraps) {
      expect(gap(w, pipe)).toBeCloseTo(0);
      expect(Math.max(-w.x0, w.x1)).toBeCloseTo(half);
    }
    expect(new Set(wraps.map((w) => `${above(w)} ${w.x0 + w.x1 > 0}`)).size).toBe(4);
    const wool = of('full-fill-insulation');
    expect(wool.map(above).sort()).toEqual([false, true]);
    for (const m of wool) {
      expect(gap(m, pipe)).toBeCloseTo(0);
      const [left, right] = wraps.filter((w) => above(w) === above(m));
      expect(m.x0).toBeCloseTo(left.x1);
      expect(m.x1).toBeCloseTo(right.x0);
    }
  });

  test('party wall pipe: end-grain sealer outside the wool, gap sealer outside each wrap (#369)', () => {
    const { of, above, beyond, wall, half, wraps } = partyWall();
    const clt = wall.assembly.find((l) => l.material_id === 'mat-nmb-clt').thickness;
    const wool = of('full-fill-insulation'), endGrain = of('end-grain-sealer'), sealers = of('gap-sealer');
    expect(endGrain.map(above).sort()).toEqual([false, true]);
    for (const e of endGrain) {
      expect(e.x0).toBeCloseTo(-clt / 2);
      expect(e.x1).toBeCloseTo(clt / 2);
      expect(wool.some((m) => beyond(e, m))).toBe(true);
    }
    expect(sealers.length).toBe(6);   // and two at the head of the wall boards, under the soffit boards (#375)
    for (const s of sealers) expect(Math.max(-s.x0, s.x1)).toBeCloseTo(half);
    for (const w of wraps) expect(sealers.filter((s) => beyond(s, w)).length).toBe(1);
  });
});
