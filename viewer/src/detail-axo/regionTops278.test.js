// The detail 3D gives a region the same top as the model's placed detail in the three cases left over from #275 (#278):
// a section detail, a region outside a wall's bounded top, and a junction where no mitre split can be made.
//
// In memory, the example's NE corner (element-wall-north-gf and element-wall-east-gf at junction-ne-corner) with
// detail-corner-cavity-butt (extrusion 2.7 m), its regions replaced by the one under test. The model side runs
// loadDetails, as every bundle loader does; the detail 3D side runs memberTops and buildAxoModel, as the workspace
// does. The example bundle itself is only read.
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildAxoModel } from './detailAxo.js';
import { memberTops } from '../detail/memberTops.js';
import { loadDetails } from '../detail/loadDetails.js';
import { parsePath } from '../loader/loadPath.js';

const ex = (p) => JSON.parse(readFileSync(new URL(`../../../example/terraced-house.oebf/${p}`, import.meta.url), 'utf8'));
const level = (h, extra = {}) => ({ type: 'plane', height_at_start_m: h, height_at_end_m: h, ...extra });
const NORTH = 'element-wall-north-gf', EAST = 'element-wall-east-gf', POSTEL = 'element-post';
const PROFILE = 'profile-cavity-250';
/** A level top in the point-and-normal form, which needs no horizontal run of the path. */
const flat = (z) => ({ type: 'plane', point: { x: 0, y: 0, z }, normal: { x: 0, y: 0, z: 1 } });
const round = (z) => Math.round(z * 1e6) / 1e6;
const rect = (x0, y0, x1, y1) => ({ material_id: 'mat-brick-common', vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });

/**
 * The corner with one region. tops: { [elementId]: top } (a wall left out has no top); profileHeight: the walls'
 * profile height_limit_m (the shipped profile has none); post: an element at world (x, y) whose path runs only
 * upwards, with this top, added to the junction (no horizontal run, so no mitre split can be made).
 */
function corner({ region, plane = 'plan', tops = {}, profileHeight, post } = {}) {
  const profile = { ...ex(`profiles/${PROFILE}.json`), ...(profileHeight ? { height_limit_m: profileHeight } : {}) };
  const detail = ex('details/detail-corner-cavity-butt.json');
  detail.plane = plane;
  detail.geometry.regions = [region];
  const junction = ex('junctions/junction-ne-corner.json');
  const files = {
    'model.json': ex('model.json'),
    [`profiles/${PROFILE}.json`]: profile,
    [`details/${detail.id}.json`]: detail,
  };
  const ids = [NORTH, EAST];
  if (post) {
    const path = {
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json', id: 'path-post', type: 'Path', closed: false,
      segments: [{ type: 'line', start: { x: post.x, y: post.y, z: 0 }, end: { x: post.x, y: post.y, z: 3 } }],
    };
    const element = { ...ex(`elements/${EAST}.json`), id: POSTEL, path_id: 'path-post' };
    files['paths/path-post.json'] = path;
    files[`elements/${POSTEL}.json`] = element;
    tops[POSTEL] = post.top;
    Object.assign(junction, { elements: [EAST, POSTEL], priority: [EAST], trim_planes: [] });
    ids.push(POSTEL);
  }
  const elements = {}, elementPaths = {};
  for (const id of ids) {
    const e = files[`elements/${id}.json`] ?? ex(`elements/${id}.json`);
    const { top: _ignored, ...bare } = e;
    elements[id] = tops[id] !== undefined ? { ...bare, top: tops[id] } : bare;
    files[`elements/${id}.json`] = elements[id];
    files[`paths/${e.path_id}.json`] ??= ex(`paths/${e.path_id}.json`);
    elementPaths[id] = parsePath(files[`paths/${e.path_id}.json`]).points;
  }
  const grids = [ex('grids/grid-structural.json')];
  return { detail, junction, files, grids, ctx: { elements, elementPaths, profiles: { [PROFILE]: profile }, grids, model: files['model.json'] } };
}

/** The region's prisms in the detail 3D, as the workspace builds it at the junction. */
function axo(c) {
  const at = memberTops(c.detail, c.junction, c.ctx);
  const model = buildAxoModel(c.detail, { profiles: c.ctx.profiles, memberTops: at.tops, ...(at.mitres ? { mitres: at.mitres } : {}) });
  return { at, model, prisms: model.prisms.filter((p) => p.kind === 'region' && p.regionIndex === 0) };
}

/** The placed detail's vertices, loaded as every bundle loader loads it (null when no geometry is placed). */
async function placed(c) {
  const junction = structuredClone(c.junction);
  const readJson = async (rel) => (rel in c.files ? structuredClone(c.files[rel]) : ex(rel));
  await loadDetails({ readJson, model: c.files['model.json'], junctions: [junction], grids: c.grids });
  return junction.detailGeometry ? junction.detailGeometry.vertices : null;
}

/** A plan region's tops above its base: the detail 3D's w1 per prism, the model's distinct vertex heights above the lowest. */
const axoPlanTops = (prisms) => [...new Set(prisms.map((p) => round(p.w1)))].sort();
const modelPlanTops = (vs) => {
  const base = Math.min(...vs.map((v) => v.z));
  return [...new Set(vs.map((v) => round(v.z - base)).filter((z) => z > 0))].sort();
};

describe('a section detail: the region is cut to the nearest wall\'s top in both (#278)', () => {
  // A section's detail +x runs west here, so a region to +x lies along the north wall, nearer it than the east wall.
  // Regions rising 3 m from the datum; the north wall's top is the lower one, then the higher one.
  for (const [north, east] of [[2.0, 2.4], [2.4, 2.0]]) {
    test(`walls ${north} m (north) and ${east} m (east): a tall region takes the north wall's top in both`, async () => {
      const c = corner({ plane: 'section', region: rect(0.2, 0, 0.4, 3), tops: { [NORTH]: level(north), [EAST]: level(east) } });
      const { at, prisms } = axo(c);
      expect(at.mitres.list).toEqual([]);
      expect(prisms).toHaveLength(1);
      const ys = prisms[0].points.map((p) => p.y);
      expect(round(Math.min(...ys))).toBe(0);
      expect(round(Math.max(...ys))).toBe(north);   // the nearest wall's top, not the lowest and not the region's 3 m
      // the section's v is world z: the region's height is the spread of its vertices' z (its base is not cut)
      const zs = (await placed(c)).map((v) => v.z);
      expect(round(Math.max(...zs) - Math.min(...zs))).toBe(north);
    });
  }

  test('a region wholly above the walls\' tops is left out in both', async () => {
    const c = corner({ plane: 'section', region: rect(0.2, 2.6, 0.4, 3.0), tops: { [NORTH]: level(2.0), [EAST]: level(2.4) } });
    const { model, prisms } = axo(c);
    expect(prisms).toEqual([]);
    expect(model.warnings.some((w) => /Region 0/.test(w))).toBe(true);
    expect(await placed(c)).toBeNull();
  });

  test('a region below the walls\' tops is drawn whole in both', async () => {
    const c = corner({ plane: 'section', region: rect(0.2, 0, 0.4, 1.5), tops: { [NORTH]: level(2.0), [EAST]: level(2.4) } });
    const { prisms } = axo(c);
    const ys = prisms[0].points.map((p) => p.y);
    expect(round(Math.max(...ys) - Math.min(...ys))).toBe(1.5);
    const zs = (await placed(c)).map((v) => v.z);
    expect(round(Math.max(...zs) - Math.min(...zs))).toBe(1.5);
  });
});

describe('outside a wall\'s bounded top: the region stands at the profile height in both (#278)', () => {
  // each wall's top is 3.0 m only within a box well away from the corner (world NE corner at 5.4, 8.5)
  const tops = {
    [EAST]: level(3.0, { boundary: [{ x: 5, y: 2 }, { x: 6, y: 2 }, { x: 6, y: 4 }, { x: 5, y: 4 }] }),
    [NORTH]: level(3.0, { boundary: [{ x: 1, y: 8 }, { x: 3, y: 8 }, { x: 3, y: 9 }, { x: 1, y: 9 }] }),
  };
  const CLOSER = rect(0, 0.145, 0.05, 0.195);

  test('with a profile height of 2.5 m: 2.5 m in both, not the extrusion of 2.7 m', async () => {
    const c = corner({ region: CLOSER, tops: { ...tops }, profileHeight: 2.5 });
    const { prisms } = axo(c);
    expect(axoPlanTops(prisms)).toEqual([2.5]);
    expect(modelPlanTops(await placed(c))).toEqual([2.5]);
  });

  test('with no profile height: the extrusion of 2.7 m in both', async () => {
    const c = corner({ region: CLOSER, tops: { ...tops } });
    const { prisms } = axo(c);
    expect(axoPlanTops(prisms)).toEqual([2.7]);
    expect(modelPlanTops(await placed(c))).toEqual([2.7]);
  });
});

describe('no mitre split: the region takes the nearest wall\'s top in both (#278)', () => {
  // the east wall (2.4 m) and a post whose path only rises, at world (5.2, 8.3), 1.5 m high. The region lies across
  // the east wall's inner leaf, nearer the post's path than the east wall's
  const region = rect(0.15, -0.25, 0.25, -0.15);

  test('the detail 3D takes the post\'s top, as the model does, not the lowest top of the members it lies in', async () => {
    const c = corner({ region, tops: { [EAST]: level(2.4) }, post: { x: 5.2, y: 8.3, top: flat(1.5) } });
    const { at, prisms } = axo(c);
    expect(at.mitres.list).toEqual([]);
    expect(at.mitres.sole).toBeUndefined();
    expect(Object.keys(at.mitres.paths).sort()).toEqual([POSTEL, EAST].sort());
    const model = modelPlanTops(await placed(c));
    expect(axoPlanTops(prisms)).toEqual(model);
    expect(model).toEqual([1.5]);
    // the old rule, the lowest top of the members the region lies in, did not give the post's top
    const old = buildAxoModel(c.detail, { profiles: c.ctx.profiles, memberTops: at.tops });
    expect(axoPlanTops(old.prisms.filter((p) => p.kind === 'region'))).not.toEqual([1.5]);
  });

  test('with the post far from the region, the east wall\'s top in both', async () => {
    const c = corner({ region, tops: { [EAST]: level(2.4) }, post: { x: 3, y: 6, top: flat(1.5) } });
    const { prisms } = axo(c);
    const model = modelPlanTops(await placed(c));
    expect(axoPlanTops(prisms)).toEqual(model);
    expect(model).toEqual([2.4]);
  });
});

describe('a section detail: a profile height_limit_m does not cut the regions, only an own top does (#370)', () => {
  test('walls with a profile height of 2.0 m and no tops: a region rising to 3 m is whole in both', async () => {
    const c = corner({ plane: 'section', region: rect(0.2, 0, 0.4, 3), profileHeight: 2.0 });
    const { at, prisms } = axo(c);
    expect(at.mitres).toBeNull();
    const ys = prisms[0].points.map((p) => p.y);
    expect(round(Math.max(...ys) - Math.min(...ys))).toBe(3);
    const zs = (await placed(c)).map((v) => v.z);
    expect(round(Math.max(...zs) - Math.min(...zs))).toBe(3);
  });

  test('a region wholly above the profile height is drawn in both', async () => {
    const c = corner({ plane: 'section', region: rect(0.2, 2.6, 0.4, 3.0), profileHeight: 2.0 });
    const { model, prisms } = axo(c);
    expect(prisms).toHaveLength(1);
    expect(model.warnings.some((w) => /Region 0/.test(w))).toBe(false);
    const zs = (await placed(c)).map((v) => v.z);
    expect(round(Math.max(...zs) - Math.min(...zs))).toBe(0.4);
  });

  // a section's detail +x runs west here, so a region to +x is nearest the north wall, whichever wall has the own top
  for (const [wall, id, height] of [['the north wall, nearest it', NORTH, 2.4], ['the east wall, not the nearest', EAST, 3]]) {
    test(`an own top on ${wall}: the region rises ${height} m in both`, async () => {
      const c = corner({ plane: 'section', region: rect(0.2, 0, 0.4, 3), profileHeight: 2.0, tops: { [id]: level(2.4) } });
      const { prisms } = axo(c);
      const ys = prisms[0].points.map((p) => p.y);
      expect(round(Math.max(...ys) - Math.min(...ys))).toBe(height);
      const zs = (await placed(c)).map((v) => v.z);
      expect(round(Math.max(...zs) - Math.min(...zs))).toBe(height);
    });
  }
});
