/**
 * #391: the ground floor riser wall is seated on a masonry upstand and DPC, like the other ground floor CLT walls.
 */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/nmb-two-storey.oebf');
const read = (file) => JSON.parse(fs.readFileSync(path.join(BUNDLE, file), 'utf8'));

const load = (id) => {
  const element = read(`elements/${id}.json`);
  const line = read(`paths/${element.path_id}.json`).segments;
  const profile = read(`profiles/${element.profile_id}.json`);
  const base = line[0].start.z;
  return { element, line, profile, base, top: base + profile.height_limit_m };
};
const plan = (w) => w.line.map((s) => [s.start.x, s.start.y, s.end.x, s.end.y]);

describe('NMB riser wall upstand (#391)', () => {
  const wall = load('element-wall-shaft-gf');
  const upstand = load('element-upstand-shaft');

  test('the upstand runs under the wall, with the same end offsets', () => {
    expect(plan(upstand)).toEqual(plan(wall));
    expect(upstand.element.start_offset).toBe(wall.element.start_offset);
    expect(upstand.element.end_offset).toBe(wall.element.end_offset);
  });

  test('the levels match the other ground floor CLT walls', () => {
    const otherUpstand = load('element-upstand-clt-2');
    const otherWall = load('element-wall-clt-2-gf');
    expect(upstand.base).toBeCloseTo(otherUpstand.base, 6);
    expect(upstand.top).toBeCloseTo(otherUpstand.top, 6);
    expect(wall.base).toBeCloseTo(otherWall.base, 6);
    expect(wall.top).toBeCloseTo(otherWall.top, 6);
  });

  test('the ground floor profile has the layers of the upper floor profile', () => {
    expect(wall.profile.assembly).toEqual(read('profiles/profile-nmb-iw-05-a.json').assembly);
  });

  test('the upstand is listed in the model', () => {
    expect(read('model.json').elements).toContain('element-upstand-shaft');
  });
});
