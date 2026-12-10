import { describe, test, expect } from 'vitest';
import {
  faceAlignedSlabProfileIds, isFaceAlignedSlabProfile, slabProfilePickerOptions, slabProfileBandTotal, withSlabProfile, withSlabAxis,
  axisFromAngle, angleOfAxis, slabEdges, slabAxisOptions,
} from './slabProfileFields.js';

const top    = { id: 'fl-top', profile_type: 'slab', alignment: 'top-face', assembly: [{ thickness: 0.05 }, { thickness: 0.15 }, { type: 'region', vertices: [] }] };
const bottom = { id: 'fl-bottom', profile_type: 'slab', alignment: 'bottom-face', assembly: [{ thickness: 0.2 }] };
const centre = { id: 'slab-centre', profile_type: 'slab', alignment: 'center', assembly: [{ thickness: 0.2 }] };
const wall   = { id: 'wall', profile_type: 'wall', alignment: 'center', assembly: [{ thickness: 0.1 }] };
const sub    = { id: 'sub', profile_type: 'slab', alignment: 'top-face', detail: true, assembly: [{ thickness: 0.1 }] };

const slab = { id: 'slab-a', type: 'Slab', thickness_m: 0.3, material_id: 'mat-a' };
// a 4 x 3 rectangle: edge 1 runs +x, edge 2 +y, edge 3 -x, edge 4 -y
const rect = { segments: [
  { type: 'line', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
  { type: 'line', start: { x: 4, y: 0 }, end: { x: 4, y: 3 } },
  { type: 'line', start: { x: 4, y: 3 }, end: { x: 0, y: 3 } },
  { type: 'line', start: { x: 0, y: 3 }, end: { x: 0, y: 0 } },
] };

describe('slab profile picker (#249)', () => {
  test('lists only slab profiles aligned to a face, not sub-assemblies', () => {
    expect(faceAlignedSlabProfileIds([wall, top, centre, bottom, sub])).toEqual(['fl-bottom', 'fl-top']);
  });

  test('one profile at a time, for the Model tab default slab profile list', () => {
    expect([wall, top, centre, bottom, sub, null].map(isFaceAlignedSlabProfile)).toEqual([false, true, false, true, false, false]);
  });

  test('offers none first, selected when the slab has no profile', () => {
    const opts = slabProfilePickerOptions(['fl-bottom', 'fl-top'], undefined);
    expect(opts.map((o) => o.value)).toEqual(['', 'fl-bottom', 'fl-top']);
    expect(opts[0]).toMatchObject({ label: '— none —', selected: true });
  });

  test('selects the slab profile; a profile not in the list shows as missing', () => {
    expect(slabProfilePickerOptions(['fl-top'], 'fl-top').find((o) => o.selected).value).toBe('fl-top');
    const missing = slabProfilePickerOptions(['fl-top'], 'gone');
    expect(missing.find((o) => o.selected)).toMatchObject({ value: 'gone', disabled: true });
  });

  test('choosing a profile writes profile_id and takes the band total as the thickness', () => {
    expect(slabProfileBandTotal(top)).toBe(0.2);
    expect(withSlabProfile(slab, 'fl-top', top)).toEqual({ ...slab, profile_id: 'fl-top', thickness_m: 0.2 });
  });

  test('none removes profile_id and the axis with it', () => {
    const laid = { ...slab, profile_id: 'fl-top', profile_x_axis: { x: 0, y: 1 } };
    const out = withSlabProfile(laid, '', null);
    expect(out).not.toHaveProperty('profile_id');
    expect(out).not.toHaveProperty('profile_x_axis');
    expect(out.thickness_m).toBe(0.3);
  });

  test('changing the profile keeps the axis', () => {
    const laid = { ...slab, profile_id: 'fl-top', profile_x_axis: { x: 0, y: 1 } };
    expect(withSlabProfile(laid, 'fl-bottom', bottom).profile_x_axis).toEqual({ x: 0, y: 1 });
  });
});

describe('slab profile x axis (#249)', () => {
  test('writes profile_x_axis as a unit vector; null removes it', () => {
    expect(withSlabAxis(slab, { x: 0, y: 2 }).profile_x_axis).toEqual({ x: 0, y: 1 });
    expect(withSlabAxis({ ...slab, profile_x_axis: { x: 0, y: 1 } }, null)).not.toHaveProperty('profile_x_axis');
  });

  test('angles turn to directions and back', () => {
    expect(axisFromAngle(90)).toEqual({ x: 0, y: 1 });
    expect(angleOfAxis({ x: 0, y: 1 })).toBe(90);
    expect(angleOfAxis({ x: -1, y: 0 })).toBe(180);
    expect(angleOfAxis(undefined)).toBe(0);
    expect(angleOfAxis(axisFromAngle(30))).toBe(30);
  });

  test('edges of the boundary, numbered from 1', () => {
    expect(slabEdges(rect).map((e) => [e.index, e.axis.x, e.axis.y, e.length])).toEqual([
      [1, 1, 0, 4], [2, 0, 1, 3], [3, -1, 0, 4], [4, 0, -1, 3],
    ]);
  });

  test('offers world +x and each edge; world +x when the field is absent', () => {
    const opts = slabAxisOptions(slab, rect);
    expect(opts.map((o) => o.value)).toEqual(['', 'edge-1', 'edge-2', 'edge-3', 'edge-4']);
    expect(opts.find((o) => o.selected).value).toBe('');
    expect(opts[2]).toMatchObject({ label: 'Along edge 2 (90°)', axis: { x: 0, y: 1 } });
  });

  test('selects the edge the axis runs along, else a custom angle', () => {
    expect(slabAxisOptions({ ...slab, profile_x_axis: { x: 0, y: 3 } }, rect).find((o) => o.selected).value).toBe('edge-2');
    const custom = slabAxisOptions({ ...slab, profile_x_axis: axisFromAngle(30) }, rect).find((o) => o.selected);
    expect(custom).toMatchObject({ value: 'custom', label: 'Custom (30°)', disabled: true });
  });
});
