// The detail 3D gives a region that overlaps no wall the same top as the model's placed detail (#275).
//
// In memory, the example's NE corner (element-wall-north-gf and element-wall-east-gf at junction-ne-corner) with
// detail-corner-cavity-butt (extrusion 2.7 m), whose cavity closer only touches the walls along an edge, so it
// overlaps no member's footprint. The model side runs loadDetails, as every bundle loader does, so the walls with no
// top take their profile's height there exactly as in the editor. The example bundle itself is only read.
import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildAxoModel } from './detailAxo.js';
import { memberTops } from '../detail/memberTops.js';
import { loadDetails } from '../detail/loadDetails.js';
import { parsePath } from '../loader/loadPath.js';

const ex = (p) => JSON.parse(readFileSync(new URL(`../../../example/terraced-house.oebf/${p}`, import.meta.url), 'utf8'));
const level = (h) => ({ type: 'plane', height_at_start_m: h, height_at_end_m: h });
const NORTH = 'element-wall-north-gf', EAST = 'element-wall-east-gf';
const PROFILE = 'profile-cavity-250';
const round = (z) => Math.round(z * 1e6) / 1e6;

/**
 * The corner, with only the cavity closer as a region. tops: { [elementId]: height } (a wall left out has no top);
 * profileHeight: the walls' profile height_limit_m (the shipped profile has none); single: the junction at the east
 * wall alone.
 */
function corner({ tops = {}, profileHeight, single = false } = {}) {
  const profile = { ...ex(`profiles/${PROFILE}.json`), ...(profileHeight ? { height_limit_m: profileHeight } : {}) };
  const detail = ex('details/detail-corner-cavity-butt.json');
  detail.geometry.regions = detail.geometry.regions.slice(0, 1);   // the cavity closer
  const junction = ex('junctions/junction-ne-corner.json');
  if (single) Object.assign(junction, { elements: [EAST], priority: [EAST], trim_planes: [] });
  const files = {
    'model.json': ex('model.json'),
    [`profiles/${PROFILE}.json`]: profile,
    [`details/${detail.id}.json`]: detail,
  };
  const elements = {}, elementPaths = {};
  for (const id of [NORTH, EAST]) {
    const e = ex(`elements/${id}.json`);
    const { top: _ignored, ...bare } = e;
    elements[id] = tops[id] !== undefined ? { ...bare, top: level(tops[id]) } : bare;
    files[`elements/${id}.json`] = elements[id];
    files[`paths/${e.path_id}.json`] = ex(`paths/${e.path_id}.json`);
    elementPaths[id] = parsePath(files[`paths/${e.path_id}.json`]).points;
  }
  const grids = [ex('grids/grid-structural.json')];
  return { detail, junction, files, grids, ctx: { elements, elementPaths, profiles: { [PROFILE]: profile }, grids, model: files['model.json'] } };
}

/** The closer's tops above the datum in the detail 3D, as the workspace builds it at the junction. */
function axoTops(c) {
  const at = memberTops(c.detail, c.junction, c.ctx);
  const model = buildAxoModel(c.detail, { profiles: c.ctx.profiles, memberTops: at.tops, ...(at.mitres ? { mitres: at.mitres } : {}) });
  const closer = model.prisms.filter((p) => p.kind === 'region' && p.regionIndex === 0);
  expect(closer.every((p) => p.w0 === 0)).toBe(true);
  return { at, tops: [...new Set(closer.map((p) => round(p.w1)))].sort() };
}

/** The closer's tops above its base in the model's placed detail, loaded as every bundle loader loads it. */
async function modelTops(c) {
  const junction = structuredClone(c.junction);
  const readJson = async (rel) => {
    if (rel in c.files) return structuredClone(c.files[rel]);
    return ex(rel);
  };
  await loadDetails({ readJson, model: c.files['model.json'], junctions: [junction], grids: c.grids });
  const zs = junction.detailGeometry.vertices.map((v) => v.z);
  const base = Math.min(...zs);
  return [...new Set(zs.map((z) => round(z - base)).filter((z) => z > 0))].sort();
}

describe('detail 3D: a region in no wall takes a wall\'s top, as the model does (#275)', () => {
  test('walls 3.0 m and 2.4 m high: the cavity closer has the same top in the detail 3D as in the model', async () => {
    const c = corner({ tops: { [NORTH]: 3.0, [EAST]: 2.4 } });
    const { at, tops } = axoTops(c);
    expect(at.mitres?.list.length).toBeGreaterThan(0);
    const model = await modelTops(c);
    expect(tops).toEqual(model);
    expect(model).toHaveLength(1);
    expect([3, 2.4]).toContain(model[0]);   // a wall's top, not the detail's extrusion of 2.7 m
  });

  test('the same with the heights swapped, so the closer follows its own wall and not the lower one', async () => {
    const a = await modelTops(corner({ tops: { [NORTH]: 3.0, [EAST]: 2.4 } }));
    const c = corner({ tops: { [NORTH]: 2.4, [EAST]: 3.0 } });
    const model = await modelTops(c);
    expect(axoTops(c).tops).toEqual(model);
    expect(model).not.toEqual(a);
  });

  test('walls with no tops stand at their profile height: the closer stops there in both', async () => {
    const c = corner({ profileHeight: 2.5 });
    const { at, tops } = axoTops(c);
    expect(at.warnings).toEqual([]);
    expect(at.tops.size).toBe(0);   // the members keep their profile height as before
    const model = await modelTops(c);
    expect(model).toEqual([2.5]);
    expect(tops).toEqual(model);
  });

  test('walls with no tops and no profile height: the closer keeps the extrusion in both', async () => {
    const c = corner();
    const { at, tops } = axoTops(c);
    expect(at.mitres).toBeNull();
    expect(await modelTops(c)).toEqual([2.7]);
    expect(tops).toEqual([2.7]);
  });

  test('a detail at a single wall: the closer takes that wall\'s top in both', async () => {
    const c = corner({ tops: { [EAST]: 2.4 }, single: true });
    const { at, tops } = axoTops(c);
    expect(at.mitres.sole).toBe(EAST);
    expect(at.mitres.list).toEqual([]);
    expect(await modelTops(c)).toEqual([2.4]);
    expect(tops).toEqual([2.4]);
  });
});
