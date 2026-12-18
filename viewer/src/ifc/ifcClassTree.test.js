import { describe, test, expect } from 'vitest';
import { ifcCase, isA, isProduct, fileSchema } from './ifcClassTree.js';

describe('ifcCase', () => {
  test('restores IFC casing', () => {
    expect(ifcCase('IFCWALLSTANDARDCASE')).toBe('IfcWallStandardCase');
    expect(ifcCase('IFCBUILDINGELEMENTPROXY')).toBe('IfcBuildingElementProxy');
  });
  test('falls back to a best guess for unknown types', () => {
    expect(ifcCase('IFCNOSUCHTHING')).toBe('IfcNosuchthing');
  });
});

describe('isA', () => {
  test('IfcChimney is an IfcElement in IFC4 and IFC4X3', () => {
    expect(isA('IFCCHIMNEY', 'IfcElement', 'IFC4')).toBe(true);
    expect(isA('IFCCHIMNEY', 'IfcElement', 'IFC4X3')).toBe(true);
    expect(isA('IFCCHIMNEY', 'IfcElement', 'IFC4X3_ADD2')).toBe(true);
  });
  test('IfcChimney does not exist in IFC2X3', () => {
    expect(isA('IFCCHIMNEY', 'IfcElement', 'IFC2X3')).toBe(false);
  });
  test('IfcFlowTerminal in IFC2X3 is an IfcElement', () => {
    expect(isA('IFCFLOWTERMINAL', 'IfcElement', 'IFC2X3')).toBe(true);
  });
  test('IfcWallStandardCase is an IfcWall; a class is itself', () => {
    expect(isA('IFCWALLSTANDARDCASE', 'IfcWall', 'IFC4')).toBe(true);
    expect(isA('IFCWALL', 'IfcWall', 'IFC4')).toBe(true);
    expect(isA('IFCWALL', 'IfcWallStandardCase', 'IFC4')).toBe(false);
  });
  test('compares the class name case-insensitively', () => {
    expect(isA('IFCWALL', 'IFCELEMENT', 'IFC4')).toBe(true);
  });
  test('IfcBuildingStorey is an IfcSpatialStructureElement', () => {
    expect(isA('IFCBUILDINGSTOREY', 'IfcSpatialStructureElement', 'IFC4')).toBe(true);
    expect(isA('IFCBUILDINGSTOREY', 'IfcSpatialStructureElement', 'IFC2X3')).toBe(true);
  });
  test('IfcSpatialZone is not an IfcSpatialStructureElement in IFC4', () => {
    expect(isA('IFCSPATIALZONE', 'IfcSpatialStructureElement', 'IFC4')).toBe(false);
    expect(isA('IFCSPATIALZONE', 'IfcSpatialElement', 'IFC4')).toBe(true);
  });
  test('IfcOpeningElement is an IfcFeatureElementSubtraction', () => {
    expect(isA('IFCOPENINGELEMENT', 'IfcFeatureElementSubtraction', 'IFC4')).toBe(true);
    expect(isA('IFCOPENINGELEMENT', 'IfcFeatureElementSubtraction', 'IFC2X3')).toBe(true);
  });
  test('unknown or missing schema tries all tables', () => {
    expect(isA('IFCCHIMNEY', 'IfcElement')).toBe(true);
    expect(isA('IFCFLOWTERMINAL', 'IfcElement', null)).toBe(true);
    expect(isA('IFCWALL', 'IfcElement', 'IFCXYZ')).toBe(true);
  });
  test('a class the schema does not have is false', () => {
    expect(isA('IFCWALL', 'IfcNoSuchClass', 'IFC4')).toBe(false);
    expect(isA('IFCNOSUCHTHING', 'IfcElement', 'IFC4')).toBe(false);
  });
});

describe('isProduct', () => {
  test('products and non-products', () => {
    expect(isProduct('IFCWALL', 'IFC4')).toBe(true);
    expect(isProduct('IFCPRODUCT', 'IFC4')).toBe(true);
    expect(isProduct('IFCCARTESIANPOINT', 'IFC4')).toBe(false);
  });
});

describe('fileSchema', () => {
  test('reads the first schema name', () => {
    expect(fileSchema("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;")).toBe('IFC4X3_ADD2');
    expect(fileSchema("FILE_SCHEMA (( 'ifc2x3' , 'x' ));")).toBe('IFC2X3');
  });
  test('null when absent', () => {
    expect(fileSchema('DATA;')).toBeNull();
  });
});
