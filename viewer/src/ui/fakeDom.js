/**
 * fakeDom.js — A small stand-in for the DOM, enough for the panel builders (ui/panelTabs.js, editor/propsLayout.js)
 * to run under Vitest's node environment. Tests only: installFakeDom() sets globalThis.document.
 *
 * Selectors: a tag, a class, or both (`details.fold`), with an optional [attr="value"]. Events are dispatched by
 * hand: setting `open` does not fire `toggle`, so a test sets it and then calls dispatch(el, 'toggle').
 */

class FakeText {
  constructor(text) { this.nodeType = 3; this.data = String(text); this.parentNode = null; }
  get textContent() { return this.data; }
}

class FakeElement {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.value = '';
    const el = this;
    this.classList = {
      add: (...c) => { el.className = [...new Set([...el.className.split(/\s+/).filter(Boolean), ...c])].join(' '); },
      remove: (...c) => { el.className = el.className.split(/\s+/).filter((x) => x && !c.includes(x)).join(' '); },
      contains: (c) => el.className.split(/\s+/).includes(c),
    };
  }
  get id() { return this.attributes.id ?? ''; }
  set id(v) { this.attributes.id = v; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { this.replaceChildren(new FakeText(v)); }
  setAttribute(k, v) {
    if (k === 'open') { this.open = true; return; }
    if (k === 'hidden') { this.hidden = true; return; }
    this.attributes[k] = String(v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  append(...nodes) {
    for (const n of nodes) {
      const node = typeof n === 'string' ? new FakeText(n) : n;
      node.parentNode?.removeChild?.(node);
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  appendChild(n) { this.append(n); return n; }
  removeChild(n) { this.childNodes = this.childNodes.filter((c) => c !== n); n.parentNode = null; return n; }
  replaceChildren(...nodes) { for (const c of this.childNodes) c.parentNode = null; this.childNodes = []; this.append(...nodes); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  click() { if (!this.disabled) dispatch(this, 'click'); }
  matches(sel) {
    const m = /^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)(?:\[([\w-]+)="([^"]*)"\])?$/i.exec(sel.trim());
    if (!m) throw new Error(`fakeDom: selector not supported: ${sel}`);
    const [, tag, classes, attr, value] = m;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (classes && !classes.split('.').filter(Boolean).every((c) => this.classList.contains(c))) return false;
    if (attr && this.getAttribute(attr) !== value) return false;
    return true;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (el) => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

/** Fire the listeners of `type` on `el`. */
export function dispatch(el, type) {
  for (const fn of el.listeners[type] ?? []) fn({ type, target: el });
}

/** Put a fake `document` on globalThis; returns it. */
export function installFakeDom() {
  globalThis.document = {
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(text),
  };
  return globalThis.document;
}

/** A Storage-like object kept in memory (localStorage's getItem and setItem). */
export function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}
