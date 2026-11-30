import { test, expect, describe } from 'vitest';
import * as THREE from 'three';
import { DEFAULT_FRAME_PARAMS, FRAME_LIMITS, frameBoxes, normaliseFrameParams } from './frameGenerator.js';
import {
  isUniform, uniformValue, setBayCount, setUniformSpacing, setBayWidth, setStoreyCount, setUniformStoreyHeight,
  setStoreyHeight, roofLevel, setOrigin, setMemberSize, setMaterial, setOption, frameCounts, describeCounts,
} from './framePanel.js';
import { FramePreview } from './framePreview.js';

const base = () => structuredClone(DEFAULT_FRAME_PARAMS);

describe('grid', () => {
  test('adding bays repeats the last bay width; removing takes them off the end', () => {
    let p = setBayWidth(base(), 'x', 2, 4.5);
    p = setBayCount(p, 'x', 5);
    expect(p.baysX).toEqual([6, 6, 4.5, 4.5, 4.5]);
    expect(setBayCount(p, 'x', 2).baysX).toEqual([6, 6]);
    expect(setBayCount(base(), 'y', 4).baysY).toEqual([6, 6, 6, 6]);
  });

  test('the bay count is a whole number within the limits', () => {
    expect(setBayCount(base(), 'x', 0).baysX).toHaveLength(1);
    expect(setBayCount(base(), 'x', 99).baysX).toHaveLength(FRAME_LIMITS.maxBays);
    expect(setBayCount(base(), 'x', 2.6).baysX).toHaveLength(3);
  });

  test('the uniform spacing resets every bay along its axis and leaves the other axis', () => {
    let p = setBayWidth(base(), 'x', 0, 3);
    expect(isUniform(p.baysX)).toBe(false);
    p = setUniformSpacing(p, 'x', 7.5);
    expect(p.baysX).toEqual([7.5, 7.5, 7.5]);
    expect(isUniform(p.baysX)).toBe(true);
    expect(p.baysY).toEqual([6, 6]);
  });

  test('spacings and widths are clamped and rounded', () => {
    expect(setUniformSpacing(base(), 'y', 0.1).baysY).toEqual([FRAME_LIMITS.minSpacing, FRAME_LIMITS.minSpacing]);
    expect(setBayWidth(base(), 'y', 1, 100).baysY[1]).toBe(FRAME_LIMITS.maxSpacing);
    expect(setBayWidth(base(), 'x', 0, 0.1 + 0.2 + 5).baysX[0]).toBe(5.3);
  });

  test('a bay out of range or a value that is not a number changes nothing', () => {
    expect(setBayWidth(base(), 'x', 9, 4).baysX).toEqual([6, 6, 6]);
    expect(setUniformSpacing(base(), 'x', NaN).baysX).toEqual([6, 6, 6]);
  });

  test('the input is never changed', () => {
    const p = base();
    setBayCount(p, 'x', 8); setUniformSpacing(p, 'x', 3); setBayWidth(p, 'y', 0, 2); setOrigin(p, 'x', 4);
    expect(p).toEqual(DEFAULT_FRAME_PARAMS);
  });

  test('the origin moves freely', () => {
    const p = setOrigin(setOrigin(base(), 'x', -12.5), 'y', 3);
    expect(p.origin).toEqual({ x: -12.5, y: 3 });
    expect(setOrigin(base(), 'x', 'abc').origin).toEqual({ x: 0, y: 0 });
  });

  test('the uniform value is the first bay', () => {
    expect(uniformValue([4, 5])).toBe(4);
    expect(isUniform([])).toBe(false);
  });
});

describe('levels', () => {
  test('storeys added take the top storey height; the roof level is the sum', () => {
    let p = setStoreyHeight(base(), 1, 4);
    p = setStoreyCount(p, 4);
    expect(p.storeyHeights).toEqual([3.5, 4, 4, 4]);
    expect(roofLevel(p)).toBe(15.5);
    expect(setStoreyCount(p, 1).storeyHeights).toEqual([3.5]);
  });

  test('the uniform height resets every storey, within the limits', () => {
    const p = setUniformStoreyHeight(setStoreyHeight(base(), 0, 5), 3);
    expect(p.storeyHeights).toEqual([3, 3]);
    expect(setUniformStoreyHeight(base(), 50).storeyHeights).toEqual([FRAME_LIMITS.maxHeight, FRAME_LIMITS.maxHeight]);
    expect(setStoreyHeight(base(), 0, 1).storeyHeights[0]).toBe(FRAME_LIMITS.minHeight);
    expect(setStoreyCount(base(), 50).storeyHeights).toHaveLength(FRAME_LIMITS.maxStoreys);
  });
});

describe('members and options', () => {
  test('member sizes are set in metres and clamped', () => {
    const p = setMemberSize(base(), 'column', 'width_m', 0.45);
    expect(p.column).toEqual({ ...DEFAULT_FRAME_PARAMS.column, width_m: 0.45 });
    expect(setMemberSize(base(), 'beam', 'depth_m', 9).beam.depth_m).toBe(FRAME_LIMITS.maxSize);
    expect(setMemberSize(base(), 'floor', 'thickness_m', 0).floor.thickness_m).toBe(FRAME_LIMITS.minSize);
  });

  test('materials and options', () => {
    expect(setMaterial(base(), 'roof', 'mat-concrete').roof.material_id).toBe('mat-concrete');
    expect(setOption(base(), 'junctions', false).junctions).toBe(false);
    const p = setOption(base(), 'floor.ground_slab', false);
    expect(p.floor).toEqual({ ...DEFAULT_FRAME_PARAMS.floor, ground_slab: false });
  });
});

describe('summary', () => {
  test('the default frame counts as the generator builds it', () => {
    expect(frameCounts(base())).toEqual({ columns: 24, beams: 34, slabs: 3, junctions: 24 });
    expect(describeCounts(frameCounts(base()))).toBe('24 columns, 34 beams, 3 slabs, 24 junctions');
  });

  test('no ground slab and no junctions', () => {
    let p = setOption(setOption(base(), 'floor.ground_slab', false), 'junctions', false);
    p = setStoreyCount(setBayCount(setBayCount(p, 'x', 1), 'y', 1), 1);
    expect(frameCounts(p)).toEqual({ columns: 4, beams: 4, slabs: 1, junctions: 0 });
    expect(describeCounts(frameCounts(p))).toBe('4 columns, 4 beams, 1 slab');
  });
});

describe('FramePreview', () => {
  test('draws one box per member and clear empties its group', () => {
    const parent = new THREE.Group();
    let renders = 0;
    const preview = new FramePreview(parent, () => { renders++; });
    expect(parent.children).toContain(preview.group);
    const n = preview.update(base());
    expect(n).toBe(frameBoxes(normaliseFrameParams(base())).length);
    expect(preview.group.children).toHaveLength(n);
    const col = preview.group.children.find((m) => m.userData.frameKind === 'column');
    const box = frameBoxes(normaliseFrameParams(base())).find((b) => b.kind === 'column');
    expect(col.scale.z).toBeCloseTo(box.max.z - box.min.z);
    preview.update(setBayCount(base(), 'x', 1));
    expect(preview.group.children.length).toBeLessThan(n);
    preview.clear();
    expect(preview.group.children).toHaveLength(0);
    preview.dispose();
    expect(parent.children).not.toContain(preview.group);
    expect(renders).toBeGreaterThan(2);
  });
});
