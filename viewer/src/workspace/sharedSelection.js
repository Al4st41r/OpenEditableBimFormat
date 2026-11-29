/**
 * sharedSelection.js — One selection shared by the workspace's 2D drawing and its 3D pane (#224). Pure: no DOM.
 *
 * The two panes name things differently:
 *   2D (the detail editor)   { type: 'member', role } | { type: 'region', index, also?, vertex? } | { type: 'annotation', index }
 *   3D and the review drawing  a solid of buildAxoModel, by its prism id ('item-0', 'item-1', ...)
 *
 * A member in 2D is every solid swept from it (its layers, and their courses); a region is each of its units. A pick
 * in 3D (or in the review drawing) can be narrower than that: one layer of a member, one brick of a region. The shared
 * state keeps that solid (the "item") as long as the 2D selection still covers it, so the 3D highlight and the review
 * panel describe what was picked while the 2D selects the member or region it belongs to.
 */

/** The 2D selection a solid belongs to, or null (eg a solid the editor cannot select). */
export function selectionOfPrism(prism) {
  if (!prism) return null;
  if (prism.kind === 'member') return { type: 'member', role: prism.role };
  if (prism.kind === 'region' && Number.isInteger(prism.regionIndex)) return { type: 'region', index: prism.regionIndex };
  return null;
}

/** The ids of the solids a 2D selection covers (none for an annotation or nothing). */
export function prismIdsOf(model, sel) {
  if (!model || !sel) return [];
  if (sel.type === 'member') return model.prisms.filter((p) => p.kind === 'member' && p.role === sel.role).map((p) => p.id);
  if (sel.type === 'region') {
    const picked = new Set([sel.index, ...(sel.also ?? [])]);
    return model.prisms.filter((p) => p.kind === 'region' && picked.has(p.regionIndex)).map((p) => p.id);
  }
  return [];
}

/** Whether two 2D selections pick the same member or regions (a selected vertex makes no difference). */
export function sameSelection(a, b) {
  if (!a || !b) return !a && !b;
  if (a.type !== b.type) return false;
  if (a.type === 'member') return a.role === b.role;
  if (a.type === 'region') {
    const set = (s) => [s.index, ...(s.also ?? [])].sort((x, y) => x - y).join(',');
    return set(a) === set(b);
  }
  return a.index === b.index;
}

/**
 * @returns {{
 *   item(): string|null,
 *   editor(): object|null,
 *   fromEditor(model, sel): void,
 *   pick(model, id): { changed: boolean, selection: object|null },
 *   highlighted(model): string[],
 * }}
 */
export function createSharedSelection() {
  let item = null;      // the solid picked in 3D or the review drawing
  let editor = null;    // the 2D selection

  return {
    item: () => item,
    editor: () => editor,
    /** The 2D selection as it now is (after any refresh). The item is kept while the selection still covers it. */
    fromEditor(model, sel) {
      editor = sel ?? null;
      if (item && !prismIdsOf(model, editor).includes(item)) item = null;
    },
    /**
     * A click on a solid (or on nothing, id null). Clicking the picked solid again clears the selection.
     * `selection` is what the 2D should select; `changed` is false when it already does.
     */
    pick(model, id) {
      const prism = id ? model?.prisms.find((p) => p.id === id) : null;
      if (!prism || id === item) {
        const changed = editor !== null || item !== null;
        item = null; editor = null;
        return { changed, selection: null };
      }
      const next = selectionOfPrism(prism);
      item = next ? id : null;
      const changed = !sameSelection(next, editor);
      editor = next;
      return { changed, selection: next };
    },
    /** The solids to highlight: the picked one, or everything the 2D selection covers. */
    highlighted(model) {
      if (item && model?.prisms.some((p) => p.id === item)) return [item];
      return prismIdsOf(model, editor);
    },
  };
}
