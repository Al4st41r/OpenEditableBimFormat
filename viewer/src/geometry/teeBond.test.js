/**
 * Toothing coursed layers at T junctions (#201): courseBond.js (teePartner, teeGap, cutSpans), junctionTee and the tee
 * bonds of junctionBonds.js, and the T branches of sweep.js.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { teePartner, teeGap, cutSpans, teeToothed } from './courseBond.js';
import { junctionBonds, junctionTee } from './junctionBonds.js';

const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/coursed-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(FX, rel), 'utf8'));
const P = (x, y, z = 0) => ({ x, y, z });
const brick = read('profiles/profile-brick-leaf-coursed.json');
const block = read('profiles/profile-block-leaf-coursed.json');
const PIECE = 24;

function boxes(m, rowPitch = 0.075) {
  const out = [];
  for (let u = 0; u < m.vertices.length / 3; u += PIECE) {
    const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity };
    for (let i = u; i < u + PIECE; i++) {
      const [x, y, z] = [m.vertices[3 * i], m.vertices[3 * i + 1], m.vertices[3 * i + 2]];
      b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); b.z0 = Math.min(b.z0, z);
    }
    b.row = Math.round(b.z0 / rowPitch);
    out.push(b);
  }
  return out;
}

// through wall along +x, its brick leaf on the -y side of the path (profile x runs along the binormal, -y); the butting
// wall's path starts inside the leaf at x = 1.5 and runs away in -y
const through = { id: 'w-through', points: [P(0, 0), P(3, 0)], shapes: buildProfileShape(brick), options: {} };
const butt = { id: 'w-butt', points: [P(1.5, -0.05), P(1.5, -2)], shapes: buildProfileShape(brick), options: {} };
const J = { id: 'j-t', type: 'Junction', elements: ['w-through', 'w-butt'], rule: 'butt', priority: ['w-through', 'w-butt'] };

describe('courseBond T helpers', () => {
  test('odd courses are toothed', () => {
    expect([0, 1, 2, 3].map(teeToothed)).toEqual([false, true, false, true]);
  });
  test('cutSpans takes gaps out and drops slivers', () => {
    expect(cutSpans([[0, 1], [1.1, 2]], [[0.8, 1.3]])).toEqual([[0, 0.8], [1.3, 2]]);
    expect(cutSpans([[0, 1]], [[0.99995, 2]])).toEqual([[0, 0.99995]]);
    expect(cutSpans([[0, 1]], [[-1, 0.99995]])).toEqual([]);
  });
  test('teeGap is the footprint along the through wall, a joint clear', () => {
    const g = teeGap([0, 0.102], { x: -1, y: 0 }, { x: 1, y: 0 }, 0.01);
    expect(g[0]).toBeCloseTo(-0.112, 9);
    expect(g[1]).toBeCloseTo(0.01, 9);
  });
  test('teePartner: the nearest coursed layer on the butting side, same material and courses', () => {
    const bs = buildProfileShape(brick);
    expect(teePartner(bs[0], bs, 1)).toBe(0);
    expect(teePartner(buildProfileShape(block)[0], bs, 1)).toBe(-1);
    // a plain (not coursed) layer is never a partner, nor toothed
    const plain = { ...bs[0], repeat: undefined };
    expect(teePartner(plain, bs, 1)).toBe(-1);
    expect(teePartner(bs[0], [plain], 1)).toBe(-1);
  });
});

describe('junctionTee', () => {
  test('finds the butting wall, its end and the foot on the through wall', () => {
    const t = junctionTee(through, butt, J);
    expect(t.butt.id).toBe('w-butt');
    expect(t.end).toBe('start');
    expect(t.foot.x).toBeCloseTo(1.5, 9);
    expect(t.offset).toBeCloseTo(0.05, 9);
    expect(t.side).toBe(1);
  });
  test('a corner, an end outside the wall or another rule is no T', () => {
    expect(junctionTee(through, { ...butt, points: [P(3, 0), P(3, -2)] }, J)).toBeNull();
    expect(junctionTee(through, { ...butt, points: [P(1.5, -0.5), P(1.5, -2)] }, J)).toBeNull();
    expect(junctionTee(through, butt, { ...J, rule: 'mitre' })).toBeNull();
    expect(junctionTee(through, { ...butt, points: [P(1.5, -0.05), P(0.5, -0.3)] }, J)).toBeNull();   // sharper than 30 degrees (#335)
  });
});

describe('a toothed T in the model', () => {
  const bonds = junctionBonds([through, butt], [J]);
  const sweepOf = (w) => sweepProfile(w.points, w.shapes, { bonds: bonds.get(w.id) })[0];

  test('junctionBonds gives the butting end a tee bond and the through wall a tee', () => {
    expect(bonds.get('w-butt').start.tee.partners).toEqual([0]);
    const tees = bonds.get('w-through').tees;
    expect(tees).toHaveLength(1);
    expect(tees[0].layers[0].index).toBe(0);
    expect(tees[0].layers[0].gap[0]).toBeCloseTo(-0.112, 9);
  });

  test('the through layer runs on over the T on even courses and is cut round the butting layer on odd ones', () => {
    const units = boxes(sweepOf(through));
    const over = (b) => b.x1 > 1.388 + 1e-6 && b.x0 < 1.51 - 1e-6;
    expect(units.filter(b => b.row === 0).some(over)).toBe(true);
    expect(units.filter(b => b.row === 2).some(over)).toBe(true);
    expect(units.filter(b => b.row === 1).some(over)).toBe(false);
    expect(units.filter(b => b.row === 3).some(over)).toBe(false);
    // closers either side of the gap
    expect(units.some(b => b.row === 1 && Math.abs(b.x1 - 1.388) < 1e-5)).toBe(true);
    expect(units.some(b => b.row === 1 && Math.abs(b.x0 - 1.51) < 1e-5)).toBe(true);
  });

  test('the butting layer stops a joint short of the leaf on even courses and runs to its far face on odd ones', () => {
    const m = sweepOf(butt);
    expect(m.bondedEnds).toEqual(['start']);
    const units = boxes(m);
    const top = (row) => Math.max(...units.filter(b => b.row === row).map(b => b.y1));
    expect(top(0)).toBeCloseTo(-0.112, 5);
    expect(top(1)).toBeCloseTo(0, 5);
    expect(top(2)).toBeCloseTo(-0.112, 5);
    // a whole unit at the junction end on each course
    const end = units.filter(b => b.row === 1).sort((a, b) => b.y1 - a.y1)[0];
    expect(end.y1 - end.y0).toBeCloseTo(0.215, 5);
  });

  test('the tooth and the through layer do not overlap on any course', () => {
    const a = boxes(sweepOf(through)), b = boxes(sweepOf(butt));
    for (const u of a) for (const v of b) {
      if (u.row !== v.row) continue;
      const ov = Math.max(0, Math.min(u.x1, v.x1) - Math.max(u.x0, v.x0)) * Math.max(0, Math.min(u.y1, v.y1) - Math.max(u.y0, v.y0));
      expect(ov).toBeLessThan(1e-9);
    }
  });

  test('a different material is not toothed; a butt detail turns it off', () => {
    const blk = { ...butt, shapes: buildProfileShape(block) };
    const b2 = junctionBonds([through, blk], [J]);
    expect(b2.get('w-through')?.tees).toBeUndefined();
    const b3 = junctionBonds([through, butt], [{ ...J, detail_id: 'd' }], { details: [{ id: 'd', corner_bond: 'butt', members: [] }] });
    expect(b3.get('w-through')?.tees).toBeUndefined();
  });

  test('plain layers (no coursing) are swept whole whatever the tee', () => {
    const plain = through.shapes.map(({ repeat, rowTop, ...s }) => s);
    const m = sweepProfile(through.points, plain, { bonds: bonds.get('w-through') })[0];
    expect(m.vertices.length / 3).toBeLessThan(100);
  });
});
