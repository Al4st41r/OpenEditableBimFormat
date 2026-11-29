/**
 * workspaceState.js — What the workspace shows (#224): the item selected in the library, the tool set that item
 * takes, the mode (edit or review) and which of the 2D and 3D panes are open. Pure: no DOM.
 *
 * The tool set follows the kind of item. A detail has the detail editor's tools (edit) and the review's (review).
 * A profile has no tools here yet: it is listed and described, and opens in the profile editor (#225 brings the
 * profile tools into the workspace).
 *
 * URL: ?detail=<id> or ?profile=<id> names the item, ?mode=review the mode; ?session= and ?bundle= are the
 * detail editor's (see editor.js) and are kept as they are.
 */

export const TOOLSETS = {
  detail: { modes: ['edit', 'review'], panes: true },
  profile: { modes: ['view'], panes: false },
};

/** The tool set an item of this kind takes (null for no item). */
export function toolsetFor(kind) {
  return TOOLSETS[kind] ?? null;
}

export function createWorkspaceState({ kind = null, id = null, mode = 'edit', panes = { '2d': true, '3d': true } } = {}) {
  return normalise({ kind, id, mode, panes: { ...panes } });
}

/** A mode the item's tool set has (its first otherwise). */
function normalise(s) {
  const ts = toolsetFor(s.kind);
  const mode = !ts ? s.mode : ts.modes.includes(s.mode) ? s.mode : ts.modes[0];
  return { ...s, mode };
}

/** Select an item in the library. A detail keeps the mode it was in (edit or review) from the last detail. */
export function selectItem(s, kind, id) {
  const lastDetailMode = s.kind === 'detail' ? s.mode : (s.detailMode ?? 'edit');
  const mode = kind === 'detail' ? lastDetailMode : s.mode;
  return normalise({ ...s, kind, id, mode, detailMode: lastDetailMode });
}

export function setMode(s, mode) {
  const ts = toolsetFor(s.kind);
  if (ts && !ts.modes.includes(mode)) return s;
  return { ...s, mode };
}

/** Open or close a pane; one of the two always stays open. */
export function togglePane(s, pane, on = !s.panes[pane]) {
  const panes = { ...s.panes, [pane]: on };
  if (!panes['2d'] && !panes['3d']) panes[pane === '2d' ? '3d' : '2d'] = true;
  return { ...s, panes };
}

/** The item and mode a URL names. */
export function parseWorkspaceUrl(search = '') {
  const q = new URLSearchParams(search);
  const detail = q.get('detail');
  const profile = q.get('profile');
  return {
    kind: detail ? 'detail' : profile ? 'profile' : null,
    id: detail ?? profile ?? null,
    mode: q.get('mode') === 'review' ? 'review' : 'edit',
  };
}

/** `search` with the state's item and mode in it; every other parameter (session, bundle) is kept. */
export function workspaceSearch(search, s) {
  const q = new URLSearchParams(search);
  q.delete('detail'); q.delete('profile'); q.delete('mode');
  for (const k of ['demo', 'blank']) q.delete(k);   // what was opened at load, not what is shown now
  if (s.kind && s.id) q.set(s.kind, s.id);
  if (s.kind === 'detail' && s.mode === 'review') q.set('mode', 'review');
  const text = q.toString();
  return text ? `?${text}` : '';
}
