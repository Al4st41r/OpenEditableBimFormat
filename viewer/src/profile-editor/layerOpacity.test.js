/**
 * layerOpacity.test.js: the opacity input on a layer row (#269). The repo has no jsdom, so a small DOM stand-in
 * (just what profileForm.js uses) is installed here.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { initForm, setLayers, getLayers } from './profileForm.js';

vi.mock('../ui/icons.js', () => ({ icon: () => document.createElement('svg'), renderIcons: () => {} }));

class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.dataset = {}; this.listeners = {};
    this.style = {}; this.className = ''; this.attrs = {}; this._value = ''; this.textContent = '';
  }
  set innerHTML(_) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; }
  get options() { return this.querySelectorAll('option'); }
  get value() { return this.tagName === 'SELECT' ? (this._sel?.value ?? '') : this._value; }
  set value(v) {
    if (this.tagName !== 'SELECT') { this._value = String(v); return; }
    this._sel = this.options.find((o) => o.value === v);
  }
  get selectedIndex() { return this.options.indexOf(this._sel); }
  set selectedIndex(i) { this._sel = this.options[i]; }
  append(...ns) { for (const n of ns) { if (typeof n === 'string') continue; n.parentNode = this; this.children.push(n); } if (this.tagName === 'SELECT' && !this._sel) this._sel = this.options[0]; }
  appendChild(n) { this.append(n); return n; }
  insertBefore(n, ref) { const i = ref ? this.children.indexOf(ref) : -1; n.parentNode = this; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  dispatchEvent(e) { e.target = this; (this.listeners[e.type] ?? []).forEach((f) => f(e)); return true; }
  matches(sel) {
    const m = /^([a-z]+)?(?:\.([\w-]+))?(?:\[value="([^"]*)"\])?$/i.exec(sel);
    return (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.className.split(' ').includes(m[2])) && (m[3] === undefined || this.value === m[3]);
  }
  querySelectorAll(sel) { const out = []; const walk = (e) => e.children.forEach((c) => { if (c.matches(sel)) out.push(c); walk(c); }); walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

beforeAll(() => {
  globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => t };
  globalThis.CustomEvent = class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
});

const mats = () => ({
  'mat-brick': { id: 'mat-brick', name: 'Brick', colour_hex: '#C4693A' },
  'mat-glass': { id: 'mat-glass', name: 'Glass', colour_hex: '#aaccee', opacity: 0.25 },
});
const layer = (name, material_id) => ({ name, thickness_m: 0.1, material_id, function: 'structure' });

function setup(onMaterialOpacity, layers) {
  const formEl = document.createElement('div');
  const matMap = mats();
  initForm(formEl, Object.keys(matMap), matMap, { onMaterialOpacity });
  setLayers(formEl, layers);
  return { formEl, inputs: () => [...formEl.querySelectorAll('.layer-opacity')] };
}
const type = (input, v) => { input.value = v; input.dispatchEvent({ type: 'change' }); };
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('layer opacity input', () => {
  it('shows the material percentage, 100 when it has none', () => {
    const { inputs } = setup(vi.fn(), [layer('a', 'mat-brick'), layer('b', 'mat-glass')]);
    expect(inputs().map((i) => i.value)).toEqual(['100', '25']);
  });

  it('follows the row when its material changes', () => {
    const { formEl, inputs } = setup(vi.fn(), [layer('a', 'mat-brick')]);
    const sel = formEl.querySelector('.layer-mat');
    sel.value = 'mat-glass';
    sel.dispatchEvent({ type: 'change' });
    expect(inputs()[0].value).toBe('25');
  });

  it('passes a change to onMaterialOpacity', async () => {
    const onMaterialOpacity = vi.fn(async (id) => ({ ...mats()[id], opacity: 0.4 }));
    const { inputs } = setup(onMaterialOpacity, [layer('a', 'mat-brick')]);
    type(inputs()[0], '40');
    await settle();
    expect(onMaterialOpacity).toHaveBeenCalledWith('mat-brick', '40');
    expect(inputs()[0].value).toBe('40');
  });

  it('rejects an invalid value, restores the display and reports it', async () => {
    const onMaterialOpacity = vi.fn();
    const { formEl, inputs } = setup(onMaterialOpacity, [layer('a', 'mat-glass')]);
    const seen = [];
    formEl.addEventListener('form-status', (e) => seen.push(e.detail));
    type(inputs()[0], '140');
    await settle();
    expect(onMaterialOpacity).not.toHaveBeenCalled();
    expect(inputs()[0].value).toBe('25');
    expect(seen[0].error).toBe(true);
  });

  it('updates every row that shares the material', async () => {
    const onMaterialOpacity = vi.fn(async (id) => ({ ...mats()[id], opacity: 0.6 }));
    const { inputs } = setup(onMaterialOpacity, [layer('a', 'mat-brick'), layer('b', 'mat-glass'), layer('c', 'mat-brick')]);
    type(inputs()[0], '60');
    await settle();
    expect(inputs().map((i) => i.value)).toEqual(['60', '25', '60']);
  });

  it('keeps opacity out of getLayers', () => {
    const { formEl } = setup(vi.fn(), [layer('a', 'mat-glass')]);
    expect(JSON.stringify(getLayers(formEl))).not.toMatch(/opacity/);
  });
});
