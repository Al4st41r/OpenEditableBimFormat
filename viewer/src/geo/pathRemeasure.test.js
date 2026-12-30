/**
 * pathRemeasure.test.js — the cases of fixtures/geo/merge-remeasure.json (#388), shared with the Python importer's
 * test_ifc_merge_kept_388.py.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { remeasure } from './pathRemeasure.js';

const { cases } = JSON.parse(readFileSync(fileURLToPath(new URL('../../../fixtures/geo/merge-remeasure.json', import.meta.url)), 'utf8'));

describe('measuring along the kept path (merge-remeasure.json)', () => {
  it.each(cases.map(c => [c.name, c]))('%s', (_, c) => {
    const before = JSON.stringify(c);
    const res = remeasure(c.folder, c.in, c.from, c.to);
    expect(JSON.stringify(c)).toBe(before);
    if (c.out === null) { expect(res).toBeNull(); return; }
    expect(res.beyond).toBe(c.beyond);
    expect(Object.keys(res.doc).sort()).toEqual(Object.keys(c.out).sort());
    for (const [k, want] of Object.entries(c.out)) {
      if (typeof want === 'number') expect(Math.abs(res.doc[k] - want), `${k}: ${res.doc[k]} != ${want}`).toBeLessThan(1e-4);
      else expect(res.doc[k], k).toEqual(want);
      expect(Object.is(res.doc[k], -0), k).toBe(false);
    }
  });

  it('gives null for a malformed segment or a path of one point', () => {
    const line = { segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 }, end: { x: 1, y: 0, z: 0 } }] };
    for (const bad of [{ segments: [] }, { segments: [{ type: 'line', start: { x: 0, y: 0, z: 0 } }] }, null]) {
      expect(remeasure('openings', { path_position: 0, width_m: 1 }, line, bad)).toBeNull();
      expect(remeasure('openings', { path_position: 0, width_m: 1 }, bad, line)).toBeNull();
    }
  });
});
