import { describe, test, expect } from 'vitest';
import {
  SPACE_SCHEMA, nextSpaceId, nextSpaceName, newSpace, withSpaceRegistered, withSpaceUnregistered, spaceFieldSpecs,
  spaceFieldView, applySpaceField,
} from './spaceModel.js';

describe('new spaces', () => {
  test('the lowest free space-<n> id', () => {
    expect(nextSpaceId([])).toBe('space-1');
    expect(nextSpaceId(['space-1', 'space-3', 'wall-1'])).toBe('space-2');
  });

  test('"Space <n>" one past the highest used', () => {
    expect(nextSpaceName([])).toBe('Space 1');
    expect(nextSpaceName([{ name: 'Kitchen' }, { name: 'Space 4' }, { name: 'Space 2' }])).toBe('Space 5');
  });

  test('a new space holds its id, name, storey and seed only, the seed rounded', () => {
    expect(newSpace({ id: 'space-1', name: 'Space 1', storeyId: 'storey-gf', seed: { x: 1.23456789, y: -2.00000001 } })).toEqual({
      $schema: SPACE_SCHEMA, id: 'space-1', type: 'Space', name: 'Space 1', storey_id: 'storey-gf', seed: { x: 1.2346, y: -2 },
    });
  });
});

describe('model.json spaces[]', () => {
  test('registered once, unregistered, and the key dropped when empty', () => {
    const m = withSpaceRegistered({ elements: ['a'] }, 'space-1');
    expect(m).toEqual({ elements: ['a'], spaces: ['space-1'] });
    expect(withSpaceRegistered(m, 'space-1')).toBe(m);
    const two = withSpaceRegistered(m, 'space-2');
    expect(withSpaceUnregistered(two, 'space-1')).toEqual({ elements: ['a'], spaces: ['space-2'] });
    expect(withSpaceUnregistered(m, 'space-1')).toEqual({ elements: ['a'] });
    expect(withSpaceUnregistered({ elements: [] }, 'space-1')).toEqual({ elements: [] });
  });
});

describe('fields', () => {
  const sp = { $schema: SPACE_SCHEMA, id: 'space-1', type: 'Space', name: 'Hall', storey_id: 's0', seed: { x: 1, y: 2 } };

  test('the storeys are offered by name', () => {
    const storey = spaceFieldSpecs([{ id: 's0', name: 'Ground' }, { id: 's1' }]).find((f) => f.key === 'storey_id');
    expect(storey).toMatchObject({ kind: 'enum', options: ['s0', 's1'], labels: { s0: 'Ground', s1: 's1' } });
    expect(spaceFieldSpecs().map((f) => f.key)).toEqual(['name', 'number', 'storey_id', 'seed_x', 'seed_y']);
  });

  test('the flat view of a space', () => {
    expect(spaceFieldView(sp)).toEqual({ name: 'Hall', number: '', storey_id: 's0', seed_x: 1, seed_y: 2 });
    expect(spaceFieldView({ ...sp, properties: { number: 7 } }).number).toBe('7');
  });

  test('seed, number and name written back; an empty number removes it', () => {
    expect(applySpaceField(sp, 'seed_x', 3.333333333).seed).toEqual({ x: 3.3333, y: 2 });
    expect(applySpaceField(sp, 'seed_y', 5).seed).toEqual({ x: 1, y: 5 });
    const numbered = applySpaceField(sp, 'number', ' G02 ');
    expect(numbered.properties).toEqual({ number: 'G02' });
    expect(applySpaceField(numbered, 'number', '')).toEqual(sp);
    expect(applySpaceField({ ...sp, properties: { number: '1', finish: 'oak' } }, 'number', '').properties).toEqual({ finish: 'oak' });
    expect(applySpaceField(sp, 'name', 'Lobby').name).toBe('Lobby');
    expect(sp.seed).toEqual({ x: 1, y: 2 });   // not changed in place
  });
});
