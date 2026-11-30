import { describe, it, expect } from 'vitest';
import { isMembranePrism, markMembranes, axoMaterialParams, AXO_MEMBRANE_OFFSET, AXO_REGION_OFFSET, AXO_MEMBER_OFFSET, AXO_HIGHLIGHT_OFFSET } from './membrane.js';

const mats = { dpc: { category: 'membrane' }, brick: { category: 'masonry' } };

describe('isMembranePrism', () => {
  it('uses the function of a member or sample solid', () => {
    expect(isMembranePrism({ kind: 'member', function: 'membrane', materialId: 'brick' }, mats)).toBe(true);
    expect(isMembranePrism({ kind: 'member', function: 'structure', materialId: 'brick' }, mats)).toBe(false);
  });
  it('uses the material category of a region', () => {
    expect(isMembranePrism({ kind: 'region', materialId: 'dpc' }, mats)).toBe(true);
    expect(isMembranePrism({ kind: 'region', materialId: 'dpc' }, new Map(Object.entries(mats)))).toBe(true);
    expect(isMembranePrism({ kind: 'region', materialId: 'brick' }, mats)).toBe(false);
  });
  it('copes with no materials or an unknown material', () => {
    expect(isMembranePrism({ kind: 'region', materialId: 'x' })).toBe(false);
    expect(isMembranePrism({ kind: 'region' }, mats)).toBe(false);
  });
  it('marks every prism of a model', () => {
    const model = { prisms: [{ function: 'membrane' }, { materialId: 'dpc' }, { materialId: 'brick' }] };
    expect(markMembranes(model, mats)).toEqual([true, true, false]);
  });
});

describe('axoMaterialParams', () => {
  const m = axoMaterialParams({ membrane: true, region: true });
  const r = axoMaterialParams({ region: true });
  const s = axoMaterialParams({});
  it('orders membrane nearer than region nearer than member', () => {
    expect(m.polygonOffsetFactor).toBe(AXO_MEMBRANE_OFFSET);
    expect(r.polygonOffsetFactor).toBe(AXO_REGION_OFFSET);
    expect(s.polygonOffsetFactor).toBe(AXO_MEMBER_OFFSET);
    expect(m.polygonOffsetFactor).toBeLessThan(r.polygonOffsetFactor);
    expect(r.polygonOffsetFactor).toBeLessThan(s.polygonOffsetFactor);
    expect(r.polygonOffsetUnits).toBe(r.polygonOffsetFactor);
  });
  it('never pulls a membrane in front of its own outline (lines are at true depth)', () => {
    expect(m.polygonOffsetFactor).toBeGreaterThanOrEqual(0);
    expect(m.polygonOffsetUnits).toBeGreaterThanOrEqual(0);
  });
  it('keeps the selection highlight nearest', () => {
    expect(AXO_HIGHLIGHT_OFFSET).toBeLessThan(m.polygonOffsetFactor);
  });
});
