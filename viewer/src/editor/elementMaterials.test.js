import { describe, test, expect } from 'vitest';
import { elementMaterialIds, profileMaterialIds } from './elementMaterials.js';

const profile = {
  assembly: [
    { layer: 1, material_id: 'mat-brick', joint_material_id: 'mat-mortar' },
    { layer: 2, material_id: 'mat-insulation' },
    { layer: 3, material_id: 'mat-brick' },
  ],
};

describe('profileMaterialIds', () => {
  test('lists layer and joint materials in layer order', () => {
    expect(profileMaterialIds(profile)).toEqual(['mat-brick', 'mat-mortar', 'mat-insulation', 'mat-brick']);
  });
  test('no profile or no assembly gives none', () => {
    expect(profileMaterialIds(null)).toEqual([]);
    expect(profileMaterialIds({})).toEqual([]);
  });
});

describe('elementMaterialIds', () => {
  test('a wall: its profile layers and joint material, once each', () => {
    expect(elementMaterialIds('element', { profile_id: 'p' }, profile)).toEqual(['mat-brick', 'mat-mortar', 'mat-insulation']);
  });
  test('a wall ignores a material_id of its own', () => {
    expect(elementMaterialIds('element', { material_id: 'mat-x' }, null)).toEqual([]);
  });
  test('a slab with no profile: its own material', () => {
    expect(elementMaterialIds('slab', { material_id: 'mat-concrete' }, null)).toEqual(['mat-concrete']);
  });
  test('a slab with a slab profile: its own material first, then the layers, without repeats', () => {
    const slabProfile = { assembly: [{ material_id: 'mat-screed' }, { material_id: 'mat-concrete' }] };
    expect(elementMaterialIds('slab', { material_id: 'mat-concrete' }, slabProfile)).toEqual(['mat-concrete', 'mat-screed']);
  });
  test('an unread entity gives none', () => {
    expect(elementMaterialIds('slab', null, null)).toEqual([]);
  });
});
