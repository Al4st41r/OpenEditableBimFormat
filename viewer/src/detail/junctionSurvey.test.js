import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectJunctions, classifyPair, junctionKey, surveyJunctions, typeLabel, assignDetailToGroup, pathPolyline,
} from './junctionSurvey.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const input = readJson('fixtures/junction-survey/input.json');
const expected = readJson('fixtures/junction-survey/expected.json');

const wall = (id, pts, profile_id = 'p') => ({ id, ifc_type: 'IfcWall', profile_id, points: pts.map(([x, y, z = 0]) => ({ x, y, z })) });
const P = { p: { width: 0.2 } };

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

  test('detected entities follow README rule 9', () => {
    expect(detected[0].entity).toEqual({
      $schema: 'oebf://schema/0.1/junction',
      id: 'junction-l-1',
      type: 'Junction',
      description: 'Detected L corner between w-e and w-s',
      elements: ['w-e', 'w-s'],
      rule: 'butt',
      priority: ['w-s'],
      trim_method: 'none',
    });
    expect(detected.find((d) => d.topology === 'T').entity.description).toBe('Detected T junction between w-n and w-p1');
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

  test('different base levels are skipped', () => {
    expect(classifyPair(wall('a', [[0, 0, 0], [4, 0, 0]]), wall('b', [[4, 0, 3], [4, 4, 3]]), P)).toBeNull();
    expect(classifyPair(wall('a', [[0, 0, 0], [4, 0, 0]]), wall('b', [[4, 0, 0.04], [4, 4, 0.04]]), P)).not.toBeNull();
  });

  test('walls that do not meet give null', () => {
    expect(classifyPair(wall('a', [[0, 0], [4, 0]]), wall('b', [[6, 0], [6, 4]]), P)).toBeNull();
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

  test('only walls with two or more points are candidates', () => {
    const els = [...box, { id: 'slab', ifc_type: 'IfcSlab', profile_id: 'p', points: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] }, wall('short', [[0, 0]])];
    expect(detectJunctions({ elements: els, profiles: P }).map((x) => x.elements)).toEqual([['a', 'b'], ['b', 'c']]);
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

  test('no new junctions: every wall pair already has one', () => {
    expect(detectJunctions({ elements, profiles, junctions })).toEqual([]);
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
