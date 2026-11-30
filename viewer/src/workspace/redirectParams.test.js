import { test, expect } from 'vitest';
import { workspaceUrlFor, REDIRECT_PAGES } from './redirectParams.js';

test('every old page has a mapping', () => {
  expect(REDIRECT_PAGES).toEqual(['profile-editor.html', 'detail-editor.html', 'detail-axo.html']);
});

test('the profile editor keeps its session, bundle and profile', () => {
  expect(workspaceUrlFor('profile-editor.html', '?bundle=nmb-two-storey.oebf&profile=wall-a'))
    .toBe('workspace.html?bundle=nmb-two-storey.oebf&profile=wall-a');
  expect(workspaceUrlFor('profile-editor.html', '?session=abc-123&profile=slab-1')).toBe('workspace.html?session=abc-123&profile=slab-1');
});

test('the detail editor keeps the detail and the demo or blank flags', () => {
  expect(workspaceUrlFor('detail-editor.html', '?bundle=b.oebf&detail=d1')).toBe('workspace.html?bundle=b.oebf&detail=d1');
  expect(workspaceUrlFor('detail-editor.html', '?demo=1')).toBe('workspace.html?demo=1');
  expect(workspaceUrlFor('detail-editor.html', '?blank')).toBe('workspace.html?blank=');
});

test('the review page adds mode=review when a detail is named', () => {
  expect(workspaceUrlFor('detail-axo.html', '?bundle=b.oebf&detail=d1')).toBe('workspace.html?bundle=b.oebf&detail=d1&mode=review');
  expect(workspaceUrlFor('detail-axo.html', '?session=s1&detail=d2')).toBe('workspace.html?session=s1&detail=d2&mode=review');
  expect(workspaceUrlFor('detail-axo.html', '?detail=d1')).toBe('workspace.html?detail=d1&bundle=nmb-two-storey.oebf&mode=review');
  expect(workspaceUrlFor('detail-axo.html', '')).toBe('workspace.html?bundle=nmb-two-storey.oebf');
});

test('other parameters are dropped and the hash is kept; flags only come from the detail editor', () => {
  expect(workspaceUrlFor('detail-editor.html', '?x=1&detail=d1', '#top')).toBe('workspace.html?detail=d1#top');
  expect(workspaceUrlFor('profile-editor.html', '?demo=1')).toBe('workspace.html');
  expect(workspaceUrlFor('detail-editor.html', '')).toBe('workspace.html');
});

test('only the review page defaults to the NMB example, and only when no bundle or session is given (#231)', () => {
  expect(workspaceUrlFor('detail-axo.html', '?session=s1')).toBe('workspace.html?session=s1');
  expect(workspaceUrlFor('detail-axo.html', '?bundle=b.oebf')).toBe('workspace.html?bundle=b.oebf');
  expect(workspaceUrlFor('detail-editor.html', '?detail=d1')).toBe('workspace.html?detail=d1');
  expect(workspaceUrlFor('profile-editor.html', '')).toBe('workspace.html');
});
