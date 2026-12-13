import { describe, test, expect, beforeEach } from 'vitest';
import { plainShapes, shapesForView, setCoursing, coursingOn, onCoursingChange, initCoursing } from './coursing.js';

const coursed = { layer: 'brick', region: [], repeat: { h: 0.075 }, rowTop: 0.2, jointMaterialId: 'mortar', bed: 0.01, materialId: 'm' };

describe('plainShapes', () => {
  test('drops the coursing fields and keeps the rest', () => {
    const [p] = plainShapes([coursed]);
    expect(p).toEqual({ layer: 'brick', region: [], materialId: 'm' });
    expect(coursed.repeat).toBeDefined();   // the input is not changed
  });
  test('returns a shape with no coursing as it is', () => {
    const s = { layer: 'a', materialId: 'm' };
    expect(plainShapes([s])[0]).toBe(s);
  });
  test('shapesForView follows the setting', () => {
    expect(shapesForView([coursed], true)[0]).toBe(coursed);
    expect(shapesForView([coursed], false)[0].repeat).toBeUndefined();
  });
});

describe('the setting', () => {
  beforeEach(() => setCoursing(false, { persist: false }));
  test('is off by default and tells listeners', () => {
    const seen = [];
    const off = onCoursingChange((v) => seen.push(v));
    expect(coursingOn()).toBe(false);
    setCoursing(true, { persist: false });
    setCoursing(true, { persist: false });
    off();
    setCoursing(false, { persist: false });
    expect(seen).toEqual([true]);
  });
  test('?courses=1 starts it on', () => {
    expect(initCoursing('?courses=1')).toBe(true);
    expect(initCoursing('?courses=0')).toBe(false);
    expect(initCoursing('')).toBe(false);
  });
});
