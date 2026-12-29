import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectJunctions, classifyPair, classifyJunction, junctionKey, surveyJunctions, typeLabel, assignDetailToGroup, pathPolyline, topologyPlane,
  surveyRoofFields,
} from './junctionSurvey.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const input = readJson('fixtures/junction-survey/input.json');
const expected = readJson('fixtures/junction-survey/expected.json');

const wall = (id, pts, profile_id = 'p') => ({ id, ifc_type: 'IfcWall', profile_id, points: pts.map(([x, y, z = 0]) => ({ x, y, z })) });
const P = { p: { width: 0.2 } };
const slab = (id, pts, { top = 0, thickness = 0.2, ifc_type = 'IfcSlab', profile_id = null } = {}) =>
  ({ id, ifc_type, profile_id, elevation_m: top, thickness_m: thickness, points: pts.map(([x, y]) => ({ x, y, z: 0 })) });
const column = (id, pts, profile_id = 'c') => ({ ...wall(id, pts, profile_id), ifc_type: 'IfcColumn' });

describe('shared fixture (fixtures/junction-survey)', () => {
  const detected = detectJunctions(input);

  test('detected junctions match expected.json', () => {
    const strip = detected.map(({ id, topology, elements, priority, point, angle_deg, key }) => ({ id, topology, elements, priority, point, angle_deg, key }));
    expect(strip).toEqual(expected.detected);
  });

  test('groups of the existing plus detected junctions match expected.json', () => {
    const all = [...input.junctions, ...detected.map((d) => d.entity)];
    expect(surveyJunctions(all, input)).toEqual(expected.groups);
  });

  test('detected entities follow README "Results"', () => {
    expect(detected.find((d) => d.id === 'junction-l-1').entity).toEqual({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/junction.schema.json',
      id: 'junction-l-1',
      type: 'Junction',
      description: 'Detected L corner between w-e and w-s',
      elements: ['w-e', 'w-s'],
      rule: 'butt',
      priority: ['w-s'],
      trim_method: 'none',
    });
    expect(detected.find((d) => d.topology === 'T').entity.description).toBe('Detected T junction between w-n and w-p1');
    expect(detected.find((d) => d.topology === 'S').entity.description).toBe('Detected stacked junction between w-e and w-e-ff (section detail)');
    expect(detected.find((d) => d.topology === 'ON').entity.description).toBe('Detected wall on slab between w-e-ff and s-ff in a build-up of 2 slabs (section detail)');
  });

  test('inputs are not mutated', () => {
    const copy = JSON.parse(JSON.stringify(input));
    detectJunctions(copy);
    surveyJunctions(copy.junctions, copy);
    expect(copy).toEqual(input);
  });
});

describe('classifyPair', () => {
  test('I: two walls continuing in line', () => {
    const c = classifyPair(wall('a', [[0, 0], [4, 0]]), wall('b', [[4, 0], [9, 0]]), P);
    expect(c).toEqual({ topology: 'I', elements: ['a', 'b'], priority: ['b'], point: { x: 4, y: 0, z: 0 }, angle_deg: 180 });
  });

  test('X: two walls crossing', () => {
    const c = classifyPair(wall('a', [[0, 0], [4, 0]]), wall('b', [[2, -2], [2, 3]]), P);
    expect(c).toEqual({ topology: 'X', elements: ['a', 'b'], priority: ['b'], point: { x: 2, y: 0, z: 0 }, angle_deg: 90 });
  });

  test('L at 135 degrees between the outward directions', () => {
    const c = classifyPair(wall('a', [[0, 0], [4, 0]]), wall('b', [[4, 0], [7, -3]]), P);
    expect(c.topology).toBe('L');
    expect(c.angle_deg).toBe(135);
    expect(c.point).toEqual({ x: 4, y: 0, z: 0 });
  });

  test('L point is where the end segments meet, even with a gap', () => {
    const c = classifyPair(wall('a', [[0, 0], [3.9, 0]]), wall('b', [[4, 0.1], [4, 5]]), { p: { width: 0.3 } });
    expect(c.topology).toBe('L');
    expect(c.point).toEqual({ x: 4, y: 0, z: 0 });
  });

  test('T: a crossing acute angle is measured between the lines', () => {
    const c = classifyPair(wall('a', [[0, 0], [10, 0]]), wall('b', [[3, 3], [5, 0.05]]), P);
    expect(c.topology).toBe('T');
    expect(c.elements).toEqual(['a', 'b']);
    expect(c.angle_deg).toBe(55);
  });

  test('walls on different storeys are not plan junctions', () => {
    expect(classifyPair(wall('a', [[0, 0, 0], [4, 0, 0]]), wall('b', [[4, 0, 3], [4, 4, 3]]), P)).toBeNull();
    expect(classifyPair(wall('a', [[0, 0, 0], [4, 0, 0]]), wall('b', [[4, 0, 0.04], [4, 4, 0.04]]), P)).not.toBeNull();
  });

  test('walls whose heights overlap by half the shorter are at the same level (a stepped base)', () => {
    const c = classifyPair(wall('a', [[0, 6, 3.0], [9, 6, 3.0]]), wall('b', [[3, 0, 2.917], [3, 6, 2.917]]), P);
    expect(c).toMatchObject({ topology: 'T', elements: ['a', 'b'], point: { x: 3, y: 6, z: 3 } });
    const tall = { p: { width: 0.2, height: 2.7 }, low: { width: 0.2, height: 1.0 } };
    // overlap 0.4 of the 1.0 m wall: not the same level, and not stacked either
    expect(classifyPair(wall('a', [[0, 0, 0], [4, 0, 0]]), wall('b', [[4, 0, 2.3], [4, 4, 2.3]], 'low'), tall)).toBeNull();
  });

  test('walls that do not meet give null', () => {
    expect(classifyPair(wall('a', [[0, 0], [4, 0]]), wall('b', [[6, 0], [6, 4]]), P)).toBeNull();
  });
});

describe('stacked (S)', () => {
  test('a wall standing on another along their run', () => {
    const c = classifyPair(wall('up', [[0, 0, 2.7], [5, 0, 2.7]]), wall('low', [[0, 0, 0], [6, 0, 0]]), P);
    expect(c).toEqual({ topology: 'S', elements: ['low', 'up'], priority: ['low'], point: { x: 2.5, y: 0, z: 2.7 }, angle_deg: null });
  });

  test('a floor zone up to 0.6 m may sit between them; more is not stacked', () => {
    const low = wall('low', [[0, 0, 0], [6, 0, 0]]);
    expect(classifyPair(low, wall('up', [[0, 0.05, 3.0], [6, 0.05, 3.0]]), P)?.topology).toBe('S');
    expect(classifyPair(low, wall('up', [[0, 0, 3.4], [6, 0, 3.4]]), P)).toBeNull();
  });

  test('upper walls at right angles, or off the run, are not stacked', () => {
    const low = wall('low', [[0, 0, 0], [6, 0, 0]]);
    expect(classifyPair(low, wall('up', [[3, -2, 2.7], [3, 2, 2.7]]), P)).toBeNull();
    expect(classifyPair(low, wall('up', [[0, 1, 2.7], [6, 1, 2.7]]), P)).toBeNull();
    expect(classifyPair(low, wall('up', [[6.02, 0, 2.7], [9, 0, 2.7]]), P)).toBeNull();   // overlap 0
  });

  test('a column on an upstand', () => {
    const prof = { up: { width: 0.36, height: 0.14 }, c: { width: 0.36, height: 2.7 } };
    const c = classifyPair(column('col', [[7.32, 3, 0.03], [7.68, 3, 0.03]]), wall('ups', [[7.32, 3, -0.12], [7.68, 3, -0.12]], 'up'), prof);
    expect(c).toMatchObject({ topology: 'S', elements: ['ups', 'col'], point: { x: 7.5, y: 3, z: 0.02 } });
  });
});

describe('walls and slabs', () => {
  const floor = (opts) => slab('s', [[0, 0], [6, 0], [6, 4], [0, 4]], opts);

  test('ON: a wall standing on a slab', () => {
    const c = classifyPair(floor({ top: 0.15 }), wall('w', [[1, 2, 0.15], [5, 2, 0.15]]), P);
    expect(c).toEqual({ topology: 'ON', elements: ['w', 's'], priority: ['s'], point: { x: 3.05, y: 2, z: 0.15 }, angle_deg: null });
  });

  test('ON counts a wall on the slab edge (within half its width)', () => {
    expect(classifyPair(wall('w', [[0, -0.1, 0], [6, -0.1, 0]]), floor(), P)?.topology).toBe('ON');
    expect(classifyPair(wall('w', [[0, -1, 0], [6, -1, 0]]), floor(), P)).toBeNull();
  });

  test('UNDER: a floor or roof bearing on a wall', () => {
    const c = classifyPair(wall('w', [[1, 2, 0], [5, 2, 0]]), floor({ top: 3.0, thickness: 0.3 }), P);
    expect(c).toMatchObject({ topology: 'UNDER', elements: ['w', 's'], priority: ['s'], point: { z: 2.7 } });
    const roof = slab('r', [[0, 0], [6, 0], [6, 4], [0, 4]], { top: 2.9, thickness: 0.2, ifc_type: 'IfcRoof' });
    expect(classifyPair(wall('w', [[1, 2, 0], [5, 2, 0]]), roof, P)?.topology).toBe('UNDER');
    expect(junctionKey({ elements: ['r', 'w'] }, { elementsById: [roof, wall('w', [[1, 2, 0], [5, 2, 0]])], profiles: P })).toBe('UNDER:roof+wall:p>-:-');
  });

  test('EDGE: a slab whose edge runs along a wall within the wall height', () => {
    const landing = slab('l', [[0.1, 0], [2, 0], [2, 1], [0.1, 1]], { top: 1.5, profile_id: 'lp' });
    const c = classifyPair(wall('w', [[0, -1, 0], [0, 3, 0]]), landing, P);
    expect(c).toEqual({ topology: 'EDGE', elements: ['w', 'l'], priority: ['w'], point: { x: 0, y: 0.5, z: 1.5 }, angle_deg: null });
    const high = slab('h', [[0.1, 0], [2, 0], [2, 1], [0.1, 1]], { top: 4 });
    expect(classifyPair(wall('w', [[0, -1, 0], [0, 3, 0]]), high, P)).toBeNull();
  });

  test('columns and slab pairs are not tested', () => {
    expect(classifyPair(column('c', [[1, 1, 0], [1.3, 1, 0]]), floor(), P)).toBeNull();
    expect(classifyPair(floor(), slab('t', [[0, 0], [6, 0], [6, 4]]), P)).toBeNull();
    expect(classifyPair(wall('w', [[1, 2, 0], [5, 2, 0]]), { ...floor(), thickness_m: undefined }, P)).toBeNull();
  });
});

describe('floor build-ups (#345)', () => {
  const PTS = [[0, 0], [6, 0], [6, 4], [0, 4]];
  const layer = (id, top, thickness, opts = {}) => ({ ...slab(id, PTS, { top, thickness, profile_id: `${id}-p`, ...opts }), boundary_path_id: opts.path ?? 'b' });
  // finish 0.15..0.13, screed 0.13..0.065, structure 0.065..-0.135
  const floor = [layer('fin', 0.15, 0.02), layer('scr', 0.13, 0.065), layer('str', 0.065, 0.2)];
  const P3 = { p: { width: 0.2, height: 2.7 } };
  const detect = (w, slabs = floor, junctions = []) => detectJunctions({ elements: [w, ...slabs], profiles: P3, junctions });
  const inner = (z) => wall('w', [[1, 2, z], [5, 2, z]]);
  const along = wall('w', [[0, 0, 0.15], [6, 0, 0.15]]);

  test('ON an inner layer: one junction, priority the bearing layer, all layers listed', () => {
    const d = detect(inner(0.065));
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ id: 'junction-on-1', topology: 'ON', elements: ['w', 'fin', 'scr', 'str'], priority: ['str'], point: { z: 0.065 }, key: 'ON:slab+slab+slab+wall:p>str-p:-' });
    expect(d[0].entity.description).toBe('Detected wall on slab between w and str in a build-up of 3 slabs (section detail)');
    expect(d[0]).not.toHaveProperty('named');
  });

  test('UNDER: the bearing layer is the one whose underside the wall meets', () => {
    const d = detect(inner(-2.835));
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ topology: 'UNDER', priority: ['str'], point: { z: -0.135 } });
  });

  test('a wall running past the floor to its finished level is EDGE, at the top, named by the main layer', () => {
    const d = detect(wall('w', [[0, 0, -2.55], [6, 0, -2.55]]));   // top 0.15
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ topology: 'EDGE', priority: ['w'], point: { z: 0.15 }, key: 'EDGE:slab+slab+slab+wall:p>str-p:-' });
  });

  test('a gap over 1 mm, or another or no boundary path, separates build-ups', () => {
    const top = layer('a', 0.2, 0.1);
    const w = wall('w', [[0, 0, 0], [6, 0, 0]]);
    const count = (other) => detect(w, [top, other]).length;
    expect(count(layer('b', 0.0995, 0.1))).toBe(1);
    expect(count(layer('b', 0.098, 0.1))).toBe(2);
    expect(count(layer('b', 0.1, 0.1, { path: 'c' }))).toBe(2);
    expect(count({ ...layer('b', 0.1, 0.1), boundary_path_id: undefined })).toBe(2);
    expect(detect(w, [top, layer('b', 0.1, 0.1)].map(({ boundary_path_id, ...s }) => s))).toHaveLength(2);
  });

  test('roofs and slabs mix, and overlapping layers join', () => {
    const d = detect(along, [layer('roof', 0.15, 0.1, { ifc_type: 'IfcRoof' }), layer('deck', 0.1, 0.1)]);
    expect(d.map((x) => x.elements)).toEqual([['w', 'roof', 'deck']]);
  });

  test('an existing junction listing the wall and any layer suppresses the build-up', () => {
    expect(detect(along, floor, [{ id: 'j', elements: ['scr', 'w'] }])).toEqual([]);
  });

  test('a junction listing one layer is classified on that layer alone', () => {
    const ctx = { elementsById: [inner(0.065), ...floor], profiles: P3 };
    expect(junctionKey({ elements: ['w', 'str'] }, ctx)).toBe('ON:slab+wall:p>str-p:-');
    expect(classifyJunction(['w', 'fin'], ctx.elementsById, P3)).toBeNull();
    expect(classifyJunction(['w', 'fin', 'scr', 'str'], ctx.elementsById, P3).priority).toEqual(['str']);
  });

  test('nmb-two-storey: no wall has two found junctions with slabs of one build-up', () => {
    const B = 'example/nmb-two-storey.oebf';
    const model = readJson(`${B}/model.json`);
    const read = (dir, id) => readJson(`${B}/${dir}/${id}.json`);
    const item = (e, pathId) => ({ ...e, profile_id: e.profile_id ?? null, points: pathPolyline(read('paths', pathId)) });
    const elements = [
      ...model.elements.map((id) => read('elements', id)).map((e) => item(e, e.path_id)),
      ...model.slabs.map((id) => read('slabs', id)).map((s) => item(s, s.boundary_path_id)),
    ];
    const profiles = Object.fromEntries(elements.filter((e) => e.profile_id).map((e) => {
      const p = read('profiles', e.profile_id);
      return [e.profile_id, { width: p.width, height: p.height_limit_m }];
    }));
    const byElement = new Map(elements.map((e) => [e.id, e]));
    const found = detectJunctions({ elements, profiles });
    // all the floors share one boundary path: two junctions of a wall must be with build-ups that are apart
    const ranges = new Map();   // wall and boundary path -> [bottom, top] of each build-up found
    for (const d of found.filter((x) => ['ON', 'UNDER', 'EDGE'].includes(x.topology))) {
      const layers = d.elements.slice(1).map((id) => byElement.get(id));
      expect(new Set(layers.map((l) => l.boundary_path_id)).size).toBe(1);
      const range = [Math.min(...layers.map((l) => l.elevation_m - l.thickness_m)), Math.max(...layers.map((l) => l.elevation_m))];
      const key = `${d.elements[0]} ${layers[0].boundary_path_id}`;
      for (const [bottom, top] of ranges.get(key) ?? []) expect(range[0] - top > 0.001 || bottom - range[1] > 0.001).toBe(true);
      ranges.set(key, [...(ranges.get(key) ?? []), range]);
    }
    expect(ranges.size).toBeGreaterThan(0);
  });
});

describe('detectJunctions', () => {
  const box = [wall('a', [[0, 0], [4, 0]]), wall('b', [[4, 0], [4, 4]]), wall('c', [[4, 4], [0, 4]])];

  test('pairs that already have a junction are skipped', () => {
    const existing = [{ id: 'j1', elements: ['b', 'a'] }];
    const d = detectJunctions({ elements: box, profiles: P, junctions: existing });
    expect(d.map((x) => x.elements)).toEqual([['b', 'c']]);
  });

  test('ids in use are skipped', () => {
    const existing = [{ id: 'junction-l-1', elements: ['x', 'y'] }, { id: 'junction-l-3', elements: ['x', 'z'] }];
    const d = detectJunctions({ elements: box, profiles: P, junctions: existing });
    expect(d.map((x) => x.id)).toEqual(['junction-l-2', 'junction-l-4']);
  });

  test('walls need two points and slabs a thickness and three boundary points', () => {
    const els = [...box, { id: 'slab', ifc_type: 'IfcSlab', profile_id: 'p', points: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] }, wall('short', [[0, 0]])];
    expect(detectJunctions({ elements: els, profiles: P }).map((x) => x.elements)).toEqual([['a', 'b'], ['b', 'c']]);
  });

  test('slabs are candidates: section junctions get their own ids', () => {
    const els = [...box, slab('floor', [[0, 0], [4, 0], [4, 4], [0, 4]])];
    const d = detectJunctions({ elements: els, profiles: P });
    expect(d.filter((x) => x.topology === 'ON').map((x) => [x.id, ...x.elements]))
      .toEqual([['junction-on-1', 'a', 'floor'], ['junction-on-2', 'b', 'floor'], ['junction-on-3', 'c', 'floor']]);
  });
});

describe('junctionKey and the survey', () => {
  test('a junction whose walls do not meet gets the ? key', () => {
    const els = [wall('a', [[0, 0], [4, 0]], 'p1'), wall('b', [[9, 9], [9, 12]], 'p2')];
    expect(junctionKey({ id: 'j', elements: ['b', 'a'] }, { elementsById: els, profiles: P })).toBe('?:wall+wall:p1+p2:-');
    const [g] = surveyJunctions([{ id: 'j', elements: ['b', 'a'] }], { elements: els, profiles: P });
    expect(g).toMatchObject({ topology: '?', angle_deg: null, profiles: ['p1', 'p2'] });
    expect(typeLabel(g)).toBe('Unclassified: wall + wall (p1, p2)');
  });

  test('missing elements count as other with no profile', () => {
    expect(junctionKey({ id: 'j', elements: ['nope', 'gone'] }, { elementsById: [], profiles: {} })).toBe('?:other+other:-+-:-');
  });

  test('labels', () => {
    expect(typeLabel({ topology: 'T', profiles: ['profile-ext-300', 'profile-int-100'], angle_deg: 90 }))
      .toBe('T junction: profile-ext-300 (through) and profile-int-100, 90°');
    expect(typeLabel({ topology: 'L', profiles: ['a', 'b'], angle_deg: 90 })).toBe('L corner: a and b, 90°');
    expect(typeLabel({ topology: 'I', profiles: ['a', 'a'], angle_deg: 180 })).toBe('Straight joint: a and a');
    expect(typeLabel({ topology: 'X', profiles: ['a', 'b'], angle_deg: 60 })).toBe('Crossing: a and b, 60°');
    expect(typeLabel({ topology: 'S', profiles: ['gf', 'ff'], angle_deg: null })).toBe('Stacked (section): ff on gf');
    expect(typeLabel({ topology: 'ON', profiles: ['w', '-'], angle_deg: null })).toBe('Wall on slab (section): w');
    expect(typeLabel({ topology: 'ON', profiles: ['w', 'fl'], angle_deg: null })).toBe('Wall on slab (section): w on fl');
    expect(typeLabel({ topology: 'UNDER', profiles: ['w', 'fl'], angle_deg: null })).toBe('Slab on wall (section): w under fl');
    expect(typeLabel({ topology: 'EDGE', profiles: ['w', '-'], angle_deg: null })).toBe('Slab edge at wall (section): w');
  });

  test('plane: plan, section or null', () => {
    expect(['L', 'T', 'X', 'I', 'S', 'ON', 'UNDER', 'EDGE', '?'].map(topologyPlane))
      .toEqual(['plan', 'plan', 'plan', 'plan', 'section', 'section', 'section', 'section', null]);
  });

  test('a stacked key orders the profiles lower>upper whatever the junction order', () => {
    const els = [wall('up', [[0, 0, 3], [6, 0, 3]], 'ff'), wall('low', [[0, 0, 0], [6, 0, 0]], 'gf')];
    expect(junctionKey({ elements: ['up', 'low'] }, { elementsById: els, profiles: P })).toBe('S:wall+wall:gf>ff:-');
    const [g] = surveyJunctions([{ id: 'j', elements: ['up', 'low'] }], { elements: els, profiles: P });
    expect(g).toMatchObject({ topology: 'S', plane: 'section', profiles: ['gf', 'ff'], angle_deg: null });
  });
});

describe('assignDetailToGroup', () => {
  const js = [
    { id: 'j1', elements: [], detail_id: 'd-old' },
    { id: 'j2', elements: [] },
    { id: 'j3', elements: [], detail_id: 'd-new' },
    { id: 'j4', elements: [] },
  ];
  const group = { junction_ids: ['j1', 'j2', 'j3'] };

  test('without overwrite only the junctions with no detail', () => {
    const out = assignDetailToGroup(js, group, 'd-new');
    expect(out).toEqual([{ id: 'j2', elements: [], detail_id: 'd-new' }]);
    expect(js[1].detail_id).toBeUndefined();
  });

  test('with overwrite every junction not already on it', () => {
    const out = assignDetailToGroup(js, group, 'd-new', { overwrite: true });
    expect(out.map((j) => j.id)).toEqual(['j1', 'j2']);
    expect(js[0].detail_id).toBe('d-old');
  });
});

describe('example bundle (terraced-house)', () => {
  const B = 'example/terraced-house.oebf';
  const list = (dir) => fs.readdirSync(path.join(ROOT, B, dir)).filter((f) => f.endsWith('.json')).map((f) => readJson(`${B}/${dir}/${f}`));
  const profiles = Object.fromEntries(list('profiles').map((p) => [p.id, { width: p.width }]));
  const elements = list('elements').map((e) => ({ id: e.id, ifc_type: e.ifc_type, profile_id: e.profile_id, points: pathPolyline(readJson(`${B}/paths/${e.path_id}.json`)) }));
  const junctions = list('junctions').filter((j) => j.type === 'Junction');

  test('no new plan junctions: every wall pair already has one; the walls stand on the ground slab', () => {
    const slabs = list('slabs').map((s) => ({ id: s.id, ifc_type: s.ifc_type, profile_id: s.profile_id ?? null, elevation_m: s.elevation_m, thickness_m: s.thickness_m, points: pathPolyline(readJson(`${B}/paths/${s.boundary_path_id}.json`)) }));
    expect(detectJunctions({ elements, profiles, junctions })).toEqual([]);
    const d = detectJunctions({ elements: [...elements, ...slabs], profiles, junctions });
    expect(d.map((x) => x.topology)).toEqual(['ON', 'ON', 'ON', 'ON']);
  });

  test('the four corners group together', () => {
    const corners = ['junction-ne-corner', 'junction-nw-corner', 'junction-se-corner', 'junction-sw-corner'];
    const groups = surveyJunctions(junctions, { elements, profiles });
    const g = groups.find((x) => corners.every((id) => x.junction_ids.includes(id)));
    expect(g).toBeDefined();
    expect(g.topology).toBe('L');
    expect(g.angle_deg).toBe(90);
    expect(g.with_detail).toBeGreaterThanOrEqual(4);
  });

  test('without the existing junctions the four corners are detected', () => {
    const d = detectJunctions({ elements, profiles, junctions: [] });
    expect(d).toHaveLength(4);
    expect(new Set(d.map((x) => x.topology))).toEqual(new Set(['L']));
  });
});

describe('pitched slabs (#371, fixtures/junction-survey/pitched.json)', () => {
  const pitched = readJson('fixtures/junction-survey/pitched.json');

  test.each(pitched.cases.map((c) => [c.name, c]))('%s', (_, c) => {
    const found = detectJunctions({ elements: c.elements, profiles: pitched.profiles });
    expect(found.map(({ id, topology, elements, priority, point, angle_deg, key }) => ({ id, topology, elements, priority, point, angle_deg, key }))).toEqual(c.detected);
  });

  test('a gable wall attached to the roof meets its underside up the slope', () => {
    const [c] = pitched.cases.filter((x) => x.name === 'gable wall attached to the roof is under it');
    // eaves 3.0, 0.2 thick, 45 degrees from y = 0 and y = 6: the middle sample (y = 3.05) is 2.95 up
    expect(classifyPair(c.elements[1], c.elements[0], pitched.profiles).point).toEqual({ x: 0, y: 3.05, z: 5.75 });
  });

  test('survey elements leave edge slopes out when the boundary has a segment that is not a line', () => {
    const slab = { edge_slopes_deg: [45, null, 45, null] };
    expect(surveyRoofFields(slab, { segments: [{ type: 'line' }] })).toEqual(slab);
    expect(surveyRoofFields(slab, { segments: [{ type: 'line' }, { type: 'arc' }] })).toEqual({});
    expect(surveyRoofFields({}, { segments: [] })).toEqual({});
  });
});
