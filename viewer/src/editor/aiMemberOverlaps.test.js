import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memberOverlaps, checkMemberOverlaps } from './aiMemberOverlaps.js';

// A two-band wall 0.2 m thick and 1 m high, centred on its origin: outer x -0.1..0, inner x 0..0.1, y 0..1
const WALL = {
  id: 'p-wall', width: 0.2, height: 1.0, origin: { x: 0.1, y: 0 },
  assembly: [
    { layer: 1, name: 'outer', type: 'band', thickness: 0.1, material_id: 'm1', function: 'structure' },
    { layer: 2, name: 'inner', type: 'band', thickness: 0.1, material_id: 'm2', function: 'structure' },
  ],
};
// The same with a membrane between the bands: outer x -0.1..0, membrane 0..0.002, inner 0.002..0.102
const WALL_M = {
  id: 'p-wall-m', width: 0.202, height: 1.0, origin: { x: 0.1, y: 0 },
  assembly: [
    { layer: 1, name: 'outer', type: 'band', thickness: 0.1, material_id: 'm1', function: 'structure' },
    { layer: 2, name: 'dpm', type: 'band', thickness: 0.002, material_id: 'mem', function: 'membrane' },
    { layer: 3, name: 'inner', type: 'band', thickness: 0.1, material_id: 'm2', function: 'structure' },
  ],
};
const PROFILES = { 'p-wall': WALL, 'p-wall-m': WALL_M };
const MEMBRANE = new Set(['mem']);

const rect = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const member = (extra = {}) => ({ role: 'wall', kind: 'wall', profile_id: 'p-wall', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 }, ...extra });
const detail = (regions, members = [member()], extra = {}) => ({
  id: 'd', type: 'Detail', plane: 'section', members, geometry: { extrusion_m: 1, regions }, ...extra,
});
const region = (vertices, material_id = 'm3', extra = {}) => ({ material_id, vertices, ...extra });
const run = (d) => memberOverlaps(d, PROFILES, MEMBRANE);

describe('memberOverlaps', () => {
  test('a region half across a layer overlaps it', () => {
    const r = run(detail([region(rect(-0.15, 0.4, -0.05, 0.6))]));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ region: 0, role: 'wall', layer: 1, name: 'outer', profile: 'p-wall' });
    expect(r[0].area).toBeCloseTo(0.05 * 0.2, 12);
  });

  test('a region over two layers gives one entry per layer, in layer order', () => {
    const r = run(detail([region(rect(-0.05, 0.4, 0.15, 0.6))]));
    expect(r.map((o) => o.layer)).toEqual([1, 2]);
    expect(r[0].area).toBeCloseTo(0.05 * 0.2, 12);
    expect(r[1].area).toBeCloseTo(0.1 * 0.2, 12);
  });

  test('a region wholly inside the member is an item drawn in its layer', () => {
    expect(run(detail([region(rect(-0.08, 0.4, -0.02, 0.6))]))).toEqual([]);
    // inside the member but over both layers
    expect(run(detail([region(rect(-0.05, 0.4, 0.05, 0.6))]))).toEqual([]);
  });

  test('a region wholly inside two members together is exempt (a bracket where they meet)', () => {
    const second = member({ role: 'wall-2', placement: { offset_x_m: 0.2, offset_y_m: 0, rotation_deg: 0 } });   // x 0.1..0.3
    expect(run(detail([region(rect(0.05, 0.4, 0.15, 0.6))], [member(), second]))).toEqual([]);
    // reaching out of both, it overlaps each
    const r = run(detail([region(rect(0.05, 0.4, 0.15, 1.2))], [member(), second]));
    expect(r.map((o) => `${o.role}:${o.layer}`)).toEqual(['wall:2', 'wall-2:1']);
  });

  test('a membrane region is exempt', () => {
    expect(run(detail([region(rect(-0.15, 0.4, -0.05, 0.6), 'mem')]))).toEqual([]);
  });

  test('the part of a membrane layer is exempt, the other layers are not', () => {
    const d = detail([region(rect(-0.05, 0.4, 0.05, 1.2))], [member({ profile_id: 'p-wall-m' })]);
    expect(run(d).map((o) => o.name)).toEqual(['outer', 'inner']);
  });

  test('the part of a layer in the region\'s own material is exempt: the region continues it', () => {
    expect(run(detail([region(rect(-0.15, 0.4, -0.05, 0.6), 'm1')]))).toEqual([]);
    // over both layers in m1: only the inner layer counts
    const r = run(detail([region(rect(-0.05, 0.4, 0.05, 1.2), 'm1')]));
    expect(r.map((o) => o.layer)).toEqual([2]);
  });

  test('a region with a priority other than 0 has said which solid owns the area', () => {
    expect(run(detail([region(rect(-0.15, 0.4, -0.05, 0.6), 'm3', { priority: 1 })]))).toEqual([]);
    expect(run(detail([region(rect(-0.15, 0.4, -0.05, 0.6), 'm3', { priority: -1 })]))).toEqual([]);
    expect(run(detail([region(rect(-0.15, 0.4, -0.05, 0.6), 'm3', { priority: 0 })]))).toHaveLength(1);
  });

  test('a reference member (draw: false) is not checked', () => {
    expect(run(detail([region(rect(-0.15, 0.4, -0.05, 0.6))], [member({ draw: false })]))).toEqual([]);
  });

  test('a region that crosses the member is exempt: through it, or across its drawn end', () => {
    expect(run(detail([region(rect(-0.15, 0.4, 0.15, 0.6))]))).toEqual([]);   // a pipe through the wall
    expect(run(detail([region(rect(-0.15, 0.9, 0.15, 1.1))]))).toEqual([]);   // a coping across its top
    // across one layer only, not the whole member: it fires
    expect(run(detail([region(rect(-0.15, 0.4, 0.05, 0.6))])).map((o) => o.layer)).toEqual([1, 2]);
    // the member wholly inside the region is not crossing it
    expect(run(detail([region(rect(-0.15, -0.1, 0.15, 1.1))])).map((o) => o.layer)).toEqual([1, 2]);
  });

  test('parametric vertices take their defaults', () => {
    const x0 = { param: 'w', offset: -0.25, scale: 1 };   // -0.25 + 0.1 = -0.15
    const x1 = { param: 'w', offset: -0.15, scale: 1 };   // -0.05
    const d = detail([region([{ x: x0, y: 0.4 }, { x: x1, y: 0.4 }, { x: x1, y: 0.6 }, { x: x0, y: 0.6 }])], [member()],
      { parameters: { w: { default: 0.1 } } });
    const r = run(d);
    expect(r).toHaveLength(1);
    expect(r[0].area).toBeCloseTo(0.05 * 0.2, 12);
  });

  test('a shared edge is not an overlap', () => {
    expect(run(detail([region(rect(-0.3, 0.4, -0.1, 0.6))]))).toEqual([]);
  });

  test('a detail with no members or no regions gives nothing', () => {
    expect(run(detail([region(rect(-0.15, 0.4, -0.05, 0.6))], []))).toEqual([]);
    expect(run(detail([]))).toEqual([]);
    expect(run(null)).toEqual([]);
  });
});

describe('checkMemberOverlaps', () => {
  const materials = { m1: {}, m2: {}, m3: {}, mem: { category: 'membrane' } };
  const collect = (b) => {
    const out = [];
    checkMemberOverlaps(b, (code, p, message, pointer) => out.push({ code, path: p, message, pointer }));
    return out;
  };

  test('one warning per region and member, naming the layers', () => {
    const b = { details: { d: detail([region(rect(-0.3, 0.0, -0.2, 0.1)), region(rect(-0.15, 0.4, -0.05, 0.6)), region(rect(-0.05, 0.4, 0.15, 0.6))]) }, profiles: PROFILES, materials };
    expect(collect(b)).toEqual([
      { code: 'region-member-overlap', path: 'details/d.json', pointer: '/geometry/regions/1', message: 'region 1 (m3) overlaps layer 1 "outer" of member "wall" (profile "p-wall") by 10000.0 mm²' },
      { code: 'region-member-overlap', path: 'details/d.json', pointer: '/geometry/regions/2', message: 'region 2 (m3) overlaps layers 1 "outer", 2 "inner" of member "wall" (profile "p-wall") by 30000.0 mm²' },
    ]);
  });

  test('membrane materials come from the library; malformed details are skipped', () => {
    const b = {
      details: { d: detail([region(rect(-0.15, 0.4, -0.05, 0.6), 'mem')]), bad: { members: 'x', geometry: { regions: 3 } }, worse: 7 },
      profiles: PROFILES, materials,
    };
    expect(collect(b)).toEqual([]);
    expect(collect({})).toEqual([]);
  });
});

// ── the example bundles ──────────────────────────────────────────────────────

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../example');

function exampleWarnings(name) {
  const dir = path.join(EXAMPLES, `${name}.oebf`);
  const folder = (f) => Object.fromEntries(fs.readdirSync(path.join(dir, f)).filter((n) => n.endsWith('.json'))
    .map((n) => JSON.parse(fs.readFileSync(path.join(dir, f, n), 'utf8'))).map((d) => [d.id, d]));
  const materials = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, 'materials/library.json'), 'utf8')).materials.map((m) => [m.id, m]));
  const out = [];
  checkMemberOverlaps({ details: folder('details'), profiles: folder('profiles'), materials }, (code, p, message) => {
    const m = message.match(/^region (\d+) \(([^)]+)\) overlaps .* of member "([^"]+)" .* by ([\d.]+) mm²$/);
    out.push(`${p.replace(/^details\/detail-(nmb-)?/, '').replace(/\.json$/, '')} r${m[1]} ${m[2].replace(/^mat-(nmb-)?/, '')} x ${m[3]} ${m[4]}`);
  });
  return out;
}

describe('the example bundles (#294)', () => {
  test('terraced-house and membrane-trial: no region overlaps a member layer', () => {
    expect(exampleWarnings('terraced-house')).toEqual([]);
    expect(exampleWarnings('membrane-trial')).toEqual([]);
  });

  // Drafting questions in the NMB details, left for the author (see the #294 report): regions drawn over the members
  // added in #250 rather than cut back to them. Region, material, member, overlap in mm².
  test('nmb-two-storey: the overlaps left', () => {
    expect(exampleWarnings('nmb-two-storey')).toEqual([
      'balcony-connection-plan r5 full-fill-insulation x through-wall 83400.0',
      'balcony-connection-section r7 full-fill-insulation x through-wall 9520.0',
      'balcony-door-plan r2 window-frame x through-wall 48000.0',
      'balcony-door-plan r5 balcony-connection x through-wall 10000.0',
      'balcony-door-plan r6 balcony-connection x through-wall 10000.0',
      'balcony-door-section r7 full-fill-insulation x through-wall 9520.0',
      'core-floor-plan r2 steel-bracket x core-wall 1020.0',
      'core-floor-plan r2 steel-bracket x floor 1020.0',
      'core-floor-plan r3 steel-bracket x core-wall 1020.0',
      'core-floor-plan r3 steel-bracket x floor 1020.0',
      'ew-column-plan r4 full-fill-insulation x through-wall 1242.0',
      'ew-column-section r5 full-fill-insulation x through-wall 9660.0',
      'ew-corner-butt r0 cavity-barrier-vertical x through-wall 14448.0',
      'ew-slab-edge-plan r1 full-fill-insulation x through-wall 83400.0',
      'ew-slab-edge-section r3 full-fill-insulation x through-wall 9520.0',
      'ew-window-plan r3 full-fill-insulation x through-wall 83400.0',
      'ew-window-section r3 full-fill-insulation x through-wall 9520.0',
      'gs-clt-wall-section r2 upstand-masonry x wall 4000.0',
      'gs-clt-wall-section r3 wall-lining-board x wall 49800.0',
      'gs-clt-wall-section r4 acoustic-strip x wall 340.0',
      'gs-clt-wall-section r12 wall-lining-board x wall 49800.0',
      'gs-clt-wall-section r13 acoustic-strip x wall 340.0',
      'gs-external-wall-section r0 upstand-masonry x through-wall 13680.0',
      'gs-external-wall-section r1 closed-cell-insulation x through-wall 44496.0',
      'gs-external-wall-section r10 concrete x through-wall 25344.0',
      'gs-glulam-column-section r2 upstand-masonry x wall 6400.0',
      'penetration-facade-cavity-closed-section r0 pipe x penetration 87300.0',
      'penetration-facade-cavity-closed-section r2 cavity-barrier-window x penetration 4620.0',
      'penetration-facade-fire-collar-section r0 pipe x penetration 72750.0',
      'penetration-facade-fire-duct-section r0 fire-rated-duct x penetration 87300.0',
      'penetration-facade-fire-duct-section r2 firestop-wrap x penetration 5820.0',
      'penetration-internal-slab-plan r2 ablative-batt x wall 2900.0',
      'penetration-shaft-section r2 gap-sealer x floor 240.0',
      'roof-core-section r0 roof-buildup x core-wall 18550.0',
      'roof-core-section r5 cavity-barrier-horizontal x facade 9800.0',
      'roof-core-section r9 roof-green x facade 51150.0',
      'roof-core-section r10 roof-gravel x facade 23900.0',
      'roof-external-wall-section r8 full-fill-insulation x external-wall 27600.0',
    ]);
  });
});
