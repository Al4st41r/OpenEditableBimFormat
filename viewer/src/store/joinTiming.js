/**
 * joinTiming.js — How long each stage of joining a session took (#240).
 *
 * A window opened by a jump (Edit detail, Show in model) joins the session of the window that opened it. When it is
 * slow to be ready, the stages say where the time went:
 *
 *   page       the page's scripts ran (the time since navigation started)
 *   hello      the ask for the bundle was sent (once per attempt)
 *   snapshot   a window answered with the bundle
 *   joined     the store is built from the answer
 *   loaded     the page has read the bundle (the model built, the detail opened)
 *   drawn      the first frame is drawn
 *
 * Each stage is logged as it happens, and the whole is logged once at `drawn` (or `failed`), as one line in the
 * console. The record is kept on `window.__oebfJoinTiming` for bug reports and headless checks.
 */

/**
 * @param {{ now?: () => number, log?: (line: string) => void, label?: string }} [opts]
 *   now   milliseconds since the page started to load (performance.now() by default)
 */
export function createJoinTimer({ now = () => globalThis.performance?.now() ?? Date.now(), log = (s) => console.info(s), label = 'join' } = {}) {
  const stages = [];
  let reported = false;
  const timer = {
    stages,
    /** Record a stage. `detail` is added to its log line (eg the attempt). */
    mark(stage, detail = '') {
      const at = Math.round(now());
      const prev = stages.at(-1);
      const entry = { stage, at, sinceLast: prev ? at - prev.at : at, detail };
      stages.push(entry);
      return entry;
    },
    /** The stages as one line: "join 12345 ms: page 820, hello +3, snapshot +410, …". */
    summary() {
      const total = stages.length ? stages.at(-1).at : 0;
      const parts = stages.map((s, i) => `${s.stage}${s.detail ? ` (${s.detail})` : ''} ${i === 0 ? s.at : `+${s.sinceLast}`}`);
      return `[OEBF] ${label} ${total} ms: ${parts.join(', ')}`;
    },
    /** Mark the last stage and log the summary, once. */
    finish(stage = 'drawn', detail = '') {
      if (reported) return null;
      reported = true;
      timer.mark(stage, detail);
      const line = timer.summary();
      log(line);
      return line;
    },
  };
  if (globalThis.window) globalThis.window.__oebfJoinTiming = timer;
  return timer;
}

/** When the next frame has been drawn (two animation frames: the one that draws and the one after it). */
export function afterNextFrame() {
  const raf = globalThis.requestAnimationFrame;
  if (!raf) return Promise.resolve();
  return new Promise((resolve) => raf(() => raf(() => resolve())));
}
