/**
 * splitPane.js — A divider dragged between two panes side by side (the review page and the workspace, #224).
 */

/** The first pane's share of the width for a pointer at clientX, kept between `min` and `max`. Pure. */
export function splitFraction(clientX, rect, { min = 0.15, max = 0.85 } = {}) {
  if (!(rect.width > 0)) return 0.5;
  return Math.min(max, Math.max(min, (clientX - rect.left) / rect.width));
}

/**
 * @param {{ divider: HTMLElement, container: HTMLElement, first: HTMLElement, second: HTMLElement,
 *           onResize?: (fraction: number) => void }} els
 * @returns {{ set(fraction: number): void }}
 */
export function attachSplit({ divider, container, first, second, onResize = () => {} }) {
  let dragging = false;
  const set = (frac) => {
    first.style.flex = `0 0 ${frac * 100}%`;
    second.style.flex = '1 1 0';
    onResize(frac);
  };
  divider.addEventListener('pointerdown', (e) => { dragging = true; divider.classList.add('drag'); e.preventDefault(); });
  window.addEventListener('pointermove', (e) => { if (dragging) set(splitFraction(e.clientX, container.getBoundingClientRect())); });
  window.addEventListener('pointerup', () => { dragging = false; divider.classList.remove('drag'); });
  return { set };
}
