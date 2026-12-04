import { describe, test, expect } from 'vitest';
import { materialIdFor, findSimilar, normaliseColour, isHexColour, buildMaterial, parseProperties, propertiesText, withUnsetMaterial, opacityFromPercent, opacityPercent, withOpacityPercent } from './materialForm.js';

const lib = [
  { id: 'mat-brick-common', name: 'Common Brick', colour_hex: '#C4693A' },
  { id: 'mat-pir-board', name: 'PIR Board Insulation', colour_hex: '#E8D8A0' },
];

describe('materialIdFor', () => {
  test('slugs the name', () => expect(materialIdFor('Common Brick', [])).toBe('mat-common-brick'));
  test('strips punctuation and edges', () => expect(materialIdFor('  Oak (rough)! ', [])).toBe('mat-oak-rough'));
  test('adds a number when the id is taken, never reusing one', () => {
    expect(materialIdFor('Brick Common', lib)).toBe('mat-brick-common-2');
    expect(materialIdFor('Brick Common', [...lib, { id: 'mat-brick-common-2' }])).toBe('mat-brick-common-3');
  });
  test('a name with no letters or digits gets a fallback', () => expect(materialIdFor('###', [])).toBe('mat-material'));
});

describe('findSimilar', () => {
  test('matches the same name ignoring case and spacing', () => {
    expect(findSimilar(lib, '  common  brick ').map((m) => m.id)).toEqual(['mat-brick-common']);
  });
  test('matches a name that contains or is contained in an existing one', () => {
    expect(findSimilar(lib, 'brick').map((m) => m.id)).toEqual(['mat-brick-common']);
    expect(findSimilar(lib, 'PIR Board Insulation 100').map((m) => m.id)).toEqual(['mat-pir-board']);
  });
  test('matches by id too', () => expect(findSimilar(lib, 'mat-pir-board')).toHaveLength(1));
  test('nothing for an empty or unrelated name', () => {
    expect(findSimilar(lib, '')).toEqual([]);
    expect(findSimilar(lib, 'Glass')).toEqual([]);
  });
});

describe('isHexColour', () => {
  test('accepts #rgb and #rrggbb, hash optional, and nothing else', () => {
    for (const ok of ['#abc', 'ABC', '#C8A96E', ' c8a96e ']) expect(isHexColour(ok)).toBe(true);
    for (const bad of ['red', '#abcd', '', null, undefined, '#12345g']) expect(isHexColour(bad)).toBe(false);
  });
});

describe('normaliseColour', () => {
  test('accepts #rgb and #rrggbb, any case, and expands the short form', () => {
    expect(normaliseColour('#c4693a')).toBe('#C4693A');
    expect(normaliseColour('#fa0')).toBe('#FFAA00');
  });
  test('accepts a missing hash', () => expect(normaliseColour('888888')).toBe('#888888'));
  test('falls back to grey for anything else', () => {
    expect(normaliseColour('red')).toBe('#888888');
    expect(normaliseColour('')).toBe('#888888');
    expect(normaliseColour(undefined)).toBe('#888888');
  });
});

describe('buildMaterial', () => {
  test('gives an air material an opacity of 0.15 and no other material one', () => {
    expect(buildMaterial('Cavity', '#e8f1f5', [], { category: 'air' }).opacity).toBe(0.15);
    expect(buildMaterial('Glass', '#aaccee', [], { category: 'glass' })).not.toHaveProperty('opacity');
  });

  test('builds a schema-shaped material', () => {
    expect(buildMaterial('Glass', '#aaccee', [])).toEqual({
      id: 'mat-glass', type: 'Material', name: 'Glass', category: 'custom',
      colour_hex: '#AACCEE', interactions: {},
    });
  });
  test('refuses an empty name', () => expect(() => buildMaterial('   ', '#fff', [])).toThrow(/name/i));
});

describe('specification properties', () => {
  test('parseProperties reads key: value lines and keeps colons in values', () => {
    expect(parseProperties('nmb_item: 301/302\nfire: Euroclass D-s2, d0\nnote: a: b\nno colon\n: orphan\nempty:')).toEqual({
      nmb_item: '301/302', fire: 'Euroclass D-s2, d0', note: 'a: b',
    });
  });
  test('parseProperties gives null when nothing usable is there', () => {
    expect(parseProperties('')).toBeNull();
    expect(parseProperties(undefined)).toBeNull();
  });
  test('propertiesText round-trips', () => {
    expect(parseProperties(propertiesText({ density: '470 kg/m3', fire: 'A1' }))).toEqual({ density: '470 kg/m3', fire: 'A1' });
  });
  test('buildMaterial carries category, IFC name and properties, and leaves them off when blank', () => {
    expect(buildMaterial('CLT', '#d9b36b', [], { category: 'timber', ifcMaterialName: 'CLT panel', properties: 'nmb_item: 301' })).toEqual({
      id: 'mat-clt', type: 'Material', name: 'CLT', category: 'timber', colour_hex: '#D9B36B',
      ifc_material_name: 'CLT panel', properties: { nmb_item: '301' }, interactions: {},
    });
    expect(buildMaterial('X', '#fff', [], { category: '  ', properties: 'junk' })).toEqual({
      id: 'mat-x', type: 'Material', name: 'X', category: 'custom', colour_hex: '#FFFFFF', interactions: {},
    });
  });
});

describe('withUnsetMaterial', () => {
  test('adds the placeholder to a library that lacks it, keeping the rest', () => {
    const out = withUnsetMaterial({ $schema: 'x', materials: [{ id: 'mat-a', type: 'Material', name: 'A', category: 'c' }] });
    expect(out.materials.map((m) => m.id)).toEqual(['mat-a', 'mat-unset']);
    expect(out.$schema).toBe('x');
  });
  test('makes a library from nothing', () => {
    expect(withUnsetMaterial(null).materials.map((m) => m.id)).toEqual(['mat-unset']);
  });
  test('leaves a library that has it alone', () => {
    const lib = { materials: [{ id: 'mat-unset', name: 'Mine' }] };
    expect(withUnsetMaterial(lib).materials).toEqual(lib.materials);
  });
});

describe('opacity as a percentage (#269)', () => {
  test('opacityFromPercent: 0 to 100 as 0 to 1, nothing at 100 or blank, null when not a number in range', () => {
    expect(opacityFromPercent('0')).toBe(0);
    expect(opacityFromPercent(0)).toBe(0);
    expect(opacityFromPercent('15')).toBe(0.15);
    expect(opacityFromPercent('15 %')).toBe(0.15);
    expect(opacityFromPercent('100')).toBeUndefined();
    expect(opacityFromPercent('')).toBeUndefined();
    expect(opacityFromPercent('-0.1')).toBeNull();
    expect(opacityFromPercent('100.5')).toBeNull();
    expect(opacityFromPercent('x')).toBeNull();
  });

  test('opacityPercent: 0 is 0, none is 100', () => {
    expect(opacityPercent({ opacity: 0 })).toBe(0);
    expect(opacityPercent({ opacity: 0.15 })).toBe(15);
    expect(opacityPercent({})).toBe(100);
  });

  test('withOpacityPercent sets it after the colour, and removes it at 100', () => {
    const m = { id: 'mat-air', name: 'Air', colour_hex: '#E8F1F5', interactions: {} };
    const zero = withOpacityPercent(m, 0);
    expect(zero.opacity).toBe(0);
    expect(Object.keys(zero)).toEqual(['id', 'name', 'colour_hex', 'opacity', 'interactions']);
    expect('opacity' in withOpacityPercent(zero, 100)).toBe(false);
    expect(() => withOpacityPercent(m, 120)).toThrow(/0 to 100/);
  });

  test('buildMaterial: a given opacity wins; air without one is 15 %', () => {
    expect(buildMaterial('Air', '#fff', [], { category: 'air' }).opacity).toBe(0.15);
    expect(buildMaterial('Air', '#fff', [], { category: 'air', opacity: '0' }).opacity).toBe(0);
    expect('opacity' in buildMaterial('Oak', '#fff', [], { opacity: '100' })).toBe(false);
    expect(() => buildMaterial('Oak', '#fff', [], { opacity: '150' })).toThrow();
  });
});
