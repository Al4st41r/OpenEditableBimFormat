/**
 * Coursed walls that cross in mid-run, and Ts and crosses close to a bend (#366): junctionBonds.js (junctionCrosses, the
 * tees' cut, clear, regions and bed), courseBond.js (cutsCourse, cutCells with regions) and sweep.js (_teeGaps,
 * _sweepCutBed). Checked on the swept meshes: what each course covers in plan, how near the walls come, closed solids.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile } from './sweep.js';
import { cutsCourse, cutCells } from './courseBond.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { junctionBonds, junctionCrosses, junctionTee } from './junctionBonds.js';
import { computeQuantities } from '../quantities/quantities.js';

const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/coursed-house.oebf');
const read = (id) => JSON.parse(fs.readFileSync(path.join(FX, `profiles/${id}.json`), 'utf8'));
const brickOf = (h, more = {}) => {
  const p = read('profile-brick-leaf-coursed');
  return { ...p, height_limit_m: h, assembly: p.assembly.map((l) => ({ ...l, ...more })) };
};
const brick = brickOf(0.31);                                          // 4 courses, profile x 0..0.102
const cavity = { ...read('profile-cavity-250-coursed'), height_limit_m: 0.7 };
const shapes = buildProfileShape(brick);
const T = 0.102, JOINT = 0.01, ROW = 0.075;
const P = (x, y, z = 0) => ({ x, y, z });
const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });
const wall = (id, points, s = shapes, options = {}) => ({ id, points, shapes: s, options });
const J = { id: 'j', type: 'Junction', elements: ['a', 'b'], rule: 'butt' };

// ─── measuring ───────────────────────────────────────────────────────────────

const area = (p) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a.x * b.y - b.x * a.y; }, 0) / 2;

/** The undersides of a mesh's solids: plan triangles (anticlockwise) with their z. */
function feet(m) {
  const out = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const i = 3 * m.indices[t + k]; return P(m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]); });
    if (Math.max(a.z, b.z, c.z) - Math.min(a.z, b.z, c.z) > 1e-6) continue;
    const s = area([a, b, c]);
    if (s < -1e-10) out.push({ z: a.z, tri: [a, c, b] });             // faces down
  }
  return out;
}
const course = (m, r, pitch = ROW) => feet(m).filter((f) => Math.abs(f.z - r * pitch) < 1e-4).map((f) => f.tri);
const areaOf = (tris) => tris.reduce((s, t) => s + area(t), 0);

function clip(a, b) {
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
  return out.length >= 3 ? Math.max(0, area(out)) : 0;
}
const apart = (s, t, d) => ['x', 'y'].some((k) => Math.min(...s.map((p) => p[k])) > Math.max(...t.map((p) => p[k])) + d || Math.min(...t.map((p) => p[k])) > Math.max(...s.map((p) => p[k])) + d);
const overlap = (A, B) => A.reduce((s, a) => s + B.reduce((u, b) => u + (apart(a, b, 0) ? 0 : clip(a, b)), 0), 0);
const selfOverlap = (A) => A.reduce((s, a, i) => s + A.slice(i + 1).reduce((u, b) => u + (apart(a, b, 0) ? 0 : clip(a, b)), 0), 0);

const toEdge = (p, a, b) => {
  const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
};
const toTri = (p, t) => {
  const inside = t.every((a, i) => { const b = t[(i + 1) % 3]; return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0; });
  return inside ? 0 : Math.min(...t.map((a, i) => toEdge(p, a, t[(i + 1) % 3])));
};
/** The least distance between two sets of triangles that do not overlap (looked for within 50 mm). */
const distance = (A, B) => {
  let d = Infinity;
  for (const a of A) for (const b of B) {
    if (apart(a, b, 0.05)) continue;
    for (const p of a) d = Math.min(d, toTri(p, b));
    for (const p of b) d = Math.min(d, toTri(p, a));
  }
  return d;
};

/** Edges used unevenly either way, over the whole mesh: 0 when every solid is closed. */
function openEdges(m) {
  const key = (i) => [0, 1, 2].map((k) => Math.round(m.vertices[3 * i + k] * 1e5)).join(',');
  const edges = new Map();
  for (let t = 0; t < m.indices.length; t += 3) {
    const ks = [0, 1, 2].map((c) => key(m.indices[t + c]));
    if (new Set(ks).size < 3) continue;
    for (let i = 0; i < 3; i++) {
      const [p, q] = [ks[i], ks[(i + 1) % 3]];
      if (p < q) edges.set(`${p}|${q}`, (edges.get(`${p}|${q}`) ?? 0) + 1); else edges.set(`${q}|${p}`, (edges.get(`${q}|${p}`) ?? 0) - 1);
    }
  }
  return [...edges.values()].filter(Boolean).length;
}
function volume(m) {
  let v = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const i = 3 * m.indices[t + k]; return [m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]]; });
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return v;
}

const sweepAll = (walls, junctions = [J], ctx) => {
  const bonds = junctionBonds(walls, junctions, ctx);
  return walls.map((w) => sweepProfile(w.points, w.shapes, { ...w.options, bonds: bonds.get(w.id) }));
};
const alone = (w, i = 0) => sweepProfile(w.points, w.shapes, w.options)[i];
/** The layer as a plain slab of its own thickness, one course: its footprint with no joints. */
const slab = (w, i = 0) => {
  const xs = w.shapes[i].points.map((p) => p.x), lo = Math.min(...xs), hi = Math.max(...xs);
  return course(sweepProfile(w.points, [{ materialId: 'm', points: [{ x: lo, y: 0 }, { x: hi, y: 0 }, { x: hi, y: 0.05 }, { x: lo, y: 0.05 }] }])[0], 0);
};

/** Points of the layer as drawn alone that the bond took away, on one course (a grid over its triangles). */
function removed(before, after) {
  const out = [];
  for (const t of before) for (let i = 1; i < 12; i++) for (let k = 1; k < 12 - i; k++) {
    const [u, v] = [i / 12, k / 12], w = 1 - u - v;
    const p = { x: t[0].x * u + t[1].x * v + t[2].x * w, y: t[0].y * u + t[1].y * v + t[2].y * w };
    if (!after.some((s) => toTri(p, s) < 1e-5)) out.push(p);
  }
  return out;
}

function checkClear(ma, mb, rows = [0, 1, 2, 3]) {
  for (const r of rows) {
    const a = course(ma, r), b = course(mb, r);
    expect(areaOf(a)).toBeGreaterThan(0);
    expect(areaOf(b)).toBeGreaterThan(0);
    expect(overlap(a, b)).toBeLessThan(1e-9);
    expect(distance(a, b)).toBeGreaterThan(JOINT - 1e-5);
    expect(selfOverlap(a)).toBeLessThan(2e-8);
    expect(selfOverlap(b)).toBeLessThan(2e-8);
  }
  for (const m of [ma, mb]) {
    expect(openEdges(m)).toBe(0);
    expect(volume(m)).toBeCloseTo(feet(m).reduce((s, f) => s + area(f.tri), 0) * 0.065, 6);
  }
}

// ─── crosses ─────────────────────────────────────────────────────────────────

const through = wall('a', [P(0, 0), P(3, 0)]);
const crossing = (angle, x = 1.5, l = 1.5) => { const d = deg(angle); return wall('b', [P(x - l * d.x, -l * d.y), P(x + l * d.x, l * d.y)]); };
const flip = (w) => ({ ...w, points: [...w.points].reverse() });

describe('cutsCourse and cutCells with regions', () => {
  test('the courses an entry cuts', () => {
    const on = (e) => [0, 1, 2, 3, 4].filter((r) => cutsCourse(e, r));
    expect(on({ rows: 4 })).toEqual([1, 3]);
    expect(on({ rows: 4, cut: 'even' })).toEqual([0, 2]);
    expect(on({ rows: 4, cut: 'all', from: 1 })).toEqual([1, 2, 3]);
  });
  test('a convex region is taken out of a cell; one that misses it leaves it whole', () => {
    const cell = [{ u: 0, x: 0 }, { u: 1, x: 0 }, { u: 1, x: 1 }, { u: 0, x: 1 }];
    const box = (u0, u1, x0, x1) => [[1, 0, -u0], [-1, 0, u1], [0, 1, -x0], [0, -1, x1]];
    const sum = (list) => list.reduce((s, { points }) => s + Math.abs(area(points.map((p) => ({ x: p.u, y: p.x })))), 0);
    expect(sum(cutCells(cell, [], undefined, [box(0.4, 0.6, 0.5, 2)]))).toBeCloseTo(0.9, 9);
    expect(cutCells(cell, [], undefined, [box(0.4, 0.6, 1.5, 2)])).toEqual([{ points: cell, cut: false }]);
    expect(cutCells(cell, [], undefined, [box(-1, 2, -1, 2)])).toEqual([]);
  });
});

describe('junctionCrosses', () => {
  test('finds the crossing, the first wall by priority, else by order', () => {
    const [c, ...more] = junctionCrosses(through, crossing(60), J);
    expect(more).toEqual([]);
    expect(c.point.x).toBeCloseTo(1.5, 9);
    expect(c.first.item.id).toBe('a');
    expect(junctionCrosses(through, crossing(60), { ...J, priority: ['b', 'a'] })[0].first.item.id).toBe('b');
  });
  test('none for another rule, CSG, a sharp angle, another level, a corner, a T or a fixed sweep', () => {
    const none = (a, b, j = J) => expect(junctionCrosses(a, b, j)).toEqual([]);
    none(through, crossing(90), { ...J, rule: 'mitre' });
    none(through, crossing(90), { ...J, rule: 'custom' });
    none(through, crossing(90), { ...J, trim_method: 'csg' });
    none(through, crossing(20));
    none(through, { ...crossing(90), points: [P(1.5, -1, 1), P(1.5, 1, 1)] });
    none(through, wall('b', [P(3, 0), P(3, 2)]));
    none(through, wall('b', [P(1.5, 0), P(1.5, 2)]));
    none(through, wall('b', [P(1.5, -1), P(1.5, 1)], shapes, { sweepMode: 'fixed' }));
    expect(junctionBonds([through, crossing(90)], [{ ...J, trim_method: 'csg' }]).size).toBe(0);
    expect(junctionBonds([through, crossing(90)], [{ ...J, rule: 'mitre' }]).size).toBe(0);
  });
  test('a crossing on a vertex counts once; touching at a vertex is no crossing', () => {
    expect(junctionCrosses(through, wall('b', [P(1.5, -1), P(1.5, 0), P(2.2, 1)]), J)).toHaveLength(1);
    expect(junctionCrosses(through, wall('b', [P(1.5, -1), P(1.5, 0), P(1.5, 1)]), J)).toHaveLength(1);
    expect(junctionCrosses(through, wall('b', [P(1, 1), P(1.5, 0), P(2, 1)]), J)).toEqual([]);
  });
  test('a closed path, crossed at its closing vertex and on the far side', () => {
    const ring = wall('b', [P(1.5, 0), P(1.5, 1), P(4, 1), P(4, -1), P(1.5, -1), P(1.5, 0)]);
    expect(junctionCrosses(wall('a', [P(0, 0), P(6, 0)]), ring, J).map((c) => c.point.x).sort()).toEqual([1.5, 4]);
  });
});

for (const angle of [90, 60, 135]) {
  for (const [name, fa, fb] of [['', 0, 0], [', first reversed', 1, 0], [', second reversed', 0, 1]]) {
    describe(`a cross at ${angle} degrees${name}`, () => {
      const a = fa ? flip(through) : through, b = fb ? flip(crossing(angle)) : crossing(angle);
      const [[ma], [mb]] = sweepAll([a, b]);
      const n = { x: b.points[1].x - b.points[0].x, y: b.points[1].y - b.points[0].y };

      test('no overlap, exactly a joint clear on every course, closed, no bonded ends', () => {
        checkClear(ma, mb);
        for (const r of [0, 1, 2, 3]) expect(distance(course(ma, r), course(mb, r))).toBeCloseTo(JOINT, 5);
        expect(ma.bondedEnds).toBeUndefined();
        expect(mb.bondedEnds).toBeUndefined();
      });
      test('the first runs through on even courses, the second on odd ones', () => {
        for (const r of [0, 1, 2, 3]) {
          const [whole, w, cut, c] = r % 2 ? [mb, b, ma, a] : [ma, a, mb, b];
          expect(areaOf(course(whole, r))).toBeCloseTo(areaOf(course(alone(w), r)), 8);
          expect(areaOf(course(cut, r))).toBeLessThan(areaOf(course(alone(c), r)) - 0.005);
        }
      });
      test('nothing farther than a joint from the other leaf is taken away', () => {
        const s = Math.abs(n.y) / Math.hypot(n.x, n.y);
        for (const p of removed(course(alone(a), 1), course(ma, 1))) expect(Math.min(...slab(b).map((t) => toTri(p, t)))).toBeLessThan(JOINT / s + 1e-4);
        for (const p of removed(course(alone(b), 0), course(mb, 0))) expect(Math.min(...slab(a).map((t) => toTri(p, t)))).toBeLessThan(JOINT / s + 1e-4);
      });
    });
  }
}

describe('which wall is first, heights and settings', () => {
  const b = crossing(90);
  const lost = (m, w, r) => areaOf(course(alone(w), r)) - areaOf(course(m, r));

  test('priority names the wall that runs through on the first course', () => {
    const [[ma], [mb]] = sweepAll([through, b], [{ ...J, priority: ['b', 'a'] }]);
    expect(lost(ma, through, 0)).toBeGreaterThan(0.005);
    expect(lost(mb, b, 0)).toBeCloseTo(0, 8);
    expect(lost(mb, b, 1)).toBeGreaterThan(0.005);
    checkClear(ma, mb);
  });
  test('a second junction of the same two walls adds nothing', () => {
    const bonds = junctionBonds([through, b], [J, { ...J, id: 'j2', priority: ['b', 'a'] }]);
    expect(bonds.get('a').tees).toHaveLength(1);
    expect(bonds.get('a').tees[0].layers.map((l) => l.cut)).toEqual(['odd']);
  });
  test('above the lower wall the higher one runs on', () => {
    const low = wall('b', b.points, buildProfileShape(brickOf(0.16)));   // two courses
    const [[ma], [mb]] = sweepAll([through, low]);
    expect(lost(ma, through, 1)).toBeGreaterThan(0.005);
    expect(lost(ma, through, 3)).toBeCloseTo(0, 8);
    checkClear(ma, mb, [0, 1]);
    const [[mc], [md]] = sweepAll([low, through].map((w, i) => ({ ...w, id: 'ab'[i] })));
    expect(lost(md, through, 0)).toBeGreaterThan(0.005);
    expect(lost(md, through, 2)).toBeCloseTo(0, 8);
    checkClear(mc, md, [0, 1]);
  });
  test('different course heights meet straight: the second is cut beside the first only', () => {
    const tall = wall('b', b.points, buildProfileShape(brickOf(0.61, { repeat_y_m: 0.1 })));   // six courses of 100 mm
    const [[ma], [mb]] = sweepAll([through, tall]);
    expect(ma.vertices).toEqual(alone(through).vertices);
    const whole = [0, 1, 2, 3, 4, 5].filter((r) => Math.abs(areaOf(course(mb, r, 0.1)) - areaOf(course(alone(tall), r, 0.1))) < 1e-8);
    expect(whole).toEqual([3, 4, 5]);                                  // the first wall's last course ends at 290 mm
    for (const r of [0, 1, 2]) for (const q of [0, 1, 2, 3]) expect(distance(course(ma, q), course(mb, r, 0.1))).toBeGreaterThan(JOINT - 1e-5);
  });
  test('a butt detail meets straight', () => {
    const [[ma], [mb]] = sweepAll([through, b], [{ ...J, detail_id: 'd' }], { details: [{ id: 'd', corner_bond: 'butt', members: [] }] });
    expect(ma.vertices).toEqual(alone(through).vertices);
    for (const r of [0, 1, 2, 3]) expect(lost(mb, b, r)).toBeGreaterThan(0.005);
    checkClear(ma, mb);
  });
  test('plain walls and a view without courses are left as they are', () => {
    const plain = (w) => ({ ...w, shapes: w.shapes.map(({ repeat, rowTop, ...s }) => s) });
    expect(junctionBonds([plain(through), plain(b)], [J]).size).toBe(0);
  });
});

describe('cavity walls that cross', () => {
  const s = buildProfileShape(cavity), coursed = [0, 2], pitch = { 0: 0.075, 2: 0.225 }, high = { 0: 0.065, 2: 0.215 };
  for (const angle of [90, 60, 120]) {
    test(`no coursed unit of one overlaps a unit of the other at its height (${angle} degrees)`, () => {
      const [ma, mb] = sweepAll([wall('a', [P(0, 0), P(3, 0)], s), wall('b', crossing(angle).points, s)]);
      const units = (m, i) => feet(m[i]).map((f) => ({ ...f, top: f.z + high[i] }));
      for (const i of coursed) for (const k of coursed) {
        let shared = 0;
        const ua = units(ma, i), ub = units(mb, k);
        for (const a of ua) for (const b of ub) if (a.z < b.top - 1e-5 && b.z < a.top - 1e-5 && !apart(a.tri, b.tri, 0)) shared += clip(a.tri, b.tri);
        expect(shared).toBeLessThan(1e-8);
      }
      for (const m of [ma, mb]) for (const i of coursed) expect(openEdges(m[i])).toBe(0);
      // brick and brick, block and block interlock; the first's units are whole beside a leaf of the other kind
      for (const i of coursed) expect(areaOf(course(ma[i], 0, pitch[i]))).toBeCloseTo(areaOf(course(alone(wall('a', [P(0, 0), P(3, 0)], s), i), 0, pitch[i])), 8);
      // the plain layers are not touched
      for (const i of [1, 3]) expect(mb[i].vertices).toEqual(alone(wall('b', crossing(angle).points, s), i).vertices);
    });
  }
});

describe('several junctions on one wall', () => {
  test('a cross and a T add up', () => {
    const b = crossing(90, 0.8), t = wall('t', [P(2.2, 0), P(2.2, -1.2)]);
    const [[ma], [mb], [mt]] = sweepAll([through, b, t], [J, { ...J, id: 'jt', elements: ['a', 't'] }]);
    expect(mt.bondedEnds).toEqual(['start']);
    checkClear(ma, mb);
    checkClear(ma, mt);
  });
  test('a wall that crosses twice is bonded at both', () => {
    const u = wall('b', [P(0.8, 1), P(0.8, -1), P(2.2, -1), P(2.2, 1)]);
    const bonds = junctionBonds([through, u], [J]);
    expect(bonds.get('a').tees).toHaveLength(2);
    const [[ma], [mb]] = sweepAll([through, u]);
    checkClear(ma, mb);
    const holes = removed(course(alone(through), 1), course(ma, 1)).map((p) => p.x);
    expect([holes.some((x) => x < 1), holes.some((x) => x > 2), holes.some((x) => x > 1 && x < 2)]).toEqual([true, true, false]);
  });
});

describe('the bed of joint material covers the crossing once', () => {
  const jointed = (h) => buildProfileShape(brickOf(h, { joint_material_id: 'mat-mortar' }));
  const check = (a, b, kept) => {
    const [[ma], [mb]] = sweepAll([a, b]);
    const [ra, rb] = [alone(a).bed, alone(b).bed];
    const at = (m) => feet(m).map((f) => f.tri);
    const both = overlap(at(ra), at(rb));
    expect(both).toBeGreaterThan(0.008);
    expect(overlap(at(ma.bed), at(mb.bed))).toBeLessThan(1e-9);
    expect(areaOf(at(ma.bed)) + areaOf(at(mb.bed))).toBeCloseTo(areaOf(at(ra)) + areaOf(at(rb)) - both, 6);
    expect((kept === 'a' ? ma : mb).bed.vertices).toEqual((kept === 'a' ? ra : rb).vertices);
    for (const m of [ma, mb]) expect(openEdges(m.bed)).toBe(0);
  };
  for (const angle of [90, 60, 135]) {
    test(`the first's bed is whole at ${angle} degrees`, () => check(wall('a', through.points, jointed(0.31)), wall('b', crossing(angle).points, jointed(0.31)), 'a'));
  }
  test('the higher wall keeps its bed', () => check(wall('a', through.points, jointed(0.16)), wall('b', crossing(90).points, jointed(0.31)), 'b'));
  test('near a bend, either wall', () => {
    const bent = [P(1.5, -1.2), P(1.5, 0.05), P(2.5, 0.9)];
    check(wall('a', through.points, jointed(0.31)), wall('b', bent, jointed(0.31)), 'a');
    check(wall('a', bent, jointed(0.31)), wall('b', through.points, jointed(0.31)), 'a');
  });
  test('a bed is left alone when the other layer has none', () => {
    const b = wall('b', crossing(90).points, jointed(0.31));
    const [, [mb]] = sweepAll([through, b]);
    expect(mb.bed.vertices).toEqual(alone(b).bed.vertices);
  });
});

test('the quantities count the crossing once, mortar and all', () => {
  const p = { ...brickOf(0.3, { joint_material_id: 'mat-mortar' }), id: 'pc' };
  const a = through, b = crossing(60);
  const q = computeQuantities({
    materials: [], profiles: [p], junctions: [J],
    elements: [{ id: 'a', path_id: 'pa', profile_id: 'pc' }, { id: 'b', path_id: 'pb', profile_id: 'pc' }],
    paths: [a, b].map((w) => ({ id: `p${w.id}`, type: 'Path', segments: [{ type: 'line', start: w.points[0], end: w.points[1] }] })),
  });
  const vol = (id) => q.rows.find((r) => r.materialId === id).volumeM3;
  const [[ma], [mb]] = sweepAll([wall('a', a.points, buildProfileShape(p)), wall('b', b.points, buildProfileShape(p))]);
  expect(vol('mat-brick-common')).toBeCloseTo(volume(ma) + volume(mb), 7);
  // bricks and mortar together: both leaves less one crossing, over the four 75 mm courses (less the 10 mm ends of the
  // path that a joint may fall on)
  const plan = areaOf(slab(a)) + areaOf(slab(b)) - overlap(slab(a), slab(b));
  expect(Math.abs(vol('mat-brick-common') + vol('mat-mortar') - plan * 0.3)).toBeLessThan(4 * JOINT * T * 0.3);
  expect(vol('mat-brick-common') + vol('mat-mortar')).toBeCloseTo(plan * 0.3, 5);
});

// ─── bends ───────────────────────────────────────────────────────────────────

/** A path along +x with a bend `d` past x = 1.5, turning by `turn` degrees (left positive). */
const bentPath = (d, turn) => { const v = deg(turn); return [P(0, 0), P(1.5 + d, 0), P(1.5 + d + 1.3 * v.x, 1.3 * v.y)]; };

for (const interior of [150, 120, 90]) for (const left of [1, -1]) {
  const turn = left * (180 - interior);
  describe(`near a bend of ${interior} degrees, to the ${left > 0 ? 'left' : 'right'}`, () => {
    for (const d of [0.02, 0.06, 0.11, 0.17]) {
      for (const back of [false, true]) {
        const bent = bentPath(d, turn), pts = back ? [...bent].reverse() : bent;
        const label = `${d * 1000} mm from it${back ? ', path reversed' : ''}`;

        for (const side of [-1, 1]) for (const angle of [90, 60]) {
          test(`a T at ${angle} degrees on the ${side < 0 ? 'right' : 'left'}, ${label}`, () => {
            const v = deg(side * angle);
            const a = wall('a', pts), b = wall('b', [P(1.5, 0), P(1.5 + 1.9 * v.x, 1.9 * v.y)]);
            const tee = junctionTee(a, b, J);
            expect(tee.butt.id).toBe('b');
            const [[ma], [mb]] = sweepAll([a, b]);
            expect(mb.bondedEnds).toEqual(['start']);
            checkClear(ma, mb);
            // the through leaf loses only what stands within a joint of the butting leaf (carried on over the foot)
            const over = slab(wall('b', [P(1.5 - 0.4 * v.x, -0.4 * v.y), P(1.5 + 1.9 * v.x, 1.9 * v.y)]));
            for (const r of [0, 2]) expect(areaOf(course(ma, r))).toBeCloseTo(areaOf(course(alone(a), r)), 8);
            for (const p of removed(course(alone(a), 1), course(ma, 1))) expect(Math.min(...over.map((t) => toTri(p, t)))).toBeLessThan(4 * JOINT);
          });
        }

        for (const angle of [90, 120]) for (const bentFirst of [true, false]) {
          test(`a cross at ${angle} degrees, the bent wall ${bentFirst ? 'first' : 'second'}, ${label}`, () => {
            const v = deg(angle), line = [P(1.5 - v.x, -v.y), P(1.5 + v.x, v.y)];
            const a = wall('a', bentFirst ? pts : line), b = wall('b', bentFirst ? line : pts);
            if (!junctionCrosses(a, b, J).length) throw new Error('no cross');
            const [[ma], [mb]] = sweepAll([a, b]);
            checkClear(ma, mb);
            for (const p of removed(course(alone(a), 1), course(ma, 1))) expect(Math.min(...slab(b).map((t) => toTri(p, t)))).toBeLessThan(4 * JOINT);
            for (const p of removed(course(alone(b), 0), course(mb, 0))) expect(Math.min(...slab(a).map((t) => toTri(p, t)))).toBeLessThan(4 * JOINT);
          });
        }
      }
    }
  });
}

describe('bends, the limits', () => {
  test('a junction well clear of a bend is laid out as on a straight wall', () => {
    const a = wall('a', bentPath(0.6, -90)), b = wall('b', [P(1.5, 0), P(1.5, 1.2)]);
    const bonds = junctionBonds([a, b], [J]);
    expect(bonds.get('a').tees[0].layers[0].regions).toBeUndefined();
    expect(bonds.get('b').tees).toBeUndefined();
    const x = junctionBonds([a, wall('b', [P(1.5, -1), P(1.5, 1)])], [J]);
    for (const id of ['a', 'b']) expect(x.get(id).tees[0].layers[0].regions).toBeUndefined();
  });
  test('a point where the path runs straight on is no bend', () => {
    const b = wall('b', [P(1.5, 0), P(1.5, -1.2)]);
    const [[ma]] = sweepAll([wall('a', [P(0, 0), P(1.52, 0), P(3, 0)]), b]);
    const [[mc]] = sweepAll([through, b]);
    for (const r of [0, 1, 2, 3]) expect(areaOf(course(ma, r))).toBeCloseTo(areaOf(course(mc, r)), 7);
    expect(junctionBonds([wall('a', [P(0, 0), P(1.52, 0), P(3, 0)]), b], [J]).get('b').tees).toBeUndefined();
  });
  test('the far leg of a U-shaped wall is not cut', () => {
    const u = wall('a', [P(0, 0), P(1.5, 0), P(1.5, 0.5), P(0, 0.5)]);
    for (const b of [wall('b', [P(1.44, 0), P(1.44, -1.2)]), wall('b', [P(1.44, 0), P(1.44, 0.4)])]) {
      const [[ma]] = sweepAll([u, b]);
      for (const r of [0, 1, 2, 3]) for (const p of removed(course(alone(u), r), course(ma, r))) expect(p.y).toBeLessThan(0.45);   // it stands from y = 0.5
      expect(removed(course(alone(u), 1), course(ma, 1)).length).toBeGreaterThan(0);
    }
  });
  test('the closing vertex of a closed path is a bend like another, before and after it', () => {
    const square = [P(0, 0), P(2, 0), P(2, 2), P(0, 2), P(0, 0)];
    for (const pts of [square, [...square].reverse()]) {
      for (const b of [[P(0.05, 0), P(0.05, -1)], [P(0.05, 0), P(0.05, 1)], [P(0, 0.05), P(-1, 0.05)], [P(0.05, -1), P(0.05, 1)], [P(-1, 0.05), P(1, 0.05)]]) {
        const [[ma], [mb]] = sweepAll([wall('a', pts), wall('b', b)]);
        checkClear(ma, mb);
        const lost = [0, 1, 2, 3].reduce((s, r) => s + removed(course(alone(wall('a', pts)), r), course(ma, r)).length, 0);
        expect(lost).toBeGreaterThan(0);
      }
    }
  });
  test('a closing vertex on a straight side', () => {
    const pts = [P(1, 0), P(2, 0), P(2, 2), P(0, 2), P(0, 0), P(1, 0)];
    for (const b of [[P(1.03, 0), P(1.03, -1)], [P(1, -1), P(1, 1)]]) {
      const [[ma], [mb]] = sweepAll([wall('a', pts), wall('b', b)]);
      checkClear(ma, mb);
    }
  });
  test('a wall that curves in short segments (its units split at each vertex)', () => {
    const arc = Array.from({ length: 25 }, (_, i) => { const v = deg(-150 + i * 5); return P(1.5 + 0.8 * v.x, 0.8 + 0.8 * v.y); });
    for (const pts of [arc, [...arc].reverse()]) {
      for (const b of [[P(1.5, 0), P(1.5, -1)], [P(1.5, 0), P(1.5, 0.7)], [P(1.5, -1), P(1.5, 0.7)]]) {
        const [[ma], [mb]] = sweepAll([wall('a', pts), wall('b', b)]);
        for (const r of [0, 1, 2, 3]) expect(distance(course(ma, r), course(mb, r))).toBeGreaterThan(JOINT - 1e-5);
      }
    }
  });
  test('the tooth ends on the outer face where the through wall turns towards the butting wall', () => {
    const v = deg(-45), a = wall('a', [P(0, 0), P(1.53, 0), P(1.53 + v.x, v.y)]);
    const b = wall('b', [P(1.5, 0), P(1.5, -1.2)], buildProfileShape({ ...brick, origin: { x: T, y: 0 } }));   // its leaf on the bend's side
    const [[ma], [mb]] = sweepAll([a, b]);
    checkClear(ma, mb);
    const out = { x: -v.y, y: v.x };
    const tooth = course(mb, 1).flat().filter((p) => p.y > -T);
    expect(Math.max(...tooth.map((p) => p.y))).toBeCloseTo(0, 5);
    expect(Math.max(...tooth.map((p) => (p.x - 1.53) * out.x + p.y * out.y))).toBeCloseTo(0, 5);
  });
  test('two bends close together, either side of the junction', () => {
    const a = wall('a', [P(0.8, 0.9), P(1.45, 0), P(1.55, 0), P(2.4, 0.7)]);
    for (const b of [[P(1.5, 0), P(1.5, -1)], [P(1.5, 0), P(1.5, 1)], [P(1.5, -1), P(1.5, 1)]]) {
      const [[ma], [mb]] = sweepAll([a, wall('b', b)]);
      checkClear(ma, mb);
    }
  });
  test('both walls bend at the crossing', () => {
    const [[ma], [mb]] = sweepAll([wall('a', [P(0, 0), P(1.5, 0), P(2.4, 0.7)]), wall('b', [P(1.2, -1), P(1.53, 0.02), P(1.5, 1.2)])]);
    checkClear(ma, mb);
  });
});
