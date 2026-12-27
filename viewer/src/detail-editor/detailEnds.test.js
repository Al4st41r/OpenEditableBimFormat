import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { looseEnds, checkDetailEnds } from './detailEnds.js';
import { readExample, thickerProfiles } from './testUtils.js';

const PROFILE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example/terraced-house.oebf/profiles');
const PROFILES = Object.fromEntries(fs.readdirSync(PROFILE_DIR).filter((f) => f.endsWith('.json'))
  .map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(PROFILE_DIR, f), 'utf8'))]));

const corner = () => readExample('details/detail-corner-cavity-butt.json');
const unrecorded = () => {
  const d = corner();
  for (const m of d.members) delete m.drawn_for;
  return d;
};
const findings = (d, profiles) => {
  const out = [];
  checkDetailEnds({ profiles, details: { [d.id]: d } }, (code, file, message, pointer) => out.push({ code, file, message, pointer }));
  return out;
};

describe('the example corner', () => {
  test('its layer ends meet, so a detail without records gives nothing', () => {
    expect(findings(unrecorded(), PROFILES)).toEqual([]);
  });

  test('with the insulation thickened 75 to 100 mm they no longer do', () => {
    const ps = findings(unrecorded(), thickerProfiles(PROFILES));
    expect(ps.map((p) => p.pointer)).toEqual(['/members/0/layer_ends', '/members/1/layer_ends']);
    expect(ps[0]).toMatchObject({ code: 'detail-ends-loose', file: 'details/detail-corner-cavity-butt.json' });
    expect(ps[0].message).toBe('member "through-wall" has no drawn_for record, and its layer_ends no longer meet another member\'s '
      + 'layers: layer 1 near end is 25 mm from the nearest layer face, layer 2 near end is 25 mm from the nearest layer face; '
      + 'the detail may describe an old build-up of profile "profile-cavity-250"');
  });

  test('a member with a record is not judged', () => {
    expect(findings(corner(), thickerProfiles(PROFILES))).toEqual([]);
  });
});

// A 200 mm wall along the y axis (faces x = -0.1, 0, 0.1) and a member that arrives at it
const WALL = {
  width: 0.2, origin: { x: 0.1, y: 0 },
  assembly: [{ layer: 1, name: 'a', thickness: 0.1 }, { layer: 2, name: 'b', thickness: 0.1 }],
};
const SLAB = { profile_type: 'slab', alignment: 'top-face', width: 1, origin: { x: 0.5, y: 0 }, assembly: [{ layer: 1, name: 's', thickness: 0.2 }] };
const P = { wall: WALL, slab: SLAB };
const at = (x, y, rotation_deg = 0) => ({ offset_x_m: x, offset_y_m: y, rotation_deg });
const planDetail = (arriving, other = {}) => ({
  id: 'd', plane: 'plan',
  members: [
    { role: 'across', profile_id: 'wall', placement: at(0, 0, 90), ...other },
    { role: 'arriving', profile_id: 'wall', placement: at(0, 0), extent: 'forward', ...arriving },
  ],
});
const loose = (d) => looseEnds(d, P)[1].map((e) => [e.layer, e.end, Math.round(e.distance_m * 1e4) / 10]);

describe('looseEnds', () => {
  test('an end within 1 mm of a face meets it; one further off is given its distance', () => {
    expect(loose(planDetail({ layer_ends: [{ layer: 1, near_m: -0.1009 }, { layer: 2, near_m: -0.103 }] }))).toEqual([[2, 'near', 3]]);
  });

  test('a far end is judged only with length_m', () => {
    const ends = [{ layer: 1, far_m: -0.05 }];
    expect(loose(planDetail({ layer_ends: ends }))).toEqual([]);
    expect(loose(planDetail({ layer_ends: ends, length_m: 0.5 }))).toEqual([[1, 'far', 350]]);
  });

  test("a centred member's near end is judged only with length_m", () => {
    const ends = [{ layer: 1, near_m: 0.01 }];
    expect(loose(planDetail({ layer_ends: ends, extent: 'centred' }))).toEqual([]);
    expect(loose(planDetail({ layer_ends: ends, extent: 'centred', length_m: 0.4 }))).toEqual([[1, 'near', 110]]);
  });

  test('a backward member arrives at its origin, which is its near end', () => {
    expect(loose(planDetail({ layer_ends: [{ layer: 1, near_m: 0.1 }], extent: 'backward' }))).toEqual([]);
    expect(loose(planDetail({ layer_ends: [{ layer: 1, near_m: 0.12 }], extent: 'backward' }))).toEqual([[1, 'near', 20]]);
  });

  test('an end with no face square to the member is not judged', () => {
    const ends = [{ layer: 1, near_m: 0.12 }];
    expect(loose(planDetail({ layer_ends: ends }, { placement: at(0, 0, 45) }))).toEqual([]);
    expect(loose(planDetail({ layer_ends: ends }, { placement: at(0, 0, 0) }))).toEqual([]);
  });

  test('a member that is not drawn is not judged, but its faces count', () => {
    expect(loose(planDetail({ layer_ends: [{ layer: 1, near_m: 0.12 }], draw: false }))).toEqual([]);
    expect(loose(planDetail({ layer_ends: [{ layer: 1, near_m: -0.1 }] }, { draw: false }))).toEqual([]);
  });

  test('a placement is resolved through its reference line', () => {
    const d = planDetail({ layer_ends: [{ layer: 1, near_m: -0.1 }], placement: { ...at(0, 0), reference: { x: 'g' } } });
    d.reference_lines = [{ id: 'g', kind: 'grid', axis: 'x', offset_m: 0.05 }];
    expect(loose(d)).toEqual([[1, 'near', 50]]);
  });

  test('in a section a stacked slab runs across the drawing and meets the wall; in plan it is not judged', () => {
    const d = (plane, near_m) => ({
      id: 'd', plane,
      members: [
        { role: 'wall', profile_id: 'wall', placement: at(0, 0) },
        { role: 'floor', profile_id: 'slab', placement: at(0.3, 0), extent: 'forward', length_m: 0.5, layer_ends: [{ layer: 1, near_m }] },
      ],
    });
    expect(loose(d('section', 0.2))).toEqual([]);
    expect(loose(d('section', 0.15))).toEqual([[1, 'near', 50]]);
    expect(loose(d('plan', 0.15))).toEqual([]);
  });

  test('a wall in a section is judged at its near end only, against the faces of a slab', () => {
    const d = (near_m) => ({
      id: 'd', plane: 'section',
      members: [
        { role: 'floor', profile_id: 'slab', placement: at(0, 0) },
        { role: 'wall', profile_id: 'wall', placement: at(0, 0), layer_ends: [{ layer: 1, near_m, far_m: 0.33 }] },
      ],
    });
    expect(loose(d(0.2))).toEqual([]);
    expect(loose(d(0.25))).toEqual([[1, 'near', 50]]);
  });
});
