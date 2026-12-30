import { describe, test, expect, beforeAll } from 'vitest';
import { installFakeDom, dispatch, memoryStorage } from '../ui/fakeDom.js';
import { h, storedFlags, storedValue } from '../ui/panelTabs.js';
import { createPropsLayout, PROPS_TABS } from './propsLayout.js';

beforeAll(() => { installFakeDom(); });

/** The editor's panel: tab bar, #props-content and the static Model pane with its Drawing defaults fold. */
function makePanel(storage = memoryStorage()) {
  const tabsRoot = h('div', { id: 'props-tabs' });
  const content = h('div', { id: 'props-content' });
  const model = h('div', { id: 'props-model' },
    h('details', { class: 'fold first', 'data-fold': 'model.drawing', open: true }, h('summary', {}, 'Drawing defaults'), h('select', { id: 'default-wall-profile' })));
  const layout = createPropsLayout({
    tabsRoot, content, model,
    folds: storedFlags('oebf-props-fold:', storage),
    tab: storedValue('oebf-props-tab', 'properties', storage),
  });
  const tabs = () => tabsRoot.querySelectorAll('button.tab');
  const tab = (id) => tabsRoot.querySelector(`button[data-tab="${id}"]`);
  const pane = (id) => (id === 'model' ? model : content.querySelector(`div[data-tab="${id}"]`));
  return { layout, tabsRoot, content, model, tabs, tab, pane, storage };
}

/** A wall's panel as the editor builds it: General and Ends and top in Properties; Dimensions, Path, Openings in Element. */
function showWall(layout) {
  const v = layout.begin('Element');
  v.fold('properties', 'element.main', 'General', { open: true }).append(h('input', { id: 'field-ifc_type' }));
  v.fold('properties', 'element.ends', 'Ends and top', { open: true }).append(h('input', { id: 'field-start_offset' }));
  v.fold('element', 'element.dimensions', 'Dimensions', { open: true }).append(h('input', { id: 'seg-length-0' }));
  v.fold('element', 'element.path', 'Path').append(h('input', { id: 'node-0-x' }));
  v.fold('element', 'element.openings', 'Openings', { open: true });
  return v;
}

function showStorey(layout) {
  layout.begin('Storey').fold('properties', 'storey.main', 'General', { open: true }).append(h('input', { id: 'field-name' }));
}

describe('model editor properties panel layout (#270)', () => {
  test('three tabs: Properties, Element, Model', () => {
    const { tabs } = makePanel();
    expect(PROPS_TABS.map(([, l]) => l)).toEqual(['Properties', 'Element', 'Model']);
    expect(tabs().map((b) => b.textContent)).toEqual(['Properties', 'Element', 'Model']);
  });

  test('empty state: the message in Properties, Element disabled, Model available', () => {
    const { content, tab, layout } = makePanel();
    expect(content.querySelector('p').id).toBe('props-empty');
    expect(content.querySelector('p').textContent).toBe('Select an element to see properties.');
    expect(layout.active()).toBe('properties');
    expect(tab('element').disabled).toBe(true);
    expect(tab('model').disabled).toBe(false);
  });

  test('a wall: the title is the first h3, its folds in the right panes, the main folds open and the others closed', () => {
    const { layout, content, pane } = makePanel();
    showWall(layout);
    expect(content.querySelector('h3').textContent).toBe('Element');
    const summaries = (id) => pane(id).querySelectorAll('summary').map((s) => s.textContent);
    expect(summaries('properties')).toEqual(['General', 'Ends and top']);
    expect(summaries('element')).toEqual(['Dimensions', 'Path', 'Openings']);
    const open = (id) => pane(id).querySelectorAll('details.fold').map((d) => d.open);
    expect(open('properties')).toEqual([true, true]);
    expect(open('element')).toEqual([true, false, true]);
    expect(pane('properties').querySelectorAll('details.fold').map((d) => d.className)).toEqual(['fold first', 'fold']);
    expect(pane('element').hidden).toBe(true);
    expect(pane('model').hidden).toBe(true);
  });

  test('switching tabs shows one pane and keeps the choice', () => {
    const { layout, tab, pane, storage } = makePanel();
    showWall(layout);
    tab('element').click();
    expect(layout.active()).toBe('element');
    expect([pane('properties').hidden, pane('element').hidden, pane('model').hidden]).toEqual([true, false, true]);
    expect(tab('element').className).toBe('tab active');
    expect(storage.map.get('oebf-props-tab')).toBe('element');
    tab('model').click();
    expect([pane('properties').hidden, pane('element').hidden, pane('model').hidden]).toEqual([true, true, false]);
  });

  test('a new selection keeps the active tab when it has content', () => {
    const { layout, tab } = makePanel();
    showWall(layout);
    tab('element').click();
    showWall(layout);
    expect(layout.active()).toBe('element');
  });

  test('a selection with nothing in the active tab falls back to Properties, and the choice comes back after', () => {
    const { layout, tab, pane } = makePanel();
    showWall(layout);
    tab('element').click();
    showStorey(layout);
    expect(layout.active()).toBe('properties');
    expect(pane('properties').hidden).toBe(false);
    expect(tab('element').disabled).toBe(true);
    showWall(layout);
    expect(layout.active()).toBe('element');
  });

  test('the Element tab is shown once a slow build adds its first fold', () => {
    const { layout, tab } = makePanel();
    showWall(layout);
    tab('element').click();
    const v = layout.begin('Element');
    v.fold('properties', 'element.main', 'General', { open: true });
    expect(layout.active()).toBe('properties');
    v.fold('element', 'element.dimensions', 'Dimensions', { open: true });
    expect(layout.active()).toBe('element');
  });

  test('a slow, earlier build fills its own panes, not those of a later selection', () => {
    const { layout, pane } = makePanel();
    const early = layout.begin('Element');
    showStorey(layout);
    early.fold('element', 'element.path', 'Path');
    expect(pane('element').childElementCount).toBe(0);
    expect(pane('properties').querySelector('h3').textContent).toBe('Storey');
  });

  test('fold states are kept by section id, across selections and visits', () => {
    const storage = memoryStorage();
    const first = makePanel(storage);
    showWall(first.layout);
    const path = first.pane('element').querySelector('details[data-fold="element.path"]');
    path.open = true;
    dispatch(path, 'toggle');
    const general = first.pane('properties').querySelector('details[data-fold="element.main"]');
    general.open = false;
    dispatch(general, 'toggle');
    expect(storage.map.get('oebf-props-fold:element.path')).toBe('1');
    expect(storage.map.get('oebf-props-fold:element.main')).toBe('0');

    showWall(first.layout);   // another wall: the same sections, as left
    expect(first.pane('element').querySelector('details[data-fold="element.path"]').open).toBe(true);
    expect(first.pane('properties').querySelector('details[data-fold="element.main"]').open).toBe(false);

    const later = makePanel(storage);   // a later visit
    showWall(later.layout);
    expect(later.pane('element').querySelector('details[data-fold="element.path"]').open).toBe(true);
  });

  test('the Model pane keeps its fold state too', () => {
    const storage = memoryStorage({ 'oebf-props-fold:model.drawing': '0' });
    const { model } = makePanel(storage);
    expect(model.querySelector('details.fold').open).toBe(false);
  });

  test('a fold made with `into` is nested there, not added to the pane, and does not count as its first fold', () => {
    const { layout, pane } = makePanel();
    const v = layout.begin('Element');
    const parent = h('div');
    const nested = v.fold('element', 'opening.props.all', 'Properties', { into: parent });
    expect(nested.parentNode).toBe(parent);
    expect(pane('element').childElementCount).toBe(0);
    expect(nested.className).toBe('fold');
    expect(v.fold('element', 'element.openings', 'Openings').className).toBe('fold first');
  });

  test('a nested fold keeps its state by key', () => {
    const storage = memoryStorage();
    const { layout } = makePanel(storage);
    const show = () => {
      const v = layout.begin('Element');
      const openings = v.fold('element', 'element.openings', 'Openings', { open: true });
      return v.fold('element', 'opening.props.all', 'Properties', { open: false, into: openings });
    };
    const first = show();
    expect(first.open).toBe(false);
    first.open = true;
    dispatch(first, 'toggle');
    expect(storage.map.get('oebf-props-fold:opening.props.all')).toBe('1');
    expect(show().open).toBe(true);
  });

  test('peek shows a tab for a while without changing the choice; clicking a tab ends it', () => {
    const { layout, tab, storage } = makePanel();
    showWall(layout);
    layout.peek('model');
    expect(layout.active()).toBe('model');
    expect(storage.map.has('oebf-props-tab')).toBe(false);
    layout.peek(null);
    expect(layout.active()).toBe('properties');
    layout.peek('model');
    tab('element').click();
    expect(layout.active()).toBe('element');
    showWall(layout);
    expect(layout.active()).toBe('element');
  });

  test('a kept tab that no longer exists falls back to Properties', () => {
    const { layout } = makePanel(memoryStorage({ 'oebf-props-tab': 'checks' }));
    showWall(layout);
    expect(layout.active()).toBe('properties');
  });
});
