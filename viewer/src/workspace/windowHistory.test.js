import { describe, test, expect } from 'vitest';
import { createWindowHistory } from './windowHistory.js';

/** A stand-in editor: one item, a count of steps it can undo and redo, and a log of what it did. */
function fakeEditor(kind, id, log) {
  const ed = {
    id, done: 0, undone: 0,
    current: () => ed.id,
    canUndo: () => ed.done > 0,
    canRedo: () => ed.undone > 0,
    edit() { ed.done += 1; ed.undone = 0; },
    undo() { if (!ed.done) return false; ed.done -= 1; ed.undone += 1; log.push(`undo ${kind} ${ed.id}`); return true; },
    async redo() { if (!ed.undone) return false; ed.undone -= 1; ed.done += 1; log.push(`redo ${kind} ${ed.id}`); return true; },
    reset(next) { ed.id = next; ed.done = 0; ed.undone = 0; },
  };
  return ed;
}

function setup({ showResult = true } = {}) {
  const log = [];
  const shown = { kind: 'detail', id: 'd1' };
  const editors = { detail: fakeEditor('detail', 'd1', log), profile: fakeEditor('profile', 'p1', log) };
  let changes = 0;
  const h = createWindowHistory({
    editors,
    show: async (kind, id) => { if (!showResult) return false; if (shown.kind !== kind || shown.id !== id) log.push(`show ${kind} ${id}`); Object.assign(shown, { kind, id }); return true; },
    onChange: () => { changes += 1; },
  });
  /** An edit in an editor: its own step, and the window's. */
  const edit = (kind) => { editors[kind].edit(); h.record(kind, editors[kind].id); };
  return { h, editors, log, shown, edit, changes: () => changes };
}

describe('window history (#233)', () => {
  test('undo takes the last edit of the window, whichever editor made it, and shows its item first', async () => {
    const { h, log, shown, edit } = setup();
    edit('detail');
    shown.kind = 'profile'; shown.id = 'p1';
    edit('profile');
    expect(h.canUndo).toBe(true);
    expect(await h.undo()).toEqual({ kind: 'profile', id: 'p1' });
    expect(await h.undo()).toEqual({ kind: 'detail', id: 'd1' });
    expect(log).toEqual(['undo profile p1', 'show detail d1', 'undo detail d1']);
    expect(h.canUndo).toBe(false);
    expect(await h.undo()).toBeNull();
  });

  test('redo replays in order, and a new edit clears the redo', async () => {
    const { h, log, edit } = setup();
    edit('detail'); edit('profile'); edit('detail');
    await h.undo(); await h.undo();
    log.length = 0;
    expect(h.canRedo).toBe(true);
    expect(await h.redo()).toEqual({ kind: 'profile', id: 'p1' });
    expect(await h.redo()).toEqual({ kind: 'detail', id: 'd1' });
    expect(log).toEqual(['redo profile p1', 'show detail d1', 'redo detail d1']);
    edit('detail');
    expect(h.canRedo).toBe(false);
    expect(h.steps().future).toEqual([]);
  });

  test('a step of an editor that has discarded its history is forgotten', async () => {
    const { h, editors, log, edit } = setup();
    edit('detail'); edit('profile');
    editors.detail.reset('d2'); h.forget('detail');   // another detail opened: d1's undo is gone
    expect(h.steps().past).toEqual([{ kind: 'profile', id: 'p1' }]);
    await h.undo();
    expect(await h.undo()).toBeNull();
    expect(log).toEqual(['show profile p1', 'undo profile p1']);
  });

  test('a step the editor cannot take any more is dropped and the next is tried', async () => {
    const { h, editors, log, edit } = setup();
    edit('profile'); edit('detail');
    editors.detail.done = 0;   // eg past the editor's own limit
    expect(await h.undo()).toEqual({ kind: 'profile', id: 'p1' });
    expect(log).toEqual(['show profile p1', 'undo profile p1']);
    expect(h.steps()).toEqual({ past: [], future: [{ kind: 'profile', id: 'p1' }] });
  });

  test('when the item cannot be shown (the user kept the one on screen), the step waits', async () => {
    const { h, edit } = setup({ showResult: false });
    edit('detail');
    expect(await h.undo()).toBeNull();
    expect(h.steps().past).toEqual([{ kind: 'detail', id: 'd1' }]);
  });

  test('undo and redo asked for at once run one after the other', async () => {
    const { h, log, edit } = setup();
    edit('detail'); edit('detail');
    await Promise.all([h.undo(), h.undo(), h.redo()]);
    expect(log).toEqual(['undo detail d1', 'undo detail d1', 'redo detail d1']);
  });

  test('every change is reported', () => {
    const { h, edit, changes } = setup();
    edit('detail');
    h.forget('profile');   // nothing of the profile's: no change
    expect(changes()).toBe(1);
    h.forget('detail');
    expect(changes()).toBe(2);
  });
});

describe('window history: an edit still to be recorded', () => {
  test('is recorded before an undo, so the undo takes it', async () => {
    const log = [];
    const ed = fakeEditor('profile', 'p1', log);
    let waiting = false;
    ed.flush = () => { if (waiting) { waiting = false; ed.edit(); h.record('profile', 'p1'); } };
    const h = createWindowHistory({ editors: { profile: ed } });
    ed.edit(); h.record('profile', 'p1');
    waiting = true;   // a second edit, not yet recorded
    expect(await h.undo()).toEqual({ kind: 'profile', id: 'p1' });
    expect(h.steps()).toEqual({ past: [{ kind: 'profile', id: 'p1' }], future: [{ kind: 'profile', id: 'p1' }] });
    expect(ed.done).toBe(1);
  });
});
