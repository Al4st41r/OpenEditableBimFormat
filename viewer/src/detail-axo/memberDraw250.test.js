// A member as a reference (draw: false), and the NMB floor and roof details without their duplicate regions (#250).
//
// Since #221 the detail 3D draws a stacked slab member, so a detail that also drew the slab's build-up as regions drew
// every layer twice. Each NMB detail now either leaves the build-up to the member (the duplicate regions dropped) or
// keeps its regions and makes the member a reference, which is not drawn. The example bundle is only read.
import { describe, test, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { buildAxoModel } from './detailAxo.js';
import { buildCanvasModel } from '../detail-editor/canvasModel.js';
import { isStackedSlab } from '../detail-editor/memberShapes.js';

const NMB = new URL('../../../example/nmb-two-storey.oebf/', import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, NMB), 'utf8'));
const profiles = new Map(readdirSync(new URL('profiles/', NMB)).filter((f) => f.endsWith('.json')).map((f) => {
  const p = read(`profiles/${f}`);
  return [p.id, p];
}));
const details = readdirSync(new URL('details/', NMB)).filter((f) => f.endsWith('.json')).map((f) => read(`details/${f}`));

const box = (pts) => {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
/** The area two prisms share in the drawing plane (their boxes; every prism compared here is a rectangle), where their w ranges overlap too. */
function shared(a, b) {
  const p = box(a.points), q = box(b.points);
  const dw = Math.min(a.w1, b.w1) - Math.max(a.w0, b.w0);
  if (!(dw > 1e-9)) return 0;
  return Math.max(0, Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0)) * Math.max(0, Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0));
}

// A wall 0.2 m thick along x, centred on y = 0, and a second wall across it.
const wallProfile = {
  id: 'profile-wall', type: 'Profile', width: 0.2, origin: { x: 0.1, y: 0 }, height_limit_m: 2.5,
  assembly: [
    { layer: 1, name: 'outer', material_id: 'mat-a', thickness: 0.1, function: 'finish' },
    { layer: 2, name: 'inner', material_id: 'mat-b', thickness: 0.1, function: 'structure' },
  ],
};
const plan = (draw) => ({
  id: 'detail-p', type: 'Detail', plane: 'plan', datum: { kind: 'storey', reference: 'elevation' },
  members: [
    { role: 'wall', kind: 'wall', profile_id: 'profile-wall', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 }, ...(draw === undefined ? {} : { draw }) },
    { role: 'cross', kind: 'wall', profile_id: 'profile-wall', placement: { offset_x_m: 1, offset_y_m: 0, rotation_deg: 90 } },
  ],
  geometry: { extrusion_m: 2.7, regions: [{ material_id: 'mat-x', vertices: [{ x: -0.5, y: -0.05 }, { x: -0.4, y: -0.05 }, { x: -0.4, y: 0.05 }, { x: -0.5, y: 0.05 }] }] },
});
const wallProfiles = new Map([[wallProfile.id, wallProfile]]);

describe('a member with draw: false (#250)', () => {
  test('gives no prisms in the detail 3D; the other members and the regions are drawn as before', () => {
    const drawn = buildAxoModel(plan(), { profiles: wallProfiles });
    const ref = buildAxoModel(plan(false), { profiles: wallProfiles });
    expect(drawn.prisms.filter((p) => p.role === 'wall').length).toBeGreaterThan(0);
    expect(ref.prisms.filter((p) => p.role === 'wall')).toEqual([]);
    expect(ref.prisms.filter((p) => p.role === 'cross').length).toBe(drawn.prisms.filter((p) => p.role === 'cross').length);
    expect(ref.prisms.filter((p) => p.kind === 'region')).toHaveLength(1);
    expect(buildAxoModel(plan(true), { profiles: wallProfiles }).prisms).toHaveLength(drawn.prisms.length);
  });

  test('still gives a region inside it the wall top, as a drawn member does (#266)', () => {
    const tops = new Map([['wall', { elementId: 'e', heightM: 2.4 }]]);
    const top = (draw) => buildAxoModel(plan(draw), { profiles: wallProfiles, memberTops: tops }).prisms.find((p) => p.kind === 'region').w1;
    expect(top(false)).toBeCloseTo(2.4, 9);
    expect(top(false)).toBe(top(undefined));
  });

  test('is outlined only in the 2D drawing: its layers are marked reference, and are still selectable', () => {
    const m = buildCanvasModel(plan(false), { profiles: { 'profile-wall': wallProfile }, materials: {} });
    const wall = m.primitives.filter((p) => p.ref.type === 'member' && p.ref.role === 'wall');
    expect(wall.length).toBe(2);
    expect(wall.every((p) => p.reference === true)).toBe(true);
    expect(m.primitives.filter((p) => p.ref.role === 'cross').every((p) => !p.reference)).toBe(true);
  });
});

describe('the NMB details with a slab or roof member (#250)', () => {
  const withSlab = details.filter((d) => d.members.some((m) => isStackedSlab(profiles.get(m.profile_id))));
  const slabOf = (d) => d.members.find((m) => isStackedSlab(profiles.get(m.profile_id)));

  test('there are 22 of them: 19 sections and 3 plans', () => {
    expect(withSlab).toHaveLength(22);
    expect(withSlab.filter((d) => d.plane === 'plan')).toHaveLength(3);
  });

  test('no region of a slab layer\'s material overlaps that layer: each layer is drawn once', () => {
    for (const d of withSlab) {
      const model = buildAxoModel(d, { profiles });
      const slab = model.prisms.filter((p) => p.kind === 'member' && p.role === slabOf(d).role);
      const regions = model.prisms.filter((p) => p.kind === 'region');
      for (const s of slab) {
        const twins = regions.filter((r) => r.materialId === s.materialId && shared(s, r) > 1e-6);
        expect(twins.map((r) => r.role), `${d.id}: ${s.materialId}`).toEqual([]);
      }
    }
  });

  test('a section whose member draws the floor build-up draws each profile layer once, from the wall face', () => {
    const d = details.find((x) => x.id === 'detail-nmb-ew-slab-edge-section');
    const profile = profiles.get('profile-nmb-fl-01');
    const model = buildAxoModel(d, { profiles });
    const floor = model.prisms.filter((p) => p.role === 'floor');
    // one prism per layer of the profile, eight in all, the two lining boards included
    expect(floor.map((p) => p.materialId)).toEqual(profile.assembly.map((l) => l.material_id));
    // the strip starts at the face of the wall (the external wall's inner face, x = 0.293), not inside the wall
    for (const p of floor) expect(box(p.points).x0).toBeCloseTo(0.293, 9);
    // and no region draws the floor finish, screedboard, insulation, matting, CLT or lining any more
    const layerMaterials = new Set(profile.assembly.map((l) => l.material_id));
    const floorRegions = (d.geometry.regions ?? []).filter((r) => layerMaterials.has(r.material_id));
    expect(floorRegions).toEqual([]);
  });

  test('a section that keeps its regions (the floor both sides of the wall) makes the member a reference: not drawn', () => {
    const d = details.find((x) => x.id === 'detail-nmb-core-floor-section');
    expect(slabOf(d).draw).toBe(false);
    const model = buildAxoModel(d, { profiles });
    expect(model.prisms.filter((p) => p.role === 'floor')).toEqual([]);
    expect(model.prisms.filter((p) => p.kind === 'region' && p.materialId === 'mat-nmb-clt')).toHaveLength(2);
  });
});
