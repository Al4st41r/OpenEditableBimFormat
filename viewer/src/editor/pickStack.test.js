// pickStack.test.js — picking down through what lies under the pointer in plan view (#339)
import { test, expect } from 'vitest';
import { pickStack, nextPick, isShown } from './pickStack.js';

const hit = (userData, z) => ({ object: { userData }, point: { z } });
const all = () => true;

test('distinct things, nearest first, each with its nearest point', () => {
  const stack = pickStack([
    hit({ elementId: 'roof' }, 6), hit({ elementId: 'roof' }, 5.8), hit({ spaceId: 'room' }, 0.03), hit({ elementId: 'floor' }, 0),
  ], all);
  expect(stack.map((s) => s.key)).toEqual(['element:roof', 'space:room', 'element:floor']);
  expect(stack[0].point.z).toBe(6);
  expect(stack[1]).toMatchObject({ kind: 'space', id: 'room' });
});

test('a free-standing object takes its place among spaces and elements (#350)', () => {
  const stack = pickStack([hit({ freeObjectId: 'chair' }, 1), hit({ freeObjectId: 'chair' }, 0.8), hit({ spaceId: 'room' }, 0.03), hit({ elementId: 'floor' }, 0)], all);
  expect(stack.map((s) => s.key)).toEqual(['object:chair', 'space:room', 'element:floor']);
  expect(stack[0]).toMatchObject({ kind: 'object', id: 'chair' });
});

test('hits that cannot be selected are left out', () => {
  const stack = pickStack([hit({ elementId: 'ghost' }, 2), hit({}, 1), hit({ elementId: 'floor' }, 0)], (id) => id === 'floor');
  expect(stack.map((s) => s.id)).toEqual(['floor']);
});

const stack = [{ key: 'element:roof' }, { key: 'space:room' }, { key: 'element:floor' }];
const click = (over = {}) => ({ x: 100, y: 100, view: 'v', selected: null, ...over });

test('a first click takes the topmost; further clicks go down and wrap', () => {
  let state = null;
  let selected = null;
  const picked = [];
  for (let i = 0; i < 4; i++) {
    const r = nextPick(state, stack, click({ selected }));
    state = r.state;
    selected = stack[r.index].key;
    picked.push(r.index);
  }
  expect(picked).toEqual([0, 1, 2, 0]);
});

test('another place, another view or another selection starts afresh', () => {
  const { state } = nextPick(null, stack, click());
  const next = (over) => nextPick(state, stack, click({ selected: 'element:roof', ...over })).index;
  expect(next({})).toBe(1);
  expect(next({ x: 104 })).toBe(1);
  expect(next({ x: 103, y: 103 })).toBe(0);
  expect(next({ view: 'panned' })).toBe(0);
  expect(next({ selected: 'element:wall' })).toBe(0);
  expect(next({ selected: null })).toBe(0);
});

test('the first click\'s place is kept, so small movements do not add up', () => {
  const a = nextPick(null, stack, click());
  const b = nextPick(a.state, stack, click({ x: 103, selected: 'element:roof' }));
  expect(b.index).toBe(1);
  expect(nextPick(b.state, stack, click({ x: 106, selected: 'space:room' })).index).toBe(0);
});

test('a last pick no longer under the pointer gives the topmost', () => {
  const { state } = nextPick(null, stack, click());
  expect(nextPick(state, [{ key: 'element:floor' }], click({ selected: 'element:roof' })).index).toBe(0);
});

test('isShown looks at every parent', () => {
  const parent = { visible: true, parent: null };
  const child = { visible: true, parent };
  expect(isShown(child)).toBe(true);
  parent.visible = false;
  expect(isShown(child)).toBe(false);
});
