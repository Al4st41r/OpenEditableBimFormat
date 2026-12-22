import { describe, test, expect } from 'vitest';
import {
  openingFieldSpecs, nextOpeningId, newOpening, openingProblems, openingsOf, overlappingOpenings,
  withOpeningRegistered, withOpeningUnregistered, OPENING_IFC_TYPES, slabOpeningFieldSpecs,
} from './openingModel.js';
import { isSlabOpening } from '../loader/loadOpening.js';
import { parseFieldValue } from './entityFields.js';

describe('openingFieldSpecs', () => {
  test('cover type, description, position, size and cill', () => {
    expect(openingFieldSpecs().map((s) => s.key)).toEqual(['ifc_type', 'description', 'path_position', 'width_m', 'height_m', 'sill_height_m']);
  });
  test('width and height must be positive; position and cill can be anything numeric', () => {
    const spec = (k) => openingFieldSpecs().find((s) => s.key === k);
    expect(parseFieldValue(spec('width_m'), '900').ok).toBe(true);
    expect(parseFieldValue(spec('width_m'), '0').ok).toBe(false);
    expect(parseFieldValue(spec('height_m'), '-5').ok).toBe(false);
    expect(parseFieldValue(spec('sill_height_m'), '-0.15m')).toEqual({ ok: true, value: -0.15 });
  });
  test('IFC types are door, window and opening', () => {
    expect(OPENING_IFC_TYPES).toEqual(['IfcDoor', 'IfcWindow', 'IfcOpeningElement']);
  });
});

describe('nextOpeningId', () => {
  test('names by kind and host, and counts up when taken', () => {
    expect(nextOpeningId([], 'element-wall-south-gf', 'IfcDoor')).toBe('opening-door-wall-south-gf');
    expect(nextOpeningId(['opening-door-wall-south-gf'], 'element-wall-south-gf', 'IfcDoor')).toBe('opening-door-wall-south-gf-2');
    expect(nextOpeningId([], 'element-wall-south-gf', 'IfcWindow')).toBe('opening-window-wall-south-gf');
    expect(nextOpeningId([], 'wall A', 'IfcOpeningElement')).toBe('opening-opening-wall-a');
  });
});

describe('newOpening', () => {
  const args = { id: 'opening-door-w', hostId: 'element-w', pathId: 'path-w', pathLength: 6 };
  test('a door is centred on the wall with the default size', () => {
    expect(newOpening(args)).toEqual({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id: 'opening-door-w', type: 'Opening', description: 'Door',
      host_element_id: 'element-w', path_id: 'path-w', path_position: 2.55, width_m: 0.9, height_m: 2.1, sill_height_m: 0, ifc_type: 'IfcDoor',
    });
  });
  test('a window has a cill; a chosen centre is honoured and kept on the wall', () => {
    const w = newOpening({ ...args, ifcType: 'IfcWindow', centre: 1.5 });
    expect(w).toMatchObject({ ifc_type: 'IfcWindow', sill_height_m: 0.9, width_m: 1.2, path_position: 0.9 });
    expect(newOpening({ ...args, centre: 0 }).path_position).toBe(0);
    expect(newOpening({ ...args, centre: 99 }).path_position).toBeCloseTo(5.1, 9);
  });
  test('a wall shorter than the opening starts it at zero', () => {
    expect(newOpening({ ...args, pathLength: 0.5 }).path_position).toBe(0);
  });
});

describe('openingProblems', () => {
  const base = { path_position: 1, width_m: 0.9, height_m: 2.1 };
  test('a good opening has none', () => expect(openingProblems(base, 6)).toEqual([]));
  test('flags a size of zero, a negative position and running past the end', () => {
    expect(openingProblems({ ...base, width_m: 0 }, 6)[0]).toMatch(/Width/);
    expect(openingProblems({ ...base, path_position: -1 }, 6)[0]).toMatch(/before the start/);
    expect(openingProblems({ ...base, path_position: 5.5 }, 6)[0]).toMatch(/0.4 m past the end/);
  });
  test('without a path length only the sizes are checked', () => {
    expect(openingProblems({ ...base, path_position: 50 })).toEqual([]);
  });
});

describe('lists', () => {
  const list = [
    { id: 'a', host_element_id: 'w1', path_position: 3, width_m: 1 },
    { id: 'b', host_element_id: 'w1', path_position: 1, width_m: 1 },
    { id: 'c', host_element_id: 'w2', path_position: 1, width_m: 1 },
  ];
  test('openingsOf filters by host and sorts along the path', () => {
    expect(openingsOf(list, 'w1').map((o) => o.id)).toEqual(['b', 'a']);
  });
  test('overlapping openings are reported once per pair, on the same wall only', () => {
    expect(overlappingOpenings(list)).toEqual([]);
    expect(overlappingOpenings([...list, { id: 'd', host_element_id: 'w1', path_position: 3.5, width_m: 1 }])).toEqual([['a', 'd']]);
  });
  test('registering is idempotent and unregistering removes', () => {
    const m = withOpeningRegistered(withOpeningRegistered({ elements: [] }, 'o1'), 'o1');
    expect(m.openings).toEqual(['o1']);
    expect(withOpeningUnregistered(m, 'o1').openings).toEqual([]);
    expect(withOpeningUnregistered({}, 'x').openings).toEqual([]);
  });
});

describe('slab openings (#258)', () => {
  const hole = { id: 'opening-hole', host_element_id: 'slab-a', boundary_path_id: 'path-hole', ifc_type: 'IfcOpeningElement' };
  const door = { id: 'opening-door', host_element_id: 'slab-a', path_id: 'p', path_position: 0, width_m: 1, height_m: 2 };
  test('only the type and description are edited in place', () => {
    expect(slabOpeningFieldSpecs().map((s) => s.key)).toEqual(['ifc_type', 'description']);
  });
  test('have no wall problems, are not listed or overlapped as wall openings', () => {
    expect(openingProblems(hole, 5)).toEqual([]);
    expect(openingsOf([hole, door], 'slab-a').map((o) => o.id)).toEqual(['opening-door']);
    expect(overlappingOpenings([hole, door])).toEqual([]);
  });
});

import {
  nextSlabOpeningId, newSlabOpening, closedOutlinePath, outlinePoints, slabOpeningProblems,
} from './openingModel.js';
import { validateEntity } from './aiValidate.js';

describe('slab openings (#313)', () => {
  const sq = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

  test('nextSlabOpeningId drops the slab prefix and finds a free id', () => {
    expect(nextSlabOpeningId([], 'slab-first-floor')).toBe('opening-slab-first-floor');
    expect(nextSlabOpeningId(['opening-slab-first-floor'], 'slab-first-floor')).toBe('opening-slab-first-floor-2');
  });
  test('newSlabOpening has no wall fields and passes the schema', () => {
    const o = newSlabOpening({ id: 'opening-slab-a', slabId: 'slab-a', pathId: 'path-o' });
    expect(o).toEqual({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id: 'opening-slab-a', type: 'Opening', description: 'Slab opening',
      host_element_id: 'slab-a', boundary_path_id: 'path-o', ifc_type: 'IfcOpeningElement',
    });
    expect(isSlabOpening(o)).toBe(true);
    expect(validateEntity('openings/opening-slab-a.json', o)).toEqual([]);
  });
  test('closedOutlinePath makes one segment per edge and passes the schema', () => {
    const p = closedOutlinePath('path-o', sq(0, 0, 2, 1), 3);
    expect(p.closed).toBe(true);
    expect(p.segments).toHaveLength(4);
    expect(p.segments[3]).toEqual({ type: 'line', start: { x: 0, y: 1, z: 3 }, end: { x: 0, y: 0, z: 3 } });
    expect(validateEntity('paths/path-o.json', p)).toEqual([]);
  });
  test('closedOutlinePath drops a repeated closing point and rejects fewer than three', () => {
    const pts = sq(0, 0, 2, 1);
    expect(closedOutlinePath('p', [...pts, { ...pts[0] }], 0).segments).toHaveLength(4);
    expect(() => closedOutlinePath('p', pts.slice(0, 2), 0)).toThrow();
    expect(() => closedOutlinePath('p', [...pts.slice(0, 2), { ...pts[0] }], 0)).toThrow();
  });
  test('outlinePoints returns the ring', () => {
    expect(outlinePoints(closedOutlinePath('p', sq(0, 0, 2, 1), 0))).toEqual(sq(0, 0, 2, 1));
  });
  test('slabOpeningProblems', () => {
    const slab = closedOutlinePath('s', sq(0, 0, 10, 10), 0);
    expect(slabOpeningProblems(closedOutlinePath('o', sq(1, 1, 3, 3), 0), slab)).toEqual([]);
    expect(slabOpeningProblems(closedOutlinePath('o', sq(0, 0, 3, 3), 0), slab)).toEqual([]);   // on the boundary
    expect(slabOpeningProblems(closedOutlinePath('o', sq(9, 9, 12, 12), 0), slab))
      .toEqual(['3 of the 4 corners lie outside the slab, so that part cuts nothing.']);
    const flat = closedOutlinePath('o', [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }], 0);
    expect(slabOpeningProblems(flat, slab)).toEqual(['The outline encloses no area.']);
    expect(slabOpeningProblems({ segments: [] }, slab)).toEqual(['The outline needs at least three corners.']);
  });
});
