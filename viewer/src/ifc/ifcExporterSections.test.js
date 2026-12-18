/**
 * ifcExporterSections.test.js — beams and columns (profiles of regions, no bands) export as one extruded solid per
 * region and run, with an IfcMaterialProfileSet, as the Python exporter does (#315).
 */

import { describe, it, expect } from 'vitest';
import { exportBundleToIfc } from './ifcExporter.js';

function memoryAdapter(files) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  return { async readJson(p) { if (!store.has(p)) throw new Error(`Missing: ${p}`); return JSON.parse(store.get(p)); } };
}

const sq = (x0, y0, s) => [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s]].map(([x, y]) => ({ x, y }));
const pt = (x, y, z = 0) => ({ x, y, z });
const seg = (a, b) => ({ type: 'line', start: a, end: b });

function bundle(elemType, path, assembly) {
  return memoryAdapter({
    'manifest.json': { project_name: 'T315' },
    'materials/library.json': { materials: [{ id: 'mat-a', name: 'Alpha' }, { id: 'mat-b', name: 'Beta' }] },
    'model.json': { elements: ['e1'] },
    'elements/e1.json': { id: 'e1', type: 'Element', description: 'Member', ifc_type: elemType, path_id: 'p1', profile_id: 'pr1' },
    'paths/p1.json': { id: 'p1', type: 'Path', segments: path },
    'profiles/pr1.json': { id: 'pr1', type: 'Profile', assembly },
  });
}
const count = (text, type) => [...text.matchAll(new RegExp(`^#\\d+=${type}\\(`, 'gm'))].length;

const regions = [
  { type: 'region', name: 'Core', material_id: 'mat-a', vertices: sq(0, 0, 0.2) },
  { type: 'region', name: 'Skin', material_id: 'mat-b', vertices: sq(0.05, 0.05, 0.1) },
];

describe('region sections (#315)', () => {
  it('exports a column on a vertical path with a profile set', async () => {
    const text = await exportBundleToIfc(bundle('IfcColumn', [seg(pt(1, 1, 0), pt(1, 1, 3))], regions));
    expect(count(text, 'IFCCOLUMN')).toBe(1);
    expect(count(text, 'IFCEXTRUDEDAREASOLID')).toBe(2);
    expect(text).toMatch(/IFCEXTRUDEDAREASOLID\(#\d+,#\d+,#\d+,3\.\);/);
    expect(count(text, 'IFCMATERIALPROFILESET')).toBe(1);
    expect(count(text, 'IFCMATERIALPROFILE')).toBe(2);
    expect(count(text, 'IFCMATERIALPROFILESETUSAGE')).toBe(1);
    expect(text).toContain("IFCMATERIAL('Alpha'");
    expect(text).toContain("IFCMATERIAL('Beta'");
    expect(text).toContain("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Core'");
    expect(count(text, 'IFCMATERIALLAYERSET')).toBe(0);
  });

  it('sweeps every run of a beam', async () => {
    const text = await exportBundleToIfc(bundle('IfcBeam', [seg(pt(0, 0, 3), pt(4, 0, 3)), seg(pt(4, 0, 3), pt(4, 2, 3))], regions));
    expect(count(text, 'IFCBEAM')).toBe(1);
    expect(count(text, 'IFCEXTRUDEDAREASOLID')).toBe(4);
    expect(count(text, 'IFCARBITRARYCLOSEDPROFILEDEF')).toBe(2);
  });

  it('sweeps a region with no material but leaves it out of the profile set', async () => {
    const text = await exportBundleToIfc(bundle('IfcBeam', [seg(pt(0, 0, 3), pt(4, 0, 3))],
      [regions[0], { type: 'region', name: 'Void', vertices: sq(0.3, 0, 0.1) }]));
    expect(count(text, 'IFCEXTRUDEDAREASOLID')).toBe(2);
    expect(count(text, 'IFCMATERIALPROFILE')).toBe(1);
  });

  it('keeps the layer set for a profile with bands', async () => {
    const text = await exportBundleToIfc(bundle('IfcWall', [seg(pt(0, 0), pt(4, 0))],
      [{ name: 'Leaf', material_id: 'mat-a', thickness: 0.1 }, regions[0]]));
    expect(count(text, 'IFCWALL')).toBe(1);
    expect(count(text, 'IFCMATERIALLAYERSET')).toBe(1);
    expect(count(text, 'IFCMATERIALPROFILESET')).toBe(0);
  });
});
