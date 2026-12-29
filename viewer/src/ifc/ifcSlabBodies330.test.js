/**
 * ifcSlabBodies330.test.js — slabs and roofs the browser importer cannot read, and the slabs of the buildingSMART
 * files (#330). ifc-tools/tests/fixtures/buildingsmart/slabs.json is shared with the Python importer's tests.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';

const IFC = fileURLToPath(new URL('../../../fixtures/ifc/', import.meta.url));
const SMART = fileURLToPath(new URL('../../../ifc-tools/tests/fixtures/buildingsmart/', import.meta.url));
const SLAB = readFileSync(`${IFC}slab-outline.ifc`, 'utf8');
const NO_BODY = SLAB.replace(/(IFCSLAB\((?:[^,]*,){6})#\d+/, '$1$$');

function memoryAdapter() {
  const store = new Map();
  return {
    store,
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
}

async function run(text, sourceFile) {
  const adapter = memoryAdapter();
  const result = await importIfcText(text, adapter, { sourceFile });
  const doc = (path) => JSON.parse(adapter.store.get(path));
  return { ...result, doc };
}

describe('a slab whose shape cannot be read is an element, not a slab on a placeholder boundary', () => {
  const cases = [
    ['no representation', NO_BODY, /no body shape/],
    ['an unreadable body', SLAB.replace(/IFCEXTRUDEDAREASOLID\(/g, 'IFCSURFACEOFREVOLUTION('), /could not be read/],
  ];
  for (const [title, text, warning] of cases) {
    it(`${title}: it keeps its material and warns once`, async () => {
      const { slabIds, elementIds, warnings, materials, doc } = await run(text);
      expect(slabIds).toEqual([]);
      expect(elementIds).toHaveLength(1);
      const element = doc(`elements/${elementIds[0]}.json`);
      expect(element.ifc_type).toBe('IfcSlab');
      const profile = doc(`profiles/${element.profile_id}.json`);
      expect(profile.assembly.map(l => l.material_id)).toEqual(['mat-concrete']);
      expect(materials.map(m => m.id)).toContain('mat-concrete');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(warning);
    });
  }

  it('with no material either, takes the placeholder profile and its material', async () => {
    const { slabIds, elementIds, materials, doc } = await run(NO_BODY.replace(/^.*IFCRELASSOCIATESMATERIAL.*\n/m, ''));
    expect(slabIds).toEqual([]);
    const element = doc(`elements/${elementIds[0]}.json`);
    expect(element.profile_id).toBe('profile-imported-placeholder');
    const used = doc(`profiles/${element.profile_id}.json`).assembly.map(l => l.material_id);
    for (const id of used) expect(materials.map(m => m.id)).toContain(id);
  });
});

describe('the level and thickness of an extruded slab come from its solids (#361)', () => {
  const up = SLAB.replace('#31=IFCDIRECTION((0.,0.,-1.));', '#31=IFCDIRECTION((0.,0.,1.));');
  const raised = SLAB.replace('#29=IFCCARTESIANPOINT((0.,0.,0.));', '#29=IFCCARTESIANPOINT((0.,0.,0.5));');
  // a second, smaller solid listed first, lying on the first: its top is 0.1 m above the placement
  const two = SLAB.replace("'SweptSolid',(#32));", `'SweptSolid',(#90,#32));
#81=IFCCARTESIANPOINT((0.,0.));
#82=IFCCARTESIANPOINT((2.,0.));
#83=IFCCARTESIANPOINT((2.,2.));
#84=IFCCARTESIANPOINT((0.,2.));
#85=IFCPOLYLINE((#81,#82,#83,#84,#81));
#86=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#85);
#87=IFCCARTESIANPOINT((0.,0.,0.1));
#88=IFCAXIS2PLACEMENT3D(#87,$,$);
#90=IFCEXTRUDEDAREASOLID(#86,#88,#31,0.1);`);
  const outline = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 5], [0, 5]];
  const cases = [
    ['extruded downwards', SLAB, 3, 0.25],
    ['extruded upwards', up, 3.25, 0.25],
    ['with its own Position raised', raised, 3.5, 0.25],
    ['as two solids, one on the other', two, 3.1, 0.35],
  ];
  for (const [title, text, elevation, thickness] of cases) {
    it(`${title}: elevation_m is the top face`, async () => {
      const { slabIds, doc } = await run(text);
      expect(slabIds).toHaveLength(1);
      const slab = doc(`slabs/${slabIds[0]}.json`);
      expect(slab.elevation_m).toBeCloseTo(elevation, 6);
      expect(slab.thickness_m).toBeCloseTo(thickness, 6);
      expect(sameRing(doc(`paths/${slab.boundary_path_id}.json`).segments.map(g => [g.start.x, g.start.y]), outline)).toBe(true);
    });
  }
});

/** Two closed outlines are the same: equal points from some start, one way round or the other. */
function sameRing(got, want) {
  if (got.length !== want.length) return false;
  return [want, [...want].reverse()].some(ring => ring.some((_, k) => {
    const turned = ring.slice(k).concat(ring.slice(0, k));
    return got.every((p, i) => Math.hypot(p[0] - turned[i][0], p[1] - turned[i][1]) < 1e-4);
  }));
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const expected = existsSync(`${SMART}slabs.json`) ? JSON.parse(readFileSync(`${SMART}slabs.json`, 'utf8')).files : {};

describe('the slabs of the buildingSMART files are as slabs.json says', () => {
  it('has files to check', () => {
    expect(Object.keys(expected).length).toBeGreaterThan(0);
  });

  for (const [file, { slabs = [], meshes = [] }] of Object.entries(expected)) {
    it(file, async () => {
      const { slabIds, objectIds, doc } = await run(readFileSync(`${SMART}${file}`, 'utf8'), file);
      const got = slabIds.map(id => doc(`slabs/${id}.json`)).sort((a, b) => byName({ name: a.description }, { name: b.description }));
      for (const slab of got) expect(slab.material_id).toBeTruthy();
      expect(got.map(s => s.description)).toEqual(slabs.map(s => s.name));
      // slabs of one name may come in either order: match each on its outline as well
      const left = [...got];
      for (const want of slabs) {
        const i = left.findIndex(s => s.description === want.name
          && Math.abs(s.thickness_m - want.thickness_m) < 1e-4 && Math.abs(s.elevation_m - want.elevation_m) < 1e-4
          && s.material_id === want.material_id
          && sameRing(doc(`paths/${s.boundary_path_id}.json`).segments.map(g => [g.start.x, g.start.y]), want.points));
        expect(i, `no slab matches ${JSON.stringify(want)}; got ${JSON.stringify(left)}`).toBeGreaterThanOrEqual(0);
        left.splice(i, 1);
      }
      const kept = objectIds.map(id => doc(`objects/${id}.json`)).filter(o => o.ifc_type === 'IfcSlab' || o.ifc_type === 'IfcRoof')
        .map(o => ({ name: o.description, material_id: doc(`symbols/${o.symbol_id}.json`).mesh?.material_id }));
      const key = (m) => `${m.name}|${m.material_id}`;
      expect(kept.map(key).sort()).toEqual(meshes.map(key).sort());
    });
  }
});
