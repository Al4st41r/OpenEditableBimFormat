import { describe, test, expect } from 'vitest';
import { loadDetailContext } from './detailStore.js';
import { suggestLocation } from './junctionAssign.js';
import { buildBuildingReference } from './buildingReference.js';
import { buildPanelModel } from './panelModel.js';
import { makeMemoryAdapter, exampleDetail } from './testUtils.js';

/** The example house with a wall stacked on the south wall and a floor slab, both on a new first floor. */
async function twoStoreys() {
  const a = await makeMemoryAdapter();
  const model = await a.readJson('model.json');
  model.hierarchy.children[0].children[0].children.push({ type: 'Storey', id: 'storey-ff', elevation: 3, children: [] });
  model.elements.push('element-wall-south-ff');
  model.slabs.push('slab-ff');
  model.junctions.push('junction-stack', 'junction-floor');
  await a.writeJson('model.json', model);

  const profile = await a.readJson('profiles/profile-cavity-250.json');
  await a.writeJson('profiles/profile-cavity-250.json', { ...profile, height_limit_m: 2.7 });

  const wall = await a.readJson('elements/element-wall-south-gf.json');
  const path = await a.readJson(`paths/${wall.path_id}.json`);
  await a.writeJson('elements/element-wall-south-ff.json', { ...wall, id: 'element-wall-south-ff', path_id: 'path-wall-south-ff', parent_group_id: 'storey-ff' });
  const up = (p) => ({ ...p, z: 3 });
  await a.writeJson('paths/path-wall-south-ff.json', {
    ...path, id: 'path-wall-south-ff', segments: path.segments.map((s) => ({ ...s, start: up(s.start), end: up(s.end) })),
  });

  await a.writeJson('slabs/slab-ff.json', { id: 'slab-ff', type: 'Slab', ifc_type: 'IfcSlab', boundary_path_id: 'path-slab-ff', thickness_m: 0.2, elevation_m: 3, parent_group_id: 'storey-ff' });
  const c = [[0, 0], [5.4, 0], [5.4, 8.5], [0, 8.5], [0, 0]].map(([x, y]) => ({ x, y, z: 3 }));
  await a.writeJson('paths/path-slab-ff.json', { id: 'path-slab-ff', type: 'Path', closed: true, segments: c.slice(1).map((end, i) => ({ type: 'line', start: c[i], end })) });

  const junction = (id, elements) => ({ id, type: 'Junction', elements, rule: 'butt', priority: [elements[0]] });
  await a.writeJson('junctions/junction-stack.json', junction('junction-stack', ['element-wall-south-gf', 'element-wall-south-ff']));
  await a.writeJson('junctions/junction-floor.json', junction('junction-floor', ['element-wall-south-ff', 'slab-ff']));
  return loadDetailContext(a);
}

const junctionOf = (ctx, id) => ctx.junctions.find((j) => j.id === id);

describe('section junctions without a location', () => {
  test('the context carries elements and slabs for the survey', async () => {
    const ctx = await twoStoreys();
    expect(ctx.warnings).toEqual([]);
    expect(ctx.survey.elements.find((e) => e.id === 'slab-ff')).toMatchObject({ ifc_type: 'IfcSlab', elevation_m: 3, thickness_m: 0.2, boundary_path_id: 'path-slab-ff' });
    expect(ctx.survey.profiles['profile-cavity-250']).toEqual({ width: 0.29, height: 2.7 });
  });

  test('stacked walls are suggested at the top of the lower wall', async () => {
    const ctx = await twoStoreys();
    const s = suggestLocation(junctionOf(ctx, 'junction-stack'), ctx);
    expect(s.level_id).toBe('storey-ff');
    expect(s.level_offset_m).toBeCloseTo(-0.3, 6);
  });

  test('a wall on an upper-storey slab is suggested at the slab top', async () => {
    const ctx = await twoStoreys();
    expect(suggestLocation(junctionOf(ctx, 'junction-floor'), ctx)).toMatchObject({ level_id: 'storey-ff', level_offset_m: 0 });
  });

  test('the plan thumbnail shows both on the first floor at their heights', async () => {
    const ctx = await twoStoreys();
    const r = buildBuildingReference({
      detailId: 'none', junctions: ctx.junctions, elementPaths: ctx.elementPaths, elements: ctx.elements,
      grids: ctx.grids, levels: ctx.levels, levelId: 'storey-ff', survey: ctx.survey,
    });
    const at = Object.fromEntries(r.markers.map((m) => [m.id, m.z]));
    expect(at).toEqual({ 'junction-stack': 2.7, 'junction-floor': 3 });
    expect(r.unplaced).toEqual([]);
  });

  test('the panel suggests the level and knows the slab', async () => {
    const ctx = await twoStoreys();
    const doc = exampleDetail();
    const junctions = ctx.junctions.map((j) => (j.id === 'junction-floor' ? { ...j, detail_id: doc.id } : j));
    const pm = buildPanelModel({ ...ctx, junctions, doc, selection: null, validation: [], dirty: false, canUndo: false, canRedo: false });
    expect(pm.usage.junctions.find((j) => j.id === 'junction-floor').warnings.join(' ')).not.toMatch(/not found/);
    const stack = [...pm.usage.candidates, ...pm.usage.others].find((j) => j.id === 'junction-stack');
    expect(JSON.stringify(stack)).toContain('storey-ff');
  });
});
