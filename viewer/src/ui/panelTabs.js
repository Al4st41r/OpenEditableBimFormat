/**
 * panelTabs.js — The tab bar and folding sections of a side panel (#270), shared by the workspace's detail panel
 * (detail-editor/panels.js) and the model editor's properties panel (editor/propsLayout.js). Styles: panelTabs.css.
 *
 * A fold is a <details class="fold"> with a <summary> heading. Its open or closed state can be kept in a store: any
 * object with get(key) and set(key, value), such as a Map (kept for the page's life) or storedFlags() (kept in
 * localStorage between visits).
 */

/** Make an element: attributes (on* are listeners, false/null/undefined are left out), then children. */
export function h(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== undefined && c !== null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

/**
 * The tab bar: one button per tab, the active one marked.
 * @param {Array<[string, string]>} tabs - [id, label] in order
 * @param {{ active: string, onSelect: (id: string) => void, disabled?: (id: string) => boolean,
 *           badge?: (id: string) => (number|null|undefined) }} opts
 * @returns {HTMLElement} div.tabs
 */
export function tabBar(tabs, { active, onSelect, disabled = () => false, badge = () => null }) {
  return h('div', { class: 'tabs', role: 'tablist' }, ...tabs.map(([id, label]) => {
    const n = badge(id);
    return h('button', {
      class: `tab${active === id ? ' active' : ''}`, 'data-tab': id, role: 'tab', 'aria-selected': active === id ? 'true' : 'false',
      disabled: disabled(id), onclick: () => onSelect(id),
    }, label, n ? h('span', { class: 'badge' }, n) : null);
  }));
}

/**
 * A folding section. With a store and a key, a state kept there wins over `open`, and opening or closing it is kept.
 * @param {string} label - the summary heading
 * @param {{ key?: string, open?: boolean, store?: { get(k: string): any, set(k: string, v: boolean): void },
 *           title?: string, first?: boolean }} [opts]
 * @returns {HTMLDetailsElement}
 */
export function fold(label, { key, open = false, store, title, first = false } = {}, ...children) {
  const kept = store && key ? store.get(key) : undefined;
  const d = h('details', { class: `fold${first ? ' first' : ''}`, open: typeof kept === 'boolean' ? kept : open, 'data-fold': key },
    h('summary', { title }, label), ...children);
  if (store && key) d.addEventListener('toggle', () => store.set(key, d.open));
  return d;
}

/**
 * Keep the folds under `root` as they were left: each one's kept state is applied, and opening or closing it is kept.
 * For panels built without fold(): the key is the fold's data-fold, else its summary text.
 */
export function rememberFolds(root, store, keyOf = (d) => d.dataset?.fold ?? d.querySelector('summary')?.textContent ?? '') {
  for (const d of root.querySelectorAll('details.fold')) {
    const key = keyOf(d);
    const kept = store.get(key);
    if (typeof kept === 'boolean') d.open = kept;
    d.addEventListener('toggle', () => store.set(key, d.open));
  }
}

/**
 * The tab to show: the preferred one when it has content, else the first tab in `order` that has, else the preferred.
 * @param {string} preferred
 * @param {string[]} order
 * @param {(id: string) => boolean} hasContent
 */
export function pickTab(preferred, order, hasContent) {
  if (hasContent(preferred)) return preferred;
  return order.find(hasContent) ?? preferred;
}

/** localStorage, or null where it cannot be used (blocked, or not in this environment). */
function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/**
 * Open/closed flags kept in localStorage under `${prefix}${key}` as '1' or '0'. A blocked or full storage is ignored:
 * the flag is then kept only for the page's life.
 */
export function storedFlags(prefix, storage = defaultStorage()) {
  const mem = new Map();
  return {
    get(key) {
      if (mem.has(key)) return mem.get(key);
      let v = null;
      try { v = storage?.getItem(prefix + key) ?? null; } catch { /* blocked */ }
      return v === '1' ? true : v === '0' ? false : undefined;
    },
    set(key, open) {
      mem.set(key, open);
      try { storage?.setItem(prefix + key, open ? '1' : '0'); } catch { /* blocked or full */ }
    },
  };
}

/** One string kept in localStorage (the active tab), with a fallback when none is kept or storage is blocked. */
export function storedValue(key, fallback, storage = defaultStorage()) {
  let mem;
  return {
    get() {
      if (mem !== undefined) return mem;
      try { return storage?.getItem(key) ?? fallback; } catch { return fallback; }
    },
    set(v) {
      mem = v;
      try { storage?.setItem(key, v); } catch { /* blocked or full */ }
    },
  };
}
