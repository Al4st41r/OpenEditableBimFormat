/**
 * The units a coursed sweep reports (#367): sweepProfile with `units: true` gives each mesh of units laid along the run
 * one entry per piece, an index range of closed solids and whether it is a cut unit. Counts are worked out by hand:
 * bricks 215 x 65 on a 225 mm pitch in 75 mm courses, odd courses shifted 112.5 mm, leaf 102 mm.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { junctionBonds } from './junctionBonds.js';

const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/coursed-house.oebf');
const brick = { ...JSON.parse(fs.readFileSync(path.join(FX, 'profiles/profile-brick-leaf-coursed.json'), 'utf8')), height_limit_m: 0.31 };
const shapes = buildProfileShape(brick);                              // 4 courses, profile x 0..0.102
const ROW = 0.075, L = 1.115;                                         // five units and four joints
const P = (x, y) => ({ x, y, z: 0 });
const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });
const wall = (id, points) => ({ id, points, shapes, options: {} });
const J = { id: 'j', type: 'Junction', elements: ['a', 'b'], rule: 'butt' };
/** A path of straight runs [[length, heading in degrees]] from the origin. */
const run = (...legs) => legs.reduce((pts, [len, a]) => {
  const p = pts[pts.length - 1], d = deg(a);
  return [...pts, P(p.x + len * d.x, p.y + len * d.y)];
}, [P(0, 0)]);

const sweep = (points, options = {}) => sweepProfile(points, shapes, { units: true, ...options })[0];
const joined = (walls, junction = J) => {
  const bonds = junctionBonds(walls, [junction]);
  return walls.map((w) => sweep(w.points, { bonds: bonds.get(w.id) }));
};

// ─── measuring ───────────────────────────────────────────────────────────────

const tri = (m, t) => [0, 1, 2].map((k) => { const i = 3 * m.indices[t + k]; return [m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]]; });
const tris = (m, start = 0, count = m.indices.length) => Array.from({ length: count / 3 }, (_, i) => tri(m, start + 3 * i));
const volume = (list) => list.reduce((v, [a, b, c]) => v + (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6, 0);
/** Edges used unevenly either way: 0 when the solids are closed. */
function openEdges(list) {
  const edges = new Map();
  for (const t of list) {
    const ks = t.map((p) => p.map((v) => Math.round(v * 1e5)).join(','));
    if (new Set(ks).size < 3) continue;
    for (let i = 0; i < 3; i++) {
      const [p, q] = [ks[i], ks[(i + 1) % 3]];
      if (p < q) edges.set(`${p}|${q}`, (edges.get(`${p}|${q}`) ?? 0) + 1); else edges.set(`${q}|${p}`, (edges.get(`${q}|${p}`) ?? 0) - 1);
    }
  }
  return [...edges.values()].filter(Boolean).length;
}
const points = (m, u) => tris(m, u.start, u.count).flat();
const rowOf = (m, u) => Math.round(Math.min(...points(m, u).map((p) => p[2])) / ROW);
const row = (m, r) => m.units.filter((u) => rowOf(m, u) === r);
/** [whole, cut] of each course. */
const counts = (m, rows = [0, 1, 2, 3]) => rows.map((r) => [row(m, r).filter((u) => !u.cut).length, row(m, r).filter((u) => u.cut).length]);
/** The cut flags of a course in order of distance from `from`. */
const flags = (m, r, from) => {
  const near = (u) => Math.min(...points(m, u).map((p) => Math.hypot(p[0] - from.x, p[1] - from.y)));
  return row(m, r).map((u) => [near(u), u.cut]).sort((a, b) => a[0] - b[0]).map((f) => f[1]);
};

/** Ranges in order and apart, each closed with a volume, together the whole mesh's volume. */
function check(m) {
  let end = 0, sum = 0;
  for (const u of m.units) {
    expect(u.start).toBeGreaterThanOrEqual(end);
    expect(u.count).toBeGreaterThan(0);
    expect(u.count % 3).toBe(0);
    end = u.start + u.count;
    const list = tris(m, u.start, u.count);
    expect(openEdges(list)).toBe(0);
    expect(volume(list)).toBeGreaterThan(0);
    sum += volume(list);
  }
  expect(end).toBeLessThanOrEqual(m.indices.length);
  expect(sum).toBeCloseTo(volume(tris(m)), 6);
}

const toEdge = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
};
/** No two entries of a course come within 1 mm in plan (they are a joint apart), so abutting parts of a unit are one. */
function apart(m) {
  for (const r of [0, 1, 2, 3]) {
    // the outline edges of each unit's underside
    const feet = row(m, r).map((u) => tris(m, u.start, u.count).filter((t) => t.every((p) => Math.abs(p[2] - r * ROW) < 1e-5)));
    feet.forEach((a, i) => feet.slice(i + 1).forEach((b) => {
      const gap = (from, to) => Math.min(...from.flat().flatMap((p) => to.flatMap((t) => t.map((q, k) => toEdge(p, q, t[(k + 1) % 3])))));
      expect(Math.min(gap(a, b), gap(b, a))).toBeGreaterThan(1e-3);
    }));
  }
}

// ─── straight walls ──────────────────────────────────────────────────────────

describe('a straight wall', () => {
  const m = sweep(run([L, 0]));
  test('even courses five whole, odd courses four whole and a part at each end', () => {
    expect(counts(m)).toEqual([[5, 0], [4, 2], [5, 0], [4, 2]]);
    check(m);
    apart(m);
    expect(m.units.reduce((s, u) => s + u.count, 0)).toBe(m.indices.length);
  });
  test('no `units` without the option, and the same geometry either way', () => {
    for (const options of [{}, { top: { type: 'plane', height_at_start_m: 0.29, height_at_end_m: 0.44 } }]) {
      const on = sweep(run([L, 0]), options), off = sweepProfile(run([L, 0]), shapes, options)[0];
      expect('units' in off).toBe(false);
      expect(on.vertices).toEqual(off.vertices);
      expect(on.indices).toEqual(off.indices);
    }
  });
  test('a layer not laid along the run, or drawn whole, has none', () => {
    const upOnly = { ...shapes[0], repeat: { ...shapes[0].repeat, alongRun: false } };
    expect('units' in sweepProfile(run([L, 0]), [upOnly], { units: true })[0]).toBe(false);
    expect('units' in sweep(run([L, 0]), { sweepMode: 'fixed' })).toBe(false);
  });
  test('an angled end cap cuts the end unit of each course', () => {
    const a = sweep(run([L, 0]), { capEnd: 'angled', capEndAngleDeg: 30 });
    for (const r of [0, 1, 2, 3]) expect(flags(a, r, P(L, 0))[0]).toBe(true);
    expect(counts(a, [0])).toEqual([[4, 1]]);
  });
});

// ─── junctions ───────────────────────────────────────────────────────────────

describe('a right-angle corner', () => {
  // the first wall runs through on even courses: from 0 and 112 mm along it; the second from 10 mm and -102 mm
  const [a, b] = joined([wall('a', run([L, 0])), wall('b', run([L, 90]))]);
  test('full units at the corner are whole', () => {
    expect(counts(a)).toEqual([[5, 0], [4, 1], [5, 0], [4, 1]]);
    expect(counts(b)).toEqual([[4, 1], [5, 1], [4, 1], [5, 1]]);
    check(a);
    apart(a);
    check(b);
    apart(b);
  });
});

describe('a corner of 135 degrees', () => {
  const [a, b] = joined([wall('a', run([2, 0])), wall('b', run([2, 135]))]);
  test('the unit at the corner is cut on every course, those after it whole', () => {
    for (const m of [a, b]) {
      check(m);
      for (const r of [0, 1, 2, 3]) {
        const f = flags(m, r, P(0, 0));
        expect(f.length).toBeGreaterThan(7);
        expect(f.slice(0, -1)).toEqual([true, ...Array(f.length - 2).fill(false)]);
      }
    }
  });
});

describe('a T, square', () => {
  // the butting wall on the far side: it starts 10 mm off the through leaf, or (odd courses) on its far face
  const [a, b] = joined([wall('a', run([3, 0])), wall('b', [P(1.5, 0), P(1.5, 1.5)])]);
  test('the through units either side of the tooth are cut; the unit it takes the middle of is two', () => {
    expect(counts(a)).toEqual([[13, 1], [11, 4], [13, 1], [11, 4]]);
    expect(counts(b)).toEqual([[6, 1], [7, 1], [6, 1], [7, 1]]);
    check(a);
    apart(a);
    check(b);
    apart(b);
  });
});

describe('a T at 60 degrees', () => {
  // the gap's sides slope: it clips the unit before it, and leaves a part of the next on both sides
  const d = deg(60);
  const [a, b] = joined([wall('a', run([3, 0])), wall('b', [P(1.5, 0), P(1.5 + 1.5 * d.x, 1.5 * d.y)])]);
  test('cut units', () => {
    expect(counts(a)).toEqual([[13, 1], [10, 5], [13, 1], [10, 5]]);
    check(a);
    check(b);
    apart(a);
    for (const r of [0, 1, 2, 3]) {
      const f = flags(b, r, P(1.5, 0));
      expect(f.slice(0, -1)).toEqual([true, ...Array(f.length - 2).fill(false)]);
    }
  });
});

describe('a cross', () => {
  const [a, b] = joined([wall('a', run([3, 0])), wall('b', [P(1.5, -1.5), P(1.5, 1.5)])]);
  test('the unit the other wall passes through is two cut units, on alternate courses', () => {
    expect(counts(a)).toEqual([[13, 1], [11, 4], [13, 1], [11, 4]]);
    expect(counts(b)).toEqual([[12, 3], [12, 2], [12, 3], [12, 2]]);
    check(a);
    apart(a);
    check(b);
    apart(b);
  });
  test('near a bend the pieces of a cut unit that abut are one entry', () => {
    const bent = wall('b', [P(1.5, -1.5), P(1.5, -0.05), P(1, 0.816)]);
    for (const m of joined([wall('a', run([3, 0])), bent])) {
      check(m);
      apart(m);
    }
  });
});

// ─── tops and bends ──────────────────────────────────────────────────────────

describe('a sloping top', () => {
  test('a level top through the second course: its units are cut, those above are gone', () => {
    const m = sweep(run([L, 0]), { top: { type: 'plane', height_at_start_m: 0.1, height_at_end_m: 0.1 } });
    expect(counts(m)).toEqual([[5, 0], [0, 6], [0, 0], [0, 0]]);
    expect(m.units).toHaveLength(11);
    check(m);
  });
  test('rising from 290 to 440 mm: the added courses are cut to the slope', () => {
    const m = sweep(run([L, 0]), { top: { type: 'plane', height_at_start_m: 0.29, height_at_end_m: 0.44 } });
    // course 4 (300 to 365 mm) is clear of the slope from 558 mm; course 5 (from 375 mm) shows from 632 mm
    expect(counts(m, [0, 1, 2, 3, 4, 5, 6])).toEqual([[5, 0], [4, 2], [5, 0], [4, 2], [2, 3], [0, 3], [0, 0]]);
    check(m);
  });
});

describe('bends', () => {
  test('a bonded 45 degree corner: the units on it are cut', () => {
    const pts = run([0.6, 0], [0.6, 45]);
    const m = sweep(pts);
    check(m);
    for (const r of [0, 1, 2, 3]) {
      expect(flags(m, r, pts[1]).slice(0, 2)).toEqual([true, true]);
      expect(row(m, r).some((u) => !u.cut)).toBe(true);
    }
  });
  test('a unit bent 45 degrees is one cut unit, one bent 5 degrees one whole unit', () => {
    // the 5 degree vertex keeps the path from being bonded: bends at 300 mm (45 degrees) and 600 mm
    const m = sweep(run([0.3, 0], [0.3, 45], [0.515, 50]));
    check(m);
    expect(counts(m)).toEqual([[4, 1], [3, 3], [4, 1], [3, 3]]);
  });
  test('a gentle curve: units across its vertices are whole, as on a straight wall', () => {
    const m = sweep(run(...Array.from({ length: 11 }, (_, i) => [L / 11, 5 * i])));
    check(m);
    expect(counts(m)).toEqual([[5, 0], [4, 2], [5, 0], [4, 2]]);
  });
});
