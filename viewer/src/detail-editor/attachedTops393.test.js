/**
 * #393: the detail workspace resolves `top_attach` (#305) as the model does (detail/loadDetails.js), so a wall whose
 * top comes from an attachment is cut there too, and nothing of the resolved top reaches the bundle.
 */
import { describe, test, expect } from 'vitest';
import { loadDetailContext, saveDetail } from './detailStore.js';
import { makeMemoryAdapter } from './testUtils.js';
import { junctionForDetail, memberTops } from '../detail/memberTops.js';
import { loadDetails } from '../detail/loadDetails.js';
import { signedArea } from '../detail/regionGeometry.js';
import { buildAxoModel } from '../detail-axo/detailAxo.js';

const EAST = 'element-wall-east-gf';
const NORTH = 'element-wall-north-gf';
const CORNER = 'detail-corner-cavity-butt';
// four junctions use the corner detail: the workspace's stepper chooses one
const NE = 'junction-ne-corner';
// elevation 1.0, 0.2 thick: the underside is at 0.8, below the walls' 1 m
const SLAB = { id: 'slab-over', type: 'Slab', boundary_path_id: 'path-over', thickness_m: 0.2, elevation_m: 1.0 };

async function patch(adapter, rel, change) {
  await adapter.writeJson(rel, { ...(await adapter.readJson(rel)), ...change });
}

/** The example with `slab` written and the given elements' tops attached. */
async function bundle(attach, slab = SLAB) {
  const adapter = await makeMemoryAdapter();
  await adapter.writeJson(`slabs/${slab.id}.json`, slab);
  for (const [id, top_attach] of Object.entries(attach)) await patch(adapter, `elements/${id}.json`, { top_attach });
  return adapter;
}

/** The junctions with the model's placed detail geometry, as the viewer loads them. */
async function placed(adapter) {
  const readJson = (rel) => adapter.readJson(rel);
  const model = await readJson('model.json');
  const junctions = await Promise.all(model.junctions.map((id) => readJson(`junctions/${id}.json`)));
  const grids = await Promise.all(model.grids.map((id) => readJson(`grids/${id}.json`)));
  await loadDetails({ readJson, model, junctions, grids });
  return junctions;
}

const volumeOfMesh = ({ vertices, faces }) => Math.abs(faces.reduce((sum, { indices }) => {
  const [a, ...rest] = indices.map((i) => vertices[i]);
  for (let i = 0; i + 1 < rest.length; i++) {
    const b = rest[i], c = rest[i + 1];
    sum += (a.x * (b.y * c.z - b.z * c.y) - a.y * (b.x * c.z - b.z * c.x) + a.z * (b.x * c.y - b.y * c.x)) / 6;
  }
  return sum;
}, 0));

/** The workspace's 3D regions for a detail at its junction. */
function workspaceRegions(ctx, detailId, junctionId = null) {
  const doc = ctx.details.find((d) => d.id === detailId);
  const { tops, mitres } = memberTops(doc, junctionForDetail(detailId, ctx.junctions, junctionId), ctx);
  return buildAxoModel(doc, { profiles: ctx.profiles, memberTops: tops, mitres }).prisms.filter((p) => p.kind === 'region');
}

describe('loadDetailContext resolves attached tops (#393)', () => {
  test('a wall gets the underside as its top, keeps its own top beside it, and one with no top_attach gets none', async () => {
    const adapter = await bundle({ [EAST]: SLAB.id, [NORTH]: SLAB.id });
    const own = { type: 'plane', height_at_start_m: 2.4, height_at_end_m: 2.4 };
    await patch(adapter, `elements/${NORTH}.json`, { top: own });
    const ctx = await loadDetailContext(adapter);
    const under = { type: 'plane', point: { x: 0, y: 0, z: 0.8 }, normal: { x: 0, y: 0, z: 1 } };
    expect(ctx.elements[EAST].top).toEqual(under);
    expect(ctx.elements[EAST].top_attach).toBe(SLAB.id);
    expect(ctx.elements[NORTH].top).toEqual([own, under]);
    expect(ctx.elements['element-wall-south-gf']).not.toHaveProperty('top');
    expect(ctx.survey.elements.find((e) => e.id === EAST).top_attach).toBe(SLAB.id);
    expect(ctx.warnings).toEqual([]);
  });

  test('a plan detail draws its members and regions up to the underside, as the model does', async () => {
    const adapter = await bundle({ [EAST]: SLAB.id, [NORTH]: SLAB.id });
    const ctx = await loadDetailContext(adapter);
    const doc = ctx.details.find((d) => d.id === CORNER);
    const { tops } = memberTops(doc, junctionForDetail(CORNER, ctx.junctions, NE), ctx);
    expect([...tops.values()]).toHaveLength(doc.members.length);
    for (const t of tops.values()) expect(t.heightM).toBeCloseTo(0.8, 9);

    const regions = workspaceRegions(ctx, CORNER, NE);
    const geometry = (await placed(adapter)).find((j) => j.id === NE).detailGeometry;
    expect(Math.max(...geometry.vertices.map((v) => v.z))).toBeCloseTo(0.8, 9);
    expect(Math.max(...regions.map((p) => p.w1))).toBeCloseTo(0.8, 9);
    expect(regions.reduce((s, p) => s + Math.abs(signedArea(p.points)) * (p.w1 - p.w0), 0)).toBeCloseTo(volumeOfMesh(geometry), 9);
  });

  test('a section under a sloping roof slab cuts the wall on the slope, as the model does', async () => {
    const roof = { ...SLAB, edge_slopes_deg: [30, null, 30, null] };
    const adapter = await bundle({ [NORTH]: roof.id }, roof);
    // eaves over the north wall's outer face (y = 8.645) and the south wall's
    const c = [[-1, -0.145], [6.4, -0.145], [6.4, 8.645], [-1, 8.645]].map(([x, y]) => ({ x, y, z: 0 }));
    await adapter.writeJson('paths/path-over.json', { id: 'path-over', type: 'Path', closed: true, segments: c.map((p, i) => ({ type: 'line', start: p, end: c[(i + 1) % 4] })) });
    await adapter.writeJson('details/detail-attached-section.json', {
      id: 'detail-attached-section', type: 'Detail', plane: 'section', datum: { kind: 'storey', reference: 'elevation' },
      members: [{ role: 'wall', kind: 'wall', profile_id: 'profile-cavity-250', placement: { offset_x_m: 0, offset_y_m: 0, rotation_deg: 0 } }],
      geometry: { extrusion_m: 1, regions: [{ material_id: 'mat-brick-common', vertices: [{ x: -0.1, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 2 }, { x: -0.1, y: 2 }] }] },
    });
    await patch(adapter, 'model.json', { details: ['detail-attached-section'] });
    await patch(adapter, 'junctions/junction-ne-corner.json', { detail_id: 'detail-attached-section', elements: [NORTH], priority: [NORTH] });

    const ctx = await loadDetailContext(adapter);
    const doc = ctx.details[0];
    const { tops, warnings } = memberTops(doc, junctionForDetail(doc.id, ctx.junctions), ctx);
    expect(warnings).toEqual([]);
    const slope = Math.tan(Math.PI / 6);
    const steepest = tops.get('wall').lines.reduce((a, b) => (a.c0 < b.c0 ? a : b));
    expect(steepest.c0).toBeCloseTo(0.8 + 0.145 * slope, 8);
    expect(Math.abs(steepest.c1)).toBeCloseTo(slope, 8);

    // the region runs level along w, so its volume in the model is its cut area times extrusion_m
    const regions = workspaceRegions(ctx, doc.id);
    const geometry = (await placed(adapter)).find((j) => j.detail_id === doc.id).detailGeometry;
    const top = Math.max(...geometry.vertices.map((v) => v.z));
    expect(top).toBeLessThan(1);
    expect(Math.max(...regions.flatMap((p) => p.points.map((q) => q.y)))).toBeCloseTo(top, 8);
    expect(regions.reduce((s, p) => s + Math.abs(signedArea(p.points)) * (p.w1 - p.w0), 0)).toBeCloseTo(volumeOfMesh(geometry), 8);
  });

  test('a missing attachment target is a warning, and the context still loads', async () => {
    const ctx = await loadDetailContext(await bundle({ [EAST]: 'slab-nowhere' }));
    expect(ctx.elements[EAST]).not.toHaveProperty('top');
    expect(ctx.warnings).toHaveLength(1);
    expect(ctx.warnings[0]).toMatch(/element-wall-east-gf.*slab-nowhere/);
    expect(ctx.details.length).toBeGreaterThan(0);
  });

  test('the resolved top is never written back to the bundle', async () => {
    const adapter = await bundle({ [EAST]: SLAB.id, [NORTH]: SLAB.id });
    const read = () => Promise.all([EAST, NORTH].map((id) => adapter.readRaw(`elements/${id}.json`)));
    const before = await read();
    const ctx = await loadDetailContext(adapter);
    expect(ctx.elements[EAST]).toHaveProperty('top');
    await saveDetail(adapter, ctx.details.find((d) => d.id === CORNER));
    const after = await read();
    expect(after).toEqual(before);
    for (const text of after) expect(JSON.parse(text)).not.toHaveProperty('top');
  });
});
