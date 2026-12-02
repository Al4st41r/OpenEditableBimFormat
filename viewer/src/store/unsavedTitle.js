/**
 * The unsaved marker in a window title (#242). Every window on a bundle shows ● at the start of its title while the
 * shared unsaved state (#223) has changes, so the browser's tab bar shows it whichever window is in front.
 */
export const UNSAVED_MARK = '● ';

/** `title` without the marker. */
export function stripUnsavedMark(title) {
  return title.startsWith(UNSAVED_MARK) ? title.slice(UNSAVED_MARK.length) : title;
}

/** `title` with the marker when `unsaved`, without it otherwise; never two markers. */
export function titleWithUnsaved(title, unsaved) {
  const base = stripUnsavedMark(title);
  return unsaved ? `${UNSAVED_MARK}${base}` : base;
}

/**
 * Whether a session's bundle has changes to save. A server bundle (the live copy) saves itself, so it never has.
 * @param {{ kind: string, store: { isDirty(): boolean } }|null|undefined} session
 */
export function sessionUnsaved(session) {
  return !!session && session.kind !== 'server' && session.store.isDirty();
}
