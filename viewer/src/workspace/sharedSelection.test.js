import { describe, it, expect } from 'vitest';
import { selectionOfPrism, prismIdsOf, sameSelection, createSharedSelection } from './sharedSelection.js';

// a model as buildAxoModel gives it: a member of two layers and a region of three units, then a plain region
const model = {
  prisms: [
    { id: 'item-0', kind: 'member', role: 'wall', layer: 0 },
    { id: 'item-1', kind: 'member', role: 'wall', layer: 1 },
    { id: 'item-2', kind: 'member', role: 'slab', layer: 0 },
    { id: 'item-3', kind: 'region', regionIndex: 0 },
    { id: 'item-4', kind: 'region', regionIndex: 0 },
    { id: 'item-5', kind: 'region', regionIndex: 0 },
    { id: 'item-6', kind: 'region', regionIndex: 1 },
  ],
};

describe('selectionOfPrism', () => {
  it('names the member or region a solid belongs to', () => {
    expect(selectionOfPrism(model.prisms[1])).toEqual({ type: 'member', role: 'wall' });
    expect(selectionOfPrism(model.prisms[4])).toEqual({ type: 'region', index: 0 });
    expect(selectionOfPrism(null)).toBeNull();
    expect(selectionOfPrism({ kind: 'other' })).toBeNull();
  });
});

describe('prismIdsOf', () => {
  it('covers every solid of a member, every unit of a region, and the regions selected with it', () => {
    expect(prismIdsOf(model, { type: 'member', role: 'wall' })).toEqual(['item-0', 'item-1']);
    expect(prismIdsOf(model, { type: 'region', index: 0, vertex: 2 })).toEqual(['item-3', 'item-4', 'item-5']);
    expect(prismIdsOf(model, { type: 'region', index: 1, also: [0] })).toHaveLength(4);
  });
  it('covers nothing for a mark, no selection or no model', () => {
    expect(prismIdsOf(model, { type: 'annotation', index: 0 })).toEqual([]);
    expect(prismIdsOf(model, null)).toEqual([]);
    expect(prismIdsOf(null, { type: 'member', role: 'wall' })).toEqual([]);
  });
});

describe('sameSelection', () => {
  it('ignores a selected vertex and the order of regions selected together', () => {
    expect(sameSelection({ type: 'region', index: 0 }, { type: 'region', index: 0, vertex: 1 })).toBe(true);
    expect(sameSelection({ type: 'region', index: 0, also: [1] }, { type: 'region', index: 1, also: [0] })).toBe(true);
    expect(sameSelection({ type: 'member', role: 'a' }, { type: 'member', role: 'b' })).toBe(false);
    expect(sameSelection(null, null)).toBe(true);
    expect(sameSelection(null, { type: 'member', role: 'a' })).toBe(false);
  });
});

describe('createSharedSelection', () => {
  it('a 2D selection lights every solid it covers', () => {
    const s = createSharedSelection();
    s.fromEditor(model, { type: 'member', role: 'wall' });
    expect(s.highlighted(model)).toEqual(['item-0', 'item-1']);
    expect(s.item()).toBeNull();
  });

  it('a pick in 3D selects its member in 2D and lights only the solid picked', () => {
    const s = createSharedSelection();
    const r = s.pick(model, 'item-1');
    expect(r).toEqual({ changed: true, selection: { type: 'member', role: 'wall' } });
    s.fromEditor(model, r.selection);   // the editor refreshes with it
    expect(s.highlighted(model)).toEqual(['item-1']);
  });

  it('a second solid of the same member narrows the pick without changing the 2D selection', () => {
    const s = createSharedSelection();
    s.fromEditor(model, s.pick(model, 'item-3').selection);
    const r = s.pick(model, 'item-5');
    expect(r.changed).toBe(false);
    expect(s.highlighted(model)).toEqual(['item-5']);
  });

  it('picking the picked solid again, or nothing, clears both panes', () => {
    const s = createSharedSelection();
    s.fromEditor(model, s.pick(model, 'item-6').selection);
    expect(s.pick(model, 'item-6')).toEqual({ changed: true, selection: null });
    expect(s.highlighted(model)).toEqual([]);
    expect(s.pick(model, null)).toEqual({ changed: false, selection: null });
  });

  it('a 2D selection elsewhere drops the picked solid', () => {
    const s = createSharedSelection();
    s.fromEditor(model, s.pick(model, 'item-0').selection);
    s.fromEditor(model, { type: 'region', index: 1 });
    expect(s.item()).toBeNull();
    expect(s.highlighted(model)).toEqual(['item-6']);
  });
});
