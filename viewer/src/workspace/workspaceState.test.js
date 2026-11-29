import { describe, it, expect } from 'vitest';
import { createWorkspaceState, selectItem, setMode, togglePane, parseWorkspaceUrl, workspaceSearch, toolsetFor, recordVisit, backTarget, popHistory, pruneHistory, HISTORY_LIMIT } from './workspaceState.js';

describe('tool sets', () => {
  it('a detail has edit and review; a profile is edited, with both panes (#225)', () => {
    expect(toolsetFor('detail').modes).toEqual(['edit', 'review']);
    expect(toolsetFor('profile')).toEqual({ modes: ['edit'], panes: true });
    expect(toolsetFor(null)).toBeNull();
  });
});

describe('workspace state', () => {
  it('selecting a profile takes its tool set; a detail after it returns to the mode the last detail had', () => {
    let s = createWorkspaceState({ kind: 'detail', id: 'd1', mode: 'review' });
    s = selectItem(s, 'profile', 'p1');
    expect(s).toMatchObject({ kind: 'profile', id: 'p1', mode: 'edit' });
    s = selectItem(s, 'detail', 'd2');
    expect(s).toMatchObject({ kind: 'detail', id: 'd2', mode: 'review' });
  });

  it('refuses a mode the item has not got', () => {
    const s = createWorkspaceState({ kind: 'profile', id: 'p1' });
    expect(setMode(s, 'review')).toBe(s);
    expect(setMode(createWorkspaceState({ kind: 'detail', id: 'd' }), 'review').mode).toBe('review');
  });

  it('keeps one pane open', () => {
    let s = createWorkspaceState();
    s = togglePane(s, '3d');
    expect(s.panes).toEqual({ '2d': true, '3d': false });
    s = togglePane(s, '2d');
    expect(s.panes).toEqual({ '2d': false, '3d': true });
  });
});

describe('URL', () => {
  it('reads the item and the mode', () => {
    expect(parseWorkspaceUrl('?session=abcd&detail=d1&mode=review')).toEqual({ kind: 'detail', id: 'd1', mode: 'review' });
    expect(parseWorkspaceUrl('?profile=p1')).toEqual({ kind: 'profile', id: 'p1', mode: 'edit' });
    expect(parseWorkspaceUrl('')).toEqual({ kind: null, id: null, mode: 'edit' });
  });

  it('writes the item and the mode, keeps the session and the bundle, and drops what only applied at load', () => {
    const s = createWorkspaceState({ kind: 'detail', id: 'd2', mode: 'review' });
    expect(workspaceSearch('?session=abcd&detail=d1&demo=1', s)).toBe('?session=abcd&detail=d2&mode=review');
    expect(workspaceSearch('?bundle=x.oebf&detail=d1&mode=review', { kind: 'profile', id: 'p 1', mode: 'view' })).toBe('?bundle=x.oebf&profile=p+1');
    expect(workspaceSearch('?session=a&new=detail', { kind: null, id: null, mode: 'edit' })).toBe('?session=a');
    expect(workspaceSearch('?blank', { kind: null, id: null, mode: 'edit' })).toBe('');
  });
});

describe('Back (#226)', () => {
  it('a member\'s profile opened from a detail goes back to the detail, in the mode it was in', () => {
    let s = createWorkspaceState({ kind: 'detail', id: 'd1', mode: 'review' });
    s = recordVisit(s, selectItem(s, 'profile', 'p1'));
    expect(backTarget(s)).toEqual({ kind: 'detail', id: 'd1', mode: 'review' });
    s = recordVisit(s, selectItem(s, 'profile', 'p2'));
    expect(backTarget(s)).toEqual({ kind: 'profile', id: 'p1', mode: 'edit' });
    s = popHistory(selectItem(s, 'profile', 'p1'));   // Back opened p1
    expect(backTarget(s)).toEqual({ kind: 'detail', id: 'd1', mode: 'review' });
    s = popHistory(selectItem(s, 'detail', 'd1'));
    expect(backTarget(s)).toBeNull();
  });

  it('opening the item on show again, or an item from nothing, adds nothing', () => {
    let s = createWorkspaceState();
    s = recordVisit(s, selectItem(s, 'detail', 'd1'));
    expect(s.history).toEqual([]);
    s = recordVisit(s, selectItem(s, 'detail', 'd1'));
    expect(s.history).toEqual([]);
  });

  it('keeps the last HISTORY_LIMIT items and forgets those no longer in the bundle', () => {
    let s = createWorkspaceState({ kind: 'profile', id: 'p0' });
    for (let i = 1; i <= HISTORY_LIMIT + 5; i++) s = recordVisit(s, selectItem(s, 'profile', `p${i}`));
    expect(s.history).toHaveLength(HISTORY_LIMIT);
    expect(backTarget(s).id).toBe(`p${HISTORY_LIMIT + 4}`);
    const pruned = pruneHistory(s, (kind, id) => id !== `p${HISTORY_LIMIT + 4}`);
    expect(backTarget(pruned).id).toBe(`p${HISTORY_LIMIT + 3}`);
    expect(pruneHistory(pruned, () => true)).toBe(pruned);
  });

  it('the URL names only the item on show', () => {
    let s = createWorkspaceState({ kind: 'detail', id: 'd1' });
    s = recordVisit(s, selectItem(s, 'profile', 'p1'));
    expect(workspaceSearch('?session=abc', s)).toBe('?session=abc&profile=p1');
  });
});
