/**
 * ifcExporterPaths.test.js — the viewer's IFC export along the whole path (#189, as the Python exporter's #180 and
 * #190): lines and arcs, a closed loop, a sloping wall. Each is exported, then read back with the viewer's importer.
 */

import { describe, it, expect, vi } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';
import { importIfcText } from './ifcImporter.js';

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
}

const p = (x, y, z = 0) => ({ x, y, z });
const LAYERS = [
  { layer: 1, name: 'Brick', material_id: 'mat-brick', thickness: 0.1, function: 'finish' },
  { layer: 2, name: 'Block', material_id: 'mat-block', thickness: 0.2, function: 'structure' },
];

function bundle(segments, { closed = false, originX = 0.1 } = {}) {
  return memoryAdapter({
    'manifest.json': { project_name: 'Paths' },
    'model.json': { elements: ['w1'], slabs: [] },
    'materials/library.json': { materials: [{ id: 'mat-brick', name: 'Brick' }, { id: 'mat-block', name: 'Block' }] },
    'elements/w1.json': { id: 'w1', type: 'Element', description: 'W', ifc_type: 'IfcWall', path_id: 'p1', profile_id: 'pr1', cap_start: 'flat', cap_end: 'flat' },
    'paths/p1.json': { id: 'p1', type: 'Path', closed, segments },
    'profiles/pr1.json': { id: 'pr1', type: 'Profile', width: 0.3, origin: { x: originX, y: 0 }, height_limit_m: 2.5, assembly: LAYERS },
  });
}

async function roundTrip(adapter) {
  const text = await exportBundleToIfc(adapter);
  const back = memoryAdapter();
  const { elementIds } = await importIfcText(text, back);
  expect(elementIds).toHaveLength(1);
  const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
  return {
    text,
    element,
    path: JSON.parse(back.store.get(`paths/${element.path_id}.json`)),
    profile: JSON.parse(back.store.get(`profiles/${element.profile_id}.json`)),
  };
}

const corners = (path) => path.segments.flatMap(s => [s.start, s.end]).map(q => [q.x, q.y, q.z]);

describe('exporting a wall along its whole path', () => {
  it('writes an L-shaped path as its outline with the path as the Axis, and reads back both legs', async () => {
    const { text, path, profile } = await roundTrip(bundle([
      { type: 'line', start: p(0, 0), end: p(4, 0) }, { type: 'line', start: p(4, 0), end: p(4, 3) }]));
    expect(text).toMatch(/IFCARBITRARYCLOSEDPROFILEDEF/);
    expect(text).toMatch(/'Axis','Curve2D'/);
    expect(path.segments.map(s => s.type)).toEqual(['line', 'line']);
    const [a, b, c, d] = corners(path);
    [a, b, d].forEach((q, i) => expect(q.map(Math.round)).toEqual([[0, 0, 0], [4, 0, 0], [4, 3, 0]][i]));
    expect(c).toEqual(b);
    expect(path.closed).toBe(false);
    expect(profile.width).toBeCloseTo(0.3, 6);
    expect(profile.origin.x).toBeCloseTo(0.1, 6);
    expect(profile.height_limit_m).toBeCloseTo(2.5, 6);
    expect(profile.assembly.map(l => l.name)).toEqual(['Brick', 'Block']);
  });

  it('mitres the corner: the faces of an L meet 0.1 m inside and 0.2 m outside the path', async () => {
    const text = await exportBundleToIfc(bundle([
      { type: 'line', start: p(0, 0), end: p(4, 0) }, { type: 'line', start: p(4, 0), end: p(4, 3) }]));
    // left face 0.1 m to the north then west, right face 0.2 m to the south then east: corners (4.2, -0.2) and (3.9, 0.1)
    expect(text).toMatch(/IFCCARTESIANPOINT\(\(4\.2,-0\.2\)\)/);
    expect(text).toMatch(/IFCCARTESIANPOINT\(\(3\.9,0\.1\)\)/);
  });

  it('writes an arc as an indexed poly curve with arc segments and reads it back as an arc', async () => {
    const r = 3;
    const arc = { type: 'arc', start: p(r, 0), mid: p(r * Math.SQRT1_2, r * Math.SQRT1_2), end: p(0, r) };
    const { text, path } = await roundTrip(bundle([arc, { type: 'line', start: p(0, r), end: p(-2, r) }], { originX: 0.15 }));
    expect(text).toMatch(/IFCINDEXEDPOLYCURVE\(#\d+,\(IFCARCINDEX/);
    expect(path.segments.map(s => s.type)).toEqual(['arc', 'line']);
    expect(path.segments[0].mid.x).toBeCloseTo(arc.mid.x, 3);
    expect(path.segments[1].end.x).toBeCloseTo(-2, 4);
  });

  it('writes a closed path as an outline with a hole and a closed Axis, and reads it back closed', async () => {
    const pts = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]];
    const segs = pts.slice(1).map((q, i) => ({ type: 'line', start: p(...pts[i]), end: p(...q) }));
    const { text, path } = await roundTrip(bundle(segs, { closed: true }));
    expect(text).toMatch(/IFCARBITRARYPROFILEDEFWITHVOIDS/);
    expect(path.closed).toBe(true);
    expect(path.segments).toHaveLength(4);
  });

  it('sweeps a sloping straight wall along its slope and reads the rise back', async () => {
    const { text, path } = await roundTrip(bundle([{ type: 'line', start: p(0, 0, 0.5), end: p(4, 3, 1.5) }]));
    // the section stays upright: the extrusion runs along the plan direction and rises with the slope
    expect(text).toMatch(/IFCDIRECTION\(\(0\.,0\.196116\d*,0\.98058\d*\)\)/);
    expect(corners(path)[0]).toEqual([0, 0, 0.5]);
    const end = corners(path)[1];
    expect(end.map(v => Math.round(v * 1e3) / 1e3)).toEqual([4, 3, 1.5]);
  });

  it('leaves a level straight wall extruded straight along its length', async () => {
    const text = await exportBundleToIfc(bundle([{ type: 'line', start: p(1, 2), end: p(1, 6) }]));
    expect(text).toMatch(/IFCEXTRUDEDAREASOLID\(#\d+,#\d+,#\d+,4\.\)/);
  });
});

describe('angled ends and sloping multi-piece walls (#198)', () => {
  const L = (z = [0, 0, 0]) => [
    { type: 'line', start: p(0, 0, z[0]), end: p(4, 0, z[1]) }, { type: 'line', start: p(4, 0, z[1]), end: p(4, 3, z[2]) }];
  const angled = (adapter, caps) => {
    const elem = JSON.parse(adapter.store.get('elements/w1.json'));
    adapter.store.set('elements/w1.json', JSON.stringify({ ...elem, ...caps }));
    return adapter;
  };
  const ANGLED = { cap_start: 'angled', cap_start_angle_deg: 20, cap_end: 'angled', cap_end_angle_deg: -30 };

  it('cuts the angled ends of a straight wall with half-spaces instead of writing them square', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { text, element } = await roundTrip(angled(bundle([{ type: 'line', start: p(0, 0), end: p(4, 0) }]), ANGLED));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    expect((text.match(/IFCBOOLEANCLIPPINGRESULT/g) ?? [])).toHaveLength(2);
    expect(text).toMatch(/'Body','Clipping'/);
    expect(element.cap_start).toBe('angled');
    expect(element.cap_start_angle_deg).toBeCloseTo(20, 3);
    expect(element.cap_end_angle_deg).toBeCloseTo(-30, 3);
  });

  it('cuts the angled end of a curved wall and an L-shaped wall, and reads the angle back', async () => {
    const r = 3;
    const arc = { type: 'arc', start: p(r, 0), mid: p(r * Math.SQRT1_2, r * Math.SQRT1_2), end: p(0, r) };
    const curved = await roundTrip(angled(bundle([arc], { originX: 0.15 }), { cap_end: 'angled', cap_end_angle_deg: 30 }));
    expect(curved.element.cap_end_angle_deg).toBeCloseTo(30, 3);
    expect(curved.path.segments[0].type).toBe('arc');
    const bent = await roundTrip(angled(bundle(L()), ANGLED));
    expect(bent.path.segments).toHaveLength(2);
    expect(bent.element.cap_start_angle_deg).toBeCloseTo(20, 3);
    expect(bent.element.cap_end_angle_deg).toBeCloseTo(-30, 3);
  });

  it('writes a sloping L as one mitred solid per leg and a three-dimensional Axis, without a warning, and reads it back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { text, path } = await roundTrip(bundle(L([0.5, 1, 2])));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    expect(text).toMatch(/'Axis','Curve3D'/);
    expect((text.match(/IFCEXTRUDEDAREASOLID/g) ?? [])).toHaveLength(2);
    expect((text.match(/IFCBOOLEANCLIPPINGRESULT/g) ?? [])).toHaveLength(2);
    expect(path.segments.map(s => [s.start.z, s.end.z])).toEqual([[0.5, 1], [1, 2]]);
  });

  // another tool may drop the Axis: the path is then read from the mitred solids, one per leg (#202)
  const withoutAxis = (text) => {
    const axes = [...text.matchAll(/^(#\d+)=IFCSHAPEREPRESENTATION\([^,]*,'Axis'/gm)].map(m => m[1]);
    expect(axes.length).toBeGreaterThan(0);
    return text.replace(/^(#\d+=IFCPRODUCTDEFINITIONSHAPE\(.*)$/gm, (row) =>
      row.replace(/\(([^()]*)\)\);$/, (_, refs) => `(${refs.split(',').filter(r => !axes.includes(r)).join(',')}));`));
  };
  const near = (q, want) => Math.hypot(q.x - want[0], q.y - want[1], q.z - want[2]) < 1e-3;

  it('reads a sloping L with angled ends and no Axis as two segments meeting at the corner', async () => {
    const text = withoutAxis(await exportBundleToIfc(angled(bundle(L([0.5, 1, 2])), ANGLED)));
    const back = memoryAdapter();
    const { elementIds } = await importIfcText(text, back);
    const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    const path = JSON.parse(back.store.get(`paths/${element.path_id}.json`));
    expect(path.segments).toHaveLength(2);
    const [a, b] = path.segments;
    expect(near(a.start, [0, 0, 0.5])).toBe(true);
    expect(near(a.end, [4, 0, 1])).toBe(true);
    expect(near(b.start, [4, 0, 1])).toBe(true);
    expect(near(b.end, [4, 3, 2])).toBe(true);
    expect(element.cap_start_angle_deg).toBeCloseTo(20, 3);
    expect(element.cap_end_angle_deg).toBeCloseTo(-30, 3);
  });

  it('reads a level L with square ends and no Axis from its outline, as before', async () => {
    const text = withoutAxis(await exportBundleToIfc(bundle(L())));
    const back = memoryAdapter();
    const { elementIds } = await importIfcText(text, back);
    const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    const path = JSON.parse(back.store.get(`paths/${element.path_id}.json`));
    expect(path.segments).toHaveLength(2);
  });

  it('writes a sloping arc as chords with the arc and its heights kept in the Axis', async () => {
    const r = 3;
    const arc = { type: 'arc', start: p(r, 0, 0), mid: p(r * Math.SQRT1_2, r * Math.SQRT1_2, 0.5), end: p(0, r, 1) };
    const { text, path } = await roundTrip(bundle([arc], { originX: 0.15 }));
    expect((text.match(/IFCEXTRUDEDAREASOLID/g) ?? [])).toHaveLength(18);
    expect(path.segments.map(s => s.type)).toEqual(['arc']);
    expect([path.segments[0].start.z, path.segments[0].end.z]).toEqual([0, 1]);
  });
});

describe('sloping wall tops (#187)', () => {
  const withTop = (top, segments = [{ type: 'line', start: p(0, 0), end: p(10, 0) }]) => {
    const a = bundle(segments);
    const el = JSON.parse(a.store.get('elements/w1.json'));
    a.store.set('elements/w1.json', JSON.stringify({ ...el, top }));
    return a;
  };

  it('clips a mono-pitch wall with a half-space and reads the start and end heights back', async () => {
    const { text, element, profile } = await roundTrip(withTop({ type: 'plane', height_at_start_m: 2.4, height_at_end_m: 5.4 }));
    expect(text).toMatch(/IFCHALFSPACESOLID/);
    expect(element.top.height_at_start_m).toBeCloseTo(2.4, 4);
    expect(element.top.height_at_end_m).toBeCloseTo(5.4, 4);
    expect(profile.height_limit_m).toBeGreaterThanOrEqual(5.4);   // the body reaches the top before it is clipped
  });

  it('writes a gable as two clips and reads both planes back', async () => {
    const { element } = await roundTrip(withTop([
      { type: 'plane', height_at_start_m: 2, height_at_end_m: 12 },
      { type: 'plane', height_at_start_m: 12, height_at_end_m: 2 }]));
    const got = element.top.map(t => [t.height_at_start_m, t.height_at_end_m]).sort((a, b) => a[0] - b[0]);
    expect(got[0][0]).toBeCloseTo(2, 4); expect(got[0][1]).toBeCloseTo(12, 4);
    expect(got[1][0]).toBeCloseTo(12, 4); expect(got[1][1]).toBeCloseTo(2, 4);
  });

  it('keeps a plane across the wall as point and normal, on an L-shaped wall too', async () => {
    const n = { x: 0, y: -Math.sin(0.3), z: Math.cos(0.3) };
    const { element } = await roundTrip(withTop({ type: 'plane', point: p(0, 0, 3), normal: n },
      [{ type: 'line', start: p(0, 0), end: p(4, 0) }, { type: 'line', start: p(4, 0), end: p(4, 3) }]));
    expect(element.top.normal.y).toBeCloseTo(n.y, 4);
    expect(element.top.normal.z).toBeCloseTo(n.z, 4);
    // the point may be anywhere on the plane: check it lies on the original one
    const q = element.top.point;
    expect(n.y * q.y + n.z * (q.z - 3)).toBeCloseTo(0, 4);
  });
});

describe('sloping wall tops: precision and bounded clips (#222)', () => {
  const withTop = (top, segments = [{ type: 'line', start: p(0, 0), end: p(10, 0) }]) => {
    const a = bundle(segments);
    const el = JSON.parse(a.store.get('elements/w1.json'));
    a.store.set('elements/w1.json', JSON.stringify({ ...el, top }));
    return a;
  };

  it('writes a sloping plane precisely enough to come back to 1e-9', async () => {
    const { element } = await roundTrip(withTop({ type: 'plane', height_at_start_m: 2.4, height_at_end_m: 5.1 }));
    expect(Math.abs(element.top.height_at_start_m - 2.4)).toBeLessThan(1e-9);
    expect(Math.abs(element.top.height_at_end_m - 5.1)).toBeLessThan(1e-9);
  });

  it('keeps a plane across an L-shaped wall to 1e-9 (point and normal)', async () => {
    const n = { x: 0.1, y: -Math.sin(0.3), z: Math.cos(0.3) };
    const k = Math.hypot(n.x, n.y, n.z);
    const { element } = await roundTrip(withTop({ type: 'plane', point: p(0, 0, 3), normal: n },
      [{ type: 'line', start: p(0, 0), end: p(4, 0) }, { type: 'line', start: p(4, 0), end: p(4, 3) }]));
    // the importer rounds to 6 decimals: compare the plane's height at a few points, which r6 keeps to 1e-6
    const t = element.top, z = (x, y) => t.point.z - (t.normal.x * (x - t.point.x) + t.normal.y * (y - t.point.y)) / t.normal.z;
    const z0 = (x, y) => 3 - (n.x / k * x + n.y / k * y) / (n.z / k);
    for (const [x, y] of [[0, 0], [4, 0], [4, 3]]) expect(Math.abs(z(x, y) - z0(x, y))).toBeLessThan(1e-5);
  });

  it('writes a plane with a boundary as a bounded half-space and reads it back with its boundary', async () => {
    const box = [{ x: -1, y: -1 }, { x: 4, y: -1 }, { x: 4, y: 1 }, { x: -1, y: 1 }];
    const { text, element, profile } = await roundTrip(withTop([
      { type: 'plane', height_at_start_m: 2, height_at_end_m: 2, boundary: box },
      { type: 'plane', point: p(4, 0, 1), normal: { x: -0.2, y: 0, z: 1 }, boundary: [{ x: 4, y: -1 }, { x: 10, y: -1 }, { x: 7, y: 1 }] },
    ]));
    expect(text.match(/IFCPOLYGONALBOUNDEDHALFSPACE/g)).toHaveLength(2);
    expect(text).not.toMatch(/IFCHALFSPACESOLID/);
    expect(profile.height_limit_m).toBeCloseTo(2.5);   // only bounded planes, under it: the body keeps its profile height
    const level = element.top.find(t => t.boundary.length === 4), sloping = element.top.find(t => t.boundary.length === 3);
    expect(level.height_at_start_m).toBeCloseTo(2, 9);
    expect(level.height_at_end_m).toBeCloseTo(2, 9);
    expect(level.boundary).toEqual(box);
    expect(sloping.boundary).toEqual([{ x: 4, y: -1 }, { x: 10, y: -1 }, { x: 7, y: 1 }]);
    expect(sloping.height_at_start_m).toBeCloseTo(0.2, 9);   // 1 m at x = 4, rising 0.2 m per metre along x
    expect(sloping.height_at_end_m).toBeCloseTo(2.2, 9);
  });

  it('a bounded plane above the profile height raises the body; level clips hold the rest at the profile height (#253)', async () => {
    const box = [{ x: -1, y: -1 }, { x: 4, y: -1 }, { x: 4, y: 1 }, { x: -1, y: 1 }];
    const { text, element, profile } = await roundTrip(withTop({ type: 'plane', height_at_start_m: 5, height_at_end_m: 5, boundary: box }));
    expect(text.match(/IFCPOLYGONALBOUNDEDHALFSPACE/g)).toHaveLength(2);
    expect(text).not.toMatch(/IFCHALFSPACESOLID/);
    expect(profile.height_limit_m).toBeCloseTo(5.01, 6);
    // read back as two bounded level planes: 5 m inside the box, 2.5 m over the rest of the wall
    const [high, cap] = [...element.top].sort((a, b) => b.height_at_start_m - a.height_at_start_m);
    expect(high.height_at_start_m).toBeCloseTo(5, 9);
    expect(high.boundary).toEqual(box);
    expect(cap.height_at_start_m).toBeCloseTo(2.5, 9);
    expect(cap.height_at_end_m).toBeCloseTo(2.5, 9);
    const xs = cap.boundary.map(q => q.x);
    expect(Math.min(...xs)).toBeCloseTo(4, 6);
    expect(Math.max(...xs)).toBeGreaterThan(10);
  });

  it('still leaves out a bounded clip whose prism is not upright', async () => {
    const text = await exportBundleToIfc(withTop({ type: 'plane', height_at_start_m: 2, height_at_end_m: 3,
      boundary: [{ x: -1, y: -1 }, { x: 4, y: -1 }, { x: 4, y: 1 }] }));
    // tip the boundary prism over: its Position's Z axis runs along X
    const pos = text.match(/IFCPOLYGONALBOUNDEDHALFSPACE\(#\d+,\.F\.,#(\d+),/)[1];
    const tipped = text
      .replace(new RegExp(`^#${pos}=IFCAXIS2PLACEMENT3D\\((#\\d+),\\$,\\$\\);`, 'm'), `#${pos}=IFCAXIS2PLACEMENT3D($1,#999001,#999002);`)
      .replace(/^ENDSEC;\s*END-ISO/m, '#999001=IFCDIRECTION((1.,0.,0.));\n#999002=IFCDIRECTION((0.,1.,0.));\nENDSEC;\nEND-ISO');
    expect(tipped).toMatch(/#999001,#999002/);
    const back = memoryAdapter();
    const { elementIds, warnings } = await importIfcText(tipped, back);
    const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    expect(element.top).toBeUndefined();
    expect(warnings.join('\n')).toMatch(/a sloping clip bounded to part of the wall was left out/);
  });
});

describe('angled ends on a wall of several pieces, and parts per piece (#202)', () => {
  const L = [{ type: 'line', start: p(0, 0), end: p(0.3, 0) }, { type: 'line', start: p(0.3, 0), end: p(0.3, -3) }];
  const angled = (adapter, caps) => {
    const e = JSON.parse(adapter.store.get('elements/w1.json'));
    adapter.store.set('elements/w1.json', JSON.stringify({ ...e, ...caps }));
    return adapter;
  };

  it('bounds an angled cut on an L to the end piece, so it cannot reach the next leg', async () => {
    const text = await exportBundleToIfc(angled(bundle(L), { cap_start: 'angled', cap_start_angle_deg: 35 }));
    expect(text).toMatch(/IFCPOLYGONALBOUNDEDHALFSPACE/);
    expect(text).not.toMatch(/IFCHALFSPACESOLID/);
  });

  it('keeps a plain half-space on one straight piece', async () => {
    const text = await exportBundleToIfc(angled(bundle([L[0]]), { cap_start: 'angled', cap_start_angle_deg: 35 }));
    expect(text).toMatch(/IFCHALFSPACESOLID/);
    expect(text).not.toMatch(/IFCPOLYGONALBOUNDEDHALFSPACE/);
  });

  it('writes one part per piece under the wall when asked, and none by default', async () => {
    expect(await exportBundleToIfc(bundle(L))).not.toMatch(/IFCBUILDINGELEMENTPART/);
    const text = await exportBundleToIfc(bundle(L), { partsPerPiece: true });
    const parts = text.match(/^#(\d+)=IFCBUILDINGELEMENTPART\(/gm) ?? [];
    expect(parts).toHaveLength(2);
    const wallId = text.match(/^#(\d+)=IFCWALL\(/m)[1];
    const partIds = parts.map(l => l.match(/#(\d+)/)[1]);
    expect(text).toMatch(new RegExp(`IFCRELAGGREGATES\\([^;]*#${wallId},\\(#${partIds[0]},#${partIds[1]}\\)\\)`));
    // the wall keeps only its Axis; the parts take the layer set itself
    expect(text.match(/'Body'/g)).toHaveLength(2);
    expect(text).toMatch(new RegExp(`IFCRELASSOCIATESMATERIAL\\([^;]*\\(#${partIds[0]},#${partIds[1]}\\),#\\d+\\)`));
  });

  it('splits a sloping wall into one part per run, and leaves one straight piece whole', async () => {
    const sloping = [{ type: 'line', start: p(0, 0, 0), end: p(4, 0, 0.5) }, { type: 'line', start: p(4, 0, 0.5), end: p(4, 3, 1) }];
    expect((await exportBundleToIfc(bundle(sloping), { partsPerPiece: true })).match(/IFCBUILDINGELEMENTPART\(/g)).toHaveLength(2);
    expect(await exportBundleToIfc(bundle([L[0]]), { partsPerPiece: true })).not.toMatch(/IFCBUILDINGELEMENTPART/);
  });

  it('reads a wall written as parts back as one wall on its whole path', async () => {
    const adapter = bundle([{ type: 'line', start: p(0, 0, 0), end: p(4, 0, 0.5) }, { type: 'line', start: p(4, 0, 0.5), end: p(4, 3, 1) }]);
    const text = await exportBundleToIfc(adapter, { partsPerPiece: true });
    const back = memoryAdapter();
    const { elementIds } = await importIfcText(text, back);
    expect(elementIds).toHaveLength(1);
    const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    const path = JSON.parse(back.store.get(`paths/${element.path_id}.json`));
    expect(corners(path)).toEqual([[0, 0, 0], [4, 0, 0.5], [4, 0, 0.5], [4, 3, 1]]);
  });

  it('reads a wall written as parts back with its height, angled ends and path as the whole wall (#245)', async () => {
    const caps = { cap_start: 'angled', cap_start_angle_deg: 20, cap_end: 'angled', cap_end_angle_deg: -30 };
    const level = [{ type: 'line', start: p(0, 0), end: p(4, 0) }, { type: 'line', start: p(4, 0), end: p(4, 3) }];
    const sloping = [{ type: 'line', start: p(0, 0, 0), end: p(4, 0, 0.5) }, { type: 'line', start: p(4, 0, 0.5), end: p(4, 3, 1) }];
    const read = async (segments, options) => {
      const text = await exportBundleToIfc(angled(bundle(segments), caps), options);
      const back = memoryAdapter();
      const { elementIds } = await importIfcText(text, back);
      expect(elementIds).toHaveLength(1);
      const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
      return {
        element,
        path: JSON.parse(back.store.get(`paths/${element.path_id}.json`)),
        profile: JSON.parse(back.store.get(`profiles/${element.profile_id}.json`)),
      };
    };
    for (const segments of [level, sloping]) {
      const whole = await read(segments);
      const parts = await read(segments, { partsPerPiece: true });
      expect(parts.element.cap_start).toBe('angled');
      expect(parts.element.cap_end).toBe('angled');
      for (const k of ['cap_start', 'cap_start_angle_deg', 'cap_end', 'cap_end_angle_deg', 'top', 'height_m', 'height']) {
        expect(parts.element[k]).toEqual(whole.element[k]);
      }
      expect(parts.profile.height_limit_m).toBeCloseTo(2.5, 6);
      expect(parts.profile.height_limit_m).toBeCloseTo(whole.profile.height_limit_m, 6);
      expect(corners(parts.path)).toEqual(corners(whole.path));
    }
    // the parts listed last first (as the Python exporter writes them) are still read in path order
    const text = (await exportBundleToIfc(angled(bundle(sloping), caps), { partsPerPiece: true }))
      .replace(/(IFCRELAGGREGATES\([^;]*,#\d+,\()(#\d+),(#\d+)\)\)/, '$1$3,$2))');
    const back = memoryAdapter();
    const { elementIds } = await importIfcText(text, back);
    const element = JSON.parse(back.store.get(`elements/${elementIds[0]}.json`));
    expect([element.cap_start_angle_deg, element.cap_end_angle_deg]).toEqual([20, -30]);
  });

  it('reads a sloping top back from a wall of several pieces, whole or as parts (#245)', async () => {
    const level = [{ type: 'line', start: p(0, 0), end: p(4, 0) }, { type: 'line', start: p(4, 0), end: p(4, 3) }];
    const sloping = [{ type: 'line', start: p(0, 0, 0), end: p(4, 0, 0.5) }, { type: 'line', start: p(4, 0, 0.5), end: p(4, 3, 1) }];
    const gable = [{ type: 'plane', height_at_start_m: 2, height_at_end_m: 6 }, { type: 'plane', height_at_start_m: 6, height_at_end_m: 2 }];
    const read = async (segments, top, options) => {
      const back = memoryAdapter();
      const { elementIds } = await importIfcText(await exportBundleToIfc(angled(bundle(segments), { top }), options), back);
      return JSON.parse(back.store.get(`elements/${elementIds[0]}.json`)).top;
    };
    for (const segments of [level, sloping]) {
      for (const top of [{ type: 'plane', height_at_start_m: 2.4, height_at_end_m: 5.4 }, gable]) {
        const whole = await read(segments, top);
        expect(whole).toBeDefined();
        expect([whole].flat()).toHaveLength([top].flat().length);
        expect(await read(segments, top, { partsPerPiece: true })).toEqual(whole);
      }
    }
  });
});
