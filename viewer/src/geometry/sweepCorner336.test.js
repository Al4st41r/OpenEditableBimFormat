/**
 * The sweep at corners that are not right angles (#336): the outer-corner fill of a layer with no matching layer
 * (_cornerPatch), and coursed layers cut on a skewed end line (_cutLayerEnds, _sweepCourses). The bonds are built by hand.
 */
import { describe, test, expect } from 'vitest';
import { sweepProfile } from './sweep.js';
import { meshVolume } from '../quantities/meshVolume.js';

const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const rect = (x0, x1, h) => [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: h }, { x: x0, y: h }];
const band = (x0, x1, h = 1, materialId = 'm') => ({ materialId, layer: 1, width: x1 - x0, points: rect(x0, x1, h) });
const H = 0.065;
const REP = { alongRun: true, up: true, depth: 0.215, pitchRun: 0.225, pitchUp: 0.075, stagger: 0.1125, rise: 0 };
const coursed = (x0, x1, rep = {}, extra = {}) => ({ materialId: 'brick', layer: 1, width: 0, rowTop: 0.31, points: rect(x0, x1, H), repeat: { ...REP, ...rep }, ...extra });

const J = { x: 2, y: 1 }, LEN = 2;
/** A wall whose arm leaves J at `angle` degrees, its path arriving at J or leaving it. */
function wall(angle, arrives) {
  const arm = deg(angle), far = { x: J.x + LEN * arm.x, y: J.y + LEN * arm.y, z: 0 }, j = { ...J, z: 0 };
  const t = arrives ? { x: -arm.x, y: -arm.y } : arm;
  return { arm, end: arrives ? 'end' : 'start', points: arrives ? [far, j] : [j, far], binormal: { x: t.y, y: -t.x } };
}
const bondTo = (o, shapes, extra) => ({ dir: o.arm, binormal: o.binormal, shapes, throughFirst: true, ...extra });

/** Vertices as { v: distance from J along the arm, x: across it, z }. */
function local(mesh, w) {
  const out = [];
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    const p = { x: mesh.vertices[i] - J.x, y: mesh.vertices[i + 1] - J.y };
    out.push({ v: dot(p, w.arm), x: dot(p, w.binormal), z: mesh.vertices[i + 2] });
  }
  return out;
}

/** The solids of a mesh (triangles joined by position): signed volume and unmatched edges of each. */
function solids(m) {
  const key = (i) => [0, 1, 2].map((k) => Math.round(m.vertices[3 * i + k] * 1e5)).join(',');
  const parent = new Map();
  const find = (k) => { while (parent.get(k) !== k) k = parent.get(k); return k; };
  const tris = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const ix = [0, 1, 2].map((c) => m.indices[t + c]), ks = ix.map(key);
    for (const k of ks) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(ks[0]), find(ks[1])); parent.set(find(ks[1]), find(ks[2]));
    tris.push({ ix, ks });
  }
  const groups = new Map();
  for (const t of tris) { const r = find(t.ks[0]); groups.set(r, [...(groups.get(r) ?? []), t]); }
  return [...groups.values()].map((list) => {
    const edges = new Map();
    for (const { ks } of list) {
      if (new Set(ks).size < 3) continue;
      for (let i = 0; i < 3; i++) {
        const a = ks[i], b = ks[(i + 1) % 3];
        const [e, s] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1];
        edges.set(e, (edges.get(e) ?? 0) + s);
      }
    }
    return { vol: meshVolume({ vertices: m.vertices, indices: list.flatMap((t) => t.ix) }), open: [...edges.values()].filter(Boolean).length };
  });
}

/** The mesh that `more` has beyond `base` (the patch is joined on after the layer's own triangles). */
function added(more, base) {
  const nv = base.vertices.length, ni = base.indices.length;
  expect([...more.vertices.slice(0, nv)]).toEqual([...base.vertices]);
  return { vertices: more.vertices.slice(nv), indices: more.indices.slice(ni).map((i) => i - nv / 3) };
}

/** Integral over x in [x0, x1] of f, by the midpoint rule (f piecewise linear). */
function integral(f, x0, x1, n = 20000) {
  let s = 0;
  for (let i = 0; i < n; i++) s += f(x0 + ((i + 0.5) * (x1 - x0)) / n);
  return (s * (x1 - x0)) / n;
}

const setups = [];
for (const angle of [45, 60, 120, 135]) for (const side of [1, -1]) for (const arrives of [false, true]) for (const otherArrives of [false, true]) {
  setups.push({ angle, side, arrives, otherArrives, name: `${angle} degrees, other wall on the ${side > 0 ? 'left' : 'right'}, path ${arrives ? 'arriving' : 'leaving'}, other ${otherArrives ? 'arriving' : 'leaving'}` });
}
const OWN = [-0.12, 0.08], OTHER = [-0.05, 0.15];

describe.each(setups)('corner at $name (#336)', ({ angle, side, arrives, otherArrives }) => {
  const own = wall(20, arrives), other = wall(20 + side * angle, otherArrives);
  const sin = Math.sin((angle * Math.PI) / 180), cot = 1 / Math.tan((angle * Math.PI) / 180);
  // outward distances from the paths: d on the own wall's outer side, D on the other's
  const ownSide = Math.sign(dot(own.binormal, other.arm)), otherSide = Math.sign(dot(other.binormal, own.arm));
  const d = Math.max(...OWN.map((x) => -x * ownSide)), D = Math.max(...OTHER.map((x) => -x * otherSide));
  // how far past J the line at distance t outside the other path is, at distance o outside the own path
  const past = (t, o) => t / sin + o * cot;
  const sweep = (shapes, jb) => sweepProfile(own.points, shapes, { bonds: jb ? { [own.end]: jb } : {} });
  const shape = band(...OWN);

  test('a butt patch covers the outer half as far as the line of the other wall\'s outer face', () => {
    const patch = added(sweep([shape], bondTo(other, [band(...OTHER)], { extend: true }))[0], sweep([shape])[0]);
    expect(meshVolume(patch)).toBeCloseTo(integral((o) => Math.max(0, past(D, o)), 0, d), 6);
    for (const s of solids(patch)) { expect(s.open).toBe(0); expect(s.vol).toBeGreaterThan(0); }
    for (const p of local(patch, own)) {
      const o = -p.x * ownSide;
      expect(o).toBeGreaterThan(-1e-6); expect(o).toBeLessThan(d + 1e-6);
      expect(p.v).toBeLessThan(1e-6); expect(-p.v).toBeLessThan(Math.max(0, past(D, o)) + 1e-6);
    }
  });

  test('a mitre patch reaches the bisector at the wall\'s outer face, and the corner of two equal walls', () => {
    const patch = added(sweep([shape], bondTo(other, [band(...OTHER)], { extend: 'mitre' }))[0], sweep([shape])[0]);
    const e = Math.max(D / sin, d * (1 / sin + cot));
    expect(meshVolume(patch)).toBeCloseTo(e * d, 6);
    expect(solids(patch).map((s) => s.open)).toEqual([0]);
    expect(Math.min(...local(patch, own).map((p) => p.v))).toBeCloseTo(-e, 5);
    const even = band(-0.1, 0.1);
    const p2 = added(sweep([even], bondTo(other, [even], { extend: 'mitre' }))[0], sweep([even])[0]);
    expect(Math.min(...local(p2, own).map((p) => p.v))).toBeLessThan(-past(0.1, 0.1) + 1e-6);
  });

  test('the stretch a bonded coursed layer of the other wall fills is left out', () => {
    // the own wall has a matching coursed layer; the other wall's lies 20 to 60 mm outside its path, its band out to 100 mm
    const at = (s, a, b) => [Math.min(-s * a, -s * b), Math.max(-s * a, -s * b)];
    const mine = [shape, coursed(...at(ownSide, 0.02, 0.06))];
    const theirs = [band(...at(otherSide, 0, 0.1), 1, 'n'), coursed(...at(otherSide, 0.02, 0.06))];
    const neg = (t, o) => Math.max(0, past(t, o));
    for (const extend of [true, 'mitre']) {
      const patch = added(sweep(mine, bondTo(other, theirs, { extend }))[0], sweep([shape])[0]);
      const e = Math.max(0.1 / sin, d * (1 / sin + cot));
      const reach = (o) => (extend === true ? neg(0.1, o) : e);
      const taken = (o) => Math.min(neg(0.06, o), reach(o)) - Math.min(neg(0.02, o), reach(o));
      expect(meshVolume(patch)).toBeCloseTo(integral((o) => reach(o) - taken(o), 0, d), 5);
      for (const s of solids(patch)) { expect(s.open).toBe(0); expect(s.vol).toBeGreaterThan(0); }
      for (const p of local(patch, own)) {
        const o = -p.x * ownSide;
        expect(-p.v > past(0.02, o) + 1e-5 && -p.v < past(0.06, o) - 1e-5).toBe(false);
      }
    }
  });
});

describe('a coursed layer cut on a skewed end (#336)', () => {
  const X = [-0.03, 0.072], W = X[1] - X[0];
  const skews = [['45', 1], ['60', 1 / Math.sqrt(3)], ['120', -1 / Math.sqrt(3)], ['right-angle mitre', -1], ['steep', 3.7]];
  /** Area of the spans of a course (distances from J along the arm) on the wall's side of the line, over the layer's width. */
  const clipped = (spans, at, skew) => integral((x) => spans.reduce((s, [a, b]) => s + Math.max(0, b - Math.max(a, at + skew * x)), 0), X[0], X[1], 4000);
  const proper = (mesh) => { for (const s of solids(mesh)) { expect(s.open).toBe(0); expect(s.vol).toBeGreaterThan(0); } };
  const ROWS = 4;

  for (const [name, skew] of skews) for (const arrives of [false, true]) for (const depth of [0.215, 0.04]) {
    const w = wall(20, arrives), at = -0.04, rep = { depth, pitchRun: depth + 0.01, stagger: (depth + 0.01) / 2 };
    const shape = coursed(...X, rep);
    const end = w.end;
    const cutBond = (s, extra = {}) => ({ dir: w.binormal, binormal: w.arm, shapes: [shape], throughFirst: true, courseBond: false, extend: true, layerEnds: [{ at, skew: s }], ...extra });
    const furthest = at + Math.min(skew * X[0], skew * X[1]);

    test(`${name}, path ${arrives ? 'arriving' : 'leaving'}, units of ${depth} m`, () => {
      const [mesh] = sweepProfile(w.points, [shape], { bonds: { [end]: cutBond(skew) } });
      expect(mesh.cutEnds).toEqual([end]);
      proper(mesh);
      const ps = local(mesh, w);
      for (const p of ps) expect(p.v).toBeGreaterThan(at + skew * p.x - 1e-6);
      // the same units laid square from the furthest reach of the cut, then clipped by the line
      const L = LEN - furthest, pitch = rep.pitchRun;
      let area = 0;
      for (let r = 0; r < ROWS; r++) {
        const spans = [];
        for (let k = -1; k * pitch < L + pitch; k++) {
          const a = Math.max(0, k * pitch + (r % 2 ? rep.stagger : 0)), b = Math.min(L, k * pitch + (r % 2 ? rep.stagger : 0) + depth);
          if (b > a) spans.push(arrives ? [LEN - b, LEN - a] : [furthest + a, furthest + b]);
        }
        area += clipped(spans, at, skew);
      }
      expect(Math.abs(meshVolume(mesh) - area * H)).toBeLessThan(2e-6);
    });
  }

  const pointsOf = (arrives) => wall(20, arrives);
  test.each([false, true])('with the other end cut too, and a square T on the run (path arriving: %s)', (arrives) => {
    const w = pointsOf(arrives), o = arrives ? 'start' : 'end';
    const shape = coursed(...X);
    const jb = (at, skew) => ({ dir: w.binormal, binormal: w.arm, shapes: [shape], throughFirst: true, courseBond: false, extend: true, layerEnds: [{ at, skew }] });
    const mid = { x: J.x + w.arm.x, y: J.y + w.arm.y, z: 0 };
    const tees = [{ point: mid, tangent: w.arm, layers: [{ index: 0, gap: [-0.06, 0.06, 0], rows: 4 }] }];
    const [mesh] = sweepProfile(w.points, [shape], { bonds: { [w.end]: jb(-0.04, 1), [o]: jb(0.02, -0.6), tees } });
    proper(mesh);
    expect([...mesh.cutEnds].sort()).toEqual(['end', 'start']);
    for (const p of local(mesh, w)) {
      expect(p.v).toBeGreaterThan(-0.04 + p.x - 1e-6);
      expect(p.v).toBeLessThan(LEN - 0.02 + 0.6 * p.x + 1e-6);
      if (Math.round(p.z / 0.075 - 0.4) % 2 === 1) expect(Math.abs(p.v - 1)).toBeGreaterThan(0.06 - 1e-6);
    }
  });

  test.each([false, true])('with the other end bonded: the units are those of a square cut, clipped (path arriving: %s)', (arrives) => {
    const w = pointsOf(arrives), o = arrives ? 'start' : 'end';
    const shape = coursed(...X);
    const jb = (at, skew) => ({ dir: w.binormal, binormal: w.arm, shapes: [shape], throughFirst: true, courseBond: false, layerEnds: [{ at, skew }] });
    const bonded = { dir: w.binormal, binormal: w.arm, shapes: [shape], throughFirst: true };
    const at = -0.04, skew = 1, low = at + X[0] * skew;
    const sweep = (a, s) => sweepProfile(w.points, [shape], { bonds: { [w.end]: jb(a, s), [o]: bonded } })[0];
    const mesh = sweep(at, skew), square = sweep(low, 0);
    proper(mesh);
    expect(mesh.bondedEnds).toEqual([o]);
    // kept side of the line v = at + skew x, as a plane
    const n = { x: w.arm.x - skew * w.binormal.x, y: w.arm.y - skew * w.binormal.y };
    const plane = { normal: [n.x, n.y, 0], origin: [J.x + at * w.arm.x, J.y + at * w.arm.y, 0] };
    expect(meshVolume(mesh)).toBeCloseTo(meshVolume(square, [plane]), 6);
    expect(meshVolume(square)).toBeGreaterThan(meshVolume(mesh) + 1e-4);
  });

  test('the joints and the bed of a band built as units end on the same line', () => {
    const w = pointsOf(true), at = -0.04, skew = 1;
    for (const shape of [coursed(...X, {}, { jointMaterialId: 'mortar' }), coursed(...X, {}, { bed: band(X[0] + 0.002, X[1] - 0.002, 0.31, 'mortar') })]) {
      const jb = { dir: w.binormal, binormal: w.arm, shapes: [shape], throughFirst: true, courseBond: false, extend: true, layerEnds: [{ at, skew }] };
      const { bed } = sweepProfile(w.points, [shape], { bonds: { end: jb } })[0];
      expect(bed.cutEnds).toEqual(['end']);
      proper(bed);
      const near = local(bed, w).filter((p) => p.v < 1);
      for (const p of near) expect(p.v).toBeCloseTo(at + skew * p.x, 5);
    }
  });

  test('a cut that would fold the layer over its segment is left alone, one or both ends', () => {
    const shape = band(...X), short = [{ x: 0, y: 0, z: 0 }, { x: 0.1, y: 0, z: 0 }];
    const jb = (at, skew) => ({ dir: { x: 0, y: 1 }, binormal: { x: 1, y: 0 }, shapes: [shape], throughFirst: true, layerEnds: [{ at, skew }] });
    const run = (bonds, s = shape) => sweepProfile(short, [s], { bonds })[0];
    expect(run({ start: jb(0.05, 1) }).cutEnds).toBeUndefined();
    expect(run({ start: jb(0.05, 1) }, coursed(...X)).cutEnds).toBeUndefined();
    expect(run({ start: jb(0.02, 1) }).cutEnds).toEqual(['start']);
    expect(run({ start: jb(0.02, 1), end: jb(0.01, 1) }).cutEnds).toEqual(['start']);
    expect(run({ start: jb(0.02, 1), end: jb(0.01, -1) }).cutEnds).toEqual(['start', 'end']);
    expect(run({ start: jb(0.09, 0) }).cutEnds).toEqual(['start']);
  });
});

describe('a right angle keeps its patch (#336)', () => {
  test.each([[true, 0.05], ['mitre', 0.12]])('extend %s', (extend, e) => {
    const w = { points: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }] };
    const shape = band(-0.08, 0.12);
    // the other wall runs to +y; the own binormal is -y, so x > 0 is the outer side; the other's outer face is 50 mm out
    const jb = { dir: { x: 0, y: 1 }, binormal: { x: 1, y: 0 }, shapes: [band(-0.05, 0.15)], throughFirst: true, extend };
    const patch = added(sweepProfile(w.points, [shape], { bonds: { start: jb } })[0], sweepProfile(w.points, [shape])[0]);
    const xs = [...patch.vertices].filter((_, i) => i % 3 === 0), ys = [...patch.vertices].filter((_, i) => i % 3 === 1);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => +v.toFixed(6) + 0)).toEqual([-e, 0, -0.12, 0]);
    expect(patch.indices.length).toBe(30);                             // one sweep, with no cap inside the wall
  });
});
