/**
 * debouncedLatest.js — a debounced "recompute, keep only the newest result" scheduler (#235).
 *
 * schedule() may be called as often as the model changes; the work runs once the calls have been quiet for `delay`
 * ms. If a newer run starts (or cancel() is called) while an earlier one is still awaiting, the earlier result is
 * dropped, so a slow recompute can never overwrite a newer one.
 */

/**
 * @param {object} opts
 * @param {() => Promise<any>|any} opts.run - the work; its result goes to onResult
 * @param {(result: any) => void} opts.onResult - called only for the newest run
 * @param {(busy: boolean) => void} [opts.onBusy] - true when a run is pending or working, false when settled
 * @param {(error: Error) => void} [opts.onError] - a failure of the newest run
 * @param {number} [opts.delay] - quiet time in ms before running
 */
export function createDebouncedLatest({ run, onResult, onBusy, onError, delay = 400 }) {
  let timer = null;
  let seq = 0;
  const settle = () => onBusy?.(false);
  return {
    schedule() {
      if (timer !== null) clearTimeout(timer);
      onBusy?.(true);
      timer = setTimeout(async () => {
        timer = null;
        const mine = ++seq;
        try {
          const result = await run();
          if (mine !== seq) return;
          onResult(result);
        } catch (e) {
          if (mine !== seq) return;
          onError?.(e);
        }
        settle();
      }, delay);
    },
    /** Drop any pending run and ignore any run in flight. */
    cancel() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      seq++;
    },
    get pending() { return timer !== null; },
  };
}
