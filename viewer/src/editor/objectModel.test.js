import { describe, it, expect } from 'vitest';
import { nextObjectId, instanceCount, normaliseArray, placementProblems, newObject, withObjectRegistered, withObjectUnregistered, freeObjectFieldSpecs, freeObjectFieldView, withFreePlacement, withObjectReparented, hierarchyHasNode } from './objectModel.js';

describe('objectModel', () => {
  it('makes a free id from the symbol and the wall', () => {
    expect(nextObjectId([], 'element-wall-south-gf', 'symbol-wall-tie')).toBe('object-wall-tie-wall-south-gf');
    expect(nextObjectId(['object-wall-tie-wall-south-gf'], 'element-wall-south-gf', 'symbol-wall-tie')).toBe('object-wall-tie-wall-south-gf-2');
  });
  it('counts instances', () => {
    expect(instanceCount(undefined)).toBe(1);
    expect(instanceCount({ count_along: 6, count_up: 4 })).toBe(24);
  });
  it('stores no array for a single object, and rounds spacings', () => {
    expect(normaliseArray({})).toBeUndefined();
    expect(normaliseArray({ count_along: 6, spacing_along_m: 0.9000000001, count_up: 4, spacing_up_m: 0.45 })).toEqual({ count_along: 6, spacing_along_m: 0.9, count_up: 4, spacing_up_m: 0.45 });
  });
  it('flags an array that runs off the wall, has no spacing, or is too large', () => {
    const a = { count_along: 20, spacing_along_m: 0.9, count_up: 1, spacing_up_m: 0 };
    expect(placementProblems({ position: 0.45, array: a, pathLength: 5.4 })[0]).toMatch(/past the end/);
    expect(placementProblems({ position: 0.45, array: { count_along: 3, spacing_along_m: 0, count_up: 1, spacing_up_m: 0 }, pathLength: 5.4 })[0]).toMatch(/spacing along/);
    expect(placementProblems({ position: 0, array: { count_along: 30, spacing_along_m: 0.1, count_up: 30, spacing_up_m: 0.1 }, pathLength: 100 })[0]).toMatch(/too many/);
    expect(placementProblems({ position: 0.45, array: { count_along: 6, spacing_along_m: 0.9, count_up: 4, spacing_up_m: 0.45 }, pathLength: 5.4 })).toEqual([]);
    expect(placementProblems({ position: -1, pathLength: 5 })[0]).toMatch(/before the start/);
  });
  it('builds an object entity from the symbol', () => {
    const o = newObject({ id: 'o', symbolId: 'symbol-tie', symbol: { description: 'Stainless steel tie: a 4 mm bar', ifc_type: 'IfcMechanicalFastener' }, hostId: 'h', pathId: 'p', parentGroupId: 'storey-gf', position: 0.45, baseHeight: 0.3, array: { count_along: 2, spacing_along_m: 0.9 } });
    expect(o).toMatchObject({ type: 'Object', ifc_type: 'IfcMechanicalFastener', description: 'Stainless steel tie', base_height_m: 0.3, array: { count_along: 2, spacing_along_m: 0.9, count_up: 1, spacing_up_m: 0 } });
    expect(newObject({ id: 'o', symbolId: 's', symbol: {}, hostId: 'h', pathId: 'p', parentGroupId: 'g', position: 1 }).array).toBeUndefined();
  });
  it('registers an object in model.json and under its storey, once, and removes it again', () => {
    const model = { objects: ['a'], hierarchy: { id: 'project', children: [{ id: 'site', children: [{ id: 'storey-gf', children: ['x'] }] }] } };
    const once = withObjectRegistered(withObjectRegistered(model, 'o', 'storey-gf'), 'o', 'storey-gf');
    expect(once.objects).toEqual(['a', 'o']);
    expect(once.hierarchy.children[0].children[0].children).toEqual(['x', 'o']);
    const gone = withObjectUnregistered(once, 'o');
    expect(gone.objects).toEqual(['a']);
    expect(gone.hierarchy.children[0].children[0].children).toEqual(['x']);
    expect(model.objects).toEqual(['a']);   // the original is untouched
  });
});

import { nextFreeObjectId, newFreeObject, freeObjectFieldSpecs, freeObjectFieldView, applyFreeObjectField } from './objectModel.js';
import Ajv from 'ajv';
import objectSchema from '../../../spec/schema/object.schema.json';

describe('free-standing objects (#316)', () => {
  const validate = new Ajv({ strict: false }).compile(objectSchema);
  it('makes a free id from the symbol alone', () => {
    expect(nextFreeObjectId([], 'symbol-stair')).toBe('object-stair');
    expect(nextFreeObjectId(['object-stair'], 'symbol-stair')).toBe('object-stair-2');
  });
  it('builds a schema-valid entity with a position and no host', () => {
    const o = newFreeObject({ id: 'object-stair', symbolId: 'symbol-stair', symbol: { description: 'Timber stair. Straight flight', ifc_type: 'IfcStair' }, parentGroupId: 'storey-gf', position: { x: 1.0000001, y: 2, z: 0 }, rotationDeg: 90 });
    expect(o).toMatchObject({ ifc_type: 'IfcStair', description: 'Timber stair', position: { x: 1, y: 2, z: 0 }, rotation_deg: 90 });
    expect(o).not.toHaveProperty('host_element_id');
    expect(o).not.toHaveProperty('path_id');
    expect(o).not.toHaveProperty('base_height_m');
    expect(validate(o)).toBe(true);
    expect(newFreeObject({ id: 'o', symbolId: 's', symbol: {}, parentGroupId: 'g', position: { x: 0, y: 0, z: 0 } })).not.toHaveProperty('rotation_deg');
  });
  it('the schema rejects a free object that also names a host', () => {
    const o = newFreeObject({ id: 'o', symbolId: 's', symbol: {}, parentGroupId: 'g', position: { x: 0, y: 0, z: 0 } });
    expect(validate({ ...o, host_element_id: 'w' })).toBe(false);
    expect(validate({ ...o, base_height_m: 0.3 })).toBe(false);
  });
  it('edits position and rotation through the field specs', () => {
    const o = newFreeObject({ id: 'o', symbolId: 's', symbol: {}, parentGroupId: 'g', position: { x: 1, y: 2, z: 3 } });
    expect(freeObjectFieldSpecs().map((s) => s.key)).toEqual(['description', 'position_x', 'position_y', 'position_z', 'rotation_deg', 'parent_group_id']);
    expect(freeObjectFieldView(o)).toMatchObject({ position_x: 1, position_y: 2, position_z: 3, rotation_deg: 0 });
    const moved = applyFreeObjectField(applyFreeObjectField(o, 'position_y', 5.5), 'rotation_deg', -90);
    expect(moved.position).toEqual({ x: 1, y: 5.5, z: 3 });
    expect(moved.rotation_deg).toBe(270);
    expect(applyFreeObjectField(moved, 'rotation_deg', 360)).not.toHaveProperty('rotation_deg');
    expect(o.position.y).toBe(2);   // the original is untouched
  });
});

describe('moving a free-standing object (#350)', () => {
  const object = { id: 'o', position: { x: 0, y: 0, z: 1 }, rotation_deg: 45, parent_group_id: 'storey-gf' };

  it('rounds a new placement and leaves out a turn of 0', () => {
    expect(withFreePlacement(object, { position: { x: 1.00000001, y: 2, z: 1 }, rotation_deg: 450 })).toMatchObject({ position: { x: 1, y: 2, z: 1 }, rotation_deg: 90 });
    expect(withFreePlacement(object, { position: object.position, rotation_deg: 360 })).not.toHaveProperty('rotation_deg');
    expect(withFreePlacement(object, { position: object.position, rotation_deg: -1e-9 })).not.toHaveProperty('rotation_deg');
  });

  it('offers the storeys, with their names', () => {
    const spec = freeObjectFieldSpecs([{ id: 'storey-gf', name: 'Ground' }, { id: 'storey-1' }]).find((s) => s.key === 'parent_group_id');
    expect(spec).toMatchObject({ label: 'Storey', kind: 'enum', options: ['storey-gf', 'storey-1'], labels: { 'storey-gf': 'Ground', 'storey-1': 'storey-1' } });
    expect(freeObjectFieldView(object).parent_group_id).toBe('storey-gf');
  });

  const model = { objects: ['o'], hierarchy: { id: 'p', children: [{ id: 'storey-gf', children: ['w', 'o'] }, { id: 'storey-1' }] } };

  it('moves the id to the new storey, making its children list', () => {
    const next = withObjectReparented(model, 'o', 'storey-1');
    expect(next.hierarchy.children).toEqual([{ id: 'storey-gf', children: ['w'] }, { id: 'storey-1', children: ['o'] }]);
    expect(model.hierarchy.children[0].children).toEqual(['w', 'o']);
  });

  it('only drops the old listing for a storey the hierarchy does not hold', () => {
    expect(hierarchyHasNode(model.hierarchy, 'storey-1')).toBe(true);
    expect(hierarchyHasNode(model.hierarchy, 'storey-9')).toBe(false);
    expect(withObjectReparented(model, 'o', 'storey-9').hierarchy.children[0].children).toEqual(['w']);
    expect(withObjectReparented({ objects: ['o'] }, 'o', 'storey-9')).toEqual({ objects: ['o'] });
  });
});
