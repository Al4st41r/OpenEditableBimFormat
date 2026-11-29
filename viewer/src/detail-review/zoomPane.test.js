import { describe, it, expect } from 'vitest';
import { zoomAtPoint } from './zoomPane.js';
import { splitFraction } from '../ui/splitPane.js';

describe('zoomAtPoint', () => {
  it('keeps the point under the pointer where it was', () => {
    const z = zoomAtPoint({ k: 1, x: 0, y: 0 }, { x: 100, y: 50 }, 2);
    expect(z).toEqual({ k: 2, x: -100, y: -50 });
    // the content point under (100, 50) before and after: (p - offset) / k
    expect((100 - z.x) / z.k).toBe(100);
  });
  it('stays within its limits', () => {
    expect(zoomAtPoint({ k: 39, x: 0, y: 0 }, { x: 0, y: 0 }, 2).k).toBe(40);
    expect(zoomAtPoint({ k: 0.25, x: 0, y: 0 }, { x: 0, y: 0 }, 0.5).k).toBe(0.2);
  });
});

describe('splitFraction', () => {
  it('is the pointer share of the width, within limits', () => {
    expect(splitFraction(300, { left: 100, width: 400 })).toBe(0.5);
    expect(splitFraction(0, { left: 100, width: 400 })).toBe(0.15);
    expect(splitFraction(900, { left: 100, width: 400 })).toBe(0.85);
    expect(splitFraction(10, { left: 0, width: 0 })).toBe(0.5);
  });
});
