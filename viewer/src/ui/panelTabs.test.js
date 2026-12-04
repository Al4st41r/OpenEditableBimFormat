import { describe, test, expect, beforeAll, vi } from 'vitest';
import { installFakeDom, dispatch, memoryStorage } from './fakeDom.js';
import { h, tabBar, fold, rememberFolds, pickTab, storedFlags, storedValue } from './panelTabs.js';

beforeAll(() => { installFakeDom(); });

const TABS = [['properties', 'Properties'], ['detail', 'Detail'], ['checks', 'Checks']];

describe('tabBar (#270)', () => {
  test('one button per tab, in order, the active one marked', () => {
    const bar = tabBar(TABS, { active: 'detail', onSelect: () => {} });
    expect(bar.className).toBe('tabs');
    const buttons = bar.querySelectorAll('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Properties', 'Detail', 'Checks']);
    expect(buttons.map((b) => b.className)).toEqual(['tab', 'tab active', 'tab']);
    expect(buttons.map((b) => b.dataset.tab)).toEqual(['properties', 'detail', 'checks']);
    expect(buttons[1].getAttribute('aria-selected')).toBe('true');
  });

  test('clicking a tab calls onSelect with its id; a disabled tab does not', () => {
    const onSelect = vi.fn();
    const bar = tabBar(TABS, { active: 'detail', onSelect, disabled: (id) => id === 'properties' });
    const [props, , checks] = bar.querySelectorAll('button');
    expect(props.disabled).toBe(true);
    props.click();
    checks.click();
    expect(onSelect.mock.calls).toEqual([['checks']]);
  });

  test('a badge shows a count, and none for 0', () => {
    const bar = tabBar(TABS, { active: 'detail', onSelect: () => {}, badge: (id) => (id === 'checks' ? 3 : 0) });
    const badges = bar.querySelectorAll('span.badge');
    expect(badges.map((b) => b.textContent)).toEqual(['3']);
    expect(bar.querySelector('button[data-tab="checks"]').textContent).toBe('Checks3');
  });
});

describe('fold (#270)', () => {
  test('a details.fold with the summary heading and the rows', () => {
    const d = fold('Openings', { open: true, title: 'Doors and windows' }, h('div', { class: 'prop-row' }, 'row'));
    expect(d.tagName).toBe('DETAILS');
    expect(d.className).toBe('fold');
    expect(d.open).toBe(true);
    expect(d.querySelector('summary').textContent).toBe('Openings');
    expect(d.querySelector('summary').getAttribute('title')).toBe('Doors and windows');
    expect(d.querySelectorAll('div.prop-row')).toHaveLength(1);
    expect(fold('X', { first: true }).className).toBe('fold first');
  });

  test('a kept state wins over the default, and opening or closing it is kept', () => {
    const store = new Map([['path', true]]);
    const d = fold('Path', { key: 'path', open: false, store });
    expect(d.open).toBe(true);
    expect(d.dataset.fold).toBe('path');
    d.open = false;
    dispatch(d, 'toggle');
    expect(store.get('path')).toBe(false);
    expect(fold('Path', { key: 'path', open: true, store }).open).toBe(false);
  });

  test('with no kept state the default applies', () => {
    expect(fold('Objects', { key: 'objects', store: new Map() }).open).toBe(false);
    expect(fold('Objects', { key: 'objects', open: true, store: new Map() }).open).toBe(true);
  });
});

describe('rememberFolds (the workspace panel, keyed by summary text)', () => {
  test('applies kept states and keeps changes', () => {
    const store = new Map([['Layers', true]]);
    const root = h('div', {}, h('details', { class: 'fold' }, h('summary', {}, 'Layers')), h('details', { class: 'fold', open: true }, h('summary', {}, 'Clip')));
    rememberFolds(root, store);
    const [layers, clip] = root.querySelectorAll('details.fold');
    expect(layers.open).toBe(true);
    expect(clip.open).toBe(true);   // nothing kept: left as built
    clip.open = false;
    dispatch(clip, 'toggle');
    expect(store.get('Clip')).toBe(false);
  });

  test('a fold with data-fold is keyed by it', () => {
    const store = new Map([['model.drawing', false]]);
    const root = h('div', {}, h('details', { class: 'fold', open: true, 'data-fold': 'model.drawing' }, h('summary', {}, 'Drawing defaults')));
    rememberFolds(root, store);
    expect(root.querySelector('details.fold').open).toBe(false);
  });
});

describe('pickTab: the active tab falls back when it is empty', () => {
  const order = ['properties', 'element', 'model'];
  test('the preferred tab when it has content', () => {
    expect(pickTab('element', order, () => true)).toBe('element');
  });
  test('else the first tab in order that has', () => {
    expect(pickTab('element', order, (id) => id !== 'element')).toBe('properties');
    expect(pickTab('properties', order, (id) => id === 'model')).toBe('model');
  });
  test('the preferred tab when none has content', () => {
    expect(pickTab('element', order, () => false)).toBe('element');
  });
});

describe('storedFlags and storedValue (localStorage)', () => {
  test('flags are kept under the prefix as 1 or 0', () => {
    const storage = memoryStorage({ 'p:a': '1', 'p:b': '0' });
    const flags = storedFlags('p:', storage);
    expect([flags.get('a'), flags.get('b'), flags.get('c')]).toEqual([true, false, undefined]);
    flags.set('c', true);
    expect(storage.map.get('p:c')).toBe('1');
    expect(storedFlags('p:', storage).get('c')).toBe(true);   // a later visit
  });

  test('a blocked storage keeps the flag for the page only', () => {
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    const flags = storedFlags('p:', blocked);
    expect(flags.get('a')).toBeUndefined();
    flags.set('a', false);
    expect(flags.get('a')).toBe(false);
    const tab = storedValue('t', 'properties', blocked);
    expect(tab.get()).toBe('properties');
    tab.set('model');
    expect(tab.get()).toBe('model');
  });

  test('a value is kept, with a fallback when none is', () => {
    const storage = memoryStorage();
    const tab = storedValue('oebf-props-tab', 'properties', storage);
    expect(tab.get()).toBe('properties');
    tab.set('element');
    expect(storedValue('oebf-props-tab', 'properties', storage).get()).toBe('element');
  });
});
