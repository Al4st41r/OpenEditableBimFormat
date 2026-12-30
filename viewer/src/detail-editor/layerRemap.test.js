import { describe, test, expect } from 'vitest';
import { layerMap, remapDocLayers } from './layerRemap.js';

const prof = (...names) => ({ assembly: names.map((name, i) => ({ layer: i + 1, name })) });
const before = prof('Brick', 'PIR', 'Block', 'Plaster');

describe('layerMap', () => {
  test('a layer inserted in the middle shifts the ones after it', () => {
    expect([...layerMap(before, prof('Brick', 'PIR', 'Air', 'Block', 'Plaster'))]).toEqual([[1, 1], [2, 2], [3, 4], [4, 5]]);
  });
  test('a removed layer maps to null', () => {
    expect(layerMap(before, prof('Brick', 'Block', 'Plaster')).get(2)).toBeNull();
  });
  test('layers with the same name keep their order', () => {
    expect([...layerMap(prof('Ply', 'Ply'), prof('Ply', 'Air', 'Ply'))]).toEqual([[1, 1], [2, 3]]);
  });
});

describe('remapDocLayers', () => {
  test("a region's stands_for and a member's layer_bonds follow their layer; a removed layer drops the stands_for", () => {
    const old = { assembly: [...before.assembly, { layer: 5, name: 'Sill', type: 'region' }] };
    const now = { assembly: [{ layer: 1, name: 'Brick' }, { layer: 2, name: 'Air' }, { layer: 3, name: 'Block' }, { layer: 4, name: 'Sill', type: 'region' }] };
    const stands = (layer, profile_id = 'p') => ({ material_id: 'm', vertices: [], stands_for: { profile_id, layer } });
    const r = remapDocLayers({
      members: [{ role: 'a', profile_id: 'p', layer_bonds: [{ layer: 3, corner_bond: 'butt' }] }],
      geometry: { regions: [stands(3), stands(2), stands(5), stands(2, 'other')] },
    }, 'p', old, now);
    expect(r.doc.members[0].layer_bonds).toEqual([{ layer: 3, corner_bond: 'butt' }]);
    expect(r.doc.geometry.regions.map((g) => g.stands_for?.layer)).toEqual([3, undefined, 4, 2]);
    expect(r.dropped).toBe(1);
  });
  test('a renumbered region layer alone is a change', () => {
    const old = { assembly: [{ layer: 1, name: 'Brick' }, { layer: 2, name: 'Sill', type: 'region' }] };
    const now = { assembly: [{ layer: 1, name: 'Brick' }, { layer: 3, name: 'Sill', type: 'region' }] };
    const r = remapDocLayers({ members: [], geometry: { regions: [{ stands_for: { profile_id: 'p', layer: 2 } }] } }, 'p', old, now);
    expect(r.changed).toBe(true);
    expect(r.doc.geometry.regions[0].stands_for.layer).toBe(3);
  });
  const doc = {
    members: [
      { role: 'a', profile_id: 'p', insertion: { layer: 3, at: 'left-face' }, layer_ends: [{ layer: 1, near_m: 0.1 }, { layer: 3, near_m: 0.2 }], layer_units: [{ layer: 2, depth_m: 0.1, repeat_m: 0.11 }] },
      { role: 'b', profile_id: 'other', insertion: { layer: 3, at: 'left-face' } },
    ],
  };
  test('settings follow their layer; other profiles are untouched', () => {
    const r = remapDocLayers(doc, 'p', before, prof('Brick', 'Air', 'PIR', 'Block', 'Plaster'));
    expect(r.changed).toBe(true);
    const a = r.doc.members[0];
    expect(a.insertion.layer).toBe(4);
    expect(a.layer_ends.map((e) => e.layer)).toEqual([1, 4]);
    expect(a.layer_units[0].layer).toBe(3);
    expect(r.doc.members[1].insertion.layer).toBe(3);
    expect(doc.members[0].insertion.layer).toBe(3);        // the original is not changed
  });
  test('settings for a removed layer are dropped and counted', () => {
    const r = remapDocLayers(doc, 'p', before, prof('Brick', 'PIR', 'Plaster'));
    expect(r.doc.members[0].insertion).toBeUndefined();
    expect(r.doc.members[0].layer_ends).toHaveLength(1);
    expect(r.dropped).toBe(2);
  });
  test('no change when the layers are the same', () => {
    expect(remapDocLayers(doc, 'p', before, before)).toEqual({ doc, changed: false, dropped: 0 });
  });
});

describe('region layers (#376)', () => {
  const assembly = (...layers) => ({ assembly: layers.map((l, i) => ({ layer: i + 1, ...l })) });
  const band = (name) => ({ name });
  const region = (name) => ({ name, type: 'region' });
  const member = (...layers) => ({
    role: 'a', profile_id: 'p',
    layer_bonds: layers.map((layer) => ({ layer, corner_bond: 'butt' })),
  });

  test('member settings on a region layer follow it', () => {
    const old = assembly(band('Brick'), band('Block'), region('Sill'));
    const now = assembly(band('Brick'), band('Air'), band('Block'), region('Sill'));
    const r = remapDocLayers({ members: [{
      ...member(3), layer_starts: [{ layer: 3, start_m: 0.1 }], insertion: { layer: 3, at: 'left-face' },
    }] }, 'p', old, now);
    const m = r.doc.members[0];
    expect(m.layer_starts).toEqual([{ layer: 4, start_m: 0.1 }]);
    expect(m.layer_bonds).toEqual([{ layer: 4, corner_bond: 'butt' }]);
    expect(m.insertion).toEqual({ layer: 4, at: 'left-face' });
    expect(r.dropped).toBe(0);
  });
  test('a renumbered region layer alone moves member settings', () => {
    const old = { assembly: [{ layer: 1, name: 'Brick' }, { layer: 2, name: 'Sill', type: 'region' }] };
    const now = { assembly: [{ layer: 1, name: 'Brick' }, { layer: 3, name: 'Sill', type: 'region' }] };
    const r = remapDocLayers({ members: [{ profile_id: 'p', layer_starts: [{ layer: 2, start_m: 0.1 }] }] }, 'p', old, now);
    expect(r.changed).toBe(true);
    expect(r.doc.members[0].layer_starts).toEqual([{ layer: 3, start_m: 0.1 }]);
  });
  test('a removed region layer drops its setting when the bands are unchanged', () => {
    const r = remapDocLayers({ members: [member(1, 2)] }, 'p', assembly(band('Brick'), region('Sill')), assembly(band('Brick')));
    expect(r.doc.members[0].layer_bonds).toEqual([{ layer: 1, corner_bond: 'butt' }]);
    expect(r.dropped).toBe(1);
    expect(r.changed).toBe(true);
  });
  const old = assembly(region('Block'), band('Brick'), band('Block'));
  test('a band and a region with the same name each follow their own kind', () => {
    const r = remapDocLayers({ members: [member(1), member(3)] }, 'p', old, assembly(band('Block'), band('Brick'), region('Block')));
    expect(r.doc.members.map((m) => m.layer_bonds[0].layer)).toEqual([3, 1]);
    expect(r.dropped).toBe(0);
  });
  test('a removed band is not moved to the region of the same name', () => {
    const r = remapDocLayers({
      members: [member(2)], geometry: { regions: [{ stands_for: { profile_id: 'p', layer: 2 } }] },
    }, 'p', assembly(band('Brick'), band('Block')), assembly(band('Brick'), region('Block')));
    expect(r.doc.members[0].layer_bonds).toBeUndefined();
    expect(r.doc.geometry.regions[0].stands_for).toBeUndefined();
    expect(r.dropped).toBe(2);
  });
});
