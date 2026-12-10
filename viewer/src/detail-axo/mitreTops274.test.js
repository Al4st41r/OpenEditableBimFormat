// The detail 3D splits a region across two walls on the mitre, and tells walls of one profile apart (#274).
//
// In memory, the example's NE corner as the user was shown it: element-wall-north-gf with a level top of 3.0 m and
// element-wall-east-gf with 2.4 m at junction-ne-corner, detail-corner-cavity-butt (extrusion 2.7 m) with a 300 mm
// timber post across the inside corner. The example bundle itself is only read.
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildAxoModel } from './detailAxo.js';
import { memberTops } from '../detail/memberTops.js';
import { detailToGeometry } from '../detail/detailToGeometry.js';
import { cornerContext } from '../detail/cornerContext.js';
import { parsePath } from '../loader/loadPath.js';

const ex = (p) => JSON.parse(readFileSync(new URL(`../../../example/terraced-house.oebf/${p}`, import.meta.url), 'utf8'));
const level = (h) => ({ type: 'plane', height_at_start_m: h, height_at_end_m: h });
const NORTH = 'element-wall-north-gf', EAST = 'element-wall-east-gf';

// The inside corner lies at detail x > 0, y < 0 (detail +x runs south along the east wall, +y east); the walls' inner
// faces meet at (0.145, -0.145). The post overlaps both walls; the mitre through the junction is the line x + y = 0.
const POST = { material_id: 'mat-timber-treated', vertices: [{ x: 0.05, y: -0.35 }, { x: 0.35, y: -0.35 }, { x: 0.35, y: -0.05 }, { x: 0.05, y: -0.05 }] };

/** The bundle context, with the walls' tops; `ownNorth` puts the north wall on a profile of its own (as mitre-demo2). */
function corner({ ownNorth = false, plane = 'plan' } = {}) {
  const profile = ex('profiles/profile-cavity-250.json');
  const profiles = { [profile.id]: profile, 'profile-cavity-250-north': { ...profile, id: 'profile-cavity-250-north' } };
  const elements = {}, elementPaths = {};
  for (const [id, h] of [[NORTH, 3.0], [EAST, 2.4]]) {
    const e = ex(`elements/${id}.json`);
    elements[id] = { ...e, top: level(h), ...(ownNorth && id === NORTH ? { profile_id: 'profile-cavity-250-north' } : {}) };
    elementPaths[id] = parsePath(ex(`paths/${e.path_id}.json`)).points;
  }
  const detail = ex('details/detail-corner-cavity-butt.json');
  detail.geometry.regions.push(POST);
  if (ownNorth) detail.members.find((m) => m.role === 'butting-wall').profile_id = 'profile-cavity-250-north';
  if (plane === 'section') detail.plane = 'section';
  const junction = ex('junctions/junction-ne-corner.json');
  const ctx = { elements, elementPaths, profiles, grids: [ex('grids/grid-structural.json')], model: ex('model.json') };
  return { detail, junction, ctx, profiles };
}

/** The detail 3D as the workspace builds it at the junction. */
function axo(c) {
  const at = memberTops(c.detail, c.junction, c.ctx);
  return { at, model: buildAxoModel(c.detail, { profiles: c.profiles, memberTops: at.tops, ...(at.mitres ? { mitres: at.mitres } : {}) }) };
}
const postIndex = (c) => c.detail.geometry.regions.length - 1;
const postPrisms = (m, i) => m.prisms.filter((p) => p.kind === 'region' && p.regionIndex === i);
const centroid = (pts) => pts.reduce((s, p) => ({ x: s.x + p.x / pts.length, y: s.y + p.y / pts.length }), { x: 0, y: 0 });
const area = (pts) => Math.abs(pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p.x * q.y - q.x * p.y; }, 0) / 2);

/** The post stepped on the mitre: 3.0 m on the north wall's side (x + y < 0), 2.4 m on the east wall's. */
function expectStepped(model, i) {
  const parts = postPrisms(model, i);
  expect(parts).toHaveLength(2);
  const north = parts.find((p) => { const c = centroid(p.points); return c.x + c.y < 0; });
  const east = parts.find((p) => { const c = centroid(p.points); return c.x + c.y > 0; });
  expect(north.w1).toBeCloseTo(3.0, 9);
  expect(east.w1).toBeCloseTo(2.4, 9);
  expect(north.w0).toBe(0);
  expect(east.w0).toBe(0);
  // split exactly on the mitre, every point of each part on its own side, and nothing lost
  for (const p of north.points) expect(p.x + p.y).toBeLessThanOrEqual(1e-9);
  for (const p of east.points) expect(p.x + p.y).toBeGreaterThanOrEqual(-1e-9);
  expect(area(north.points) + area(east.points)).toBeCloseTo(0.09, 9);
  expect(new Set(parts.map((p) => p.id)).size).toBe(2);
}

describe('detail 3D: a region across two walls is split on the mitre (#274)', () => {
  test('walls on profiles of their own: the post is stepped, 3.0 m north of the mitre and 2.4 m east of it', () => {
    const c = corner({ ownNorth: true });
    const { at, model } = axo(c);
    expect(at.warnings).toEqual([]);
    expect(at.mitres).not.toBeNull();
    expectStepped(model, postIndex(c));
  });

  test('both walls on one profile: the members are told apart at the junction, and the post is stepped the same', () => {
    const c = corner();
    const { at, model } = axo(c);
    expect(at.warnings).toEqual([]);   // no "could be any of ..., tops differ"
    expect(at.tops.get('through-wall').elementId).toBe(EAST);   // runs along detail +x: south, along the east wall
    expect(at.tops.get('butting-wall').elementId).toBe(NORTH);  // runs back along detail y: west, along the north wall
    const wallTop = (role) => Math.max(...model.prisms.filter((p) => p.kind === 'member' && p.role === role).map((p) => p.w1));
    expect(wallTop('through-wall')).toBeCloseTo(2.4, 9);
    expect(wallTop('butting-wall')).toBeCloseTo(3.0, 9);
    expectStepped(model, postIndex(c));
  });

  test('a block in both walls but in the north wall\'s sector only is not split and takes its top, not the lower', () => {
    const c = corner();
    c.detail.geometry.regions.push({ material_id: 'mat-timber-treated', vertices: [{ x: 0.02, y: -0.14 }, { x: 0.06, y: -0.14 }, { x: 0.06, y: -0.1 }, { x: 0.02, y: -0.1 }] });
    const block = postPrisms(axo(c).model, c.detail.geometry.regions.length - 1);
    expect(block).toHaveLength(1);
    expect(block[0].w1).toBeCloseTo(3.0, 9);
  });

  test('a region in no wall takes the top of the wall whose sector it lies in, not the extrusion (#275)', () => {
    const closer = postPrisms(axo(corner()).model, 0);   // the cavity closer lies just outside the walls' footprints
    expect(closer).toHaveLength(1);
    expect([3.0, 2.4].some((h) => Math.abs(closer[0].w1 - h) < 1e-9)).toBe(true);   // closerTops275.test.js matches it to the model
  });

  test('the model editor\'s placed detail gives the post the same two tops', () => {
    const c = corner();
    const { ctx, detail, junction } = c;
    const lookup = { elementOf: (id) => ctx.elements[id], pointsOf: (id) => ctx.elementPaths[id], profileOf: (id) => ctx.profiles[id] };
    const placed = detailToGeometry({ ...detail, geometry: { ...detail.geometry, regions: [POST] } }, junction, {
      model: ctx.model, grids: ctx.grids, elementPaths: new Map(Object.entries(ctx.elementPaths)), elements: new Map(Object.entries(ctx.elements)),
      corner: cornerContext(detail, junction, lookup),
    });
    const tops = [...new Set(placed.geometry.vertices.map((v) => Math.round(v.z * 1e6) / 1e6).filter((z) => z > 0))].sort();
    const axoTops = [...new Set(postPrisms(axo(c).model, postIndex(c)).map((p) => Math.round(p.w1 * 1e6) / 1e6))].sort();
    expect(axoTops).toEqual(tops);
    expect(tops).toEqual([2.4, 3]);
  });
});

describe('detail 3D: unchanged where the model does not split (#274)', () => {
  test('a section detail is not split on the mitres; below the walls\' tops it is drawn as before (#278)', () => {
    const c = corner({ plane: 'section' });
    const at = memberTops(c.detail, c.junction, c.ctx);
    expect(at.mitres.list).toEqual([]);   // its regions take the nearest wall's top, which none reaches here
    const before = buildAxoModel(c.detail, { profiles: c.profiles, memberTops: at.tops });
    const after = buildAxoModel(c.detail, { profiles: c.profiles, memberTops: at.tops, mitres: at.mitres });
    expect(after).toEqual(before);
  });

  test('a plan detail at a single wall is not split; its regions take that wall\'s top (#275)', () => {
    const c = corner();
    c.junction = { ...c.junction, elements: [EAST], priority: [EAST], rule: 'butt' };
    const { at, model } = axo(c);
    expect(at.mitres.list).toEqual([]);
    expect(at.mitres.sole).toBe(EAST);
    const [post] = postPrisms(model, postIndex(c));
    expect(postPrisms(model, postIndex(c))).toHaveLength(1);
    expect(post.w1).toBeCloseTo(2.4, 9);
  });

  test('without mitres in the context (the detail on its own), the lowest-top rule applies as before (#266)', () => {
    const c = corner();
    const at = memberTops(c.detail, c.junction, c.ctx);
    const model = buildAxoModel(c.detail, { profiles: c.profiles, memberTops: at.tops });
    const parts = postPrisms(model, postIndex(c));
    expect(parts).toHaveLength(1);
    expect(parts[0].w1).toBeCloseTo(2.4, 9);
  });
});
