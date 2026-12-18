/**
 * importColours.test.js — material colours from surface styles (ifcColours.js), checked against the expectation
 * files the Python importer is also tested against: fixtures/ifc/colours.json (two synthetic files) and
 * ifc-tools/tests/fixtures/buildingsmart/colours.json (the nine buildingSMART files). A material that an expectation
 * does not list must stay #888888.
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { materialColours } from './ifcColours.js';
import { parseStep } from './stepParser.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SETS = [
  { dir: `${ROOT}fixtures/ifc/`, json: `${ROOT}fixtures/ifc/colours.json` },
  { dir: `${ROOT}ifc-tools/tests/fixtures/buildingsmart/`, json: `${ROOT}ifc-tools/tests/fixtures/buildingsmart/colours.json` },
];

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

describe.each(SETS)('colours of $json', ({ dir, json }) => {
  const expected = JSON.parse(readFileSync(json, 'utf8')).files;
  test.each(Object.keys(expected))('%s', async (name) => {
    const res = await importIfcText(readFileSync(`${dir}${name}`, 'utf8'), memoryAdapter(), { sourceFile: name });
    const want = expected[name];
    for (const m of res.materials) {
      const w = want[m.name];
      if (!w) {
        expect(m.colour_hex, `${m.name} stays grey`).toBe('#888888');
        expect(m.opacity).toBeUndefined();
        continue;
      }
      expect(m.colour_hex, m.name).toBe(w.colour_hex);
      expect(m.opacity, m.name).toBe(w.opacity);
    }
    const reported = Object.fromEntries(res.report.material_colours.map(({ material, ...rest }) => [material, rest]));
    expect(reported).toEqual(want);
    expect(res.report.material_colours.map((c) => c.material)).toEqual(Object.keys(want).sort());
    for (const [material, w] of Object.entries(want)) {
      if (Object.keys(w.other_colours).length) {
        expect(res.warnings.some((x) => x.startsWith(`Material ${material}: kept ${w.colour_hex}`)), material).toBe(true);
      }
    }
  }, 30000);
});

describe('materialColours rule', () => {
  const step = (body) => parseStep(`DATA;\n${body}\nENDSEC;`);

  test('colour channels round half up, clamp, and ignore a non-RGB colour', () => {
    const e = step(`#1=IFCMATERIAL('M',$,$);
#2=IFCCOLOURRGB($,0.5,1.5,-1);
#3=IFCSURFACESTYLERENDERING(#2,0.25,$,$,$,$,$,$,.FLAT.);
#4=IFCSURFACESTYLE($,.BOTH.,(#3));
#5=IFCSTYLEDITEM($,(#4),$);
#6=IFCSTYLEDREPRESENTATION($,'Style','Material',(#5));
#7=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#6),#1);`);
    expect(materialColours(e, 'IFC2X3').get('M')).toEqual({ colour_hex: '#80ff00', opacity: 0.75, source: 'material', products: 0, other_colours: {} });
    const bad = step(`#1=IFCMATERIAL('M',$,$);
#2=IFCSURFACESTYLESHADING($,$);
#4=IFCSURFACESTYLE($,.BOTH.,(#2));
#5=IFCSTYLEDITEM($,(#4),$);
#6=IFCSTYLEDREPRESENTATION($,'Style','Material',(#5));
#7=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#6),#1);`);
    expect(materialColours(bad, 'IFC4').size).toBe(0);
  });
});
