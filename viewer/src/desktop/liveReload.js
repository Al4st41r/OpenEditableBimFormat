/**
 * liveReload.js — debounced, serial live reload for the desktop viewer (#10).
 *
 * The Rust side emits one event per filesystem batch, so a save that touches several files arrives as a burst.
 * notify() collects the paths and waits for a quiet period; one reload then runs at a time.
 * Pure: no DOM, no Tauri.
 */

export const DEBOUNCE_MS = 300;

export function createLiveReload({
  reload,
  delayMs = DEBOUNCE_MS,
  onReloaded = () => {},
  onError = () => {},
  now = () => new Date(),
} = {}) {
  let paths = new Set();
  let timer = null;
  let running = false;
  let disposed = false;

  function schedule() {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(fire, delayMs);
  }

  async function fire() {
    timer = null;
    if (disposed || paths.size === 0) return;
    if (running) return; // the running reload reschedules when it ends
    const batch = [...paths];
    paths = new Set();
    running = true;
    try {
      await reload(batch);
      if (!disposed) onReloaded(now(), batch);
    } catch (err) {
      if (!disposed) onError(err, batch);
    } finally {
      running = false;
      if (!disposed && paths.size > 0) schedule();
    }
  }

  return {
    notify(changed = []) {
      if (disposed) return;
      for (const p of changed) paths.add(p);
      schedule();
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      paths = new Set();
    },
    pending() {
      return paths.size > 0 || running;
    },
  };
}

/** `Last updated 14:03:07` (24-hour, zero-padded, local time). */
export function formatLastUpdated(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `Last updated ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}
