import { describe, it, expect, vi } from 'vitest';
import { createLiveModel, modelKey } from './liveModel.js';

const doc = { id: 'd1', members: [{ role: 'wall', profile_id: 'p1' }], geometry: { extrusion_m: 1, regions: [] } };
const profiles = { p1: { width: 0.1 }, p2: { width: 0.2 } };

describe('modelKey', () => {
  it('changes with the detail and with a profile it uses, not with another profile', () => {
    const k = modelKey(doc, profiles);
    expect(modelKey(doc, { ...profiles, p2: { width: 0.3 } })).toBe(k);
    expect(modelKey(doc, { ...profiles, p1: { width: 0.3 } })).not.toBe(k);
    expect(modelKey({ ...doc, description: 'x' }, profiles)).not.toBe(k);
    expect(modelKey(null, profiles)).toBe('');
  });
});

describe('createLiveModel', () => {
  it('builds only when something changed, and says whether the detail is the one shown before', () => {
    const build = vi.fn((d) => ({ id: d.id, prisms: [] }));
    const live = createLiveModel({ build });
    const a = live.update(doc, profiles);
    expect(a).toMatchObject({ changed: true, sameDetail: false });
    expect(live.update(doc, profiles)).toMatchObject({ changed: false, sameDetail: true });
    expect(build).toHaveBeenCalledTimes(1);
    const edited = live.update({ ...doc, description: 'edited' }, profiles);
    expect(edited).toMatchObject({ changed: true, sameDetail: true });
    expect(live.update({ ...doc, id: 'd2' }, profiles)).toMatchObject({ changed: true, sameDetail: false });
    expect(build).toHaveBeenCalledTimes(3);
  });

  it('keeps the last model when an edit cannot be built, and clears with no detail', () => {
    let fail = false;
    const live = createLiveModel({ build: (d) => { if (fail) throw new Error('bad'); return { id: d.id }; } });
    const first = live.update(doc, profiles).model;
    fail = true;
    const r = live.update({ ...doc, description: 'half made' }, profiles);
    expect(r).toMatchObject({ changed: false, error: 'bad' });
    expect(live.current()).toBe(first);
    expect(live.update(null, profiles)).toMatchObject({ model: null, changed: true });
    live.reset();
    expect(live.current()).toBeNull();
  });

  it('builds a real model with buildAxoModel by default', () => {
    const live = createLiveModel();
    const r = live.update({ id: 'd', plane: 'section', members: [], geometry: { extrusion_m: 0.5, regions: [{ material_id: 'm', vertices: [{ x: 0, y: 0 }, { x: 0.1, y: 0 }, { x: 0.1, y: 0.1 }] }] } }, {});
    expect(r.model.prisms).toHaveLength(1);
  });

  it('rebuilds when the walls\' tops change, and passes them to the build (#222)', () => {
    const build = vi.fn((d, ctx) => ({ id: d.id, tops: ctx.memberTops ?? null }));
    const live = createLiveModel({ build });
    const doc = { id: 'd', members: [] };
    expect(live.update(doc, {}).model.tops).toBeNull();
    expect(live.update(doc, {}, new Map()).changed).toBe(false);   // no tops: as before
    const tops = new Map([['wall', { heightM: 2 }]]);
    const r = live.update(doc, {}, tops);
    expect(r).toMatchObject({ changed: true, sameDetail: true });
    expect(r.model.tops).toBe(tops);
    expect(live.update(doc, {}, new Map([['wall', { heightM: 2 }]])).changed).toBe(false);
    expect(live.update(doc, {}, new Map([['wall', { heightM: 2.5 }]])).changed).toBe(true);
  });

  it('rebuilds when the mitres between the walls change, and passes them to the build (#274)', () => {
    const build = vi.fn((d, ctx) => ({ id: d.id, mitres: ctx.mitres ?? null }));
    const live = createLiveModel({ build });
    const doc = { id: 'd', members: [] };
    const tops = new Map([['wall', { heightM: 2 }]]);
    const mitres = (h) => ({ J: { x: 0, y: 0 }, list: [{ wall: 'e', d0: { x: 1, y: 0 }, d1: null }], walls: { e: { heightM: h } } });
    expect(live.update(doc, {}, tops).model.mitres).toBeNull();
    const r = live.update(doc, {}, tops, mitres(2));
    expect(r.changed).toBe(true);
    expect(r.model.mitres).toEqual(mitres(2));
    expect(live.update(doc, {}, tops, mitres(2)).changed).toBe(false);
    expect(live.update(doc, {}, tops, mitres(3)).changed).toBe(true);
  });
});
