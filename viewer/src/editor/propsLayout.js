/**
 * propsLayout.js — The model editor's properties panel in tabs with folding sections (#270), laid out as the
 * workspace's detail panel, with the same tab bar and folds (ui/panelTabs.js).
 *
 * - Properties: the selection's own fields (element, slab, storey, path node, junction, profile users).
 * - Element: the selected wall's or slab's dimensions, path, openings and objects.
 * - Model: settings for the whole model, such as the default wall and slab profiles (a static pane in editor.html).
 *
 * Each selection rebuilds the Properties and Element panes inside #props-content. The tab chosen is kept, and shown
 * again when the new selection has something in it; when it has not, the first tab that has is shown, and the choice
 * stays for the next selection. Fold states and the chosen tab are kept in localStorage, by section id.
 */
import { h, tabBar, fold, rememberFolds, pickTab, storedFlags, storedValue } from '../ui/panelTabs.js';

export const PROPS_TABS = [['properties', 'Properties'], ['element', 'Element'], ['model', 'Model']];
const REBUILT = ['properties', 'element'];   // the panes rebuilt for each selection; the Model pane is static

/**
 * @param {{ tabsRoot: HTMLElement, content: HTMLElement, model: HTMLElement,
 *           folds?: { get(k: string): any, set(k: string, v: boolean): void },
 *           tab?: { get(): string, set(v: string): void } }} roots
 *   tabsRoot - where the tab bar goes; content - #props-content (the rebuilt panes); model - the Model pane
 */
export function createPropsLayout({ tabsRoot, content, model, folds = storedFlags('oebf-props-fold:'), tab = storedValue('oebf-props-tab', 'properties') }) {
  const order = PROPS_TABS.map(([id]) => id);
  let peek = null;   // a tab shown for a while (the Model tab while a drawing tool is on), not kept as the choice
  let shown = null;
  let panes = {};    // the rebuilt panes of the selection shown

  model.dataset.tab = 'model';
  model.classList.add('props-pane');
  rememberFolds(model, folds);

  const paneOf = (id) => (id === 'model' ? model : panes[id]);
  const hasContent = (id) => (paneOf(id)?.childElementCount ?? 0) > 0;

  function sync() {
    const preferred = tab.get();
    shown = pickTab(peek ?? (order.includes(preferred) ? preferred : 'properties'), order, hasContent);
    tabsRoot.replaceChildren(tabBar(PROPS_TABS, {
      active: shown,
      disabled: (id) => !hasContent(id),
      onSelect: (id) => { peek = null; tab.set(id); sync(); },
    }));
    for (const id of order) { const p = paneOf(id); if (p) p.hidden = id !== shown; }
  }

  /**
   * Start a new selection's panel: empty Properties and Element panes, the title at the top of Properties.
   * @returns {{ pane(id: string): HTMLElement, fold(tabId: string, key: string, label: string, opts?: { open?: boolean, title?: string, into?: HTMLElement }): HTMLElement }}
   */
  function begin(title) {
    panes = Object.fromEntries(REBUILT.map((id) => [id, h('div', { class: 'props-pane', 'data-tab': id })]));
    if (title) panes.properties.append(h('h3', {}, title));
    const own = panes;   // a slow, earlier build still fills its own panes, never those of a later selection
    const foldCount = { properties: 0, element: 0 };   // the first fold in a pane has no rule above it
    content.replaceChildren(...Object.values(own));
    sync();
    return {
      pane: (id) => own[id],
      /**
       * A fold in a tab, open or closed as last left (key: the section id), else `open`. Rows go straight into it.
       * With `into`, the fold is nested there (inside another fold) instead of being added to the tab's pane.
       */
      fold(tabId, key, label, { open = false, title: hint, into } = {}) {
        const d = fold(label, { key, open, store: folds, title: hint, first: !into && foldCount[tabId]++ === 0 });
        (into ?? own[tabId]).append(d);
        sync();
        return d;
      },
    };
  }

  /** A panel with only a message, eg "Select an element to see properties." */
  function empty(text) {
    begin(null).pane('properties').append(h('p', { id: 'props-empty' }, text));
    sync();
  }

  empty('Select an element to see properties.');

  return {
    begin,
    empty,
    sync,
    /** The tab shown now. */
    active: () => shown,
    /** Show a tab for a while without making it the chosen one (null: back to the chosen tab). */
    peek(id) { peek = id; sync(); },
    hasContent,
  };
}
