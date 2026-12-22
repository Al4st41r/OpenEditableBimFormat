/**
 * Toothing coursed layers at T junctions that are not right angles (#335): the butting layer's ends are cut to the
 * through layer's faces, and on toothed courses the through layer's units are cut along the butting layer's faces, a
 * joint clear (courseBond.js teeGap, teeEndLine, cutCells; junctionBonds.js; sweep.js _appendCell).
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile } from './sweep.js';
import { topPlanes, topZ } from './wallTop.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { junctionBonds, junctionTee } from './junctionBonds.js';
import { computeQuantities } from '../quantities/quantities.js';

const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/coursed-house.oebf');
const brick = { ...JSON.parse(fs.readFileSync(path.join(FX, 'profiles/profile-brick-leaf-coursed.json'), 'utf8')), height_limit_m: 0.31 };
const T = 0.102, JOINT = 0.01, ROW = 0.075, UNIT_H = 0.065;
const shapes = buildProfileShape(brick);                              // 4 courses, profile x 0..0.102 on the binormal side
const P = (x, y, z = 0) => ({ x, y, z });
const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });
const J = { id: 'j-t', type: 'Junction', elements: ['w-through', 'w-butt'], rule: 'butt', priority: ['w-through', 'w-butt'] };

const area = (poly) => Math.abs(poly.reduce((s, a, i) => { const b = poly[(i + 1) % poly.length]; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;

/** The solids of a mesh (vertices joined by position): row, z range, plan footprint (convex hull), volume, open edges. */
function units(m) {
  const key = (i) => [0, 1, 2].map((k) => Math.round(m.vertices[3 * i + k] * 2e5)).join(',');
  const parent = new Map();
  const find = (k) => { while (parent.get(k) !== k) k = parent.get(k); return k; };
  const tris = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const ks = [0, 1, 2].map((c) => key(m.indices[t + c]));
    for (const k of ks) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(ks[0]), find(ks[1])); parent.set(find(ks[1]), find(ks[2]));
    tris.push({ ks, ps: [0, 1, 2].map((c) => { const i = 3 * m.indices[t + c]; return P(m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]); }) });
  }
  const groups = new Map();
  for (const t of tris) { const r = find(t.ks[0]); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(t); }
  return [...groups.values()].map((list) => {
    const edges = new Map();
    let vol = 0;
    const c0 = list[0].ps[0];
    for (const { ks, ps } of list) {
      const [a, b, c] = ps.map((p) => P(p.x - c0.x, p.y - c0.y, p.z - c0.z));
      vol += (a.x * (b.y * c.z - b.z * c.y) + a.y * (b.z * c.x - b.x * c.z) + a.z * (b.x * c.y - b.y * c.x)) / 6;
      if (new Set(ks).size < 3) continue;
      for (let i = 0; i < 3; i++) {
        const [e, f] = [`${ks[i]}|${ks[(i + 1) % 3]}`, `${ks[(i + 1) % 3]}|${ks[i]}`];
        if (edges.get(f)) edges.set(f, edges.get(f) - 1); else edges.set(e, (edges.get(e) ?? 0) + 1);
      }
    }
    const ps = list.flatMap((t) => t.ps);
    const z0 = Math.min(...ps.map((p) => p.z)), z1 = Math.max(...ps.map((p) => p.z));
    return { row: Math.round(z0 / ROW), z0, z1, foot: hull(ps), vol, open: [...edges.values()].reduce((s, n) => s + n, 0) };
  });
}

function hull(ps) {
  const s = [...ps].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length > 1 && (h.at(-1).x - h.at(-2).x) * (p.y - h.at(-2).y) - (h.at(-1).y - h.at(-2).y) * (p.x - h.at(-2).x) <= 1e-9) h.pop();
      h.push(p);
    }
    return h.slice(0, -1);
  };
  return [...half(s), ...half([...s].reverse())];
}

function overlap(a, b) {
  let out = a;
  for (let i = 0; i < b.length && out.length; i++) {
    const p = b[i], q = b[(i + 1) % b.length];
    const f = (v) => (q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x);
    out = out.flatMap((u, k) => {
      const w = out[(k + 1) % out.length], fu = f(u), fw = f(w);
      const cut = { x: u.x + (w.x - u.x) * fu / (fu - fw), y: u.y + (w.y - u.y) * fu / (fu - fw) };
      return [...(fu >= 0 ? [u] : []), ...((fu >= 0) !== (fw >= 0) ? [cut] : [])];
    });
  }
  return out.length >= 3 ? area(out) : 0;
}

const sweep = (w, bonds) => sweepProfile(w.points, shapes, { bonds })[0];
const wall = (id, a, b) => ({ id, points: [a, b], shapes, options: {} });

// the through wall runs along +x, its leaf at y -0.102..0. The butting wall leaves its path end at `angle` degrees:
// negative on the leaf's side (-y), positive on the other (+y)
const through = wall('w-through', P(0, 0), P(3, 0));
const cases = [
  ['60 degrees, leaf side', -60, 0], ['135 degrees, leaf side', -135, 0], ['60 degrees, far side', 60, 0], ['135 degrees, far side', 135, 0],
  ['60 degrees, path end 50 mm into the wall', -60, -0.05], ['31 degrees', -31, -0.05], ['149 degrees, far side', 149, -0.03],
];

for (const [name, angle, y0] of cases) {
  for (const reversed of [false, true]) {
    describe(`a T at ${name}${reversed ? ', the butting path arriving' : ''} (#335)`, () => {
      const d = deg(angle), e0 = P(1.5, y0), e1 = P(1.5 + 1.5 * d.x, y0 + 1.5 * d.y);
      const butt = reversed ? wall('w-butt', e1, e0) : wall('w-butt', e0, e1);
      const bonds = junctionBonds([through, butt], [J]);
      const mt = sweep(through, bonds.get('w-through')), mb = sweep(butt, bonds.get('w-butt'));
      const tu = units(mt), bu = units(mb);
      // distance of a point square to the butting wall's path, along its own binormal: its leaf is 0..T
      const n = reversed ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x };
      const off = (p) => (p.x - e0.x) * n.x + (p.y - e0.y) * n.y;
      const far = angle < 0 ? 0 : -T, near = angle < 0 ? -T : 0;     // y of the through leaf's faces, seen from the butting wall
      const out = Math.sign(angle);                                   // +y or -y: away from the through leaf

      test('it is found and bonded', () => {
        expect(junctionTee(through, butt, J).butt.id).toBe('w-butt');
        expect(mb.bondedEnds).toEqual([reversed ? 'end' : 'start']);
      });

      test('no two units of a course overlap', () => {
        const all = [...tu, ...bu];
        expect(new Set(all.map((u) => u.row))).toEqual(new Set([0, 1, 2, 3]));
        for (let i = 0; i < all.length; i++) for (let k = i + 1; k < all.length; k++) {
          if (all[i].row === all[k].row) expect(overlap(all[i].foot, all[k].foot)).toBeLessThan(2e-8);
        }
      });

      test('every unit is closed, faces out, and measures its plan area by its height', () => {
        for (const u of [...tu, ...bu]) {
          expect(u.open).toBe(0);
          expect(u.z1 - u.z0).toBeCloseTo(UNIT_H, 5);
          expect(u.vol).toBeCloseTo(area(u.foot) * UNIT_H, 7);
        }
      });

      test('normals are unit length and agree with the triangles', () => {
        for (let t = 0; t < mt.indices.length; t += 3) {
          const [a, b, c] = [0, 1, 2].map((k) => { const i = 3 * mt.indices[t + k]; return [mt.vertices[i], mt.vertices[i + 1], mt.vertices[i + 2]]; });
          const u = b.map((v, i) => v - a[i]), v = c.map((w, i) => w - a[i]);
          const g = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
          const l = Math.hypot(...g);
          if (l < 1e-7) continue;
          const i = 3 * mt.indices[t];
          expect((g[0] * mt.normals[i] + g[1] * mt.normals[i + 1] + g[2] * mt.normals[i + 2]) / l).toBeGreaterThan(0.99);
        }
      });

      test('even courses: the through leaf as if alone, the butting leaf cut a joint short of it', () => {
        const alone = units(sweep(through)).filter((u) => u.row % 2 === 0).map((u) => u.foot);
        expect(tu.filter((u) => u.row % 2 === 0).map((u) => u.foot)).toEqual(alone);
        for (const r of [0, 2]) {
          const ys = bu.filter((u) => u.row === r).flatMap((u) => u.foot.map((p) => out * (p.y - near)));
          const least = Math.min(...ys);
          expect(least).toBeCloseTo(JOINT, 5);
          expect(ys.filter((y) => y < least + 1e-5)).toHaveLength(2);   // the end is cut to the face
        }
      });

      test('odd courses: the tooth ends on the far face and the through units are cut a joint clear of it', () => {
        for (const r of [1, 3]) {
          const ys = bu.filter((u) => u.row === r).flatMap((u) => u.foot.map((p) => out * (p.y - far)));
          expect(Math.min(...ys)).toBeCloseTo(0, 5);
          expect(ys.filter((y) => y < 1e-5)).toHaveLength(2);
          const row = tu.filter((u) => u.row === r);
          // each unit lies wholly on one side of the butting leaf, and on each side one meets the joint line all across
          for (const [clear, name2] of [[(p) => -off(p), 'before'], [(p) => off(p) - T, 'after']]) {
            const side = row.filter((u) => u.foot.every((p) => clear(p) > JOINT - 1e-5));
            const touching = side.flatMap((u) => u.foot).filter((p) => Math.abs(clear(p) - JOINT) < 1e-5);
            expect([name2, touching.length >= 2]).toEqual([name2, true]);
            const at = touching.map((p) => p.y);
            // across the leaf, less a perpend of the through leaf where one crosses the cut at a face
            const perpend = JOINT * Math.abs(d.y / d.x) + 1e-4;
            expect(Math.min(...at)).toBeLessThan(-T + perpend);
            expect(Math.max(...at)).toBeGreaterThan(-perpend);
          }
          for (const u of row) expect(u.foot.every((p) => -off(p) > JOINT - 1e-5) || u.foot.every((p) => off(p) - T > JOINT - 1e-5)).toBe(true);
        }
      });
    });
  }
}

describe('pieces at an angled T (#335)', () => {
  test('sliding the T along the wall cuts triangles and five-sided pieces, each closed', () => {
    const corners = new Set();
    for (let k = 0; k < 12; k++) {
      const x = 1.4 + k * 0.02, d = deg(-45);
      const butt = wall('w-butt', P(x, 0), P(x + d.x, d.y));
      for (const u of units(sweep(through, junctionBonds([through, butt], [J]).get('w-through')))) {
        corners.add(u.foot.length);
        expect(u.open).toBe(0);
        expect(u.vol).toBeCloseTo(area(u.foot) * UNIT_H, 7);
      }
    }
    for (const n of [3, 4, 5]) expect(corners.has(n)).toBe(true);
  });

  test('a T at 20 degrees is not toothed', () => {
    const d = deg(-20), butt = wall('w-butt', P(1.5, 0), P(1.5 + d.x, d.y));
    expect(junctionTee(through, butt, J)).toBeNull();
    expect(junctionBonds([through, butt], [J]).size).toBe(0);
  });

  test('a section with a step in it is cut to closed units', () => {
    const L = [{ x: 0, y: 0 }, { x: T, y: 0 }, { x: T, y: 0.03 }, { x: 0.05, y: 0.03 }, { x: 0.05, y: UNIT_H }, { x: 0, y: UNIT_H }];
    const stepped = [{ ...shapes[0], points: L }];
    for (let k = 0; k < 12; k++) {
      const x = 1.4 + k * 0.02, d = deg(-45);
      const butt = wall('w-butt', P(x, 0), P(x + d.x, d.y));
      const m = sweepProfile(through.points, stepped, { bonds: junctionBonds([through, butt], [J]).get('w-through') })[0];
      for (const u of units(m)) { expect(u.open).toBe(0); expect(u.vol).toBeGreaterThan(0); }
    }
  });

  test('a through wall bonded at its own corner, and one with a ridge point on its run, are cut the same way', () => {
    const d = deg(-60), butt = wall('w-butt', P(1.5, 0), P(1.5 + d.x, d.y));
    const bent = { ...through, points: [P(0, 0), P(1.45, 0), P(3, 0), P(3, 2)] };
    const m = sweep(bent, junctionBonds([bent, butt], [J]).get('w-through'));
    const all = [...units(m), ...units(sweep(butt, junctionBonds([bent, butt], [J]).get('w-butt')))];
    for (let i = 0; i < all.length; i++) {
      expect(all[i].vol).toBeCloseTo(area(all[i].foot) * UNIT_H, 7);
      for (let k = i + 1; k < all.length; k++) if (all[i].row === all[k].row) expect(overlap(all[i].foot, all[k].foot)).toBeLessThan(2e-8);
    }
  });

  test('a sloping top cuts the pieces down to it', () => {
    const d = deg(-45), butt = wall('w-butt', P(1.5, 0), P(1.5 + d.x, d.y));
    const top = { type: 'plane', height_at_start_m: 0.1, height_at_end_m: 0.3 };
    const m = sweepProfile(through.points, shapes, { top, bonds: junctionBonds([through, butt], [J]).get('w-through') })[0];
    const planes = topPlanes(top, through.points);
    for (let i = 0; i < m.vertices.length; i += 3) expect(m.vertices[i + 2]).toBeLessThanOrEqual(topZ(planes, m.vertices[i], m.vertices[i + 1]) + 1e-5);
    for (const u of units(m)) { expect(u.open).toBe(0); expect(u.vol).toBeGreaterThan(-1e-9); }
  });

  test('the quantities count the units as drawn', () => {
    const d = deg(-60), butt = wall('w-butt', P(1.5, 0), P(1.5 + d.x, d.y));
    const bonds = junctionBonds([through, butt], [J]);
    const drawn = [through, butt].flatMap((w) => units(sweep(w, bonds.get(w.id)))).reduce((s, u) => s + u.vol, 0);
    const pathOf = (id, w) => ({ id, type: 'Path', segments: [{ type: 'line', start: w.points[0], end: w.points[1] }] });
    const row = computeQuantities({
      materials: [{ id: 'mat-brick-common', name: 'Brick', category: 'masonry', properties: { density_kg_m3: 1800 } }],
      profiles: [{ ...brick, id: 'pc' }],
      elements: [{ id: 'w-through', path_id: 'pa', profile_id: 'pc' }, { id: 'w-butt', path_id: 'pb', profile_id: 'pc' }],
      paths: [pathOf('pa', through), pathOf('pb', butt)], junctions: [J],
    }).rows.find((r) => r.materialId === 'mat-brick-common');
    expect(row.volumeM3).toBeCloseTo(drawn, 6);
  });
});
