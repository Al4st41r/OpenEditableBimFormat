/**
 * coursing.js — whether the building 3D view draws coursing (#201).
 *
 * The 2D views (the profile editor, the detail editor) show coursing. The building 3D view draws plain layers by
 * default, so a coursed wall is not swept as thousands of units; "Show coursing" (or `?courses=1`) turns it on. The
 * workspace sample, the quantities and the detail context keep coursing whatever this says.
 */

const KEY = 'oebf.showCourses';
const COURSING_FIELDS = ['repeat', 'rowTop', 'jointMaterialId', 'bed'];

let on = false;
const listeners = new Set();

/**
 * The shapes without coursing: a region layer keeps its extent and material but is one solid layer.
 * @param {Array<object>} shapes - from buildProfileShape
 * @returns {Array<object>} copies; shapes with no coursing are returned as they are
 */
export function plainShapes(shapes) {
  return (shapes ?? []).map((s) => {
    if (!s || !COURSING_FIELDS.some((f) => f in s)) return s;
    const plain = { ...s };
    for (const f of COURSING_FIELDS) delete plain[f];
    return plain;
  });
}

/** The shapes to sweep for the building 3D view: as they are with coursing on, plain otherwise. */
export function shapesForView(shapes, courses = on) {
  return courses ? shapes : plainShapes(shapes);
}

export function coursingOn() { return on; }

export function setCoursing(value, { persist = true } = {}) {
  const next = !!value;
  if (persist) { try { globalThis.localStorage?.setItem(KEY, next ? '1' : '0'); } catch { /* storage is optional */ } }
  if (next === on) return;
  on = next;
  for (const fn of listeners) fn(on);
}

/** Calls fn(on) when the setting changes. Returns the function that stops it. */
export function onCoursingChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Start state: `?courses=1` (or 0) wins over the stored choice; the default is off. */
export function initCoursing(search = globalThis.location?.search ?? '') {
  const q = new URLSearchParams(search).get('courses');
  if (q !== null) { on = q === '1' || q === 'true'; return on; }
  try { on = globalThis.localStorage?.getItem(KEY) === '1'; } catch { on = false; }
  return on;
}
