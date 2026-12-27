import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { junctionPoint } from './junctionPosition.js';
import { parsePath } from '../loader/loadPath.js';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
const rj = (rel) => JSON.parse(fs.readFileSync(path.join(BUNDLE, rel), 'utf8'));
const model = rj('model.json');
const grids = [rj('grids/grid-structural.json')];
const elementPaths = new Map(['south', 'north', 'east', 'west'].map((w) => {
  const el = rj(`elements/element-wall-${w}-gf.json`);
  return [el.id, parsePath(rj(`paths/${el.path_id}.json`)).points];
}));
const ctx = { model, grids, elementPaths };
const close = (a, b) => expect(a).toBeCloseTo(b, 6);

describe('junctionPoint: from location', () => {
  test.each([
    ['junction-sw-corner', 0, 0], ['junction-se-corner', 5.4, 0], ['junction-nw-corner', 0, 8.5], ['junction-ne-corner', 5.4, 8.5],
  ])('%s sits at its grid intersection', (id, x, y) => {
    const p = junctionPoint(rj(`junctions/${id}.json`), ctx);
    close(p.x, x); close(p.y, y); close(p.z, 0);
  });

  test('level offset raises the point', () => {
    const j = { ...rj('junctions/junction-ne-corner.json'), location: { grid_id: 'grid-structural', axes: ['2', 'B'], level_id: 'storey-gf', level_offset_m: 0.5 } };
    close(junctionPoint(j, ctx).z, 0.5);
  });
});

describe('junctionPoint: inferred from the elements', () => {
  test('the padstone (no location) is found at the corner where its two walls meet', () => {
    const p = junctionPoint(rj('junctions/junction-ne-padstone.json'), ctx);
    close(p.x, 5.4); close(p.y, 8.5); close(p.z, 0);
  });

  test('uses the closest pair of endpoints, as the midpoint', () => {
    const paths = new Map([['a', [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }]], ['b', [{ x: 4.2, y: 0, z: 0 }, { x: 4.2, y: 5, z: 0 }]]]);
    const p = junctionPoint({ id: 'j', elements: ['a', 'b'] }, { elementPaths: paths });
    close(p.x, 4.1); close(p.y, 0);
  });

  test('an unresolvable location falls back to the elements', () => {
    const j = { ...rj('junctions/junction-ne-corner.json'), location: { grid_id: 'grid-nope', axes: ['2', 'B'], level_id: 'storey-gf' } };
    const p = junctionPoint(j, ctx);
    close(p.x, 5.4); close(p.y, 8.5);
  });

  test('a missing grids list also falls back', () => {
    const p = junctionPoint(rj('junctions/junction-ne-corner.json'), { model, elementPaths });
    close(p.x, 5.4); close(p.y, 8.5);
  });

  test('more than two elements use the first two', () => {
    const j = { ...rj('junctions/junction-ne-padstone.json'), elements: ['element-wall-north-gf', 'element-wall-east-gf', 'element-wall-south-gf'] };
    close(junctionPoint(j, ctx).x, 5.4);
  });

  test('no usable paths gives null, not the origin', () => {
    expect(junctionPoint({ id: 'j', elements: ['x', 'y'] }, { elementPaths: new Map() })).toBeNull();
    expect(junctionPoint({ id: 'j', elements: ['element-wall-north-gf'] }, ctx)).toBeNull();
    expect(junctionPoint({ id: 'j' }, {})).toBeNull();
  });

  test('a path with fewer than two points is ignored', () => {
    const paths = new Map([['a', [{ x: 0, y: 0 }]], ['b', [{ x: 1, y: 1 }, { x: 2, y: 2 }]]]);
    expect(junctionPoint({ id: 'j', elements: ['a', 'b'] }, { elementPaths: paths })).toBeNull();
  });

  test('z defaults to 0 when path points have no z', () => {
    const paths = new Map([['a', [{ x: 0, y: 0 }, { x: 3, y: 0 }]], ['b', [{ x: 3, y: 0 }, { x: 3, y: 4 }]]]);
    expect(junctionPoint({ id: 'j', elements: ['a', 'b'] }, { elementPaths: paths }).z).toBe(0);
  });
});

describe('junctionPoint: followElements', () => {
  const sw = () => rj('junctions/junction-sw-corner.json');
  const moved = (dx) => {
    const m = new Map(elementPaths);
    const shift = (id, which) => m.set(id, m.get(id).map((p, i, a) => (i === (which === 'start' ? 0 : a.length - 1) ? { ...p, x: p.x + dx } : p)));
    shift('element-wall-south-gf', 'end'); shift('element-wall-west-gf', 'start');   // both ends at the corner move together
    return m;
  };

  test('by default the grid location wins, even after the walls moved', () => {
    const p = junctionPoint(sw(), { ...ctx, elementPaths: moved(-0.6) });
    close(p.x, 0);
  });

  test('with followElements the marker goes where the walls now meet', () => {
    const p = junctionPoint(sw(), { ...ctx, elementPaths: moved(-0.6), followElements: true });
    close(p.x, -0.6); close(p.y, 0);
  });

  test('walls that do not meet leave the marker at its grid location', () => {
    const apart = new Map(elementPaths);
    apart.set('element-wall-west-gf', apart.get('element-wall-west-gf').map((p) => ({ ...p, x: p.x - 2 })));
    const p = junctionPoint(sw(), { ...ctx, elementPaths: apart, followElements: true });
    close(p.x, 0);
  });
});

describe('junctionPoint: T junctions (#129)', () => {
  // Through wall along y = 6 from x 0 to 8; branch from (4, 0.15) up to the through wall's face at y 5.85
  const paths = new Map([
    ['through', [{ x: 0, y: 6, z: 0 }, { x: 8, y: 6, z: 0 }]],
    ['branch', [{ x: 4, y: 0.15, z: 0 }, { x: 4, y: 5.85, z: 0 }]],
  ]);

  test('the point is the branch end projected on the through wall, not the closest end points', () => {
    const p = junctionPoint({ id: 'j', elements: ['through', 'branch'] }, { elementPaths: paths });
    close(p.x, 4); close(p.y, 6); close(p.z, 0);
  });

  test('the element order does not matter', () => {
    const p = junctionPoint({ id: 'j', elements: ['branch', 'through'] }, { elementPaths: paths });
    close(p.x, 4); close(p.y, 6);
  });

  // A grid location that resolves to (0, 0): when the T does not count as meeting, followElements falls back to it
  const located = () => ({ id: 'j', elements: ['through', 'branch'], location: rj('junctions/junction-sw-corner.json').location });

  test('with followElements a T counts as meeting within the default half-width allowance', () => {
    const p = junctionPoint(located(), { model, grids, elementPaths: paths, followElements: true });
    close(p.x, 4); close(p.y, 6);
  });

  test('halfWidths sets the allowance per through element', () => {
    const met = junctionPoint(located(), { model, grids, elementPaths: paths, followElements: true, halfWidths: new Map([['through', 0.15]]) });
    close(met.x, 4); close(met.y, 6);
    const tight = junctionPoint(located(), { model, grids, elementPaths: paths, followElements: true, halfWidths: new Map([['through', 0.05]]) });
    close(tight.x, 0); close(tight.y, 0);
  });

  test('a branch stopping well short of the through wall does not count as meeting', () => {
    const far = new Map(paths);
    far.set('branch', [{ x: 4, y: 0.15, z: 0 }, { x: 4, y: 5, z: 0 }]);
    const p = junctionPoint(located(), { model, grids, elementPaths: far, followElements: true });
    close(p.x, 0); close(p.y, 0);
  });

  test('ends that meet still give the old midpoint', () => {
    const l = new Map([['a', [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }]], ['b', [{ x: 4.02, y: 0, z: 0 }, { x: 4.02, y: 3, z: 0 }]]]);
    const p = junctionPoint({ id: 'j', elements: ['a', 'b'] }, { elementPaths: l });
    close(p.x, 4.01); close(p.y, 0);
  });
});

describe('junctionPoint: section junctions without a location', () => {
  const wall = (id, z, x1 = 4) => ({ id, ifc_type: 'IfcWall', profile_id: 'w', points: [{ x: 0, y: 0, z }, { x: x1, y: 0, z }] });
  const slab = (id, elevation_m) => ({
    id, ifc_type: 'IfcSlab', profile_id: null, elevation_m, thickness_m: 0.2,
    points: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: 0 }],
  });
  const at = (elements) => {
    const survey = { elements, profiles: { w: { width: 0.3, height: 2.7 } } };
    const elementPaths = new Map(elements.map((e) => [e.id, e.points]));
    return (ids, extra = {}) => junctionPoint({ id: 'j', elements: ids, ...extra.junction }, { elementPaths, survey, ...extra.ctx });
  };

  test('stacked walls: on the lower wall top, in either order', () => {
    const p = at([wall('lower', 0), wall('upper', 3)]);
    for (const ids of [['lower', 'upper'], ['upper', 'lower']]) close(p(ids).z, 2.7);
  });

  test('a wall on an upper slab: on the slab top', () => {
    close(at([wall('a', 3), slab('s', 3)])(['a', 's']).z, 3);
  });

  test('a slab on a wall: at the slab underside', () => {
    close(at([wall('a', 0), slab('s', 2.9)])(['a', 's']).z, 2.7);
  });

  test('a slab edge at a wall: at the slab top', () => {
    close(at([wall('a', 0), slab('s', 1.5)])(['a', 's']).z, 1.5);
  });

  test('a wall and a floor build-up: the point of the build-up, not of the first layer listed (#345)', () => {
    const layer = (id, elevation_m, thickness_m) => ({ ...slab(id, elevation_m), thickness_m, boundary_path_id: 'p' });
    const p = at([wall('a', 3.0), layer('fin', 3.05, 0.02), layer('scr', 3.03, 0.03), layer('str', 3.0, 0.2)]);
    close(p(['a', 'fin', 'scr', 'str']).z, 3.0);   // on the structure
  });

  test('followElements and an unresolvable location use it too', () => {
    const p = at([wall('lower', 0), wall('upper', 3)]);
    close(p(['lower', 'upper'], { ctx: { followElements: true } }).z, 2.7);
    close(p(['lower', 'upper'], { junction: { location: { grid_id: 'nope', axes: ['1', 'A'], level_id: 'x' } }, ctx: { model, grids } }).z, 2.7);
  });

  test('a location still wins', () => {
    const p = at([wall('lower', 0), wall('upper', 3)]);
    const location = rj('junctions/junction-ne-corner.json').location;
    close(p(['lower', 'upper'], { junction: { location }, ctx: { model, grids } }).x, 5.4);
  });

  test('the survey does not move a plan junction', () => {
    const b = { ...wall('b', 0), points: [{ x: 4.02, y: 0, z: 0 }, { x: 4.02, y: 3, z: 0 }] };
    close(at([wall('a', 0), b])(['a', 'b']).x, 4.01);
  });
});
