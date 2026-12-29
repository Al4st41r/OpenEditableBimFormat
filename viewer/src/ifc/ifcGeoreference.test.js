/**
 * ifcGeoreference.test.js — georeferencing through the browser IFC importer and exporter, against
 * fixtures/ifc/georeference.json (the Python importer is tested against the same file).
 */

import { describe, test, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { exportBundleToIfc } from './ifcExporter.js';
import { compoundToDegrees, degreesToCompound, readGeoreference } from './ifcGeoreference.js';
import { parseStep } from './stepParser.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const cases = JSON.parse(readFileSync(`${ROOT}fixtures/ifc/georeference.json`, 'utf8')).cases;

function memoryAdapter(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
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

/** Same key sets, numbers within 1e-6. */
function expectClose(actual, want, path = '') {
  if (typeof want === 'number') {
    expect(typeof actual, path).toBe('number');
    expect(Math.abs(actual - want), path).toBeLessThan(1e-6);
  } else if (want && typeof want === 'object') {
    expect(Object.keys(actual).sort(), path).toEqual(Object.keys(want).sort());
    for (const k of Object.keys(want)) expectClose(actual[k], want[k], `${path}.${k}`);
  } else {
    expect(actual, path).toEqual(want);
  }
}

describe('georeference.json cases', () => {
  test.each(cases.map(c => [c.file, c]))('%s', async (_name, c) => {
    const text = readFileSync(`${ROOT}${c.file}`, 'utf8');
    const adapter = memoryAdapter({ 'model.json': { elements: [] } });
    const res = await importIfcText(text, adapter, { sourceFile: c.file });
    const model = JSON.parse(adapter.store.get('model.json'));
    if (c.georeference === null) {
      expect(res.georeference).toBeNull();
      expect('georeference' in model).toBe(false);
    } else {
      expectClose(res.georeference, c.georeference);
      expectClose(model.georeference, c.georeference);
    }
  }, 60000);
});

describe('compound angles', () => {
  test('to degrees, with the sign of the first non-zero part', () => {
    expect(compoundToDegrees([51, 30, 26, 460000])).toBeCloseTo(51.50735, 9);
    expect(compoundToDegrees([0, -7, -39, -500000])).toBeCloseTo(-0.127638889, 9);
    expect(compoundToDegrees([-33, -52, -4])).toBeCloseTo(-33.867778, 6);
    expect(compoundToDegrees([10])).toBe(10);
    expect(compoundToDegrees([])).toBeNull();
  });

  test('from degrees, every non-zero part with the same sign', () => {
    expect(degreesToCompound(51.50735)).toEqual([51, 30, 26, 460000]);
    expect(degreesToCompound(-0.127638889)).toEqual([0, -7, -39, -500000]);
    expect(degreesToCompound(0)).toEqual([0, 0, 0, 0]);
  });

  test.each([51.50735, -0.127638889, -33.8688197, 179.999999999, 0.5])('%s round trips', (deg) => {
    expect(compoundToDegrees(degreesToCompound(deg))).toBeCloseTo(deg, 8);
  });
});

describe('export', () => {
  const bundle = (model) => memoryAdapter({
    'manifest.json': { project_name: 'Geo' },
    'materials/library.json': { materials: [] },
    'model.json': { elements: [], slabs: [], ...model },
  });

  test('without georeference there is no map conversion and no site reference', async () => {
    const text = await exportBundleToIfc(bundle({}));
    expect(text).not.toMatch(/IFCMAPCONVERSION|IFCPROJECTEDCRS/);
    expect(text).toMatch(/IFCSITE\([^;]*\.ELEMENT\.,\$,\$,\$,\$,\$\);/);
  });

  test('georeference round trips with rotation, scale, millimetre map unit and site', async () => {
    const georeference = {
      projected_crs: { name: 'EPSG:27700', description: "OSGB36 / O'Neil", geodetic_datum: 'OSGB36', map_unit: 'MILLIMETRE' },
      map_conversion: { eastings: 530000250, northings: 180000750.5, orthogonal_height: 11500, x_axis_abscissa: 0.5, x_axis_ordinate: 0.8660254037844386, scale: 1000.5 },
      site: { latitude_deg: 51.50735, longitude_deg: -0.127638889, elevation_m: 11.5 },
    };
    const text = await exportBundleToIfc(bundle({ georeference }));
    const ents = parseStep(text);
    const conv = [...ents.values()].find(e => e.type === 'IFCMAPCONVERSION');
    expect(ents.get(conv.attrs[0].id).attrs[1]).toBe('Model');
    expect(text).toMatch(/IFCSIUNIT\(\*,\.LENGTHUNIT\.,\.MILLI\.,\.METRE\.\)/);
    const back = readGeoreference(ents, 1);
    expectClose(back, georeference);

    const adapter = memoryAdapter({ 'model.json': { elements: [] } });
    const res = await importIfcText(text, adapter);
    expectClose(res.georeference, georeference);
  }, 60000);

  test('an unknown map unit is left out and read back as metres; a site alone needs no conversion', async () => {
    const text = await exportBundleToIfc(bundle({ georeference: {
      projected_crs: { name: 'EPSG:2263', map_unit: 'FOOT' },
      map_conversion: { eastings: 1, northings: 2, orthogonal_height: 3, x_axis_abscissa: 1, x_axis_ordinate: 0, scale: 1 } } }));
    expect(text).toMatch(/IFCPROJECTEDCRS\('EPSG:2263',\$,\$,\$,\$,\$,\$\)/);
    const siteOnly = await exportBundleToIfc(bundle({ georeference: { site: { latitude_deg: -10.5 } } }));
    expect(siteOnly).not.toMatch(/IFCMAPCONVERSION/);
    expectClose(readGeoreference(parseStep(siteOnly), 1), { site: { latitude_deg: -10.5 } });
  });

  const conv = { eastings: 1, northings: 2, orthogonal_height: 3 };
  test.each([
    ['no CRS', { map_conversion: conv }, 'no projected_crs name'],
    ['a nameless CRS', { projected_crs: { map_unit: 'METRE' }, map_conversion: conv }, 'no projected_crs name'],
    ['an empty CRS name', { projected_crs: { name: '' }, map_conversion: conv }, 'no projected_crs name'],
    ['a zero x axis', { projected_crs: { name: 'EPSG:27700' }, map_conversion: { ...conv, x_axis_abscissa: 0, x_axis_ordinate: 0 } }, 'zero-length x axis'],
  ])('%s leaves the conversion out, warns and keeps the site', async (_name, georef, message) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const text = await exportBundleToIfc(bundle({ georeference: { ...georef, site: { latitude_deg: -10.5 } } }));
      expect(text).not.toMatch(/IFCMAPCONVERSION|IFCPROJECTEDCRS/);
      expectClose(readGeoreference(parseStep(text), 1), { site: { latitude_deg: -10.5 } });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^IFC export: .*${message}`)));
    } finally {
      warn.mockRestore();
    }
  });
});
