/**
 * workspaceState.js — What the workspace shows (#224): the item selected in the library, the tool set that item
 * takes, the mode (edit or review) and which of the 2D and 3D panes are open. Pure: no DOM.
 *
 * The tool set follows the kind of item. A detail has the detail editor's tools (edit) and the review's (review).
 * A profile has the profile editor's tools (edit, #225), with its sample sweep in the 3D pane.
 *
 * URL: ?detail=<id> or ?profile=<id> names the item, ?mode=review the mode; ?session= and ?bundle= are the
 * detail editor's (see editor.js) and are kept as they are.
 */

export const TOOLSETS = {
  detail: { modes: ['edit', 'review'], panes: true },
  profile: { modes: ['edit'], panes: true },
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
  q.delete('detail'); q.delete('profile'); q.delete('mode'); q.delete('new');
  for (const k of ['demo', 'blank']) q.delete(k);   // what was opened at load, not what is shown now
  if (s.kind && s.id) q.set(s.kind, s.id);
  if (s.kind === 'detail' && s.mode === 'review') q.set('mode', 'review');
  const text = q.toString();
  return text ? `?${text}` : '';
}

// ── Back (#226) ──────────────────────────────────────────────────────────────
// The items opened in this window, newest last: a member's profile opened from a detail goes back to the detail, in
// the mode it was in. Kept in the state; the URL names only the item on show.
export const HISTORY_LIMIT = 30;

/** `next` (an item opened from `prev`) with `prev`'s item on its history. Opening the same item again adds nothing. */
export function recordVisit(prev, next) {
  const history = prev.history ?? [];
  if (!prev.kind || !prev.id || (prev.kind === next.kind && prev.id === next.id)) return { ...next, history };
  return { ...next, history: [...history, { kind: prev.kind, id: prev.id, mode: prev.mode }].slice(-HISTORY_LIMIT) };
}

/** The item Back returns to, or null. */
export function backTarget(s) {
  return s.history?.length ? s.history[s.history.length - 1] : null;
}

/** The state with the last history entry taken off (after Back has opened it). */
export function popHistory(s) {
  return { ...s, history: (s.history ?? []).slice(0, -1) };
}

/** Forget items that are no longer in the bundle (eg a profile deleted or renamed). */
export function pruneHistory(s, exists) {
  const history = (s.history ?? []).filter((e) => exists(e.kind, e.id));
  return history.length === (s.history ?? []).length ? s : { ...s, history };
}
