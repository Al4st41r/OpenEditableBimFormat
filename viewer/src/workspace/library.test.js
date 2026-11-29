import { describe, it, expect } from 'vitest';
import { buildLibrary } from './library.js';

const ctx = {
  profiles: {
    'profile-cavity-250': { description: 'Cavity wall', width: 0.29, assembly: [{}, {}, {}, {}] },
    'profile-brick-leaf': { width: 0.102, assembly: [{}] },
  },
  details: [
    { id: 'detail-wall-section', plane: 'section', description: 'Wall at the eaves' },
    { id: 'detail-corner', plane: 'plan', description: 'Corner' },
  ],
  junctions: [{ id: 'j1', detail_id: 'detail-corner' }, { id: 'j2', detail_id: 'detail-corner' }],
};

describe('buildLibrary', () => {
  it('lists every profile and detail, sorted, with short labels and a summary', () => {
    const lib = buildLibrary(ctx);
    expect(lib.profiles.map((p) => p.id)).toEqual(['profile-brick-leaf', 'profile-cavity-250']);
    expect(lib.profiles[1]).toMatchObject({ kind: 'profile', label: 'cavity-250', meta: '290 mm · 4 layers', unsaved: false });
    expect(lib.profiles[0].meta).toBe('102 mm · 1 layer');
    expect(lib.details.map((d) => d.label)).toEqual(['corner', 'wall-section']);
    expect(lib.details[0]).toMatchObject({ kind: 'detail', meta: 'plan · 2', title: 'detail-corner: Corner' });
    expect(lib.total).toEqual({ profiles: 2, details: 2 });
  });

  it('filters on the id, the description and the plane, and keeps the totals', () => {
    expect(buildLibrary(ctx, 'EAVES').details.map((d) => d.id)).toEqual(['detail-wall-section']);
    expect(buildLibrary(ctx, 'cavity').profiles.map((p) => p.id)).toEqual(['profile-cavity-250']);
    const plan = buildLibrary(ctx, ' plan ');
    expect(plan.details.map((d) => d.id)).toEqual(['detail-corner']);
    expect(plan.profiles).toEqual([]);
    expect(plan.total).toEqual({ profiles: 2, details: 2 });
  });

  it('marks unsaved files from any window, and lists a new detail not yet in the bundle', () => {
    const lib = buildLibrary({
      ...ctx,
      unsavedPaths: ['profiles/profile-brick-leaf.svg', 'details/detail-corner.json'],
      open: { id: 'detail-new', plane: 'plan', dirty: true },
    });
    expect(lib.profiles.find((p) => p.id === 'profile-brick-leaf').unsaved).toBe(true);
    expect(lib.details.map((d) => [d.id, d.unsaved])).toEqual([['detail-corner', true], ['detail-new', true], ['detail-wall-section', false]]);
  });

  it('marks the open detail with unsaved edits in this window', () => {
    const lib = buildLibrary({ ...ctx, open: { id: 'detail-wall-section', dirty: true } });
    expect(lib.details.find((d) => d.id === 'detail-wall-section').unsaved).toBe(true);
  });

  it('copes with an empty bundle', () => {
    expect(buildLibrary({})).toEqual({ profiles: [], details: [], total: { profiles: 0, details: 0 } });
  });
});
