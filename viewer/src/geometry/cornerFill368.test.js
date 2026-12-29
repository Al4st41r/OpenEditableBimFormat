/**
 * The outer corner of a coursed layer with no matching layer in the other wall (#368): its courses are laid on over the
 * corner (sweep.js _cornerFill, _lengthened, _outsideFill). The bonds are built by hand, as in sweepCorner336.test.js.
 * Distances: s is past J along the own arm, o and t are outward from the own and the other wall's path.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile, sweepOptionsFromElement } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { parsePath } from '../loader/loadPath.js';
import { junctionBonds } from './junctionBonds.js';
import { meshVolume } from '../quantities/meshVolume.js';

const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const rect = (x0, x1, h) => [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: h }, { x: x0, y: h }];
const band = (x0, x1, h = 1, materialId = 'm') => ({ materialId, layer: 1, width: x1 - x0, points: rect(x0, x1, h) });
const H = 0.065;
const REP = { alongRun: true, up: true, depth: 0.215, pitchRun: 0.225, pitchUp: 0.075, stagger: 0.1125, rise: 0 };
const coursed = (x0, x1, rep = {}, extra = {}) => ({ materialId: 'brick', layer: 1, width: 0, rowTop: 0.31, points: rect(x0, x1, H), repeat: { ...REP, ...rep }, ...extra });
const ROWS = 4;                                                       // 0.31 high at 0.075 a course
const TOP = 3 * 0.075 + H;

const J = { x: 2, y: 1 }, LEN = 2;
function wall(angle, arrives) {
  const arm = deg(angle), far = { x: J.x + LEN * arm.x, y: J.y + LEN * arm.y, z: 0 }, j = { ...J, z: 0 };
  const t = arrives ? { x: -arm.x, y: -arm.y } : arm;
  return { arm, end: arrives ? 'end' : 'start', far: arrives ? 'start' : 'end', points: arrives ? [far, j] : [j, far], binormal: { x: t.y, y: -t.x } };
}
const bondTo = (o, shapes, extra) => ({ dir: o.arm, binormal: o.binormal, shapes, throughFirst: true, ...extra });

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
  for (const t of tris) { const r = find(t.ks[0]); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(t); }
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
const proper = (mesh) => { for (const s of solids(mesh)) { expect(s.open).toBe(0); expect(s.vol).toBeGreaterThan(0); } };

function integral(f, a, b, n = 4000) {
  let s = 0;
  for (let i = 0; i < n; i++) s += f(a + ((i + 0.5) * (b - a)) / n);
  return (s * (b - a)) / n;
}

/** The unit spans of course r on an unbonded run that starts `origin` along the path, cut to [origin, ∞). */
const grid = (r, origin = 0) => {
  const out = [];
  for (let k = -12; k < 24; k++) {
    const u = origin + k * 0.225 + (r % 2 ? 0.1125 : 0);
    if (u + 0.215 > origin) out.push([Math.max(origin, u), u + 0.215]);
  }
  return out;
};
/** As grid, but measured along the path and returned as distances s past J (the path carries on past J). */
const past = (w, r, origin = 0) => {
  if (w.end === 'end') return grid(r, origin).map(([a, b]) => [a - LEN, b - LEN]);
  const out = [];                                                     // J is the path start: the grid runs on backwards
  for (let k = -12; k < 24; k++) {
    const u = k * 0.225 + (r % 2 ? 0.1125 : 0);
    out.push([-(u + 0.215), -u]);
  }
  return out;
};
const overlap = (spans, [a, b]) => spans.reduce((s, [p, q]) => s + Math.max(0, Math.min(q, b) - Math.max(p, a)), 0);

/** A corner: the own arm at 20 degrees, the other wall's at 20 ± angle. */
function corner(angle, side, arrives, otherArrives = arrives) {
  const own = wall(20, arrives), other = wall(20 + side * angle, otherArrives);
  const sin = Math.sin((angle * Math.PI) / 180), cot = Math.cos((angle * Math.PI) / 180) / sin;
  const ownSide = Math.sign(dot(own.binormal, other.arm)), otherSide = Math.sign(dot(other.binormal, own.arm));
  /** profile x range for outward distances [a, b] */
  const at = (s, a, b) => [Math.min(-s * a, -s * b), Math.max(-s * a, -s * b)];
  return {
    own, other, sin, cot, ownSide, otherSide,
    mine: (a, b) => at(ownSide, a, b),
    theirs: (a, b) => at(otherSide, a, b),
    line: (t, o) => t / sin + o * cot,                                // s where the own offset o meets the other's offset t
    sweep: (shapes, jb, options = {}, more = {}) => sweepProfile(own.points, shapes, { ...options, bonds: { ...(jb ? { [own.end]: jb } : {}), ...more } }),
  };
}

const D = 0.15, O0 = 0.03, O1 = 0.09;
/** The stretch [0, e] past J that is filled at own offset o. */
const reachOf = (c, extend, d = O1) => (o) => (extend === true ? Math.max(0, c.line(D, o)) : Math.max(D / c.sin, d * (1 / c.sin + c.cot)));
const otherBand = (c) => band(...c.theirs(0, D), 1, 'n');
const fillVolume = (c, reach, o0, o1, { origin = 0, taken = () => [0, 0] } = {}) => H * integral((o) => {
  let s = 0;
  const e = reach(o), [a, b] = taken(o);
  for (let r = 0; r < ROWS; r++) {
    const spans = past(c.own, r, origin);
    s += overlap(spans, [0, e]) - overlap(spans, [Math.max(0, a), Math.max(0, Math.min(b, e))]);
  }
  return s;
}, o0, o1);
const inside = (mesh, w) => meshVolume(mesh, [{ normal: [w.arm.x, w.arm.y, 0], origin: [J.x, J.y, 0] }]);

const setups = [];
for (const angle of [90, 60, 120]) for (const side of [1, -1]) for (const arrives of [false, true]) {
  setups.push({ angle, side, arrives, name: `${angle} degrees, side ${side}, path ${arrives ? 'arriving' : 'leaving'}` });
}

describe.each(setups)('coursed outer-corner fill at $name (#368)', ({ angle, side, arrives }) => {
  const c = corner(angle, side, arrives);
  const shape = coursed(...c.mine(O0, O1));
  const [plain] = c.sweep([shape]);

  test.each([true, 'mitre'])('outer layer, extend %s: every course fills the corner', (extend) => {
    const [mesh] = c.sweep([shape], bondTo(c.other, [otherBand(c)], { extend }));
    const reach = reachOf(c, extend);
    proper(mesh);
    expect(meshVolume(mesh) - meshVolume(plain)).toBeCloseTo(fillVolume(c, reach, O0, O1), 6);
    expect(inside(mesh, c.own)).toBeCloseTo(meshVolume(plain), 6);
    const pts = local(mesh, c.own);
    for (let r = 0; r < ROWS; r++) {
      const spans = past(c.own, r);
      const want = Math.max(...[O0, O1].flatMap((o) => spans.filter(([a, b]) => a < reach(o) && b > 0).map(([, b]) => Math.min(b, reach(o)))));
      const row = pts.filter((p) => p.z > r * 0.075 - 1e-5 && p.z < r * 0.075 + H + 1e-5);
      expect(want).toBeGreaterThan(0.01);
      expect(Math.max(...row.map((p) => -p.v))).toBeCloseTo(want, 5);
    }
    for (const p of pts) {
      const o = -p.x * c.ownSide;
      expect(o).toBeGreaterThan(O0 - 1e-5); expect(o).toBeLessThan(O1 + 1e-5);
      if (p.v < -1e-5) expect(-p.v).toBeLessThan(reach(o) + 1e-5);
    }
  });

  test.each([true, 'mitre'])('straddling layer, extend %s: nothing on the inner side past J', (extend) => {
    const s = coursed(...c.mine(-0.04, 0.05));
    const [mesh] = c.sweep([s], bondTo(c.other, [otherBand(c)], { extend }));
    const [base] = c.sweep([s]);
    proper(mesh);
    for (const p of local(mesh, c.own)) if (p.v < -1e-5) expect(-p.x * c.ownSide).toBeGreaterThan(-1e-5);
    expect(meshVolume(mesh) - meshVolume(base)).toBeCloseTo(fillVolume(c, reachOf(c, extend, 0.05), 0, 0.05), 6);
    expect(inside(mesh, c.own)).toBeCloseTo(meshVolume(base), 6);
  });

  test.each([true, 'mitre'])('inner layer, extend %s: the mesh is unchanged', (extend) => {
    for (const x of [c.mine(-0.09, -0.03), c.mine(-0.06, 0)]) {
      const s = coursed(...x);
      const [mesh] = c.sweep([s], bondTo(c.other, [otherBand(c)], { extend }));
      const [base] = c.sweep([s]);
      expect([...mesh.vertices]).toEqual([...base.vertices]);
      expect([...mesh.indices]).toEqual([...base.indices]);
    }
  });
});

describe.each([[90, false], [90, true], [60, false], [60, true], [120, false], [120, true]])('at %i degrees, arriving %s (#368)', (angle, arrives) => {
  const c = corner(angle, 1, arrives);
  const shape = coursed(...c.mine(O0, O1));
  const jb = (extend, extra = {}) => bondTo(c.other, [otherBand(c)], { extend, ...extra });

  test.each([true, 'mitre'])('other end cut by layerEnds, extend %s', (extend) => {
    const at = -0.04, skew = 1;
    const cut = bondTo(c.other, [shape], { courseBond: false, extend: true, layerEnds: [{ at, skew }], dir: c.own.binormal, binormal: c.own.arm });
    const [mesh] = c.sweep([shape], jb(extend), {}, { [c.own.far]: cut });
    const [base] = c.sweep([shape], null, {}, { [c.own.far]: cut });
    expect(mesh.cutEnds).toEqual([c.own.far]);
    expect(mesh.bondedEnds).toBeUndefined();
    proper(mesh);
    // the units start at the furthest reach of the cut, at the path start when that is the far end
    const x = c.mine(O0, O1);
    const origin = c.own.far === 'start' ? at + Math.min(skew * x[0], skew * x[1]) : 0;
    expect(meshVolume(mesh) - meshVolume(base)).toBeCloseTo(fillVolume(c, reachOf(c, extend), O0, O1, { origin }), 6);
    expect(inside(mesh, c.own)).toBeCloseTo(meshVolume(base), 6);
  });

  test.each([true, 'mitre'])('other end bonded, extend %s: units carry on from the bonded corner', (extend) => {
    const partner = coursed(-0.05, 0.05);
    const bonded = { dir: c.own.binormal, binormal: c.own.arm, shapes: [partner], throughFirst: true };
    const [mesh] = c.sweep([shape], jb(extend), {}, { [c.own.far]: bonded });
    const [base] = c.sweep([shape], null, {}, { [c.own.far]: bonded });
    expect(mesh.bondedEnds).toEqual([c.own.far]);
    expect(mesh.cutEnds).toBeUndefined();
    proper(mesh);
    const reach = reachOf(c, extend);
    // from the far corner: through on the partner's near face on even courses, a joint past its far face on odd ones
    const spans = (r) => Array.from({ length: 20 }, (_, k) => (r % 2 ? 0.06 : -0.05) + k * 0.225).map((a) => [a - LEN, a + 0.215 - LEN]);
    const want = H * integral((o) => [0, 1, 2, 3].reduce((s, r) => s + overlap(spans(r), [0, reach(o)]), 0), O0, O1);
    expect(meshVolume(mesh) - meshVolume(base)).toBeCloseTo(want, 6);
    expect(inside(mesh, c.own)).toBeCloseTo(meshVolume(base), 6);
  });

  describe.each([true, 'mitre'])('stretches of the other wall\'s coursed layer, extend %s', (extend) => {
    const partner = coursed(...c.theirs(0.02, 0.06), {}, { layer: 2 });
    const theirs = [otherBand(c), partner];
    const paired = coursed(...c.mine(0.02, 0.06), {}, { layer: 2 });
    const cases = [
      ['bonded', {}, true], ['courseBond false', { courseBond: false }, false],
      ['otherButtLayers names it', { otherButtLayers: [2] }, false], ['otherButtLayers names another', { otherButtLayers: [1] }, true],
    ];
    const reach = reachOf(c, extend);
    const span = (o) => [c.line(0.02, o), c.line(0.06, o)];

    test.each(cases)('coursed layer, %s', (_, extra, left) => {
      const s = coursed(...c.mine(O0, O1), {}, { materialId: 'block' });
      const run = (b) => c.sweep([s, paired], b)[0];
      const mesh = run(bondTo(c.other, theirs, { extend, ...extra })), base = run(null);
      proper(mesh);
      const want = fillVolume(c, reach, O0, O1, left ? { taken: span } : {});
      expect(meshVolume(mesh) - meshVolume(base)).toBeCloseTo(want, 6);
    });

    test.each(cases)('plain band, %s', (_, extra, left) => {
      const s = band(...c.mine(O0, O1));
      const mesh = c.sweep([s, paired], bondTo(c.other, theirs, { extend, ...extra }))[0];
      const base = c.sweep([s, paired])[0];
      const want = integral((o) => {
        const e = reach(o), [a, b] = span(o);
        return e - (left ? Math.max(0, Math.min(b, e) - Math.max(0, a)) : 0);
      }, O0, O1);
      if (angle !== 90) proper(mesh);                                 // the right-angle patch has no cap against the wall
      expect(meshVolume(mesh) - meshVolume(base)).toBeCloseTo(want, 6);
    });
  });

  test.each([true, 'mitre'])('units list covers every triangle once, extend %s', (extend) => {
    const s = coursed(...c.mine(-0.04, 0.05));
    const [mesh] = c.sweep([s], jb(extend), { units: true });
    let next = 0;
    for (const u of [...mesh.units].sort((a, b) => a.start - b.start)) {
      expect(u.start).toBe(next);
      expect(u.count).toBeGreaterThan(0);
      next += u.count;
    }
    expect(next).toBe(mesh.indices.length);
    const beyond = mesh.units.filter((u) => [...mesh.indices.slice(u.start, u.start + u.count)]
      .some((i) => dot({ x: mesh.vertices[3 * i] - J.x, y: mesh.vertices[3 * i + 1] - J.y }, c.own.arm) < -1e-4));
    expect(beyond.length).toBeGreaterThanOrEqual(ROWS);
  });

  test.each([true, 'mitre'])('a layer of one row (studs) keeps the plain patch, extend %s', (extend) => {
    const s = coursed(...c.mine(O0, O1), { up: false });
    const [mesh] = c.sweep([s], jb(extend));
    const [base] = c.sweep([s]);
    expect([...mesh.vertices.slice(0, base.vertices.length)]).toEqual([...base.vertices]);
    expect(meshVolume(mesh) - meshVolume(base)).toBeCloseTo(H * integral(reachOf(c, extend), O0, O1), 6);
  });

  test.each([true, 'mitre'])('the joint bed reaches the full corner over the full height, extend %s', (extend) => {
    const s = coursed(...c.mine(O0, O1), {}, { jointMaterialId: 'mortar' });
    const { bed } = c.sweep([s], jb(extend))[0];
    const base = c.sweep([s])[0].bed;
    const r = 0.004, reach = reachOf(c, extend);
    if (angle !== 90) proper(bed);
    expect(meshVolume(bed) - meshVolume(base)).toBeCloseTo(TOP * integral(reach, O0 + r, O1 - r), 6);
    const beyond = local(bed, c.own).filter((p) => p.v < -1e-5);
    expect(Math.max(...beyond.map((p) => -p.v))).toBeCloseTo(Math.max(reach(O0 + r), reach(O1 - r)), 5);
    expect(Math.min(...beyond.map((p) => p.z))).toBeCloseTo(0, 6);
    expect(Math.max(...beyond.map((p) => p.z))).toBeCloseTo(TOP, 6);
  });
});

describe('junctionBonds hands each wall the other\'s butt layers (#368)', () => {
  const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(EX, rel), 'utf8'));
  const cavity = read('profiles/profile-cavity-250.json');
  const DETAIL = read('details/detail-corner-cavity-butt.json');
  const NE = read('junctions/junction-ne-corner.json');
  // the butting (north) wall has a profile of its own with layers numbered from 11, so the two lists differ
  const north10 = { ...cavity, id: 'profile-from-11', assembly: cavity.assembly.map((l) => ({ ...l, layer: l.layer + 10 })) };
  const wallOf = (side, profile) => {
    const id = `element-wall-${side}-gf`;
    const element = read(`elements/${id}.json`);
    return { id, points: parsePath(read(`paths/${element.path_id}.json`)).points, shapes: buildProfileShape(profile), options: sweepOptionsFromElement(element), profile };
  };
  const block = (layer) => ({ layer, depth_m: 0.44, repeat_m: 0.45, height_m: 0.215, course_m: 0.225 });

  test.each([[0, 3], [1, 13]])('member %i layer %i set butt', (member, layer) => {
    const detail = structuredClone(DETAIL);
    detail.members.forEach((m, i) => {
      const base = i * 10;
      const renumber = (list) => list.map((e) => ({ ...e, layer: e.layer + base }));
      m.layer_units = [...renumber(m.layer_units), block(3 + base)];
      m.layer_ends = renumber(m.layer_ends);
      m.insertion.layer += base;
      if (i === 1) m.profile_id = north10.id;
      if (i === member) m.layer_bonds = [{ layer, corner_bond: 'butt' }];
    });
    const bonds = junctionBonds([wallOf('north', north10), wallOf('east', cavity)], [NE], { details: [detail] });
    const north = bonds.get('element-wall-north-gf').end, east = bonds.get('element-wall-east-gf').start;
    expect(east.buttLayers).toEqual([3]);
    expect(north.buttLayers).toEqual([13]);
    expect(east.otherButtLayers).toEqual([13]);
    expect(north.otherButtLayers).toEqual([3]);
  });
});
