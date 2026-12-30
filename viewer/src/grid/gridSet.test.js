import { describe, test, expect } from 'vitest';
import {
  loadGridSet, flattenAxes, activeGrid, setActiveGrid, addGrid, addAxis, updateAxis, removeAxis, serialiseGrid, commitGrid,
} from './gridSet.js';

const structural = {
  $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/grid.schema.json', id: 'grid-structural', type: 'Grid', description: 'Structural grid', ifc_type: 'IfcGrid',
  axes: [{ id: '1', direction: 'y', offset_m: 0 }, { id: 'A', direction: 'x', offset_m: 0 }, { id: 'R1', direction: 'radial', angle_deg: 30 }],
  elevations: [{ id: 'GF', z_m: 0 }, { id: 'FF', z_m: 3 }],
};
const secondary = {
  $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/grid.schema.json', id: 'grid-secondary', type: 'Grid', description: 'Secondary grid', ifc_type: 'IfcGrid',
  axes: [{ id: '1', direction: 'y', offset_m: 0 }, { id: '1-2', direction: 'y', offset_m: 1.5 }],
};

describe('loadGridSet', () => {
  test('keeps each grid separate, radial axes included', () => {
    const set = loadGridSet([structural, secondary]);
    expect(set.grids.map((g) => g.id)).toEqual(['grid-structural', 'grid-secondary']);
    expect(set.grids[0].axes.map((a) => a.id)).toEqual(['1', 'A', 'R1']);
    expect(set.grids[0].axes[2]).toEqual({ id: 'R1', label: 'R1', direction: 'radial', angle_deg: 30 });
    expect(set.activeId).toBe('grid-structural');
  });

  test('axes with the same id in two grids stay distinct when flattened', () => {
    const flat = flattenAxes(loadGridSet([structural, secondary]));
    expect(flat.map((a) => a.key)).toEqual(['grid-structural/1', 'grid-structural/A', 'grid-structural/R1', 'grid-secondary/1', 'grid-secondary/1-2']);
  });

  test('no grids: nothing is drawn and the first axis makes a default grid', () => {
    const set = loadGridSet([]);
    expect(flattenAxes(set)).toEqual([]);
    expect(activeGrid(set).id).toBe('grid-reference');
    expect(set.grids).toHaveLength(1);
  });
});

describe('editing', () => {
  test('a new axis goes into the active grid; the active grid can be changed', () => {
    const set = loadGridSet([structural, secondary]);
    addAxis(set, activeGrid(set).id, { label: 'B', direction: 'x', offset_m: 6 });
    expect(set.grids[0].axes.map((a) => a.id)).toEqual(['1', 'A', 'R1', 'B']);
    setActiveGrid(set, 'grid-secondary');
    addAxis(set, activeGrid(set).id, { label: '2-3', direction: 'y', offset_m: 4.5 });
    expect(set.grids[1].axes.map((a) => a.id)).toEqual(['1', '1-2', '2-3']);
  });

  test('rejects a duplicate id within a grid, a bad direction and a bad offset; allows the same id in another grid', () => {
    const set = loadGridSet([structural, secondary]);
    expect(() => addAxis(set, 'grid-structural', { label: '1', direction: 'y', offset_m: 3 })).toThrow(/already has/);
    expect(() => addAxis(set, 'grid-structural', { label: 'R1', direction: 'y', offset_m: 3 })).toThrow(/already has/);
    expect(() => addAxis(set, 'grid-structural', { label: 'Q', direction: 'radial', offset_m: 3 })).toThrow(/x or y/);
    expect(() => addAxis(set, 'grid-structural', { label: 'Q', direction: 'x', offset_m: NaN })).toThrow(/number/);
    expect(() => addAxis(set, 'grid-secondary', { label: 'A', direction: 'x', offset_m: 0 })).not.toThrow();
  });

  test('update and remove act on the named grid only', () => {
    const set = loadGridSet([structural, secondary]);
    updateAxis(set, 'grid-secondary', '1', { offset_m: 0.5 });
    expect(set.grids[0].axes[0].offset_m).toBe(0);
    expect(set.grids[1].axes[0].offset_m).toBe(0.5);
    removeAxis(set, 'grid-secondary', '1');
    expect(set.grids[1].axes.map((a) => a.id)).toEqual(['1-2']);
    expect(() => removeAxis(set, 'grid-secondary', 'nope')).toThrow(/not found/);
  });

  test('addGrid makes the grid active and gives it a unique id', () => {
    const set = loadGridSet([structural]);
    const g = addGrid(set, { name: 'Mid bays' });
    expect(g.id).toBe('grid-mid-bays');
    expect(set.activeId).toBe('grid-mid-bays');
    expect(addGrid(set, { name: 'Mid bays' }).id).toBe('grid-mid-bays-2');
  });
});

describe('serialiseGrid', () => {
  test('keeps description, elevations, IFC type and unedited radial axes', () => {
    const set = loadGridSet([structural]);
    addAxis(set, 'grid-structural', { label: 'B', direction: 'x', offset_m: 6 });
    updateAxis(set, 'grid-structural', '1', { offset_m: 0.25 });
    const out = serialiseGrid(set, 'grid-structural');
    expect(out.description).toBe('Structural grid');
    expect(out.elevations).toEqual(structural.elevations);
    expect(out.ifc_type).toBe('IfcGrid');
    expect(out.axes).toContainEqual({ id: 'R1', direction: 'radial', angle_deg: 30 });
    expect(out.axes.filter((a) => a.direction !== 'radial')).toEqual([
      { id: '1', direction: 'y', offset_m: 0.25 }, { id: 'A', direction: 'x', offset_m: 0 }, { id: 'B', direction: 'x', offset_m: 6 },
    ]);
  });

  test('does not change the input, and another grid is untouched', () => {
    const before = JSON.stringify([structural, secondary]);
    const set = loadGridSet([structural, secondary]);
    addAxis(set, 'grid-structural', { label: 'B', direction: 'x', offset_m: 6 });
    serialiseGrid(set, 'grid-structural');
    expect(JSON.stringify([structural, secondary])).toBe(before);
    expect(serialiseGrid(set, 'grid-secondary')).toEqual(secondary);
  });

  test('a grid made in the editor serialises as a valid grid entity', () => {
    const set = loadGridSet([]);
    addAxis(set, activeGrid(set).id, { label: '1', direction: 'y', offset_m: 0 });
    expect(serialiseGrid(set, 'grid-reference')).toEqual({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/grid.schema.json', id: 'grid-reference', type: 'Grid', description: 'Reference grid', ifc_type: 'IfcGrid',
      axes: [{ id: '1', direction: 'y', offset_m: 0 }], elevations: [],
    });
  });

  test('commitGrid makes the written entity the baseline', () => {
    const set = loadGridSet([secondary]);
    addAxis(set, 'grid-secondary', { label: '3', direction: 'y', offset_m: 6 });
    commitGrid(set, 'grid-secondary');
    expect(set.grids[0].entity.axes.map((a) => a.id)).toEqual(['1', '1-2', '3']);
  });
});

describe('radial and arc axes', () => {
  const fan = {
    id: 'grid-fan', type: 'Grid',
    axes: [
      { id: 'R1', direction: 'radial', angle_deg: 0 },
      { id: 'bad', direction: 'arc', radius_m: 0, note: 'kept' },
      { id: '1', direction: 'y', offset_m: 2 },
      { direction: 'arc', label: 'C1', radius_m: 6, origin: { x: 1, y: 2 }, note: 'extra' },
      { id: 'odd', direction: 'spiral' },
    ],
  };
  const load = () => loadGridSet([structuredClone(fan)]);
  const out = (set) => serialiseGrid(set, 'grid-fan').axes;

  test('drawable ones are records; the others stay unread', () => {
    const set = load();
    expect(set.grids[0].axes.map((a) => a.id)).toEqual(['R1', '1', 'C1']);
    expect(set.grids[0].axes[2]).toEqual({ id: 'C1', label: 'C1', direction: 'arc', radius_m: 6, origin: { x: 1, y: 2 } });
  });

  test('an unedited grid writes them back exactly as found, x/y first', () => {
    expect(out(load())).toEqual([fan.axes[2], fan.axes[0], fan.axes[1], fan.axes[3], fan.axes[4]]);
  });

  test('an edited axis keeps its other fields; an origin of (0, 0) is not added', () => {
    const set = load();
    updateAxis(set, 'grid-fan', 'R1', { angle_deg: 45, origin: { x: 0, y: 0 } });
    updateAxis(set, 'grid-fan', 'C1', { radius_m: 7, origin: { x: 3, y: 2 } });
    expect(out(set)[1]).toEqual({ id: 'R1', direction: 'radial', angle_deg: 45 });
    expect(out(set)[3]).toEqual({ id: 'C1', label: 'C1', direction: 'arc', radius_m: 7, origin: { x: 3, y: 2 }, note: 'extra' });
  });

  test('rename, a second edit after commit, and removal', () => {
    const set = load();
    updateAxis(set, 'grid-fan', 'R1', { id: 'R2', label: 'R2' });
    commitGrid(set, 'grid-fan');
    updateAxis(set, 'grid-fan', 'R2', { angle_deg: 10 });
    expect(out(set)[1]).toEqual({ id: 'R2', direction: 'radial', angle_deg: 10 });
    removeAxis(set, 'grid-fan', 'R2');
    expect(out(set).map((a) => a.id ?? a.label)).toEqual(['1', 'bad', 'C1', 'odd']);
    commitGrid(set, 'grid-fan');
    expect(set.grids[0].entity.axes).toHaveLength(4);
  });

  test('bad values and a change of direction are refused', () => {
    const set = load();
    expect(() => updateAxis(set, 'grid-fan', 'R1', { angle_deg: NaN })).toThrow(/angle/);
    expect(() => updateAxis(set, 'grid-fan', 'C1', { radius_m: 0 })).toThrow(/radius/);
    expect(() => updateAxis(set, 'grid-fan', 'C1', { origin: { x: NaN, y: 0 } })).toThrow(/centre/);
    expect(() => updateAxis(set, 'grid-fan', 'R1', { direction: 'x' })).toThrow(/direction/);
    expect(() => updateAxis(set, 'grid-fan', '1', { direction: 'radial' })).toThrow(/x or y/);
  });
});
