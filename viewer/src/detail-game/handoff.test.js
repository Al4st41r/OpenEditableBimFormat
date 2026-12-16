import { test, expect } from 'vitest';
import { buildHandoff, HANDOFF_KEY } from './handoff.js';

test('carries only the profiles the members use, from a Map or an object', () => {
  const detail = { id: 'd', members: [{ profile_id: 'p1' }] };
  const h = buildHandoff(detail, { profiles: new Map([['p1', { id: 'p1' }], ['p2', { id: 'p2' }]]), materials: { m: { id: 'm' } } }, 'Bundle');
  expect(h.profiles).toEqual([['p1', { id: 'p1' }]]);
  expect(h.materials).toEqual([['m', { id: 'm' }]]);
  expect(h.name).toBe('Bundle');
  expect(buildHandoff(detail, { profiles: { p1: {}, p3: {} }, materials: new Map() }).profiles).toEqual([['p1', {}]]);
  expect(HANDOFF_KEY).toMatch(/game/);
});
