/**
 * tauriBridge.js — thin wrapper over window.__TAURI__ (app.withGlobalTauri), so the viewer needs no
 * @tauri-apps/api dependency. Every function takes an optional window for testing.
 */

export function getTauri(win = globalThis.window) {
  return win?.__TAURI__ ?? null;
}

export function isDesktop(win) {
  return getTauri(win) !== null;
}

async function invoke(cmd, args, win) {
  const tauri = getTauri(win);
  if (!tauri) throw new Error('Not running in the desktop app');
  try {
    return await tauri.core.invoke(cmd, args);
  } catch (e) {
    // Tauri rejects with plain strings.
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/** The bundle path given on the command line, or null. */
export function initialBundle(win) {
  return invoke('initial_bundle', undefined, win);
}

/** Open a bundle (a null path shows the native folder dialog). Resolves { path, name } or null if cancelled. */
export function openBundle(path = null, win) {
  return invoke('open_bundle', { path }, win);
}

export async function readBundleJson(rel, win) {
  return JSON.parse(await invoke('read_bundle_file', { rel }, win));
}

/** Listen for file changes in the open bundle. Returns a promise of the unlisten function. */
export function onBundleChanged(cb, win) {
  const tauri = getTauri(win);
  if (!tauri) return Promise.reject(new Error('Not running in the desktop app'));
  return tauri.event.listen('bundle-changed', (event) => cb(event?.payload?.paths ?? []));
}
