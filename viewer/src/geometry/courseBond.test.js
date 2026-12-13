/**
 * Bonding coursed layers at corners (#191): courseBond.js, the corner branch of sweep.js and junctionBonds.js.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepProfile, sweepOptionsFromElement } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { parsePath } from '../loader/loadPath.js';
import { bondedSpans, cornerEnd } from './courseBond.js';
import { junctionBonds } from './junctionBonds.js';

const FX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/coursed-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(FX, rel), 'utf8'));
const P = (x, y, z = 0) => ({ x, y, z });
const brick = read('profiles/profile-brick-leaf-coursed.json');
const cavity = read('profiles/profile-cavity-250-coursed.json');
const PIECE = 24;                                   // vertices of one unit (a box): 4 side faces of 2 x 2, each with its own normal (#210), and 2 caps of 4

/** Plan boxes {x0,x1,y0,y1,z0,z1} of the units of a mesh, row index from the unit's base. */
function boxes(m, rowPitch = 0.075) {
  const out = [];
  for (let u = 0; u < m.vertices.length / 3; u += PIECE) {
    const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
    for (let i = u; i < u + PIECE; i++) {
      const [x, y, z] = [m.vertices[3 * i], m.vertices[3 * i + 1], m.vertices[3 * i + 2]];
      b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
      b.z0 = Math.min(b.z0, z); b.z1 = Math.max(b.z1, z);
    }
    b.row = Math.round(b.z0 / rowPitch);
    out.push(b);
  }
  return out;
}
const overlapArea = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);

function noOverlaps(list) {
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (list[i].row === list[j].row) expect(overlapArea(list[i], list[j])).toBeLessThan(1e-9);
  }
}

describe('bondedSpans', () => {
  const rep = { depth: 0.215, pitchRun: 0.225 };
  test('an anchored start lays full units from it; a free end is cut', () => {
    const s = bondedSpans(rep, -0.1, 0.9, true, false);
    expect(s[0][0]).toBe(-0.1);
    expect(s[0][1]).toBeCloseTo(0.115, 9);
    expect(s[s.length - 1][1]).toBeCloseTo(0.9, 9);
  });
  test('an anchored end lays full units from it, backwards', () => {
    const s = bondedSpans(rep, 0, 1.0, false, true);
    expect(s[s.length - 1][0]).toBeCloseTo(1.0 - 0.215, 9);
    expect(s[0][0]).toBeCloseTo(0, 9);
  });
  test('both ends anchored: a full unit at each end, a closer of at least a quarter unit between, with joints', () => {
    for (let len = 0.9; len < 1.6; len += 0.013) {
      const s = bondedSpans(rep, 0, len, true, true);
      expect(s[0]).toEqual([0, 0.215]);
      expect(s[s.length - 1][0]).toBeCloseTo(len - 0.215, 9);
      expect(s[s.length - 1][1]).toBeCloseTo(len, 9);
      for (let i = 1; i < s.length; i++) expect(s[i][0] - s[i - 1][1]).toBeGreaterThanOrEqual(0.01 - 1e-9);
      for (const [a, b] of s.slice(1, -1)) expect(b - a).toBeGreaterThanOrEqual(0.215 / 4 - 1e-9);
    }
  });
  test('cornerEnd: through ends at the near edge of the other leaf, stop a joint short of its far edge', () => {
    const own = { dir: { x: -1, y: 0 }, range: [-0.145, -0.043], joint: 0.01 };
    const partner = { binormal: { x: -1, y: 0 }, range: [-0.145, -0.043] };
    expect(cornerEnd(own, partner, true)).toBeCloseTo(-0.145, 9);
    expect(cornerEnd(own, partner, false)).toBeCloseTo(-0.033, 9);
  });
});

describe('a path corner is bonded (#191)', () => {
  const shapes = buildProfileShape({ ...brick, height_limit_m: 0.31 });      // 4 courses (0.225 + 0.065 fits under 0.31, the fifth does not)
  // an L: 1.2 m along +x, then 1.2 m along +y; the leaf is on the left face (profile x 0 to 0.102, origin at the left face)
  const m = sweepProfile([P(0, 0), P(1.2, 0), P(1.2, 1.2)], shapes)[0];
  const list = boxes(m);

  test('no two units of a course overlap', () => noOverlaps(list));

  test('the units of each course cover the corner square, and the through unit alternates', () => {
    // binormal of +x is -y, so the leaf (profile x 0..0.102 from the left face) is at y 0..-0.102 on the first wall,
    // and at x 1.2+0..0.102 on the second: the corner square is x 1.2..1.302, y -0.102..0
    const S = { x0: 1.2, x1: 1.302, y0: -0.102, y1: 0 };
    const through = [];
    for (let r = 0; r < 4; r++) {
      const row = list.filter(b => b.row === r);
      const covered = row.reduce((a, b) => a + overlapArea(b, S), 0);
      expect(covered).toBeCloseTo(area(S), 6);
      // whichever unit covers the square: is it running along x (wider than tall) or along y?
      const cover = row.find(b => overlapArea(b, S) > 1e-9);
      through.push(cover.x1 - cover.x0 > cover.y1 - cover.y0 ? 'x' : 'y');
    }
    expect(through).toEqual(['x', 'y', 'x', 'y']);
  });

  test('the corner units are not on the mitre: the through unit reaches the outer face', () => {
    const row0 = list.filter(b => b.row === 0);
    expect(Math.max(...row0.map(b => b.x1))).toBeCloseTo(1.302, 6);
  });

  test('a corner that is not a right angle keeps the units split on the mitre frame', () => {
    const s = buildProfileShape({ ...brick, height_limit_m: 0.07 });
    const bent = sweepProfile([P(0, 0), P(0.5, 0), P(0.9, 0.4)], s)[0];
    expect(bent.vertices.length / 3 / PIECE).toBe(Math.ceil((0.5 + 0.4 * Math.SQRT2) / 0.225) + 1);   // as before #191: whole run, one split at the vertex
  });
});

describe('a closed path is bonded at the closing corner (#199)', () => {
  const shapes = buildProfileShape({ ...brick, height_limit_m: 0.31 });
  // a rectangle drawn anticlockwise from (0,0) and closed on itself; the leaf is on the left face, the inside
  const ring = [P(0, 0), P(2, 0), P(2, 1.5), P(0, 1.5), P(0, 0)];
  const m = sweepProfile(ring, shapes)[0];
  const list = boxes(m);

  test('no two units overlap, and each course covers the corner square at the closing corner as at the others', () => {
    noOverlaps(list);
    // the leaf lies to the right of the direction of travel (binormal = tangent x Z), outside this ring: the corner square at (0,0) is x -0.102..0, y -0.102..0
    const S = { x0: -0.102, x1: 0, y0: -0.102, y1: 0 };
    for (let r = 0; r < 4; r++) {
      const covered = list.filter(b => b.row === r).reduce((a, b) => a + overlapArea(b, S), 0);
      expect(covered).toBeCloseTo(area(S), 6);
    }
  });

  test('the closing corner alternates like the others: the last wall runs through on even courses', () => {
    const S = { x0: -0.102, x1: 0, y0: -0.102, y1: 0 };
    const dirs = [0, 1, 2, 3].map(r => {
      const c = list.filter(b => b.row === r).find(b => overlapArea(b, S) > 1e-9);
      return c.x1 - c.x0 > c.y1 - c.y0 ? 'x' : 'y';
    });
    expect(dirs).toEqual(['y', 'x', 'y', 'x']);       // the last segment (along -y) arrives at the vertex
  });

  test('an open path with the same points but no closure is unchanged: its two ends are free and cut square', () => {
    const open = boxes(sweepProfile(ring.slice(0, 4), shapes)[0]);
    expect(open.length).toBeLessThan(list.length + 4 * 4);
    noOverlaps(open);
  });
});

describe('junction bonds on the coursed house fixture (#191)', () => {
  const ids = ['element-wall-north-gf', 'element-wall-east-gf', 'element-wall-south-gf', 'element-wall-west-gf'];
  const items = ids.map(id => {
    const element = read(`elements/${id}.json`);
    return { id, points: parsePath(read(`paths/${element.path_id}.json`)).points, shapes: buildProfileShape(cavity), options: sweepOptionsFromElement(element) };
  });
  const junctions = ['ne', 'nw', 'se', 'sw'].map(c => read(`junctions/junction-${c}-corner.json`));
  const bonds = junctionBonds(items, junctions);

  test('every wall is bonded at both ends, and the priority wall runs through on the first course', () => {
    for (const id of ids) expect(Object.keys(bonds.get(id)).sort()).toEqual(['end', 'start']);
    expect(bonds.get('element-wall-east-gf').start.throughFirst).toBe(true);     // NE: east has priority
    expect(bonds.get('element-wall-north-gf').end.throughFirst).toBe(false);
  });

  test('at the NE corner the brick units of the two walls interlock: no overlap, no gap', () => {
    const sweep = (id) => sweepProfile(items.find(i => i.id === id).points, items[0].shapes, { ...items.find(i => i.id === id).options, bonds: bonds.get(id) })[0];
    const north = sweep('element-wall-north-gf'), east = sweep('element-wall-east-gf');
    expect(north.bondedEnds.sort()).toEqual(['end', 'start']);
    const all = [...boxes(north), ...boxes(east)];
    noOverlaps(all);
    // the leaf corner square: north leaf y 8.543..8.645, east leaf x 5.443..5.545 (brick layer is at profile x -0.145..-0.043)
    const S = { x0: 5.443, x1: 5.545, y0: 8.543, y1: 8.645 };
    for (let r = 0; r < 36; r++) {
      const covered = all.filter(b => b.row === r).reduce((a, b) => a + overlapArea(b, S), 0);
      expect(covered).toBeCloseTo(area(S), 6);
    }
    // and the course that the east wall runs through is the first one
    const r0 = boxes(east).filter(b => b.row === 0).find(b => overlapArea(b, S) > 1e-9);
    expect(r0.y1).toBeCloseTo(8.645, 6);
  });

  test('walls with different course heights are left to be clipped; a T is toothed instead (#201)', () => {
    const other = { ...items[1], shapes: buildProfileShape({ ...cavity, assembly: cavity.assembly.map(l => (l.repeat_y_m === 0.075 ? { ...l, repeat_y_m: 0.0825 } : l)) }) };
    const b = junctionBonds([items[0], other], [junctions[0]]);
    const north = sweepProfile(items[0].points, items[0].shapes, { ...items[0].options, bonds: b.get(items[0].id) });
    expect(north[0].bondedEnds).toBeUndefined();
    const tee = junctionBonds([items[0], { ...items[1], points: [P(5.4, 9.5), P(5.4, 0)] }], [junctions[0]]);
    // the east wall now runs on past the north wall's end, so the north wall butts into its run (teeBond.test.js): the
    // north wall's block leaf toothes into the east wall's block leaf, the inner leaf on its side; its brick leaf does not
    expect(tee.get(items[1].id).tees).toHaveLength(1);
    const partners = tee.get(items[0].id).end.tee.partners;
    expect(items[0].shapes.map((s, i) => partners[i] >= 0 ? s.materialId : null).filter(Boolean)).toEqual(['mat-dense-aggregate']);
  });
});

describe('the outer corner of a butt or mitre is filled for layers that are not bonded (#199, #206)', () => {
  const plain = read('profiles/profile-cavity-250.json');
  const shapes = buildProfileShape(plain);
  const wallOf = (id) => { const element = read(`elements/${id}.json`); return { id, points: parsePath(read(`paths/${element.path_id}.json`)).points, shapes, options: sweepOptionsFromElement(element) }; };
  const north = wallOf('element-wall-north-gf'), east = wallOf('element-wall-east-gf');
  const ne = read('junctions/junction-ne-corner.json');
  const ext = (m) => { const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity }; for (let i = 0; i < m.vertices.length; i += 3) { b.x0 = Math.min(b.x0, m.vertices[i]); b.x1 = Math.max(b.x1, m.vertices[i]); b.y0 = Math.min(b.y0, m.vertices[i + 1]); b.y1 = Math.max(b.y1, m.vertices[i + 1]); } return b; };
  const brickIndex = plain.assembly.findIndex(l => l.material_id === 'mat-brick-common');

  test('a butt: each layer of the wall that runs through goes on to the outer face of its own layer in the butting wall (#206)', () => {
    const bonds = junctionBonds([north, east], [ne]);
    expect(bonds.get(east.id).start.extend).toBe(true);      // east has priority; its path runs from the north corner southwards or the reverse
    const withBonds = (w) => sweepProfile(w.points, w.shapes, { ...w.options, bonds: bonds.get(w.id) });
    const plainEast = sweepProfile(east.points, shapes, east.options), bondedEast = withBonds(east);
    const b0 = ext(plainEast[brickIndex]), b1 = ext(bondedEast[brickIndex]);
    expect(b1.y1).toBeGreaterThan(b0.y1 + 0.1);                // the brick reaches the outer face of the north wall (0.145 past the centreline)
    expect(b1.y1).toBeCloseTo(8.645, 6);
    expect(b1.x1).toBeCloseTo(b0.x1, 9);
    // the block layer stops at the outer face of the north wall's block (0.032 short of the centreline), nested in the brick and PIR
    const blockIndex = plain.assembly.findIndex(l => l.material_id === 'mat-dense-aggregate');
    expect(ext(bondedEast[blockIndex]).y1).toBeCloseTo(8.468, 6);
    // the butting wall's layers stop at the inner faces of the through wall's: brick 0.043 past the centreline, plaster 0.145 short
    const n1 = withBonds(north);
    expect(ext(n1[brickIndex]).x1).toBeCloseTo(5.443, 6);
    expect(ext(n1[3]).x1).toBeCloseTo(5.255, 6);
  });

  test('the added part is on the outer side of the through wall only, and clear of the butting wall', () => {
    const bonds = junctionBonds([north, east], [ne]);
    const m = sweepProfile(east.points, shapes, { ...east.options, bonds: bonds.get(east.id) })[brickIndex];
    // the north wall lies at x <= 5.4; the patch must be at x >= 5.4 for y above the path end
    for (let i = 0; i < m.vertices.length; i += 3) if (m.vertices[i + 1] > 8.5 + 1e-6) expect(m.vertices[i]).toBeGreaterThanOrEqual(5.4 - 1e-6);
  });

  test('a layer bonded at the corner is not given a patch', () => {
    const c = buildProfileShape(cavity);
    const wall = (w) => ({ ...w, shapes: c });
    const bonds = junctionBonds([wall(north), wall(east)], [ne]);
    const m = sweepProfile(east.points, c, { ...east.options, bonds: bonds.get(east.id) });
    const bonded = m.find(l => l.bondedEnds);
    expect(bonded.bondedEnds).toContain('start');
    // the PIR layer (not coursed) is filled only between the centreline and the inner face of the bonded brick leaf
    const pir = m[1];
    const ys = []; for (let i = 1; i < pir.vertices.length; i += 3) ys.push(pir.vertices[i]);
    expect(Math.max(...ys)).toBeCloseTo(8.543, 3);
  });

  test('a mitre fills the outer corner of both walls when both have a trim plane, and not otherwise', () => {
    const mitre = { ...ne, rule: 'mitre', trim_planes: [{ element_id: north.id }, { element_id: east.id }] };
    const b = junctionBonds([north, east], [mitre]);
    expect(b.get(north.id).end.extend).toBe('mitre');
    expect(b.get(east.id).start.extend).toBe('mitre');
    const m = sweepProfile(north.points, shapes, { ...north.options, bonds: b.get(north.id) })[brickIndex];
    expect(ext(m).x1).toBeCloseTo(5.545, 6);                   // past the path end by the east wall's outer half
    expect(junctionBonds([north, east], [{ ...mitre, trim_planes: [{ element_id: north.id }] }]).get(north.id).end.extend).toBe(false);
  });
});

describe('a straight-through vertex does not stop the corners bonding (#222)', () => {
  const shapes = buildProfileShape({ ...brick, height_limit_m: 0.31 });
  const bbox = (m) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.vertices.length; i += 3) for (let c = 0; c < 3; c++) {
      b[c] = Math.min(b[c], m.vertices[i + c]); b[c + 3] = Math.max(b[c + 3], m.vertices[i + c]);
    }
    return b;
  };
  /** Units: the pieces of the mesh, as sets of triangles joined by vertices at one place (a unit split at a vertex is one). */
  const units = (m) => {
    const key = (i) => [0, 1, 2].map(c => Math.round(m.vertices[3 * i + c] * 1e5)).join(',');
    const parent = new Map();
    const find = (k) => { while (parent.get(k) !== k) k = parent.get(k); return k; };
    for (const i of m.indices) if (!parent.has(key(i))) parent.set(key(i), key(i));
    for (let t = 0; t < m.indices.length; t += 3) {
      const a = find(key(m.indices[t]));
      parent.set(find(key(m.indices[t + 1])), a); parent.set(find(key(m.indices[t + 2])), find(a));
    }
    return new Set([...parent.keys()].map(find)).size;
  };
  /** Units of one course whose plan box overlaps the square S. */
  const coverOf = (m, S, z0, z1) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, found = 0;
    const parent = Array.from({ length: m.vertices.length / 3 }, (_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let t = 0; t < m.indices.length; t += 3) {
      const a = find(m.indices[t]);
      parent[find(m.indices[t + 1])] = a; parent[find(m.indices[t + 2])] = a;
    }
    const groups = new Map();
    for (const i of new Set(m.indices)) {
      const g = find(i), v = [m.vertices[3 * i], m.vertices[3 * i + 1], m.vertices[3 * i + 2]];
      const b = groups.get(g) ?? { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity };
      b.x0 = Math.min(b.x0, v[0]); b.x1 = Math.max(b.x1, v[0]); b.y0 = Math.min(b.y0, v[1]); b.y1 = Math.max(b.y1, v[1]); b.z0 = Math.min(b.z0, v[2]);
      groups.set(g, b);
    }
    return [...groups.values()].filter(b => b.z0 > z0 - 1e-6 && b.z0 < z1 && overlapArea(b, S) > 1e-9);
  };

  test('an L with an extra point on one leg is laid as the L without it', () => {
    const plain = sweepProfile([P(0, 0), P(1.2, 0), P(1.2, 1.2)], shapes)[0];
    const extra = sweepProfile([P(0, 0), P(0.5, 0), P(1.2, 0), P(1.2, 0.7), P(1.2, 1.2)], shapes)[0];
    expect(units(extra)).toBe(units(plain));
    bbox(extra).forEach((v, i) => expect(v).toBeCloseTo(bbox(plain)[i], 6));
    // still bonded: the first course's through unit reaches the outer face of the second leg
    expect(bbox(extra)[3]).toBeCloseTo(1.302, 6);
  });

  test('a closed ring with an extra point on one side is laid as the ring without it', () => {
    const ring = [P(0, 0), P(2, 0), P(2, 1.5), P(0, 1.5), P(0, 0)];
    const plain = sweepProfile(ring, shapes)[0];
    const extra = sweepProfile([P(0, 0), P(1.03, 0), P(2, 0), P(2, 1.5), P(0, 1.5), P(0, 0)], shapes)[0];
    expect(units(extra)).toBe(units(plain));
    bbox(extra).forEach((v, i) => expect(v).toBeCloseTo(bbox(plain)[i], 6));
  });

  test('a path with no right-angled corner is still drawn unbonded', () => {
    const s = buildProfileShape({ ...brick, height_limit_m: 0.07 });
    const m = sweepProfile([P(0, 0), P(0.5, 0), P(1.0, 0), P(1.4, 0.4)], s)[0];
    const without = sweepProfile([P(0, 0), P(1.0, 0), P(1.4, 0.4)], s)[0];
    expect(m.bondedEnds).toBeUndefined();
    expect(m.vertices.length).toBeGreaterThan(without.vertices.length);   // as before #222: units split on the mitre frame at the vertices
    expect(units(m)).toBe(units(without));
  });

  test('a gabled ring (top as two planes) keeps its corners bonded and folds at the ridge', () => {
    // a 4 x 3 ring with a ridge across it at x = 2, eaves at 0.15 m and the ridge at 0.25 m (inside the top course)
    const ring = [P(0, 0), P(4, 0), P(4, 3), P(0, 3), P(0, 0)];
    const top = [
      { type: 'plane', point: { x: 0, y: 0, z: 0.15 }, normal: { x: -0.05, y: 0, z: 1 } },
      { type: 'plane', point: { x: 4, y: 0, z: 0.15 }, normal: { x: 0.05, y: 0, z: 1 } },
    ];
    const tall = buildProfileShape({ ...brick, height_limit_m: 0.31 });
    const flat = sweepProfile(ring, tall)[0];
    const gable = sweepProfile(ring, tall, { top })[0];
    // the ridge adds a point on the two long sides; the corners are bonded as on the flat ring: each corner square is
    // covered on the first course, by one unit running through
    const S = { x0: -0.102, x1: 0, y0: -0.102, y1: 0 };
    for (const m of [flat, gable]) {
      const cover = coverOf(m, S, 0, 0.05);
      expect(cover.length).toBe(1);
      expect(cover[0].x1 - cover[0].x0).toBeLessThan(cover[0].y1 - cover[0].y0);   // the last side (along -y) runs through
    }
    // no unit sits across a corner on the mitre: a bonded corner unit reaches the outer face of the other side
    const b = bbox(gable);
    expect(b[0]).toBeCloseTo(-0.102, 6);
    expect(b[1]).toBeCloseTo(-0.102, 6);
    // the top folds at the ridge: the highest vertex is at the ridge (x = 2), and is no higher than it
    let zMax = -Infinity, xAt = NaN;
    for (let i = 0; i < gable.vertices.length; i += 3) if (gable.vertices[i + 2] > zMax) { zMax = gable.vertices[i + 2]; xAt = gable.vertices[i]; }
    expect(zMax).toBeCloseTo(0.25, 6);
    expect(xAt).toBeCloseTo(2, 6);
  });
});
