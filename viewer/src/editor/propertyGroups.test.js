import { describe, it, expect } from 'vitest';
import { groupProperties, propertyText } from './propertyGroups.js';

const mapping = { classes: {}, materials: {}, property_sets: {
  fire_rating: { pset: 'Pset_WallCommon', name: 'FireRating' },
  width: { pset: 'Acme_Sizes', name: 'Width' },
  is_external: { pset: 'Pset_WallCommon', name: 'IsExternal' },
  qto_length_m: { pset: 'Qto_WallBaseQuantities', name: 'Length', quantity: 'length', unit: 'm' },
} };

describe('groupProperties', () => {
  it('groups the IFC attributes, then each mapped set in order of first appearance, then the rest', () => {
    const groups = groupProperties({
      imported_from_ifc: true, width: 0.3, ifc_type_name: 'Cavity', fire_rating: 'REI90', qto_length_m: 5,
      is_external: true, ifc_description: 'Outer wall', note: 'x',
    }, mapping);
    expect(groups).toEqual([
      { heading: 'IFC attributes', entries: [['ifc_description', 'Outer wall'], ['ifc_type_name', 'Cavity']] },
      { heading: 'Acme_Sizes', entries: [['width', 0.3]] },
      { heading: 'Pset_WallCommon', entries: [['fire_rating', 'REI90'], ['is_external', true]] },
      { heading: 'Qto_WallBaseQuantities', entries: [['qto_length_m', 5]] },
      { heading: 'Other', entries: [['imported_from_ifc', true], ['note', 'x']] },
    ]);
  });

  it('groups the IFC attributes with no mapping', () => {
    expect(groupProperties({ ifc_tag: 'W-01', a: 1 }, null)).toEqual([
      { heading: 'IFC attributes', entries: [['ifc_tag', 'W-01']] },
      { heading: 'Other', entries: [['a', 1]] },
    ]);
  });

  it('keeps the flat list with no mapped key and no IFC attribute key', () => {
    expect(groupProperties({ a: 1, b: 'two' }, mapping)).toEqual([{ heading: null, entries: [['a', 1], ['b', 'two']] }]);
    expect(groupProperties({ a: 1 })).toEqual([{ heading: null, entries: [['a', 1]] }]);
  });

  it('gives no groups for no properties', () => {
    expect(groupProperties({}, mapping)).toEqual([]);
    expect(groupProperties(undefined, mapping)).toEqual([]);
  });

  it('ignores a mapping entry inherited from Object.prototype', () => {
    expect(groupProperties({ toString: 'x' }, mapping)).toEqual([{ heading: null, entries: [['toString', 'x']] }]);
  });
});

describe('propertyText', () => {
  it('shows text as it is and anything else as JSON', () => {
    expect(propertyText('REI90')).toBe('REI90');
    expect(propertyText(true)).toBe('true');
    expect(propertyText(0.3)).toBe('0.3');
    expect(propertyText({ a: 1 })).toBe('{"a":1}');
  });
});
