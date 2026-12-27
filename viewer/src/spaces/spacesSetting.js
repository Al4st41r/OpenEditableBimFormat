/**
 * spacesSetting.js — whether the read-only viewer shows spaces (#339).
 *
 * On by default. "Show spaces" (or `?spaces=0`) turns it off; the choice is stored, as coursing's is.
 */

const KEY = 'oebf.showSpaces';

let on = true;

export function spacesShown() { return on; }

export function setSpacesShown(value, { persist = true } = {}) {
  on = !!value;
  if (persist) { try { globalThis.localStorage?.setItem(KEY, on ? '1' : '0'); } catch { /* storage is optional */ } }
}

/** Start state: `?spaces=1` (or 0) wins over the stored choice; the default is on. */
export function initSpacesShown(search = globalThis.location?.search ?? '') {
  const q = new URLSearchParams(search).get('spaces');
  if (q !== null) { on = q === '1' || q === 'true'; return on; }
  try { on = globalThis.localStorage?.getItem(KEY) !== '0'; } catch { on = true; }
  return on;
}
