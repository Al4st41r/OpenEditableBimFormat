/**
 * aiRules.test.js — the browser port of the design-rule tier (ifc-tools/src/oebf/rules.py, #286). The cases follow
 * ifc-tools/tests/test_rules.py: one minimal edit to a copy of the terraced-house example per case. Messages are the
 * Python output for the same edit, so the two tiers stay word for word alike.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { checkRules, drawnFor, pathLength, overlapArea, regionOverlaps } from './aiRules.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FOLDERS = ['paths', 'profiles', 'elements', 'slabs', 'junctions', 'details', 'openings'];

function loadBundle(name) {
  const dir = join(REPO, 'example', name);
  const b = {};
  for (const f of FOLDERS) {
    b[f] = {};
    const d = join(dir, f);
    if (!existsSync(d)) continue;
    for (const file of readdirSync(d).filter((x) => x.endsWith('.json')).sort()) {
      const doc = JSON.parse(readFileSync(join(d, file), 'utf8'));
      if (doc && typeof doc === 'object' && !Array.isArray(doc)) b[f][file.slice(0, -5)] = doc;
    }
  }
  const lib = JSON.parse(readFileSync(join(dir, 'materials', 'library.json'), 'utf8'));
  b.materials = Object.fromEntries(lib.materials.filter((m) => m && m.id).map((m) => [m.id, m]));
  return b;
}

const TERRACED = loadBundle('terraced-house.oebf');
const fresh = () => structuredClone(TERRACED);

/** The problems as check_rules sorts them: by path, code, pointer. */
function run(b) {
  const out = [];
  checkRules(b, (code, path, message, pointer = '') => out.push({ code, path, pointer, message }));
  const key = (p) => [p.path, p.code, p.pointer];
  return out.sort((a, c) => { const x = key(a), y = key(c); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; });
}
const find = (b, code, path) => run(b).filter((p) => p.code === code && (path === undefined || p.path === path));

const SOUTH_OPENING = 'opening-door-south-gf';
const CORNER = 'junction-se-corner';
const DETAIL = 'detail-corner-cavity-butt';
const SOUTH_WALL = 'element-wall-south-gf';
const EAST_WALL = 'element-wall-east-gf';
const OPENING_FILE = `openings/${SOUTH_OPENING}.json`;
const CORNER_FILE = `junctions/${CORNER}.json`;
const DETAIL_FILE = `details/${DETAIL}.json`;

function newProfile(b, pid, fn) {
  const d = structuredClone(b.profiles['profile-cavity-250']);
  d.id = pid;
  if (fn) fn(d);
  b.profiles[pid] = d;
  return pid;
}

describe('the example bundles', () => {
  it.each(['terraced-house.oebf', 'membrane-trial.oebf'])('%s has no rule problems', (name) => {
    expect(run(loadBundle(name))).toEqual([]);
  });

  it('nmb-two-storey gives the same problems as oebf check', () => {
    const expected = [
      ["detail-profile-mismatch", "junctions/junction-balcony-connection-plan-2-ff.json", "/elements/1", "element \"element-wall-clt-2-ff\" uses profile \"profile-nmb-iw-01-a\", whose layers differ from every wall member of detail \"detail-nmb-balcony-connection-plan\" (profile-nmb-ew-01-gf), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-balcony-connection-section-3-ff.json", "/elements/1", "element \"element-wall-clt-3-ff\" uses profile \"profile-nmb-iw-01-a\", whose layers differ from every wall member of detail \"detail-nmb-balcony-connection-section\" (profile-nmb-ew-01-gf), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-core-floor-plan-clt-3-ff.json", "/elements/0", "element \"element-wall-clt-3-ff\" uses profile \"profile-nmb-iw-01-a\", whose layers differ from every wall member of detail \"detail-nmb-core-floor-plan\" (profile-nmb-iw-02-a), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-core-floor-plan-clt-3-ff.json", "/elements/1", "element \"element-wall-clt-3-gf\" uses profile \"profile-nmb-iw-01-a-gf\", whose layers differ from every wall member of detail \"detail-nmb-core-floor-plan\" (profile-nmb-iw-02-a), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-pen-internal-plan-3-ff.json", "/elements/0", "element \"element-wall-clt-3-ff\" uses profile \"profile-nmb-iw-01-a\", whose layers differ from every wall member of detail \"detail-nmb-penetration-internal-slab-plan\" (profile-nmb-iw-03-a, profile-nmb-iw-03-a), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-pen-internal-plan-3-ff.json", "/elements/1", "element \"element-wall-clt-3-gf\" uses profile \"profile-nmb-iw-01-a-gf\", whose layers differ from every wall member of detail \"detail-nmb-penetration-internal-slab-plan\" (profile-nmb-iw-03-a, profile-nmb-iw-03-a), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-roof-rwp-south.json", "/elements/0", "element \"element-parapet-south\" uses profile \"profile-nmb-ew-01-parapet\", whose layers differ from every wall member of detail \"detail-nmb-penetration-roof-rwp-section\" (profile-nmb-ip-03-a), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-roof-rwp-south.json", "/elements/1", "element \"element-wall-south-ff\" uses profile \"profile-nmb-ew-01-ff\", whose layers differ from every wall member of detail \"detail-nmb-penetration-roof-rwp-section\" (profile-nmb-ip-03-a), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-roof-svp-riser.json", "/elements/0", "element \"element-wall-shaft-ff\" uses profile \"profile-nmb-iw-05-a\", whose layers differ from every wall member of detail \"detail-nmb-penetration-roof-svp-section\" (profile-nmb-ip-03-a), so the detail was drawn for a different build-up"],
      ["detail-profile-mismatch", "junctions/junction-roof-svp-riser.json", "/elements/1", "element \"element-wall-shaft-gf\" uses profile \"profile-nmb-iw-05-a\", whose layers differ from every wall member of detail \"detail-nmb-penetration-roof-svp-section\" (profile-nmb-ip-03-a), so the detail was drawn for a different build-up"],
    ].map(([code, path, pointer, message]) => ({ code, path, pointer, message }));
    expect(run(loadBundle('nmb-two-storey.oebf'))).toEqual(expected);
  });
});

describe('openings', () => {
  it('an opening wider than the wall path', () => {
    const b = fresh();
    b.openings[SOUTH_OPENING].width_m = 5.5;
    expect(run(b)).toEqual([{ code: 'opening-too-wide', path: OPENING_FILE, pointer: '/width_m',
      message: 'width_m (5.5) is wider than host element "element-wall-south-gf", whose path is 5.4 m long' }]);
  });

  it('an opening exactly as wide as the wall is allowed', () => {
    const b = fresh();
    Object.assign(b.openings[SOUTH_OPENING], { width_m: 5.4, path_position: 0 });
    expect(run(b)).toEqual([]);
  });

  it('an opening that runs past the end', () => {
    const b = fresh();
    Object.assign(b.openings[SOUTH_OPENING], { path_position: 4.8, width_m: 0.9 });
    expect(run(b)).toEqual([{ code: 'opening-outside-host', path: OPENING_FILE, pointer: '/path_position',
      message: 'the opening runs from 4.8 to 5.7 m along the path, but host element "element-wall-south-gf" runs from 0 to 5.4 m' }]);
  });

  it('an opening with a negative position', () => {
    const b = fresh();
    b.openings[SOUTH_OPENING].path_position = -0.5;
    expect(run(b)).toEqual([{ code: 'opening-outside-host', path: OPENING_FILE, pointer: '/path_position',
      message: 'the opening runs from -0.5 to 0.4 m along the path, but host element "element-wall-south-gf" runs from 0 to 5.4 m' }]);
  });

  const NAME = 'opening-window-south-gf';
  const secondOpening = (b, fields) => {
    b.openings[NAME] = { ...structuredClone(b.openings[SOUTH_OPENING]), id: NAME, ifc_type: 'IfcWindow', ...fields };
  };

  it('an opening wider than the wall once an offset is removed', () => {
    const b = fresh();
    Object.assign(b.elements[SOUTH_WALL], { start_offset: 0.2, end_offset: 0.1 });
    Object.assign(b.openings[SOUTH_OPENING], { path_position: 0.2, width_m: 5.2 });
    expect(find(b, 'opening-too-wide')).toEqual([{ code: 'opening-too-wide', path: OPENING_FILE, pointer: '/width_m',
      message: 'width_m (5.2) is wider than host element "element-wall-south-gf", whose path is 5.4 m long '
        + 'less its start_offset 0.2 and end_offset 0.1, so the wall is 5.1 m long' }]);
  });

  it('an opening in the trimmed start of the wall', () => {
    const b = fresh();
    b.elements[SOUTH_WALL].start_offset = 3.5;
    b.openings[SOUTH_OPENING].path_position = 2.25;
    expect(find(b, 'opening-outside-host')).toEqual([{ code: 'opening-outside-host', path: OPENING_FILE, pointer: '/path_position',
      message: 'the opening runs from 2.25 to 3.15 m along the path, but host element "element-wall-south-gf" runs from 3.5 to 5.4 m '
        + '(path length 5.4 m less start_offset 3.5 and end_offset 0)' }]);
  });

  it('an opening past the trimmed end of the wall', () => {
    const b = fresh();
    b.elements[SOUTH_WALL].end_offset = 0.6;
    b.openings[SOUTH_OPENING].path_position = 4.2;
    expect(find(b, 'opening-outside-host')).toEqual([{ code: 'opening-outside-host', path: OPENING_FILE, pointer: '/path_position',
      message: 'the opening runs from 4.2 to 5.1 m along the path, but host element "element-wall-south-gf" runs from 0 to 4.8 m '
        + '(path length 5.4 m less start_offset 0 and end_offset 0.6)' }]);
  });

  it('a wall extended by a negative offset takes a wider opening', () => {
    const b = fresh();
    Object.assign(b.elements[SOUTH_WALL], { start_offset: -1, end_offset: -1 });
    Object.assign(b.openings[SOUTH_OPENING], { path_position: -0.5, width_m: 6 });
    expect(find(b, 'opening-too-wide')).toEqual([]);
    expect(find(b, 'opening-outside-host')).toEqual([]);
  });

  it('an opening taller than the wall', () => {
    const b = fresh();
    Object.assign(b.openings[SOUTH_OPENING], { sill_height_m: 0.9, height_m: 2.1 });
    expect(find(b, 'opening-too-tall')).toEqual([{ code: 'opening-too-tall', path: OPENING_FILE, pointer: '/height_m',
      message: 'sill_height_m (0.9) + height_m (2.1) puts the top of the opening at 3.0 m, above the 2.7 m height of '
        + 'host element "element-wall-south-gf" (the default, as profile "profile-cavity-250" has no height_limit_m)' }]);
  });

  it('an opening taller than the profile height limit', () => {
    const b = fresh();
    b.profiles['profile-cavity-250'].height_limit_m = 2.05;
    expect(find(b, 'opening-too-tall')).toEqual([{ code: 'opening-too-tall', path: OPENING_FILE, pointer: '/height_m',
      message: 'sill_height_m (0) + height_m (2.1) puts the top of the opening at 2.1 m, above the 2.05 m height of '
        + 'host element "element-wall-south-gf" (profile "profile-cavity-250" height_limit_m)' }]);
  });

  it('an opening reaching the top of the wall is allowed', () => {
    const b = fresh();
    b.profiles['profile-cavity-250'].height_limit_m = 3.0;
    Object.assign(b.openings[SOUTH_OPENING], { sill_height_m: 0.9, height_m: 2.1 });
    expect(find(b, 'opening-too-tall')).toEqual([]);
  });

  it('openings overlapping along the wall and in height', () => {
    const b = fresh();
    secondOpening(b, { path_position: 2.85, width_m: 0.9, sill_height_m: 0.9, height_m: 1.2 });
    expect(find(b, 'opening-overlap')).toEqual([{ code: 'opening-overlap', path: `openings/${NAME}.json`, pointer: '/path_position',
      message: 'overlaps opening "opening-door-south-gf" on host element "element-wall-south-gf" '
        + 'by 0.3 m along the path and 1.2 m in height' }]);
  });

  it('a window above a door does not overlap', () => {
    const b = fresh();
    secondOpening(b, { path_position: 2.25, width_m: 0.9, sill_height_m: 2.1, height_m: 0.5 });
    expect(find(b, 'opening-overlap')).toEqual([]);
  });

  it('openings side by side do not overlap', () => {
    const b = fresh();
    secondOpening(b, { path_position: 3.15, width_m: 0.9, sill_height_m: 0, height_m: 2.1 });
    expect(find(b, 'opening-overlap')).toEqual([]);
  });

  it('an opening on a different path from its host', () => {
    const b = fresh();
    b.openings[SOUTH_OPENING].path_id = 'path-wall-north-gf';
    expect(run(b)).toEqual([{ code: 'opening-path-host', path: OPENING_FILE, pointer: '/path_id',
      message: 'path "path-wall-north-gf" is not the path of host element "element-wall-south-gf" ("path-wall-south-gf"), so the opening is placed along a different line from its wall' }]);
  });

  it('a slab opening outside its slab', () => {
    const b = fresh();
    for (const s of b.paths['path-opening-slab-gf-soil-stack'].segments) { s.start.x += 10; s.end.x += 10; }
    expect(run(b)).toEqual([{ code: 'opening-outside-slab', path: 'openings/opening-slab-gf-soil-stack.json', pointer: '/boundary_path_id',
      message: '4 of the 4 points of boundary path "path-opening-slab-gf-soil-stack" lie outside host slab "slab-gf" (the first at x 14.6, y 7.5)' }]);
  });

  it('a whole JSON coordinate prints as Python prints an int', () => {
    const b = fresh();
    for (const s of b.paths['path-opening-slab-gf-soil-stack'].segments) {
      for (const p of [s.start, s.end]) { p.x = Math.round(p.x * 10); p.y = Math.round(p.y * 10); }
    }
    const [p] = find(b, 'opening-outside-slab');
    expect(p.message).toContain('(the first at x 46, y 75)');
  });
});

describe('openings under a sloping or attached top (#341)', () => {
  // the south wall runs 5.4 m, level at z = 0; its profile has no height_limit_m, so 2.7 m
  const wall = (fields, opening) => {
    const b = fresh();
    Object.assign(b.elements[SOUTH_WALL], fields);
    Object.assign(b.openings[SOUTH_OPENING], { path_position: 0.5, width_m: 1, sill_height_m: 0, height_m: 2.5, ...opening });
    return b;
  };
  const tall = (b) => find(b, 'opening-too-tall');
  const slope = { top: { type: 'plane', height_at_start_m: 2.0, height_at_end_m: 4.0 } };
  const said = (top, height, source) => `sill_height_m (0) + height_m (${top}) puts the top of the opening at ${top} m, `
    + `above the ${height} m height of host element "${SOUTH_WALL}" (${source})`;
  const fromTop = (s) => `its sloping or attached top, ${s} m along the path`;
  const fromProfile = 'the default, as profile "profile-cavity-250" has no height_limit_m';

  const curved = JSON.parse(readFileSync(join(REPO, 'fixtures', 'opening-heights', 'curved-paths.json'), 'utf8'));

  it.each(curved.cases)('curved and unreadable paths (#373): $name', (c) => {
    const { segments, element, opening, extra = {}, expected } = structuredClone(c);
    const b = fresh();
    b.paths['path-wall-south-gf'].segments = segments;
    Object.assign(b.elements[SOUTH_WALL], element);
    Object.assign(b.openings[SOUTH_OPENING], opening);
    for (const [folder, entities] of Object.entries(extra)) Object.assign(b[folder], entities);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(tall(b).map((p) => p.message)).toEqual(expected);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('an opening taller than the top at the low end, not at the high end', () => {
    expect(tall(wall(slope))).toEqual([{ code: 'opening-too-tall', path: OPENING_FILE, pointer: '/height_m',
      message: said(2.5, '2.1852', fromTop('0.5')) }]);
    expect(tall(wall(slope, { path_position: 3.9 }))).toEqual([]);
  });

  it('a top above the profile height allows a taller opening', () => {
    const top = { type: 'plane', height_at_start_m: 3.5, height_at_end_m: 3.5 };
    expect(tall(wall({ top }, { height_m: 3.2 }))).toEqual([]);
  });

  it('a top attached to a slab', () => {
    const b = wall({ top_attach: 'slab-low' });
    b.slabs['slab-low'] = { id: 'slab-low', type: 'Slab', thickness_m: 0.25, elevation_m: 2.45 };
    expect(tall(b).map((p) => p.message)).toEqual([said(2.5, '2.2', fromTop('0.5'))]);
  });

  it('an attachment that is missing leaves the profile height, without output', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(tall(wall({ top_attach: 'slab-none' }))).toEqual([]);
    expect(tall(wall({ top_attach: 'slab-none' }, { height_m: 2.8 })).map((p) => p.message))
      .toEqual([said(2.8, '2.7', fromProfile)]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  const bounded = (z) => ({ type: 'plane', point: { x: 0, y: 0, z }, normal: { x: 0, y: 0, z: 1 } });
  /** A level plane at z over only 0.8 to 1.2 m along the wall. */
  const middle = (b, z) => {
    const s = b.paths['path-wall-south-gf'].segments[0];
    const at = (d, side) => {
      const ux = (s.end.x - s.start.x) / 5.4, uy = (s.end.y - s.start.y) / 5.4;
      return { x: s.start.x + ux * d - uy * side, y: s.start.y + uy * d + ux * side };
    };
    b.elements[SOUTH_WALL].top = { ...bounded(z), boundary: [at(0.8, -1), at(1.2, -1), at(1.2, 1), at(0.8, 1)] };
    return b;
  };

  it('a low plane over only the middle of the opening is found by the middle sample', () => {
    expect(tall(middle(wall({}), 2.3)).map((p) => p.message)).toEqual([said(2.5, '2.3', fromTop('1'))]);
  });

  it('samples no plane covers have the profile height', () => {
    expect(tall(middle(wall({}, { height_m: 2.8 }), 3.5)).map((p) => p.message)).toEqual([said(2.8, '2.7', fromProfile)]);
  });

  it('a sloping path measures from the path at the middle of the opening', () => {
    const b = wall({ top: bounded(3) }, { path_position: 2, height_m: 2.6 });
    const seg = b.paths['path-wall-south-gf'].segments[0];
    seg.end.z = seg.start.z + 1.08;   // rises 0.2 m per metre of plan run
    // 3D length per metre of run is sqrt(1.04); the middle is 2.5 m along it
    const [p] = tall(b);
    expect(p.message).toBe(said(2.6, '2.5097', fromTop('2')));
  });
});

describe('junction details', () => {
  it('a detail with no member of a kind', () => {
    const b = fresh();
    b.elements[EAST_WALL].ifc_type = 'IfcColumn';
    const ps = find(b, 'detail-kind-missing', CORNER_FILE);
    expect(ps.map((p) => p.pointer)).toEqual(['/elements/1']);
    expect(ps[0].message).toBe('detail "detail-corner-cavity-butt" has no column member, so it is not drawn for "element-wall-east-gf" (members: wall, wall)');
  });

  it('a detail drawn for a different build-up', () => {
    const b = fresh();
    b.elements[SOUTH_WALL].profile_id = newProfile(b, 'profile-cavity-275', (d) => { d.assembly[1].thickness = 0.1; });
    expect(find(b, 'detail-profile-mismatch', CORNER_FILE).map((p) => p.pointer)).toEqual(['/elements/0']);
  });

  it('the same layers under another id do not mismatch', () => {
    const b = fresh();
    b.elements[SOUTH_WALL].profile_id = newProfile(b, 'profile-cavity-250-copy');
    expect(find(b, 'detail-profile-mismatch')).toEqual([]);
  });

  it('a junction rule that differs from the detail condition', () => {
    const b = fresh();
    b.junctions[CORNER].rule = 'mitre';
    expect(run(b)).toEqual([{ code: 'detail-rule-mismatch', path: CORNER_FILE, pointer: '/rule',
      message: 'the junction rule is "mitre" but detail "detail-corner-cavity-butt" is drawn for "butt"' }]);
  });
});

describe('stale details (#300)', () => {
  const thicker = (b) => {
    const d = b.profiles['profile-cavity-250'];
    d.assembly[1].thickness = 0.1;
    d.width = 0.315;
    d.origin.x = 0.1575;
  };

  it('the examples record the profiles their details were drawn for', () => {
    for (const name of ['terraced-house.oebf', 'nmb-two-storey.oebf', 'membrane-trial.oebf']) {
      for (const [id, d] of Object.entries(loadBundle(name).details)) {
        expect(d.members.every((m) => 'drawn_for' in m), `${name} ${id}`).toBe(true);
      }
    }
  });

  it('drawnFor gives the width and the across-size of each layer', () => {
    const b = fresh();
    expect(drawnFor(b.profiles['profile-cavity-250'])).toEqual({ width_m: 0.29, layers: [0.102, 0.075, 0.1, 0.013] });
  });

  it('a detail drawn for a thinner wall is stale', () => {
    const b = fresh();
    thicker(b);
    const ps = find(b, 'detail-stale', DETAIL_FILE);
    expect(ps.map((p) => [p.path, p.pointer])).toEqual([[DETAIL_FILE, '/members/0/drawn_for'], [DETAIL_FILE, '/members/1/drawn_for']]);
    const m = ps[0].message;
    expect(m).toContain('member "through-wall" was drawn for profile "profile-cavity-250" 0.29 m wide with layers 102, 75, 100, 13 mm');
    expect(m).toContain('now 0.315 m wide with layers 102, 100, 100, 13 mm');
    expect(m).toContain('detail "detail-corner-cavity-butt"');
    expect(m).toContain('placed at junction-ne-corner, junction-nw-corner, junction-se-corner, junction-sw-corner');
    expect(m).toContain('u_value_W_m2K of "element-wall-east-gf"');
    expect(m).toContain('may also need recalculating');
    expect(find(b, 'detail-profile-mismatch')).toEqual([]);
  });

  it('a restamped detail is no longer stale', () => {
    const b = fresh();
    thicker(b);
    for (const d of Object.values(b.details)) {
      const held = [...d.members, ...(d.geometry?.regions ?? []).map((r) => r.stands_for).filter(Boolean)];
      for (const h of held) h.drawn_for = drawnFor(b.profiles[h.profile_id]);
    }
    expect(find(b, 'detail-stale')).toEqual([]);
  });

  it('a layer added to the profile is stale', () => {
    const b = fresh();
    b.profiles['profile-cavity-250'].assembly.push({ layer: 5, name: 'Lining', material_id: 'mat-gypsum-plaster', thickness: 0.0125, function: 'finish' });
    expect(find(b, 'detail-stale', DETAIL_FILE)).toHaveLength(2);
  });

  it('a section detail off any junction is stale too', () => {
    const b = fresh();
    b.profiles['profile-block-leaf-coursed'].assembly[0].vertices[1].x = 0.14;
    const ps = find(b, 'detail-stale');
    expect(ps).toHaveLength(1);
    expect([ps[0].path, ps[0].pointer]).toEqual(['details/detail-wall-cavity-section.json', '/members/1/drawn_for']);
    expect(ps[0].message).toContain('with layers 100 mm');
    expect(ps[0].message).toContain('with layers 140 mm');
    expect(ps[0].message).toContain('placed at no junction');
  });

  it('a member without a record is not checked', () => {
    const b = fresh();
    thicker(b);
    for (const m of b.details[DETAIL].members) delete m.drawn_for;
    expect(find(b, 'detail-stale', DETAIL_FILE)).toEqual([]);
  });

  it('a layer end on a removed layer', () => {
    const b = fresh();
    b.details[DETAIL].members[0].layer_ends.push({ layer: 7, near_m: 0.1 });
    b.details[DETAIL].members[1].insertion.layer = 9;
    const ps = find(b, 'detail-layer-missing');
    expect(ps.map((p) => p.pointer)).toEqual(['/members/0/layer_ends/4/layer', '/members/1/insertion/layer']);
    expect(ps[0].message).toBe('member "through-wall" layer_ends names layer 7, but profile "profile-cavity-250" has layers 1, 2, 3, 4, so the setting is ignored');
  });

  const standing = (b, more = {}) => {
    const r = b.details[DETAIL].geometry.regions[0];
    r.stands_for = { profile_id: 'profile-cavity-250', layer: 2, drawn_for: drawnFor(b.profiles['profile-cavity-250']), ...more };
    return r;
  };

  it('a region that stands for a layer is stale', () => {
    const b = fresh();
    standing(b);
    thicker(b);
    const ps = find(b, 'detail-stale', DETAIL_FILE);
    expect(ps.map((p) => p.pointer)).toEqual(['/geometry/regions/0/stands_for/drawn_for', '/members/0/drawn_for', '/members/1/drawn_for']);
    expect(ps[0].message).toBe('region 0 (mat-brick-common) stands for layer 2 of profile "profile-cavity-250", drawn when it was '
      + '0.29 m wide with layers 102, 75, 100, 13 mm; the profile is now 0.315 m wide with layers 102, 100, 100, 13 mm, so the region may '
      + 'describe the old build-up (placed at junction-ne-corner, junction-nw-corner, junction-se-corner, junction-sw-corner)');
  });

  it('a region with no record is not checked', () => {
    const b = fresh();
    delete standing(b).stands_for.drawn_for;
    thicker(b);
    expect(find(b, 'detail-stale', DETAIL_FILE)).toHaveLength(2);
  });

  it('a region standing for a layer the profile has not', () => {
    const b = fresh();
    standing(b, { layer: 7 });
    const ps = find(b, 'detail-layer-missing');
    expect(ps.map((p) => [p.pointer, p.message])).toEqual([['/geometry/regions/0/stands_for/layer',
      'region 0 (mat-brick-common) stands for layer 7, but profile "profile-cavity-250" has layers 1, 2, 3, 4']]);
  });

  it('a property worked out for the old build-up is stale, and leaves the member message', () => {
    const b = fresh();
    b.elements[EAST_WALL].property_basis = { u_value_W_m2K: drawnFor(b.profiles['profile-cavity-250']), 'not/a property': { width_m: 1 } };
    expect(find(b, 'property-stale')).toEqual([]);
    thicker(b);
    const ps = find(b, 'property-stale');
    expect(ps.map((p) => [p.path, p.pointer, p.message])).toEqual([[`elements/${EAST_WALL}.json`, '/property_basis/u_value_W_m2K',
      'u_value_W_m2K was worked out for profile "profile-cavity-250" 0.29 m wide with layers 102, 75, 100, 13 mm; the profile is now '
      + '0.315 m wide with layers 102, 100, 100, 13 mm, so the value may need recalculating']]);
    expect(find(b, 'detail-stale', DETAIL_FILE)[0].message).not.toContain(`u_value_W_m2K of "${EAST_WALL}"`);
  });

  it('a property key is escaped in the pointer', () => {
    const b = fresh();
    b.elements[EAST_WALL].properties['a/b~c'] = 1;
    b.elements[EAST_WALL].property_basis = { 'a/b~c': { width_m: 1 } };
    expect(find(b, 'property-stale').map((p) => p.pointer)).toEqual(['/property_basis/a~1b~0c']);
  });
});

describe('membranes', () => {
  const DPC = { layer: 5, name: 'Wall DPC', material_id: 'mat-dpc', thickness: 0.001, function: 'membrane' };
  function addDpcToSouthWall(b) {
    b.elements[SOUTH_WALL].profile_id = newProfile(b, 'profile-cavity-250-dpc', (d) => d.assembly.push({ ...DPC }));
  }

  it('the membrane of a butting element stops at the junction', () => {
    const b = fresh();
    addDpcToSouthWall(b);
    const ps = find(b, 'membrane-discontinuous', CORNER_FILE);
    expect(ps.map((p) => p.pointer)).toEqual(['/elements/0']);
    expect(ps[0].message).toBe('membrane "Wall DPC" (mat-dpc) of "element-wall-south-gf" stops at this junction: no other element here has a layer in mat-dpc and detail "detail-corner-cavity-butt" draws no region in it');
  });

  it('the membrane of an element in the priority runs through', () => {
    const b = fresh();
    addDpcToSouthWall(b);
    b.junctions[CORNER].priority = [SOUTH_WALL];
    expect(find(b, 'membrane-discontinuous', CORNER_FILE)).toEqual([]);
  });

  it('a membrane that continues in another element', () => {
    const b = fresh();
    addDpcToSouthWall(b);
    b.elements[EAST_WALL].profile_id = newProfile(b, 'profile-cavity-250-dpc-east', (d) => d.assembly.push({ ...DPC }));
    expect(find(b, 'membrane-discontinuous', CORNER_FILE)).toEqual([]);
  });

  it('a detail region in the membrane material suppresses it', () => {
    const b = fresh();
    addDpcToSouthWall(b);
    b.details[DETAIL].geometry.regions.push({ material_id: 'mat-dpc', vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 0.001 }] });
    expect(find(b, 'membrane-discontinuous', CORNER_FILE)).toEqual([]);
  });
});

describe('region overlap', () => {
  const square = (x, y, s = 0.04, material = 'mat-mortar-general') => ({ material_id: material,
    vertices: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] });
  const withRegions = (regions, b = fresh()) => { b.details[DETAIL].geometry.regions = regions; return b; };

  it('overlapping regions', () => {
    expect(run(withRegions([square(0, 0), square(0.02, 0.02)]))).toEqual([{ code: 'region-overlap', path: DETAIL_FILE,
      pointer: '/geometry/regions/1', message: 'regions 0 (mat-mortar-general) and 1 (mat-mortar-general) overlap by 400.0 mm²' }]);
  });

  it('regions sharing an edge do not overlap', () => {
    expect(find(withRegions([square(0, 0), square(0.04, 0), square(0, 0.04)]), 'region-overlap')).toEqual([]);
  });

  it('a region wholly inside another is exempt', () => {
    expect(find(withRegions([square(0, 0, 0.1), square(0.02, 0.02, 0.03)]), 'region-overlap')).toEqual([]);
    expect(find(withRegions([square(0.02, 0.02, 0.03), square(0, 0, 0.1)]), 'region-overlap')).toEqual([]);
  });

  it('regions with different priorities are exempt', () => {
    expect(find(withRegions([square(0, 0), { ...square(0.02, 0.02), priority: 1 }]), 'region-overlap')).toEqual([]);
    expect(find(withRegions([{ ...square(0, 0), priority: 2 }, { ...square(0.02, 0.02), priority: 2 }]), 'region-overlap')).toHaveLength(1);
    expect(find(withRegions([{ ...square(0, 0), priority: 0 }, square(0.02, 0.02)]), 'region-overlap')).toHaveLength(1);
  });

  it('a membrane region is exempt', () => {
    const b = fresh();
    const mid = Object.keys(b.materials)[0];
    b.materials[mid].category = 'membrane';
    expect(mid).not.toBe('mat-mortar-general');
    expect(find(withRegions([square(0, 0), square(0.02, 0.02, 0.04, mid)], b), 'region-overlap')).toEqual([]);
  });

  it('parametric vertices use the parameter default', () => {
    const b = fresh();
    const w = { param: 'w', offset: 0.02 };
    b.details[DETAIL].parameters = { w: { default: 0.04, min: 0.01, max: 0.1 } };
    withRegions([square(0, 0), { material_id: 'mat-mortar-general',
      vertices: [{ x: 0.02, y: 0.02 }, { x: w, y: 0.02 }, { x: w, y: w }, { x: 0.02, y: w }] }], b);
    const [hit] = find(b, 'region-overlap');
    expect(hit.message).toContain('400.0 mm²');
  });

  it('parametric vertex scale and offset are applied', () => {
    const b = fresh();
    b.details[DETAIL].parameters = { w: { default: 0.5 } };
    withRegions([square(0, 0), { material_id: 'mat-mortar-general',
      vertices: [{ x: 0, y: 0 }, { x: { param: 'w', offset: 0.1, scale: 2 }, y: 0 }, { x: 0, y: 0.04 }] }], b);
    const [hit] = find(b, 'region-overlap');
    expect(hit.message).toContain('mm²');
    expect(hit.message).not.toContain('1.1');
  });

  it('regionOverlaps gives the pairs and the shared area of one detail', () => {
    const detail = { geometry: { regions: [square(0, 0), square(0.02, 0.02), square(0.5, 0.5)] } };
    const [o] = regionOverlaps(detail, new Set());
    expect(o.i).toBe(0);
    expect(o.j).toBe(1);
    expect(o.area).toBeCloseTo(0.0004, 12);
    expect(regionOverlaps(detail, new Set(['mat-mortar-general']))).toEqual([]);
  });
});

describe('geometry helpers', () => {
  const line = (x0, y0, x1, y1, z0 = 0, z1 = 0) => ({ type: 'line', start: { x: x0, y: y0, z: z0 }, end: { x: x1, y: y1, z: z1 } });

  it('the length of lines, with a rise', () => {
    expect(pathLength({ segments: [line(0, 0, 3, 0), line(3, 0, 3, 4)] })).toBeCloseTo(7);
    expect(pathLength({ segments: [line(0, 0, 3, 0, 0, 4)] })).toBeCloseTo(5);
  });

  it('the length of a semicircle arc either way round', () => {
    expect(pathLength({ segments: [{ type: 'arc', start: { x: 1, y: 0 }, mid: { x: 0, y: 1 }, end: { x: -1, y: 0 } }] })).toBeCloseTo(Math.PI);
    expect(pathLength({ segments: [{ type: 'arc', start: { x: -1, y: 0 }, mid: { x: 0, y: 1 }, end: { x: 1, y: 0 } }] })).toBeCloseTo(Math.PI);
  });

  it('the length of an unreadable segment is null', () => {
    expect(pathLength({ segments: [{ type: 'line', start: { x: 0, y: 0 } }] })).toBeNull();
  });

  const sq = (x, y, s = 1) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

  it('the overlap of offset, disjoint and touching squares', () => {
    expect(overlapArea(sq(0, 0), sq(0.5, 0))).toBeCloseTo(0.5);
    expect(overlapArea(sq(0, 0), sq(0.5, 0.5))).toBeCloseTo(0.25);
    expect(overlapArea(sq(0, 0), sq(2, 0))).toBe(0);
    expect(overlapArea(sq(0, 0), sq(1, 0))).toBeLessThan(1e-12);
  });

  it('the overlap of an L shape and a square', () => {
    const ell = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]].map(([x, y]) => ({ x, y }));
    expect(overlapArea(ell, sq(0.5, 0.5))).toBeCloseTo(0.75);
    expect(overlapArea(ell, sq(1, 1))).toBeLessThan(1e-12);
    expect(overlapArea(ell, sq(0, 0, 2))).toBeCloseTo(3);
  });
});

describe('robustness', () => {
  it('a malformed opening does not throw', () => {
    const b = fresh();
    Object.assign(b.openings[SOUTH_OPENING], { width_m: 'wide', path_position: null });
    expect(find(b, 'opening-too-wide')).toEqual([]);
  });

  it('malformed entities do not throw', () => {
    const b = fresh();
    b.paths['path-wall-south-gf'].segments = [{ type: 'line' }];
    b.details[DETAIL].geometry.regions = [{ vertices: 'nope' }, 7, { material_id: 'm', vertices: Array(3).fill({ x: 'a', y: 1 }) }];
    Object.assign(b.junctions[CORNER], { elements: 'x', priority: 5 });
    delete b.elements[EAST_WALL];   // a file that is not JSON is not loaded
    expect(() => run(b)).not.toThrow();
  });

  it('a rule that throws is skipped and the others still run', () => {
    const b = fresh();
    b.junctions[CORNER].priority = 5;         // set(5) throws in check_membrane_continuity
    b.openings[SOUTH_OPENING].width_m = 5.5;
    expect(run(b).map((p) => p.code)).toEqual(['opening-too-wide']);
  });

  it('imports no three.js, directly or indirectly', () => {
    const seen = new Set();
    const packages = [];
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, from] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\b[^'\n]*from '([^']+)'/gm)) {
        if (from.startsWith('.')) walk(join(dirname(file), from));
        else packages.push(from);
      }
    };
    walk(join(REPO, 'viewer', 'src', 'editor', 'aiRules.js'));
    expect(packages.filter((p) => p.startsWith('three'))).toEqual([]);
  });

  it('every problem is recorded with a literal code', () => {
    const src = readFileSync(join(REPO, 'viewer', 'src', 'editor', 'aiRules.js'), 'utf8');
    const codes = [...src.matchAll(/add\('([a-z-]+)'/g)].map((m) => m[1]).sort();
    expect(codes).toEqual(['detail-kind-missing', 'detail-layer-missing', 'detail-layer-missing', 'detail-profile-mismatch', 'detail-rule-mismatch', 'detail-stale', 'detail-stale', 'membrane-discontinuous',
      'opening-outside-host', 'opening-outside-slab', 'opening-overlap', 'opening-path-host', 'opening-too-tall', 'opening-too-wide',
      'property-stale', 'region-overlap']);
  });
});
