/** junctionBonds with `courses: false` builds no band as units (#201): the building 3D view draws plain layers. */
import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepOptionsFromElement } from './sweep.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { parsePath } from '../loader/loadPath.js';
import { junctionBonds } from './junctionBonds.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(EX, rel), 'utf8'));
const cavity = read('profiles/profile-cavity-250.json');
const DETAIL = read('details/detail-corner-cavity-butt.json');
const CORNERS = ['ne', 'nw', 'se', 'sw'].map((c) => read(`junctions/junction-${c}-corner.json`));
const walls = ['north', 'east', 'south', 'west'].map((c) => {
  const id = `element-wall-${c}-gf`;
  const element = read(`elements/${id}.json`);
  return { id, points: parsePath(read(`paths/${element.path_id}.json`)).points, shapes: buildProfileShape(cavity), options: sweepOptionsFromElement(element), profile: cavity };
});
const hasUnits = (bonds) => [...bonds.values()].some((b) => [b.start, b.end].some((e) => e?.bandUnits));

describe('junctionBonds ctx.courses', () => {
  test('bands are built as units by default', () => {
    expect(hasUnits(junctionBonds(walls, CORNERS, { details: [DETAIL] }))).toBe(true);
  });
  test('courses: false builds none', () => {
    expect(hasUnits(junctionBonds(walls, CORNERS, { details: [DETAIL], courses: false }))).toBe(false);
  });
});
