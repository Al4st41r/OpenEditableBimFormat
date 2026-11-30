/**
 * windowHistory.js — One undo history for a workspace window (#233; workspace-and-navigation decision 10).
 *
 * The workspace holds two editors, the detail editor and the profile editor, and each keeps its own undo for the item
 * it shows. This history does not hold any edits: it records, step by step, which editor and which item each edit of
 * this window was made in, and undo and redo hand the step to that editor's own undo or redo. So Ctrl+Z undoes the
 * last edit made in this window, whichever item it was on, and shows that item first when another is on show.
 *
 * Each editor keeps the history of one item only: when it opens another item (or its history is otherwise discarded)
 * it calls forget(kind), and the steps it held go from this history too. A step its editor can no longer undo or redo
 * (eg one past the editor's own limit) is dropped and the next one is tried.
 *
 * Edits from other windows on the bundle never reach this history: the editors record only their own.
 *
 *   createWindowHistory({ editors, show, limit, onChange })
 *     editors   { [kind]: { current(), canUndo(), canRedo(), undo(), redo(), flush? } }: current() is the id of the item
 *               the editor holds (on show or not); undo() and redo() may be async and return false when nothing
 *               happened; flush(), when given, records an edit the editor is still waiting to record
 *     show      (kind, id) => Promise<boolean>: put the item on show; false when it stays as it was (the step waits)
 *     onChange  after every change to the history
 *   h.record(kind, id)   an editor recorded a step of its own undo
 *   h.forget(kind)       an editor discarded its undo history
 *   h.undo() / h.redo()  the step undone or redone ({ kind, id }), or null
 *   h.canUndo / h.canRedo, h.steps()
 */

export function createWindowHistory({ editors, show = async () => true, limit = 500, onChange = () => {} }) {
  let past = [];      // oldest first
  let future = [];    // next redo first
  let queue = Promise.resolve();   // the undo or redo under way: the next one waits for it

  const usable = (e, dir) => {
    const ed = editors[e.kind];
    return !!ed && ed.current() === e.id && (dir === 'undo' ? ed.canUndo() : ed.canRedo());
  };

  const without = (list, entry) => list.filter((e) => e !== entry);

  async function step(dir) {
    for (const ed of Object.values(editors)) ed.flush?.();   // an edit waiting to be recorded is the last step
    for (;;) {
      const entry = dir === 'undo' ? past.at(-1) : future[0];
      if (!entry) return null;
      const drop = () => { past = without(past, entry); future = without(future, entry); onChange(); };
      if (!usable(entry, dir)) { drop(); continue; }
      if (!await show(entry.kind, entry.id)) return null;
      // the item is on show; check again, as showing it may have changed the editor
      if (!usable(entry, dir)) { drop(); continue; }
      const ed = editors[entry.kind];
      const done = await (dir === 'undo' ? ed.undo() : ed.redo());
      if (done === false) { drop(); continue; }
      past = without(past, entry); future = without(future, entry);
      if (dir === 'undo') future.unshift(entry); else past.push(entry);
      onChange();
      return entry;
    }
  }

  function run(dir) {
    const next = queue.then(() => step(dir));
    queue = next.catch(() => {});
    return next;
  }

  return {
    record(kind, id) {
      past.push({ kind, id });
      if (past.length > limit) past.shift();
      future = [];
      onChange();
    },
    forget(kind) {
      const keep = (e) => e.kind !== kind;
      if (past.every(keep) && future.every(keep)) return;
      past = past.filter(keep);
      future = future.filter(keep);
      onChange();
    },
    undo: () => run('undo'),
    redo: () => run('redo'),
    get canUndo() { return past.some((e) => usable(e, 'undo')); },
    get canRedo() { return future.some((e) => usable(e, 'redo')); },
    /** The steps, for checks: { past, future }. */
    steps: () => ({ past: past.map((e) => ({ ...e })), future: future.map((e) => ({ ...e })) }),
    clear() { past = []; future = []; onChange(); },
  };
}
