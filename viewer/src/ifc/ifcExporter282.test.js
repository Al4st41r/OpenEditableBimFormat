/**
 * ifcExporter282.test.js — the browser IFC exporter's gaps against the Python exporter (#282): junction property
 * sets, the OEBF_Bundle set, wall openings, objects (doors, windows, arrays) and IFC material names from the mapping.
 */

import { describe, it, expect, vi } from 'vitest';
import { exportBundleToIfc, junctionProperties, bundleExtensions, pointAlong, symbolParts } from './ifcExporter.js';
import { materialName } from './ifcPsets.js';
import { parseStep } from './stepParser.js';

function memoryAdapter(files = {}, raw = null) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  const adapter = {
    async readJson(p) {
      if (!store.has(p)) throw new Error(`Missing: ${p}`);
      return JSON.parse(store.get(p));
    },
  };
  if (raw) adapter.readRaw = async p => { if (!(p in raw)) throw new Error(`Missing: ${p}`); return raw[p]; };
  return adapter;
}

const line = (x0, x1) => ({ type: 'line', start: { x: x0, y: 0, z: 0 }, end: { x: x1, y: 0, z: 0 } });
const square = {
  id: 'p-slab', type: 'Path', closed: true,
  segments: [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y], i, a) => {
    const [qx, qy] = a[(i + 1) % a.length];
    return { type: 'line', start: { x, y, z: 0 }, end: { x: qx, y: qy, z: 0 } };
  }),
};

const BASE = {
  'manifest.json': { project_name: 'T282' },
  'materials/library.json': { materials: [
    { id: 'mat-brick', name: 'Brick' }, { id: 'mat-timber', name: 'Timber' },
    { id: 'mat-concrete', name: 'Concrete' }, { id: 'mat-dpm', name: 'DPM', category: 'membrane' }] },
  'elements/w1.json': { id: 'w1', type: 'Element', description: 'Wall', ifc_type: 'IfcWall', path_id: 'p-wall', profile_id: 'pr1' },
  'elements/w2.json': { id: 'w2', type: 'Element', description: 'Wall 2', ifc_type: 'IfcWall', path_id: 'p-wall', profile_id: 'pr1' },
  'paths/p-wall.json': { id: 'p-wall', type: 'Path', segments: [line(0, 6)] },
  'profiles/pr1.json': { id: 'pr1', type: 'Profile', assembly: [
    { layer: 1, name: 'Outer leaf', material_id: 'mat-brick', thickness: 0.1, function: 'structure' },
    { layer: 2, name: 'Sheet', material_id: 'mat-dpm', thickness: 0.002 }] },
};

function bundle(extra = {}, model = {}, raw = null) {
  return memoryAdapter({ ...BASE, 'model.json': { elements: ['w1'], ...model }, ...extra }, raw);
}

/** Entities plus each IFCPROPERTYSINGLEVALUE's raw typed value, e.g. "IFCREAL(0.)". */
function parse(text) {
  const ents = parseStep(text);
  const raws = new Map();
  for (const m of text.matchAll(/^#(\d+)=IFCPROPERTYSINGLEVALUE\('((?:[^']|'')*)',\$,(.*),\$\);$/gm)) raws.set(+m[1], m[3]);
  return { text, ents, raws };
}
const ofType = ({ ents }, type) => [...ents].filter(([, e]) => e.type === type).map(([id, e]) => ({ id, ...e }));

/** { pset name: { prop: raw value } } for one product (or the project) id. */
function psetsFor(p, productId) {
  const out = {};
  for (const rel of ofType(p, 'IFCRELDEFINESBYPROPERTIES')) {
    if (!rel.attrs[4].some(r => r.id === productId)) continue;
    const pset = p.ents.get(rel.attrs[5].id);
    out[pset.attrs[2]] = Object.fromEntries(pset.attrs[4].map(r => [p.ents.get(r.id).attrs[0], p.raws.get(r.id)]));
  }
  return out;
}

/** The product carrying OEBF_Element OebfId = id (and Instance n when given). */
function productByOebfId(p, oebfId, instance = null) {
  const hits = [];
  for (const rel of ofType(p, 'IFCRELDEFINESBYPROPERTIES')) {
    const pset = p.ents.get(rel.attrs[5].id);
    if (pset.attrs[2] !== 'OEBF_Element') continue;
    const props = Object.fromEntries(pset.attrs[4].map(r => [p.ents.get(r.id).attrs[0], p.raws.get(r.id)]));
    if (props.OebfId !== `IFCTEXT('${oebfId}')` && props.OebfId !== `IFCLABEL('${oebfId}')` && props.OebfId !== `IFCIDENTIFIER('${oebfId}')`) continue;
    if (instance !== null && props.Instance !== `IFCINTEGER(${instance})`) continue;
    hits.push(rel.attrs[4][0].id);
  }
  return hits[0] ?? null;
}

const contained = p => new Set(ofType(p, 'IFCRELCONTAINEDINSPATIALSTRUCTURE').flatMap(r => r.attrs[4].map(x => x.id)));

describe('junction property sets (#282)', () => {
  const junction = {
    id: 'j1', type: 'Junction', elements: ['w1', 'w2'], rule: 'mitre', priority: ['w1', 'w2'], detail_id: 'd1',
    detail_mirrored: true, detail_overrides: { cavity_m: 0.1, lap: 0 },
    location: { grid_id: 'g1', axes: ['A', '1'], level_id: 'L0', level_offset_m: 0 },
  };

  it('writes OEBF_Junction_<id> on every exported member with typed properties', async () => {
    const p = parse(await exportBundleToIfc(bundle({ 'junctions/j1.json': junction },
      { elements: ['w1', 'w2'], junctions: ['j1'] })));
    for (const oebfId of ['w1', 'w2']) {
      const set = psetsFor(p, productByOebfId(p, oebfId)).OEBF_Junction_j1;
      expect(set.JunctionId).toMatch(/'j1'\)$/);
      expect(set.Rule).toMatch(/'mitre'\)$/);
      expect(set.Priority).toMatch(/'w1,w2'\)$/);
      expect(set.Elements).toMatch(/'w1,w2'\)$/);
      expect(set.DetailId).toMatch(/'d1'\)$/);
      expect(set.Mirrored).toBe('IFCBOOLEAN(.T.)');
      expect(set.Override_cavity_m).toBe('IFCREAL(0.1)');
      expect(set.Override_lap).toBe('IFCREAL(0.)');
    }
  });

  it('writes LevelOffsetM as IFCREAL even when it is 0', () => {
    const { props, reals } = junctionProperties(junction);
    expect(props).toMatchObject({ GridId: 'g1', AxisA: 'A', AxisB: '1', LevelId: 'L0', LevelOffsetM: 0 });
    expect(reals.has('LevelOffsetM')).toBe(true);
  });

  it('writes IFCREAL(0.) for the zero LevelOffsetM in the STEP text', async () => {
    const p = parse(await exportBundleToIfc(bundle({ 'junctions/j1.json': junction }, { junctions: ['j1'] })));
    expect(psetsFor(p, productByOebfId(p, 'w1')).OEBF_Junction_j1.LevelOffsetM).toBe('IFCREAL(0.)');
  });

  it('defaults the rule to butt and omits Mirrored, DetailId and location when absent', () => {
    const { props } = junctionProperties({ id: 'j2', elements: ['a'], detail_mirrored: false });
    expect(props).toEqual({ JunctionId: 'j2', Rule: 'butt', Priority: '', Elements: 'a' });
  });

  it('writes nothing for a junction none of whose members was exported', async () => {
    const text = await exportBundleToIfc(bundle(
      { 'junctions/j9.json': { ...junction, id: 'j9', elements: ['ghost-1', 'ghost-2'] } }, { junctions: ['j9'] }));
    expect(text).not.toContain('OEBF_Junction_j9');
  });
});

describe('OEBF_Bundle property set (#282)', () => {
  const full = () => bundle({
    'grids/g1.json': { id: 'g1', type: 'Grid' },
    'details/d1.json': { id: 'd1', type: 'Detail', members: [{ profile_id: 'pr-detail' }] },
    'profiles/pr-detail.json': { id: 'pr-detail', type: 'Profile', assembly: [] },
    'slabs/s1.json': { id: 's1', type: 'Slab', ifc_type: 'IfcSlab', boundary_path_id: 'p-slab', thickness_m: 0.15, elevation_m: 0, material_id: 'mat-concrete' },
    'paths/p-slab.json': square,
  }, { slabs: ['s1'], grids: ['g1'], details: ['d1'] },
  { 'profiles/pr1.svg': '<svg id="pr1"/>' });

  it('writes the expected keys as IFCTEXT JSON, with profile SVG from readRaw', async () => {
    const adapter = full();
    const p = parse(await exportBundleToIfc(adapter));
    const project = ofType(p, 'IFCPROJECT')[0].id;
    const set = psetsFor(p, project).OEBF_Bundle;
    expect(Object.keys(set).sort()).toEqual(['Details', 'Elements', 'Grids', 'Materials', 'Paths', 'Profiles', 'Slabs']);
    expect(Object.values(set).every(v => v.startsWith('IFCTEXT('))).toBe(true);
    const bundled = await bundleExtensions(adapter, { details: ['d1'], grids: ['g1'] },
      { elements: {}, slabs: {}, openings: {}, paths: {}, profileIds: new Set(['pr1', 'pr-detail']) });
    expect(bundled.Profiles.pr1).toEqual({ json: expect.objectContaining({ id: 'pr1' }), svg: '<svg id="pr1"/>' });
    expect(bundled.Profiles['pr-detail'].svg).toBeNull();
    expect(bundled.Materials).toHaveLength(4);
  });

  it('carries a profile that only a region stands for (#343)', async () => {
    const adapter = bundle({
      'details/d2.json': { id: 'd2', type: 'Detail', members: [],
        geometry: { regions: [{ stands_for: { profile_id: 'pr-stands', layer: 1 } }, {}] } },
      'profiles/pr-stands.json': { id: 'pr-stands', type: 'Profile', assembly: [] },
    });
    const out = await bundleExtensions(adapter, { details: ['d2'] }, { elements: {}, slabs: {}, openings: {}, paths: {}, profileIds: new Set() });
    expect(Object.keys(out.Profiles)).toEqual(['pr-stands']);
  });

  it('gives a null svg when the adapter has no readRaw, and omits empty keys', async () => {
    const adapter = bundle();
    const out = await bundleExtensions(adapter, {}, { elements: {}, slabs: {}, openings: {}, paths: {}, profileIds: new Set(['pr1']) });
    expect(out.Profiles.pr1.svg).toBeNull();
    expect(Object.keys(out).sort()).toEqual(['Materials', 'Profiles']);
  });
});

describe('wall openings (#282)', () => {
  const files = {
    'openings/o1.json': { id: 'o1', type: 'Opening', description: 'Doorway', host_element_id: 'w1', path_id: 'p-wall',
      path_position: 1, width_m: 0.9, height_m: 2.1, sill_height_m: 0.2 },
  };

  it('writes an IfcOpeningElement box voiding the wall, with OebfId, not contained in a storey', async () => {
    const p = parse(await exportBundleToIfc(bundle(files, { openings: ['o1'] })));
    const wall = productByOebfId(p, 'w1'), opening = productByOebfId(p, 'o1');
    expect(p.ents.get(opening).type).toBe('IFCOPENINGELEMENT');
    const voids = ofType(p, 'IFCRELVOIDSELEMENT');
    expect(voids).toHaveLength(1);
    expect(voids[0].attrs[4].id).toBe(wall);
    expect(voids[0].attrs[5].id).toBe(opening);
    expect(contained(p).has(opening)).toBe(false);
    expect(contained(p).has(wall)).toBe(true);
  });

  it('sizes the box width x wall thickness and extrudes it by the height', async () => {
    const p = parse(await exportBundleToIfc(bundle(files, { openings: ['o1'] })));
    // wall thickness is 0.1 + 0.002
    const rect = ofType(p, 'IFCRECTANGLEPROFILEDEF').filter(r => Math.abs(r.attrs[3] - 0.9) < 1e-6);
    expect(rect).toHaveLength(1);
    expect(rect[0].attrs[4]).toBeCloseTo(0.102, 6);
    const solids = ofType(p, 'IFCEXTRUDEDAREASOLID').filter(s => p.ents.get(s.attrs[0].id) === rect[0] || s.attrs[0].id === rect[0].id);
    expect(solids[0].attrs[3]).toBeCloseTo(2.1, 6);
  });

  it('skips an opening whose wall was not exported', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = await exportBundleToIfc(bundle({ ...files, 'openings/o1.json': { ...files['openings/o1.json'], host_element_id: 'nope' } }, { openings: ['o1'] }));
    expect(text).not.toContain('IFCOPENINGELEMENT');
    warn.mockRestore();
  });
});

describe('objects (#282)', () => {
  const door = {
    'openings/o1.json': { id: 'o1', type: 'Opening', host_element_id: 'w1', path_id: 'p-wall', path_position: 1, width_m: 0.9, height_m: 2.1 },
    'symbols/sym-door.json': { id: 'sym-door', type: 'Symbol', ifc_type: 'IfcDoor', ifc_predefined_type: 'DOOR',
      parameters: { width_m: 0.9, depth_m: 0.05, height_m: 2.1 } },
    'objects/door.json': { id: 'door', type: 'Object', description: 'Front door', symbol_id: 'sym-door', path_id: 'p-wall',
      host_element_id: 'w1', opening_id: 'o1' },
  };

  it('writes a door with .DOOR. as the 11th attribute, in the storey, filling its opening', async () => {
    const p = parse(await exportBundleToIfc(bundle(door, { openings: ['o1'], objects: ['door'] })));
    const id = productByOebfId(p, 'door');
    const e = p.ents.get(id);
    expect(e.type).toBe('IFCDOOR');
    expect(e.attrs).toHaveLength(13);
    expect(e.attrs[10]).toEqual({ type: 'enum', value: 'DOOR' });
    expect(e.attrs[2]).toBe('Front door');
    expect(contained(p).has(id)).toBe(true);
    const fills = ofType(p, 'IFCRELFILLSELEMENT');
    expect(fills).toHaveLength(1);
    expect(fills[0].attrs[4].id).toBe(productByOebfId(p, 'o1'));
    expect(fills[0].attrs[5].id).toBe(id);
    expect(psetsFor(p, id).OEBF_Element.Instance).toBeUndefined();
  });

  const posts = {
    'symbols/sym-post.json': { id: 'sym-post', type: 'Symbol', ifc_type: 'IfcMember', ifc_predefined_type: 'POST',
      geometry_definition: 'parts', parts: [
        { shape: 'box', name: 'Head', size_m: { x: 0.1, y: 0.1, z: 0.1 }, offset_m: { x: 0, y: 0, z: 1 }, material_id: 'mat-timber' },
        { shape: 'cylinder', radius_m: 0.05, length_m: 1, axis: 'z', offset_m: { x: 0, y: 0, z: 0 }, material_id: 'mat-brick' },
        { shape: 'cylinder', radius_m: 0.02, length_m: 1, axis: 'z', offset_m: { x: 0, y: 0, z: 0 } }] },
    'objects/posts.json': { id: 'posts', type: 'Object', description: 'Posts', symbol_id: 'sym-post', path_id: 'p-wall',
      path_position: 0.5, base_height_m: 0, array: { count_along: 3, count_up: 1, spacing_along_m: 1 } },
  };

  it('writes array instances with names, Instance and a member PredefinedType last', async () => {
    const p = parse(await exportBundleToIfc(bundle(posts, { objects: ['posts'] })));
    for (const n of [1, 2, 3]) {
      const id = productByOebfId(p, 'posts', n);
      const e = p.ents.get(id);
      expect(e.type).toBe('IFCMEMBER');
      expect(e.attrs).toHaveLength(9);
      expect(e.attrs[8]).toEqual({ type: 'enum', value: 'POST' });
      expect(e.attrs[2]).toBe(`Posts (${n} of 3)`);
      expect(psetsFor(p, id).OEBF_Element.Instance).toBe(`IFCINTEGER(${n})`);
      expect(contained(p).has(id)).toBe(true);
    }
  });

  it('gives a constituent per part with a library material, named by part name or shape', async () => {
    const p = parse(await exportBundleToIfc(bundle(posts, { objects: ['posts'] })));
    const set = ofType(p, 'IFCMATERIALCONSTITUENTSET').find(s => s.attrs[0] === 'Posts');
    const names = set.attrs[2].map(r => p.ents.get(r.id).attrs[0]);
    expect(names).toEqual(['Head', 'cylinder']);
    const assoc = ofType(p, 'IFCRELASSOCIATESMATERIAL').find(r => r.attrs[5].id === set.id);
    expect(assoc.attrs[4]).toHaveLength(3);
  });

  it('falls back to IfcBuildingElementProxy with a warning for an unknown class', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const files = { ...posts, 'symbols/sym-post.json': { ...posts['symbols/sym-post.json'], ifc_type: 'IfcNotAClass' } };
    const p = parse(await exportBundleToIfc(bundle(files, { objects: ['posts'] })));
    expect(p.ents.get(productByOebfId(p, 'posts', 1)).type).toBe('IFCBUILDINGELEMENTPROXY');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  describe('pointAlong', () => {
    const path = { segments: [line(0, 2), { type: 'line', start: { x: 2, y: 0, z: 0 }, end: { x: 2, y: 3, z: 0 } }] };

    it('walks along two segments, returning the tangent of the one it is on', () => {
      expect(pointAlong(path, 1)).toEqual([1, 0, 0, 1, 0]);
      expect(pointAlong(path, 3.5)).toEqual([2, 1.5, 0, 0, 1]);
    });

    it('clamps to the last point past the end and returns null for no length', () => {
      expect(pointAlong(path, 99)).toEqual([2, 3, 0, 0, 1]);
      expect(pointAlong({ segments: [line(1, 1)] }, 1)).toBeNull();
    });
  });

  describe('symbolParts', () => {
    it('makes one box from the parameters, centred on its bottom face, with overrides', () => {
      const [box] = symbolParts({ parameters: { width_m: 0.9, depth_m: 0.05, height_m: 2 } });
      expect(box).toEqual({ shape: 'box', size_m: { x: 0.9, y: 0.05, z: 2 }, offset_m: { x: 0, y: 0, z: 1 } });
      expect(symbolParts({ parameters: { width_m: 0.9 } }, { width_m: 1.2 })[0].size_m).toEqual({ x: 1.2, y: 0.1, z: 1 });
    });

    it('returns the parts list of a parts symbol', () => {
      const parts = [{ shape: 'box', size_m: { x: 1, y: 1, z: 1 }, offset_m: { x: 0, y: 0, z: 0 } }];
      expect(symbolParts({ geometry_definition: 'parts', parts })).toBe(parts);
    });
  });
});

describe('material names from the mapping (#282)', () => {
  const mapping = { classes: {}, property_sets: {}, materials: { 'mat-brick': 'Facing brick', 'mat-concrete': 'C30/37', 'mat-timber': 'Oak' } };

  it('materialName prefers the mapping, then the library name, then the id', () => {
    expect(materialName(mapping, 'mat-brick', 'Brick')).toBe('Facing brick');
    expect(materialName(mapping, 'mat-x', 'Library')).toBe('Library');
    expect(materialName(mapping, 'mat-x')).toBe('mat-x');
  });

  it('materialName takes a library entry: the mapping, then its ifc_material_name, then its name (#315)', () => {
    expect(materialName(mapping, 'mat-brick', { name: 'Brick', ifc_material_name: 'Brick (IFC)' })).toBe('Facing brick');
    expect(materialName(mapping, 'mat-x', { name: 'Library', ifc_material_name: 'Library (IFC)' })).toBe('Library (IFC)');
    expect(materialName(mapping, 'mat-x', { name: 'Library' })).toBe('Library');
    expect(materialName(mapping, 'mat-x', {})).toBe('mat-x');
  });

  const files = () => ({
    'ifc/mapping.json': mapping,
    'slabs/s1.json': { id: 's1', type: 'Slab', ifc_type: 'IfcSlab', boundary_path_id: 'p-slab', thickness_m: 0.15, elevation_m: 0, material_id: 'mat-concrete' },
    'paths/p-slab.json': square,
    'symbols/sym.json': { id: 'sym', type: 'Symbol', ifc_type: 'IfcMember', geometry_definition: 'parts',
      parts: [{ shape: 'box', size_m: { x: 1, y: 1, z: 1 }, offset_m: { x: 0, y: 0, z: 0 }, material_id: 'mat-timber' }] },
    'objects/ob.json': { id: 'ob', type: 'Object', symbol_id: 'sym', path_id: 'p-wall', path_position: 1 },
  });

  it('renames a wall layer, a slab material and an object constituent', async () => {
    const p = parse(await exportBundleToIfc(bundle(files(), { slabs: ['s1'], objects: ['ob'] })));
    const names = ofType(p, 'IFCMATERIAL').map(m => m.attrs[0]);
    expect(names).toEqual(expect.arrayContaining(['Facing brick', 'C30/37', 'Oak']));
    expect(names).not.toContain('Brick');
    expect(names).not.toContain('Concrete');
    expect(names).not.toContain('Timber');
    expect(names).toContain('DPM');
  });

  it('gives wall layers a Category from the function or a membrane material', async () => {
    const p = parse(await exportBundleToIfc(bundle()));
    const cats = ofType(p, 'IFCMATERIALLAYER').map(l => l.attrs[5]);
    expect(cats).toEqual(expect.arrayContaining(['LoadBearing', 'Membrane']));
  });
});
