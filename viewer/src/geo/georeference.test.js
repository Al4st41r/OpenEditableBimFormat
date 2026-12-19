/**
 * georeference.test.js — local/map conversion and the transform between two bundles on one projected CRS.
 */

import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localToMap, mapToLocal, unitMetres, relativeTransform } from './georeference.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const cases = JSON.parse(readFileSync(`${ROOT}fixtures/ifc/georeference.json`, 'utf8')).cases;
const building = cases.find(c => c.file.endsWith('ifc4-Building-Architecture.ifc')).georeference;
const defaults = cases.find(c => c.file.endsWith('georef-ifc4-defaults.ifc')).georeference;

const close = (a, b, d = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], d));
const apply = (m, [x, y, z]) => [0, 1, 2].map(i => m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i]);
const georef = (over = {}, crs = { name: 'EPSG:32760', map_unit: 'METRE' }) => ({
  projected_crs: crs,
  map_conversion: { eastings: 1000, northings: 2000, orthogonal_height: 5, x_axis_abscissa: 1, x_axis_ordinate: 0, scale: 1, ...over },
});

describe('localToMap and mapToLocal', () => {
  test('the origin maps to the eastings, northings and height', () => {
    expect(localToMap(building, [0, 0, 0])).toEqual([729013.34883, 9063992.684697, 1.3]);
  });

  test('the formula, with a rotated and unnormalised axis', () => {
    const g = georef({ x_axis_abscissa: 0, x_axis_ordinate: 2, scale: 2 });
    close(localToMap(g, [1, 0, 1]), [1000, 2002, 7]);
    close(localToMap(g, [0, 1, 0]), [998, 2000, 5]);
  });

  test.each([building, defaults, georef({ scale: 0.3048, x_axis_abscissa: 3, x_axis_ordinate: -4 })])('inverse %#', (g) => {
    const p = [12.5, -3.25, 4];
    close(mapToLocal(g, localToMap(g, p)), p, 6);
  });

  test('no map conversion gives null', () => {
    expect(localToMap({ site: { latitude_deg: 1 } }, [0, 0, 0])).toBeNull();
  });
});

describe('unitMetres', () => {
  test('SI lengths, feet and unknown names', () => {
    expect(unitMetres('METRE')).toBe(1);
    expect(unitMetres('millimetre')).toBe(0.001);
    expect(unitMetres('KILOMETRE')).toBe(1000);
    expect(unitMetres('FOOT')).toBe(0.3048);
    expect(unitMetres('US SURVEY FOOT')).toBeCloseTo(0.3048006096, 9);
    expect(unitMetres('FURLONG')).toBeNull();
    expect(unitMetres(undefined)).toBeNull();
  });
});

describe('relativeTransform', () => {
  test('the Infra-style defaults bundle seen from the Building bundle', () => {
    const m = relativeTransform(building, defaults);   // defaults (B) into building (A)
    const pts = [[0, 0, 0], [3, 4, 1], [-2, 5, 0.5]];
    for (const p of pts) close(apply(m, p), mapToLocal(building, localToMap(defaults, p)), 6);
    // B's origin: map (729011.226, 9063960.608, 0.5) in A's frame, which is rotated 60 degrees
    close(apply(m, [0, 0, 0]), mapToLocal(building, [729011.226, 9063960.608, 0.5]), 6);
  });

  test('a 60 degree rotation between two bundles at one place', () => {
    const a = georef();
    const b = georef({ x_axis_abscissa: Math.cos(Math.PI / 3), x_axis_ordinate: Math.sin(Math.PI / 3) });
    const m = relativeTransform(a, b);
    close(apply(m, [1, 0, 0]), [0.5, Math.sqrt(3) / 2, 0]);
    close(apply(m, [0, 1, 0]), [-Math.sqrt(3) / 2, 0.5, 0]);
    expect(m.slice(12)).toEqual([0, 0, 0, 1]);
  });

  test('different map units still align', () => {
    const a = georef();
    const b = georef({ eastings: 2000000, northings: 3000000, orthogonal_height: 0 }, { name: 'epsg:32760', map_unit: 'MILLIMETRE' });
    close(apply(relativeTransform(a, b), [0, 0, 0]), [1000, 1000, -5], 6);
  });

  test('a scale is carried through', () => {
    const a = georef();
    const b = georef({ scale: 2 });
    close(apply(relativeTransform(a, b), [1, 1, 1]), [2, 2, 2]);
  });

  test('null for different CRS names, a missing conversion or an unknown unit', () => {
    expect(relativeTransform(georef(), georef({}, { name: 'EPSG:27700' }))).toBeNull();
    expect(relativeTransform(georef(), { site: { latitude_deg: 1 } })).toBeNull();
    expect(relativeTransform(georef(), georef({}, { name: 'EPSG:32760', map_unit: 'FURLONG' }))).toBeNull();
    expect(relativeTransform({ map_conversion: georef().map_conversion }, { map_conversion: georef().map_conversion })).not.toBeNull();
  });
});
