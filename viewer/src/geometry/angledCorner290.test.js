/**
 * Bonding coursed layers at corners that are not right angles (#290): the units of alternate courses are cut along the
 * corner's bisector, the others lap as at a right angle with their ends cut to the other arm's face (courseBond.js
 * cornerCourse and cornerEndLine; the corner branch of sweep.js; junctionCorner in junctionBonds.js). Quantities are
 * measured from the swept units, so they count the cut units once.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { junctionBonds, junctionCorner } from './junctionBonds.js';
import { computeQuantities } from '../quantities/quantities.js';

const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/coursed-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(FX, rel), 'utf8'));
const P = (x, y, z = 0) => ({ x, y, z });
const brick = read('profiles/profile-brick-leaf-coursed.json');      // 102 mm leaf, profile x 0..0.102; 215 mm units, 10 mm joints
const T = 0.102, JOINT = 0.01, ROW = 0.075, UNIT_H = 0.065;
const PIECE = 24;                                                     // vertices of one unit swept between two frames
const shapes = buildProfileShape({ ...brick, height_limit_m: 0.31 }); // 4 courses
const deg = (d) => ({ x: Math.cos((d * Math.PI) / 180), y: Math.sin((d * Math.PI) / 180) });

/** Each unit of a mesh: its row, its plan footprint (convex, anticlockwise) and all its plan vertices. */
function units(m) {
  const out = [];
  for (let u = 0; u < m.vertices.length / 3; u += PIECE) {
    const vs = [];
    for (let i = u; i < u + PIECE; i++) vs.push({ x: m.vertices[3 * i], y: m.vertices[3 * i + 1], z: m.vertices[3 * i + 2] });
    const z0 = Math.min(...vs.map((v) => v.z));
    const base = [];
    for (const v of vs) if (v.z < z0 + 1e-5 && !base.some((b) => Math.hypot(b.x - v.x, b.y - v.y) < 1e-6)) base.push(v);
    const c = { x: base.reduce((s, b) => s + b.x, 0) / base.length, y: base.reduce((s, b) => s + b.y, 0) / base.length };
    base.sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
    out.push({ row: Math.round(z0 / ROW), foot: base, verts: vs });
  }
  return out;
}

const area = (poly) => Math.abs(poly.reduce((s, a, i) => { const b = poly[(i + 1) % poly.length]; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;

/** The overlap of two convex anticlockwise polygons (Sutherland-Hodgman). */
function overlap(a, b) {
  let out = a;
  for (let i = 0; i < b.length && out.length; i++) {
    const p = b[i], q = b[(i + 1) % b.length];
    const side = (v) => (q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x);
    const next = [];
    for (let k = 0; k < out.length; k++) {
      const u = out[k], w = out[(k + 1) % out.length];
      const su = side(u), sw = side(w);
      if (su >= 0) next.push(u);
      if ((su >= 0) !== (sw >= 0)) { const t = su / (su - sw); next.push({ x: u.x + (w.x - u.x) * t, y: u.y + (w.y - u.y) * t }); }
    }
    out = next;
  }
  return out.length >= 3 ? area(out) : 0;
}

/** The plan polygon of the leaf swept along a two-segment path (each face offset, mitred at the vertex). */
function leafPlan(p0, v, p2) {
  const t0 = { x: (v.x - p0.x) / Math.hypot(v.x - p0.x, v.y - p0.y), y: (v.y - p0.y) / Math.hypot(v.x - p0.x, v.y - p0.y) };
  const t1 = { x: (p2.x - v.x) / Math.hypot(p2.x - v.x, p2.y - v.y), y: (p2.y - v.y) / Math.hypot(p2.x - v.x, p2.y - v.y) };
  const b0 = { x: t0.y, y: -t0.x }, b1 = { x: t1.y, y: -t1.x };       // tangent x Z
  // the offset faces meet where v + T b0 + s t0 = v + T b1 + u t1
  const d = { x: T * (b1.x - b0.x), y: T * (b1.y - b0.y) };
  const s = (d.x * t1.y - d.y * t1.x) / (t0.x * t1.y - t0.y * t1.x);
  const m = { x: v.x + T * b0.x + s * t0.x, y: v.y + T * b0.y + s * t0.y };
  return [p0, v, p2, { x: p2.x + T * b1.x, y: p2.y + T * b1.y }, m, { x: p0.x + T * b0.x, y: p0.y + T * b0.y }];
}

function noOverlaps(list) {
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (list[i].row === list[j].row) expect(overlap(list[i].foot, list[j].foot)).toBeLessThan(1e-9);
  }
}

// a path along +x to V = (1.2, 0), then on at `turn` degrees; the interior angle at V is 180 - |turn|. The leaf lies on
// the binormal side (-y on the first segment): outside the corner for a left turn, inside it for a right turn.
const V = P(1.2, 0);
const bent = (turn) => [P(0, 0), V, P(1.2 + 1.2 * deg(turn).x, 1.2 * deg(turn).y)];

for (const [label, turn] of [['135-degree', 45], ['60-degree', 120], ['135-degree (leaf inside)', -45], ['60-degree (leaf inside)', -120]]) {
  describe(`a path with a ${label} corner is bonded (#290)`, () => {
    const pts = bent(turn);
    const m = sweepProfile(pts, shapes)[0];
    const list = units(m);
    const a = { x: -1, y: 0 }, b = deg(turn);                          // the arms, away from V
    const theta = Math.acos(a.x * b.x + a.y * b.y);
    const bis = { x: (a.x + b.x) / Math.hypot(a.x + b.x, a.y + b.y), y: (a.y + b.y) / Math.hypot(a.x + b.x, a.y + b.y) };
    const offBis = (p) => Math.abs((p.x - V.x) * bis.y - (p.y - V.y) * bis.x);
    const along = (p, dir) => (p.x - V.x) * dir.x + (p.y - V.y) * dir.y;
    // a unit laid along `dir`: a long side of its footprint runs that way
    const runsAlong = (u, dir) => u.foot.some((p, i) => {
      const q = u.foot[(i + 1) % u.foot.length], e = { x: q.x - p.x, y: q.y - p.y };
      return Math.hypot(e.x, e.y) > 0.1 && Math.abs(e.x * dir.y - e.y * dir.x) < 1e-5 * Math.hypot(e.x, e.y);
    });

    test('every course is drawn, and no two units of a course overlap', () => {
      expect(m.vertices.length % (3 * PIECE)).toBe(0);
      expect(new Set(list.map((u) => u.row))).toEqual(new Set([0, 1, 2, 3]));
      noOverlaps(list);
    });

    test('each course covers the leaf, less its joints', () => {
      const plan = leafPlan(...pts);
      for (let r = 0; r < 4; r++) {
        const row = list.filter((u) => u.row === r);
        const covered = row.reduce((s, u) => s + area(u.foot), 0);
        // n - 1 joints, one of them at the corner (longer than T: across the slanted face, or along the bisector)
        const joints = (row.length - 1) * JOINT * T;
        expect(covered).toBeLessThan(area(plan) - joints + 1e-6);
        expect(covered).toBeGreaterThan(area(plan) - joints - 2 * JOINT * T / Math.sin(theta));
      }
    });

    test('even courses lap: the arm that arrives runs through to the outer corner, its end cut to the other arm\'s face', () => {
      const plan = leafPlan(...pts);
      const outer = turn > 0 ? plan[4] : plan[1];                       // the leaf's outer corner: the mitred face, or V when the leaf is inside
      const b1 = { x: b.y, y: -b.x };
      const across = (p) => (p.x - V.x) * b1.x + (p.y - V.y) * b1.y;   // profile x of the second arm
      for (const r of [0, 2]) {
        const row = list.filter((u) => u.row === r);
        const tip = row.find((u) => u.foot.some((p) => Math.hypot(p.x - outer.x, p.y - outer.y) < 1e-6));
        expect(tip).toBeDefined();
        expect(runsAlong(tip, a)).toBe(true);                           // the unit at the outer corner is the first arm's
        // its end lies on a face of the second arm's leaf (profile x 0 or T) across its whole width
        const ends = [...tip.foot].sort((p, q) => along(p, a) - along(q, a)).slice(0, 2);   // its end nearer the corner
        for (const p of ends) expect(Math.min(Math.abs(across(p)), Math.abs(across(p) - T))).toBeLessThan(1e-6);
        // the second arm stops a joint (square to the face) clear of the first arm's leaf (profile x 0..T along -y)
        const stop = row.filter((u) => u !== tip && runsAlong(u, b)).map((u) => ({ u, d: Math.min(...u.foot.map((q) => along(q, b))) }))
          .sort((p, q) => p.d - q.d)[0].u;
        const gap = (p) => { const c = -(p.y - V.y); return Math.max(-c, c - T); };
        for (const p of [...stop.foot].sort((p, q) => along(p, b) - along(q, b)).slice(0, 2)) expect(gap(p)).toBeCloseTo(JOINT, 6);
      }
    });

    test('odd courses are cut on the bisector, half a joint either side', () => {
      for (const r of [1, 3]) {
        const row = list.filter((u) => u.row === r);
        const near = row.filter((u) => u.foot.some((p) => offBis(p) < 0.02));
        expect(near).toHaveLength(2);                                 // one unit of each arm meets the bisector
        for (const u of near) {
          const ends = u.verts.filter((p) => offBis(p) < 0.02);
          expect(ends.length).toBeGreaterThan(0);
          for (const p of ends) expect(offBis(p)).toBeCloseTo(JOINT / 2, 6);
        }
      }
    });
  });
}

describe('a corner of 170 degrees (a curve) keeps the old drawing (#290)', () => {
  test('units split on the mitre frame: the whole run, one split at the vertex', () => {
    const s = buildProfileShape({ ...brick, height_limit_m: 0.07 });
    const m = sweepProfile(bent(10), s)[0];
    expect(m.vertices.length / 3 / PIECE).toBe(Math.ceil(2.4 / 0.225) + 1);
    expect(m.bondedEnds).toBeUndefined();
  });
});

// two walls whose paths end at J = (0, 0): A arrives from (-1.2, 0), B leaves at 60 degrees, so the arms (away from J)
// are 120 degrees apart
const wallA = { id: 'w-a', points: [P(-1.2, 0), P(0, 0)], shapes, options: {} };
const wallB = { id: 'w-b', points: [P(0, 0), P(1.2 * deg(60).x, 1.2 * deg(60).y)], shapes, options: {} };
const mitre = { id: 'j-120', type: 'Junction', elements: ['w-a', 'w-b'], rule: 'mitre', priority: ['w-a', 'w-b'] };

describe('two walls at a 120-degree junction are bonded (#290)', () => {
  for (const rule of ['mitre', 'butt']) {
    test(`a ${rule}: both walls get bonds, their coursed layers are bonded at the end, and their units interlock`, () => {
      const j = { ...mitre, rule };
      const corner = junctionCorner(wallA, wallB, j);
      expect(corner).not.toBeNull();
      expect(corner.right).toBe(false);
      const bonds = junctionBonds([wallA, wallB], [j]);
      const ba = bonds.get('w-a').end, bb = bonds.get('w-b').start;
      expect(ba.throughFirst).toBe(true);
      expect(bb.throughFirst).toBe(false);
      // the bonded layer's end is the bisector, for the bed under its units (#336); the units go by the bond
      expect(ba.layerEnds.map((e) => e.source)).toEqual(['bond']);
      expect(ba.extend).toBe(rule === 'butt');                        // a mitre without trim planes is not filled
      const ma = sweepProfile(wallA.points, shapes, { bonds: bonds.get('w-a') })[0];
      const mb = sweepProfile(wallB.points, shapes, { bonds: bonds.get('w-b') })[0];
      expect(ma.bondedEnds).toEqual(['end']);
      expect(mb.bondedEnds).toEqual(['start']);
      const all = [...units(ma), ...units(mb)];
      noOverlaps(all);
      // the same leaf as one path bent through 120 degrees: the same coverage
      const plan = leafPlan(P(-1.2, 0), P(0, 0), wallB.points[1]);
      for (let r = 0; r < 4; r++) {
        const row = all.filter((u) => u.row === r);
        const covered = row.reduce((s, u) => s + area(u.foot), 0);
        const joints = (row.length - 1) * JOINT * T;
        expect(covered).toBeLessThan(area(plan) - joints + 1e-6);
        expect(covered).toBeGreaterThan(area(plan) - joints - 2 * JOINT * T / Math.sin((120 * Math.PI) / 180));
      }
    });
  }

  test('a 120-degree corner whose detail is a butt (courseBond false) is not bonded', () => {
    const bonds = junctionBonds([wallA, wallB], [mitre]);
    const off = { end: { ...bonds.get('w-a').end, courseBond: false } };
    expect(sweepProfile(wallA.points, shapes, { bonds: off })[0].bondedEnds).toBeUndefined();
  });

  test('a junction at 170 degrees makes no corner', () => {
    const flat = { ...wallB, points: [P(0, 0), P(1.2 * deg(10).x, 1.2 * deg(10).y)] };
    expect(junctionCorner(wallA, flat, mitre)).toBeNull();
    expect(junctionBonds([wallA, flat], [mitre]).size).toBe(0);
  });
});

describe('quantities count the cut units at a 120-degree corner once (#290)', () => {
  const line = (a, b) => ({ type: 'line', start: { z: 0, ...a }, end: { z: 0, ...b } });
  const profile = { ...brick, id: 'pc', height_limit_m: 0.31 };
  const materials = [{ id: 'mat-brick-common', name: 'Brick', category: 'masonry', properties: { density_kg_m3: 1800 } }];
  const B = { x: 1.2 * deg(60).x, y: 1.2 * deg(60).y };
  const brickVolume = (input) => computeQuantities({ materials, profiles: [profile], ...input }).rows.find((r) => r.materialId === 'mat-brick-common').volumeM3;

  test('two walls at a mitre junction and one path bent through the same corner measure the same, the leaf less its joints', () => {
    const walls = brickVolume({
      elements: [{ id: 'w-a', path_id: 'pa', profile_id: 'pc' }, { id: 'w-b', path_id: 'pb', profile_id: 'pc' }],
      paths: [{ id: 'pa', type: 'Path', segments: [line({ x: -1.2, y: 0 }, { x: 0, y: 0 })] }, { id: 'pb', type: 'Path', segments: [line({ x: 0, y: 0 }, B)] }],
      junctions: [mitre],
    });
    const one = brickVolume({
      elements: [{ id: 'w', path_id: 'p', profile_id: 'pc' }],
      paths: [{ id: 'p', type: 'Path', segments: [line({ x: -1.2, y: 0 }, { x: 0, y: 0 }), line({ x: 0, y: 0 }, B)] }],
    });
    // the swept units, counted from the meshes, as the sweep draws them
    const bonds = junctionBonds([wallA, wallB], [mitre]);
    const drawn = [sweepProfile(wallA.points, shapes, { bonds: bonds.get('w-a') })[0], sweepProfile(wallB.points, shapes, { bonds: bonds.get('w-b') })[0]]
      .flatMap(units).reduce((s, u) => s + area(u.foot) * UNIT_H, 0);
    expect(walls).toBeCloseTo(drawn, 6);
    expect(Math.abs(walls - one)).toBeLessThan(T * 0.215 * UNIT_H);     // less than one unit apart in all

    // the solid leaf (the corner counted once), less the joints between the units of each course: within a corner
    // joint per course (the corner joint is longer than T, across a slanted face or along the bisector)
    const plan = area(leafPlan(P(-1.2, 0), P(0, 0), B));
    const list = [sweepProfile(wallA.points, shapes, { bonds: bonds.get('w-a') })[0], sweepProfile(wallB.points, shapes, { bonds: bonds.get('w-b') })[0]].flatMap(units);
    let solid = 0;
    for (let r = 0; r < 4; r++) solid += UNIT_H * (plan - (list.filter((u) => u.row === r).length - 1) * JOINT * T);
    expect(walls).toBeLessThan(solid + 1e-6);
    expect(walls).toBeGreaterThan(solid - 4 * UNIT_H * 2 * JOINT * T / Math.sin((120 * Math.PI) / 180));
  });
});
