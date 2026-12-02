import { describe, test, expect } from 'vitest';
import { scrollCues } from './toolbarScroll.js';

describe('scrollCues', () => {
  test('no cues when everything fits', () => {
    expect(scrollCues({ scrollLeft: 0, clientWidth: 400, scrollWidth: 400 })).toEqual({ left: false, right: false });
  });
  test('right cue at the start of an overflowing row', () => {
    expect(scrollCues({ scrollLeft: 0, clientWidth: 390, scrollWidth: 1174 })).toEqual({ left: false, right: true });
  });
  test('both cues part-way along', () => {
    expect(scrollCues({ scrollLeft: 200, clientWidth: 390, scrollWidth: 1174 })).toEqual({ left: true, right: true });
  });
  test('left cue only at the far end', () => {
    expect(scrollCues({ scrollLeft: 784, clientWidth: 390, scrollWidth: 1174 })).toEqual({ left: true, right: false });
  });
  test('sub-pixel rounding is ignored', () => {
    expect(scrollCues({ scrollLeft: 1, clientWidth: 390, scrollWidth: 391 })).toEqual({ left: false, right: false });
  });
});
