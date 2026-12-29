import { describe, it, expect } from 'vitest';
import { predefinedTypes } from './predefinedTypes.js';
import { productAttributes } from './ifcPsets.js';
import { PSET_TEMPLATES } from './psetTemplates.js';

describe('predefinedTypes (#357)', () => {
  it('gives the enumeration of a class', () => {
    expect(predefinedTypes('IfcCurtainWall')).toEqual([]);
    expect(predefinedTypes('IfcRailing')).toEqual(['HANDRAIL', 'GUARDRAIL', 'BALUSTRADE']);
    expect(predefinedTypes('IfcPile')).toContain('BORED');
    expect(predefinedTypes('IfcRoof')).toContain('GABLE_ROOF');
    expect(predefinedTypes('IfcWallStandardCase')).toBe(predefinedTypes('IfcWall'));
  });

  it('takes any casing and returns a frozen array', () => {
    expect(predefinedTypes('IFCRAILING')).toBe(predefinedTypes('IfcRailing'));
    expect(predefinedTypes('ifcrailing')).toBe(predefinedTypes('IfcRailing'));
    expect(Object.isFrozen(predefinedTypes('IfcRailing'))).toBe(true);
  });

  it('is empty for an unknown class or one with no PredefinedType', () => {
    for (const cls of ['IfcWidget', 'IfcFurnishingElement', 'IfcElement', '', null, undefined, 'constructor']) {
      expect(predefinedTypes(cls), String(cls)).toEqual([]);
    }
  });

  it('agrees with the PredefinedType index of productAttributes()', () => {
    let found = 0;
    for (const cls of Object.keys(PSET_TEMPLATES.attributes)) {
      if (!predefinedTypes(cls).length) continue;
      found += 1;
      expect(productAttributes(cls).predefined, cls).toBeGreaterThanOrEqual(0);
    }
    expect(found).toBeGreaterThan(50);
  });
});
