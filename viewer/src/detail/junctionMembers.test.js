import { describe, test, expect } from 'vitest';
import { junctionReadings, matchKinds } from './junctionMembers.js';

const SQUARE = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }, { x: 0, y: 0 }];
const slab = (id, elevation_m, thickness_m, extra = {}) => [id, { id, ifc_type: 'IfcSlab', points: SQUARE, elevation_m, thickness_m, boundary_path_id: 'p', ...extra }];
const E = Object.fromEntries([
  ['w', { id: 'w', ifc_type: 'IfcWall' }],
  slab('fin', 3, 0.02), slab('scr', 2.98, 0.06), slab('str', 2.92, 0.14), slab('low', 0, 0.2),
  slab('roof', 3.1, 0.1, { ifc_type: 'IfcRoof' }),
]);

describe('junctionReadings (#379)', () => {
  test('elements on their own when no slabs form a build-up', () => {
    expect(junctionReadings(['w', 'str'], E)).toEqual([[{ ids: ['w'], kinds: ['wall'] }, { ids: ['str'], kinds: ['slab'] }]]);
    expect(junctionReadings(['w', 'str', 'low'], E)).toHaveLength(1);   // one boundary, but apart
  });
  test('a build-up is one part, where its first listed layer stands', () => {
    const [each, grouped] = junctionReadings(['str', 'w', 'fin', 'scr', 'low'], E);
    expect(each).toHaveLength(5);
    expect(grouped).toEqual([
      { ids: ['fin', 'scr', 'str'], kinds: ['slab'] }, { ids: ['w'], kinds: ['wall'] }, { ids: ['low'], kinds: ['slab'] },
    ]);
  });
  test('a build-up of slabs and a roof has both kinds', () => {
    expect(junctionReadings(['w', 'roof', 'fin'], E)[1][1].kinds).toEqual(['roof', 'slab']);
  });
  test('an unknown element has no kinds', () => {
    expect(junctionReadings(['w', 'ghost'], E)[0][1]).toEqual({ ids: ['ghost'], kinds: [] });
    expect(junctionReadings(['w'], undefined)).toEqual([[{ ids: ['w'], kinds: [] }]]);
  });
});

describe('matchKinds', () => {
  const wall = { ids: ['w'], kinds: ['wall'] }, roof = { ids: ['r'], kinds: ['roof'] }, both = { ids: ['a', 'b'], kinds: ['slab', 'roof'] };
  test('by kind, not by order, each part once', () => {
    expect(matchKinds(['wall', 'slab', 'wall'], [both, wall])).toEqual([wall, both, undefined]);
  });
  test('a build-up of both kinds is left for the kind only it has', () => {
    expect(matchKinds(['roof', 'slab'], [both, roof])).toEqual([roof, both]);
  });
});
