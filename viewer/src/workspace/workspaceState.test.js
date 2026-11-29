import { describe, it, expect } from 'vitest';
import { createWorkspaceState, selectItem, setMode, togglePane, parseWorkspaceUrl, workspaceSearch, toolsetFor } from './workspaceState.js';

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
    expect(workspaceSearch('?blank', { kind: null, id: null, mode: 'edit' })).toBe('');
  });
});
