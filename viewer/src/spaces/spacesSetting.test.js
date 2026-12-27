// spacesSetting.test.js — the viewer's "Show spaces" choice (#339)
import { test, expect, beforeEach, afterEach, vi } from 'vitest';
import { spacesShown, setSpacesShown, initSpacesShown } from './spacesSetting.js';

let store;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

test('shown by default', () => {
  expect(initSpacesShown('')).toBe(true);
  expect(spacesShown()).toBe(true);
});

test('the choice is stored and read at the next start', () => {
  setSpacesShown(false);
  expect(spacesShown()).toBe(false);
  expect(store.get('oebf.showSpaces')).toBe('0');
  expect(initSpacesShown('')).toBe(false);
  setSpacesShown(true);
  expect(initSpacesShown('')).toBe(true);
});

test('?spaces wins over the stored choice and does not overwrite it', () => {
  store.set('oebf.showSpaces', '0');
  expect(initSpacesShown('?spaces=1')).toBe(true);
  store.set('oebf.showSpaces', '1');
  expect(initSpacesShown('?spaces=0')).toBe(false);
  expect(store.get('oebf.showSpaces')).toBe('1');
});

test('storage is optional', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } });
  expect(initSpacesShown('')).toBe(true);
  expect(() => setSpacesShown(false)).not.toThrow();
  expect(spacesShown()).toBe(false);
});
