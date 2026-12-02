import { describe, test, expect } from 'vitest';
import { titleWithUnsaved, stripUnsavedMark, sessionUnsaved } from './unsavedTitle.js';

describe('unsaved marker in the window title (#242)', () => {
  test('adds the marker when unsaved', () => {
    expect(titleWithUnsaved('OEBF Model editor', true)).toBe('● OEBF Model editor');
  });
  test('never adds a second marker', () => {
    expect(titleWithUnsaved('● OEBF Model editor', true)).toBe('● OEBF Model editor');
  });
  test('removes the marker when saved', () => {
    expect(titleWithUnsaved('● D-01 — OEBF Workspace', false)).toBe('D-01 — OEBF Workspace');
    expect(stripUnsavedMark('OEBF Workspace')).toBe('OEBF Workspace');
  });
  test('the shared unsaved state decides, and a server bundle saves itself', () => {
    const dirty = { kind: 'memory', store: { isDirty: () => true } };
    const clean = { kind: 'memory', store: { isDirty: () => false } };
    expect(sessionUnsaved(dirty)).toBe(true);
    expect(sessionUnsaved(clean)).toBe(false);
    expect(sessionUnsaved({ ...dirty, kind: 'server' })).toBe(false);
    expect(sessionUnsaved(null)).toBe(false);
  });
});
