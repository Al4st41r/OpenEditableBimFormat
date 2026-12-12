import { describe, test, expect } from 'vitest';
import { surveySummary, addFoundLabel, distinctLevels, junctionsOfElement, formatDistance, createCycler } from './junctionSurveyView.js';

describe('surveySummary', () => {
  test('counts', () => {
    expect(surveySummary({ existing: 4, found: 8, types: 3 })).toBe('4 junctions in the bundle, 8 more found where walls meet, in 3 distinct types');
    expect(surveySummary({ existing: 1, found: 0, types: 1 })).toBe('1 junction in the bundle, no more found where walls meet, in 1 distinct type');
  });

  test('add label', () => {
    expect(addFoundLabel(0)).toBeNull();
    expect(addFoundLabel(1)).toBe('Add the 1 found junction');
    expect(addFoundLabel(7)).toBe('Add the 7 found junctions');
  });
});

test('distinctLevels rounds to the millimetre and sorts', () => {
  expect(distinctLevels([{ z: 3 }, { z: 0.0001 }, null, { z: 2.9999 }, { z: -0 }])).toEqual([0, 3]);
});

describe('junctionsOfElement', () => {
  const js = [
    { id: 'j-far', elements: ['w1', 'w2'] },
    { id: 'j-near', elements: ['w3', 'w1'] },
    { id: 'j-none', elements: ['w1', 'w4'] },
    { id: 'j-other', elements: ['w2', 'w3'] },
    { id: 'geom', type: 'JunctionGeometry' },
  ];
  const points = { 'j-far': { x: 10, y: 0, z: 0 }, 'j-near': { x: 1, y: 0, z: 0 } };
  const pointOf = (j) => points[j.id] ?? null;

  test('nearest first, those without a point last', () => {
    const rows = junctionsOfElement(js, 'w1', pointOf, { x: 0, y: 0, z: 0 });
    expect(rows.map((r) => r.junction.id)).toEqual(['j-near', 'j-far', 'j-none']);
    expect(rows[0].distance).toBeCloseTo(1);
    expect(rows[2].distance).toBeNull();
  });

  test('without a click, id order', () => {
    expect(junctionsOfElement(js, 'w1', pointOf).map((r) => r.junction.id)).toEqual(['j-far', 'j-near', 'j-none']);
  });

  test('none', () => {
    expect(junctionsOfElement(js, 'w9', pointOf)).toEqual([]);
  });
});

test('formatDistance', () => {
  expect(formatDistance(1.234)).toBe('1.23 m from the click');
  expect(formatDistance(1.234, (m) => String(Math.round(m * 1000)), 'mm')).toBe('1234 mm from the click');
});

test('createCycler steps through and wraps per key', () => {
  const c = createCycler();
  expect(c.next('a', ['x', 'y'])).toBe('x');
  expect(c.next('a', ['x', 'y'])).toBe('y');
  expect(c.next('b', ['p'])).toBe('p');
  expect(c.next('a', ['x', 'y'])).toBe('x');
  expect(c.next('a', [])).toBeNull();
});
