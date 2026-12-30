/**
 * #393: in a plan detail at walls one above the other, the regions take the top of the wall that stands at the datum,
 * not of the wall below it, in the workspace's detail view and in the model.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { standingWalls } from './regionWalls.js';
import { memberTops } from './memberTops.js';
import { loadDetails } from './loadDetails.js';
import { signedArea } from './regionGeometry.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';

const O = { x: 0, y: 0 };
const wall = (h, ...points) => ({ h, points: points.map(([x, y]) => ({ x, y })) });
const kept = (...walls) => standingWalls(walls, O, (w) => w.h).map((w) => walls.indexOf(w));

describe('standingWalls', () => {
  test('a wall below the datum gives way to the wall over it, whichever way its path runs', () => {
    expect(kept(wall(2.7, [-1, 0], [1, 0]), wall(-0.2, [-1, 0], [1, 0]))).toEqual([0]);
    expect(kept(wall(0, [1, 0], [-1, 0]), wall(2.7, [-1, 0], [1, 0]))).toEqual([1]);
  });

  test('it stays when it runs on where no wall stands over it', () => {
    expect(kept(wall(2.7, [0, 0], [1, 0]), wall(0, [-1, 0], [1, 0]))).toEqual([0, 1]);
    expect(kept(wall(2.7, [0, 0], [1, 0]), wall(0, [0, 0], [0, 1]))).toEqual([0, 1]);
  });

  test('two walls over it, one each side, are enough', () => {
    expect(kept(wall(2.7, [0, 0], [1, 0]), wall(2.7, [0, 0], [-1, 0]), wall(0, [-1, 0], [1, 0]))).toEqual([0, 1]);
  });

  test('walls that all stand, or all end, at the datum are unchanged; no height counts as standing', () => {
    expect(kept(wall(2.7, [-1, 0], [1, 0]), wall(3, [-1, 0], [1, 0]))).toEqual([0, 1]);
    expect(kept(wall(0, [-1, 0], [1, 0]), wall(-1, [-1, 0], [1, 0]))).toEqual([0, 1]);
    expect(kept(wall(null, [-1, 0], [1, 0]), wall(0, [-1, 0], [1, 0]))).toEqual([0]);
  });
});

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));
const readDir = (dir) => fs.readdirSync(path.join(BUNDLE, dir)).filter((f) => f.endsWith('.json')).map((f) => readJson(`${dir}/${f}`));
const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));

const model = readJson('model.json');
const grids = model.grids.map((id) => readJson(`grids/${id}.json`));
const junctions = model.junctions.map((id) => readJson(`junctions/${id}.json`));
const details = await loadDetails({ readJson, model, junctions, grids });
const plans = junctions.filter((j) => details.find((d) => d.id === j.detail_id)?.plane === 'plan');
const elements = byId(readDir('elements')), paths = byId(readDir('paths')), profiles = byId(readDir('profiles'));
const elementPaths = Object.fromEntries(Object.values(elements).filter((e) => paths[e.path_id]?.segments)
  .map((e) => { const s = paths[e.path_id].segments; return [e.id, [s[0].start, ...s.map((x) => x.end)]]; }));

describe('nmb-two-storey: every plan detail is drawn whole at its junctions', () => {
  test('some of them are at walls one above the other', () => {
    expect(plans.map((j) => j.id)).toEqual(expect.arrayContaining(
      ['junction-balcony-door-plan-ff', 'junction-core-floor-plan-clt-3-ff', 'junction-pen-internal-plan-3-ff']));
  });

  test.each(plans.map((j) => [j.id, j]))('%s: detail view', (_id, j) => {
    const detail = details.find((d) => d.id === j.detail_id);
    const { tops, mitres } = memberTops(detail, j, { elements, elementPaths, profiles, model, grids, slabs: readDir('slabs') });
    const area = (ctx) => buildAxoModel(detail, { profiles, ...ctx }).prisms.filter((p) => p.kind === 'region')
      .reduce((sum, p) => sum + Math.abs(signedArea(p.points)), 0);
    expect(mitres).not.toBeNull();
    expect(area({ memberTops: tops, mitres })).toBeCloseTo(area({}), 6);
  });

  test.each(plans.map((j) => [j.id, j]))('%s: model', (_id, j) => {
    expect(j.detailGeometry.faces.length).toBeGreaterThan(0);
    expect((j.detailWarnings ?? []).filter((w) => /left out/.test(w))).toEqual([]);
  });
});
