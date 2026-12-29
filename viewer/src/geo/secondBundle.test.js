/**
 * secondBundle.test.js — two bundles lined up by their georeference (#352): why they cannot be, the loaders handing the
 * georeference over, and the buildingSMART building and electrical models of one site.
 */

import { describe, test, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { alignment, localToMap, mapToLocal, relativeTransform } from './georeference.js';
import { loadBundle } from '../loader/loadBundle.js';
import { loadBundleZstd } from '../loader/loadBundleZstd.js';
import { importBundle, BUILDING_IFC, ELECTRICAL_IFC } from '../../tests/e2e/ifcBundle.js';

const georef = (mc = {}, crs = { name: 'EPSG:32760' }) => ({
  ...(crs ? { projected_crs: crs } : {}),
  map_conversion: { eastings: 1000, northings: 2000, orthogonal_height: 5, ...mc },
});

describe('alignment', () => {
  const why = (a, b) => { const r = alignment(a, b); expect(r.matrix).toBeNull(); return r.reason; };

  test('gives relativeTransform when there is one', () => {
    expect(alignment(georef(), georef({ eastings: 1003 }))).toEqual({ matrix: relativeTransform(georef(), georef({ eastings: 1003 })), reason: null });
    expect(alignment(georef({}, null), georef({}, null)).reason).toBeNull();
  });

  test('says which bundle has no map conversion', () => {
    expect(why(null, georef())).toBe('the first bundle has no map conversion in its georeference');
    expect(why(georef(), { site: {} })).toBe('the second bundle has no map conversion in its georeference');
    expect(why(null, null)).toBe('neither bundle has a map conversion in its georeference');
  });

  test('names both CRS', () => {
    expect(why(georef(), georef({}, { name: 'EPSG:27700' }))).toBe('their coordinate reference systems differ: EPSG:32760 (first) and EPSG:27700 (second)');
    expect(why(georef({}, null), georef())).toContain('none named (first) and EPSG:32760 (second)');
  });

  test('names an unknown map unit', () => {
    expect(why(georef(), georef({}, { name: 'EPSG:32760', map_unit: 'FURLONG' }))).toBe('the map unit "FURLONG" of the second bundle is not known');
  });

  test('says which conversion cannot be used', () => {
    expect(why(georef({ x_axis_abscissa: 0, x_axis_ordinate: 0 }), georef())).toMatch(/first bundle cannot be used/);
    expect(why(georef(), georef({ scale: -1 }))).toMatch(/second bundle cannot be used/);
    expect(why(georef(), georef({ eastings: undefined }))).toMatch(/no eastings/);
  });
});

describe('the loaders return the georeference', () => {
  const files = (model) => ({
    'manifest.json': { project_name: 'T' }, 'model.json': { elements: [], ...model }, 'materials/library.json': { materials: [] },
  });
  const both = async (model) => {
    const f = files(model);
    const zip = zipSync(Object.fromEntries(Object.entries(f).map(([p, v]) => [p, strToU8(JSON.stringify(v))])));
    const dir = await loadBundle(null, { readJson: async (rel) => f[rel] });
    const archive = await loadBundleZstd(new File([zip], 't.zip'));
    return [dir.georeference, archive.georeference];
  };

  test('as written, or null', async () => {
    expect(await both({ georeference: georef() })).toEqual([georef(), georef()]);
    expect(await both({})).toEqual([null, null]);
  });
});

describe('the buildingSMART building and electrical models', () => {
  test('line up: origins about 32 m apart, turned 60 degrees, one map point by both routes', async () => {
    const load = async (ifc) => {
      const f = await importBundle(ifc, ifc);
      return loadBundle(null, { readJson: async (rel) => { const t = f.get(rel); if (t === undefined) throw new Error(rel); return JSON.parse(t); } });
    };
    const a = await load(BUILDING_IFC), b = await load(ELECTRICAL_IFC);
    expect(a.meshes.length + a.objects.length).toBeGreaterThan(0);
    expect(b.meshes.length + b.objects.length).toBeGreaterThan(0);

    const { matrix: m, reason } = alignment(a.georeference, b.georeference);
    expect(reason).toBeNull();
    expect(Math.hypot(m[12], m[13])).toBeCloseTo(32.15, 1);
    expect(Math.abs(Math.atan2(m[1], m[0]) * 180 / Math.PI)).toBeCloseTo(60, 6);

    const p = [3, -4, 2];
    const inA = [0, 1, 2].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);
    localToMap(a.georeference, inA).forEach((v, i) => expect(v).toBeCloseTo(localToMap(b.georeference, p)[i], 6));
    mapToLocal(a.georeference, localToMap(b.georeference, p)).forEach((v, i) => expect(v).toBeCloseTo(inA[i], 6));
  }, 120_000);
});
