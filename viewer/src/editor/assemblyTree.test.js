import { describe, it, expect, vi } from 'vitest';
import { renderAssemblyTree } from './assemblyTree.js';

// Minimal DOM stand-in: the suite runs in the node environment.
function fakeDoc() {
  const make = (tag) => {
    const el = {
      tag, className: '', dataset: {}, style: {}, textContent: '', attrs: {}, children: [], handlers: {},
      append(...c) { this.children.push(...c); },
      replaceChildren(...c) { this.children = c; },
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(type, fn) { this.handlers[type] = fn; },
      fire(type, props = {}) {
        const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), ...props };
        this.handlers[type]?.(event);
        return event;
      },
    };
    return el;
  };
  return { createElement: make };
}

const tree = [{ id: 'roof', children: [
  { id: 'a', assembly: false },
  { id: 'truss', assembly: true, children: [{ id: 'b', assembly: false }] },
] }];

function render(open = new Set(), extra = {}) {
  const doc = fakeDoc(), list = doc.createElement('div');
  const spies = { onToggle: vi.fn(), onSelect: vi.fn(), onMenu: vi.fn() };
  renderAssemblyTree(list, tree, { labelOf: (id) => `<${id}>`, open, isActive: (id) => id === 'a', doc, ...spies, ...extra });
  return { list, ...spies };
}
const part = (row, cls) => row.children.find((c) => c.className === cls);
const ids = (list) => list.children.map((r) => r.dataset.partId);

describe('renderAssemblyTree', () => {
  it('puts only the parts of open assemblies in the DOM, depth first', () => {
    expect(ids(render().list)).toEqual(['roof']);
    expect(ids(render(new Set(['truss'])).list)).toEqual(['roof']);
    expect(ids(render(new Set(['roof'])).list)).toEqual(['roof', 'a', 'truss']);
    expect(ids(render(new Set(['roof', 'truss'])).list)).toEqual(['roof', 'a', 'truss', 'b']);
  });

  it('builds rows with ids, levels, indent, state and text labels', () => {
    const [roof, a, truss, b] = render(new Set(['roof', 'truss'])).list.children;
    expect(roof.dataset).toEqual({ partId: 'roof', assemblyId: 'roof' });
    expect(a.dataset).toEqual({ partId: 'a', parentId: 'roof' });
    expect(truss.dataset).toEqual({ partId: 'truss', assemblyId: 'truss', parentId: 'roof' });
    expect([roof, a, b].map((r) => r.attrs['aria-level'])).toEqual(['1', '2', '3']);
    expect(b.style.paddingLeft).toBe('48px');
    expect(roof.attrs['aria-expanded']).toBe('true');
    expect(a.attrs['aria-expanded']).toBeUndefined();
    expect(a.className).toBe('tree-item active');
    expect(roof.className).toBe('tree-item');
    expect(part(a, 'tree-item-name')).toMatchObject({ textContent: '<a>', title: '<a>\na' });
    expect(a.title).toBe('<a>\na');
    expect(a.innerHTML).toBeUndefined();
    expect(part(roof, 'tree-item-meta').textContent).toBe('(2)');
    expect(part(a, 'tree-item-meta')).toBeUndefined();
    expect(part(a, 'tree-item-twist')).toBeUndefined();
  });

  it('toggles from the twist without selecting', () => {
    const { list, onToggle, onSelect } = render();
    const twist = part(list.children[0], 'tree-item-twist');
    expect(twist).toMatchObject({ textContent: '▸', title: 'Show parts', tabIndex: -1 });
    expect(twist.attrs['aria-label']).toBe('Show parts');
    expect(twist.fire('click').stopPropagation).toHaveBeenCalled();
    expect(onToggle).toHaveBeenCalledWith('roof');
    expect(onSelect).not.toHaveBeenCalled();
    expect(part(render(new Set(['roof'])).list.children[0], 'tree-item-twist')).toMatchObject({ textContent: '▾', title: 'Hide parts' });
  });

  it('selects and opens a menu', () => {
    const { list, onSelect, onMenu } = render(new Set(['roof']));
    const [roof, a] = list.children;
    const click = a.fire('click');
    expect(onSelect).toHaveBeenCalledWith('a', tree[0].children[0], click);
    const menu = a.fire('contextmenu');
    expect(onMenu).toHaveBeenCalledWith(menu, 'a', tree[0].children[0], 'roof');
    roof.fire('contextmenu');
    expect(onMenu.mock.calls[1][3]).toBeNull();
  });

  it('opens and closes with the arrow keys only when the state changes', () => {
    const shut = render();
    expect(shut.list.children[0].fire('keydown', { key: 'ArrowLeft' }).preventDefault).not.toHaveBeenCalled();
    expect(shut.list.children[0].fire('keydown', { key: 'ArrowRight' }).preventDefault).toHaveBeenCalled();
    expect(shut.onToggle).toHaveBeenCalledTimes(1);
    const open = render(new Set(['roof']));
    open.list.children[0].fire('keydown', { key: 'ArrowRight' });
    expect(open.onToggle).not.toHaveBeenCalled();
    open.list.children[0].fire('keydown', { key: 'ArrowLeft' });
    expect(open.onToggle).toHaveBeenCalledWith('roof');
    expect(open.list.children[1].handlers.keydown).toBeUndefined();
  });
});
