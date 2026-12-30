/**
 * ifcObjectPredefined385.test.js — a symbol's ifc_predefined_type is written only when the exported class can hold it
 * (#385).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';
import { productAttributes } from './ifcPsets.js';
import { parseStep } from './stepParser.js';

function memoryAdapter(files) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async readJson(p) {
      if (!store.has(p)) throw new Error(`Missing: ${p}`);
      return JSON.parse(store.get(p));
    },
  };
}

afterEach(() => vi.restoreAllMocks());

/** Export one free-standing object of `count` instances; its products' PredefinedType values and its warnings. */
async function run(ifcType, predefined, { count = 1, mapping = null, written = ifcType } = {}) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const text = await exportBundleToIfc(memoryAdapter({
    'manifest.json': { project_name: 'T385' },
    'model.json': { objects: ['o1'] },
    'materials/library.json': { materials: [{ id: 'mat-timber', name: 'Timber' }] },
    'symbols/s1.json': { id: 's1', type: 'Symbol', ifc_type: ifcType, ifc_predefined_type: predefined,
      parts: [{ name: 'Body', shape: 'box', size_m: { x: 1, y: 0.1, z: 2 }, material_id: 'mat-timber' }] },
    'objects/o1.json': { id: 'o1', type: 'Object', symbol_id: 's1', position: { x: 0, y: 0, z: 0 },
      array: { count_along: count, spacing_along_m: 2 } },
    ...(mapping ? { 'ifc/mapping.json': mapping } : {}),
  }));
  const at = productAttributes(written).predefined;
  const values = [...parseStep(text).values()].filter(e => e.type === written.toUpperCase()).map(e => e.attrs[at]);
  const warnings = warn.mock.calls.map(c => c[0]).filter(w => w.includes('PredefinedType'));
  warn.mockRestore();
  return { text, values, warnings };
}

const enumValue = v => new RegExp(`\\.${v}\\.`);

describe('symbol ifc_predefined_type (#385)', () => {
  it('leaves out a value outside the enumeration, warning once for an array', async () => {
    const r = await run('IfcDoor', 'nope', { count: 3 });
    expect(r.values).toHaveLength(3);
    expect(r.text).not.toMatch(enumValue('NOPE'));
    expect(r.warnings).toEqual(['IFC export: object o1: IfcDoor has no PredefinedType NOPE; left out']);
  });

  it('leaves out a value for a class with no PredefinedType', async () => {
    for (const value of ['CHAIR', 'USERDEFINED']) {
      const r = await run('IfcFurnishingElement', value);
      expect(r.text).not.toMatch(enumValue(value));
      expect(r.warnings).toEqual([`IFC export: object o1: IfcFurnishingElement has no PredefinedType ${value}; left out`]);
    }
  });

  it.each([[' door ', 'DOOR'], ['userdefined', 'USERDEFINED'], ['NotDefined', 'NOTDEFINED']])(
    'writes %j as %s without a warning', async (raw, value) => {
      const r = await run('IfcDoor', raw);
      expect(r.text).toMatch(enumValue(value));
      expect(r.values).toHaveLength(1);
      expect(r.warnings).toEqual([]);
    });

  it.each([undefined, null, '', '  '])('writes nothing for %j without a warning', async (raw) => {
    const r = await run('IfcDoor', raw);
    expect(r.values).toHaveLength(1);
    expect(r.warnings).toEqual([]);
  });

  it('does not throw on a value that is not a string', async () => {
    const r = await run('IfcDoor', 5);
    expect(r.warnings).toEqual(['IFC export: object o1: IfcDoor has no PredefinedType 5; left out']);
  });

  it('checks and names the proxy for a class that is not an IFC4 product', async () => {
    const bad = await run('IfcNothing', 'DOOR', { written: 'IfcBuildingElementProxy' });
    expect(bad.warnings).toEqual(['IFC export: object o1: IfcBuildingElementProxy has no PredefinedType DOOR; left out']);
    const good = await run('IfcNothing', 'element', { written: 'IfcBuildingElementProxy' });
    expect(good.text).toMatch(enumValue('ELEMENT'));
    expect(good.warnings).toEqual([]);
  });

  it('checks the class the mapping gives', async () => {
    const mapping = { classes: { IfcDoor: 'IfcWindow' } };
    const r = await run('IfcDoor', 'DOOR', { mapping, written: 'IfcWindow' });
    expect(r.values).toHaveLength(1);
    expect(r.warnings).toEqual(['IFC export: object o1: IfcWindow has no PredefinedType DOOR; left out']);
    expect((await run('IfcDoor', 'SKYLIGHT', { mapping, written: 'IfcWindow' })).text).toMatch(enumValue('SKYLIGHT'));
  });
});
