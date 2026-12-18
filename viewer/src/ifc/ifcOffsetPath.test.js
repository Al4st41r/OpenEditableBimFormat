/**
 * ifcOffsetPath.test.js — a wall's start and end offsets in the browser IFC exporter (#315), as ifc_exporter._offset_path.
 */

import { describe, it, expect } from 'vitest';
import { offsetPath } from './ifcOffsetPath.js';
import { exportBundleToIfc } from './ifcExporter.js';

const P = (x, y, z = 0) => ({ x, y, z });
const lineSeg = (a, b) => ({ type: 'line', start: a, end: b });
const near = (p, x, y, z = 0) => {
  expect(p.x).toBeCloseTo(x, 9); expect(p.y).toBeCloseTo(y, 9); expect(p.z).toBeCloseTo(z, 9);
};
// a quarter circle of radius 2 about the origin, from (2, 0) to (0, 2), anticlockwise
const quarter = (z1 = 0) => ({
  type: 'arc', start: P(2, 0), mid: P(2 * Math.cos(Math.PI / 4), 2 * Math.sin(Math.PI / 4), z1 / 2), end: P(0, 2, z1),
});

describe('offsetPath', () => {
  it('trims a line at both ends and leaves the input alone', () => {
    const path = { id: 'p', segments: [lineSeg(P(0, 0), P(4, 0))] };
    const copy = JSON.parse(JSON.stringify(path));
    const out = offsetPath(path, 0.5, 0.25);
    near(out.segments[0].start, 0.5, 0);
    near(out.segments[0].end, 3.75, 0);
    expect(path).toEqual(copy);
  });

  it('extends a line for negative offsets', () => {
    const out = offsetPath({ segments: [lineSeg(P(0, 0), P(4, 0))] }, -1, -0.5);
    near(out.segments[0].start, -1, 0);
    near(out.segments[0].end, 4.5, 0);
  });

  it('drops a first segment the trim swallows', () => {
    const path = { segments: [lineSeg(P(0, 0), P(1, 0)), lineSeg(P(1, 0), P(1, 3))] };
    const out = offsetPath(path, 1.5, 0);
    expect(out.segments).toHaveLength(1);
    near(out.segments[0].start, 1, 0.5);
    near(out.segments[0].end, 1, 3);
  });

  it('trims an arc, keeping its radius and putting the mid half-way', () => {
    const out = offsetPath({ segments: [quarter()] }, Math.PI / 2, 0);   // a quarter of its length (pi)
    const s = out.segments[0];
    const a = Math.PI / 8 * 2;   // start moved by a quarter of the sweep
    near(s.start, 2 * Math.cos(a), 2 * Math.sin(a));
    near(s.end, 0, 2);
    expect(Math.hypot(s.mid.x, s.mid.y)).toBeCloseTo(2, 9);
    expect(Math.atan2(s.mid.y, s.mid.x)).toBeCloseTo((a + Math.PI / 2) / 2, 9);
  });

  it('extends an arc with a straight piece along its tangent, rising with it', () => {
    const out = offsetPath({ segments: [quarter(1)] }, -1, 0);
    expect(out.segments).toHaveLength(2);
    const pre = out.segments[0];
    expect(pre.type).toBe('line');
    near(pre.end, 2, 0, 0);
    const length = Math.hypot(Math.PI, 1);
    near(pre.start, 2, -Math.PI / length, -1 / length);   // the tangent (0, pi, 1) / length, times -1
  });

  it('trims a points segment and keeps extra keys', () => {
    const seg = { type: 'spline', points: [{ ...P(0, 0), tag: 'a' }, P(1, 0), P(1, 2)] };
    const out = offsetPath({ segments: [seg] }, 1.5, 0);
    expect(out.segments[0].points).toHaveLength(2);
    near(out.segments[0].points[0], 1, 0.5);
    near(out.segments[0].points[1], 1, 2);
    const kept = offsetPath({ segments: [seg] }, 0.5, 0).segments[0].points[0];
    expect(kept.tag).toBe('a');
  });

  it('ignores offsets that use up the whole path', () => {
    const path = { segments: [lineSeg(P(0, 0), P(4, 0))] };
    expect(offsetPath(path, 2, 2)).toBe(path);
    expect(offsetPath(path, 3, 3)).toBe(path);
    expect(offsetPath(path, 0, 0)).toBe(path);
  });

  it('drops closed', () => {
    const path = { closed: true, segments: [lineSeg(P(0, 0), P(4, 0)), lineSeg(P(4, 0), P(0, 0))] };
    const out = offsetPath(path, 0.5, 0);
    expect('closed' in out).toBe(false);
    expect(path.closed).toBe(true);
  });
});

describe('exportBundleToIfc with offsets', () => {
  const adapter = (elem) => {
    const files = {
      'manifest.json': { project_name: 'T315' },
      'model.json': { elements: ['w1'] },
      'materials/library.json': { materials: [{ id: 'm', name: 'Brick' }] },
      'elements/w1.json': { id: 'w1', type: 'Element', description: 'Wall', ifc_type: 'IfcWall', path_id: 'p', profile_id: 'pr', ...elem },
      'paths/p.json': { id: 'p', type: 'Path', segments: [lineSeg(P(0, 0), P(4, 0))] },
      'profiles/pr.json': { id: 'pr', type: 'Profile', assembly: [{ layer: 1, name: 'Leaf', material_id: 'm', thickness: 0.1, function: 'structure' }] },
    };
    return { async readJson(p) { if (!(p in files)) throw new Error(`Missing: ${p}`); return JSON.parse(JSON.stringify(files[p])); } };
  };
  const depth = async (elem) => {
    const text = await exportBundleToIfc(adapter(elem));
    const m = text.match(/IFCEXTRUDEDAREASOLID\([^;]*\);/);
    return Number(m[0].replace(/\)\s*;$/, '').split(',').pop());
  };

  it('extrudes the trimmed length', async () => {
    expect(await depth({})).toBeCloseTo(4, 6);
    expect(await depth({ start_offset: 0.5, end_offset: -0.25 })).toBeCloseTo(3.75, 6);
  });
});
