/**
 * zoomPane.js — Wheel zoom, drag pan and double-click fit for the review's 2D drawing (DOM).
 *
 * Shared by the review page and the workspace's review mode (#224). The content element is scaled with a CSS
 * transform; the drawing itself is not redrawn.
 */

/** The zoom after a wheel step at pane point p, keeping p fixed. Pure; exported for tests. */
export function zoomAtPoint(z, p, factor, { min = 0.2, max = 40 } = {}) {
  const k = Math.min(max, Math.max(min, z.k * factor));
  return { k, x: p.x - (p.x - z.x) * (k / z.k), y: p.y - (p.y - z.y) * (k / z.k) };
}

/**
 * @param {HTMLElement} pane - takes the wheel and the drag
 * @param {HTMLElement} content - is transformed
 * @returns {{ reset(): void, justPanned(): boolean, destroy(): void }}
 *   justPanned: the click that ends a pan should select nothing
 */
export function attachZoomPan(pane, content) {
  let z = { k: 1, x: 0, y: 0 };
  const apply = () => { content.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.k})`; };
  const reset = () => { z = { k: 1, x: 0, y: 0 }; apply(); };

  const onWheel = (e) => {
    e.preventDefault();
    const r = pane.getBoundingClientRect();
    z = zoomAtPoint(z, { x: e.clientX - r.left, y: e.clientY - r.top }, e.deltaY < 0 ? 1.15 : 1 / 1.15);
    apply();
  };
  let pan = null;
  let panned = false;
  const onDown = (e) => { if (e.button === 0) pan = { x: e.clientX, y: e.clientY, zx: z.x, zy: z.y, moved: false }; };
  const onMove = (e) => {
    if (!pan) return;
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (!pan.moved && Math.hypot(dx, dy) < 4) return;
    pan.moved = true;
    pane.classList.add('panning');
    z = { ...z, x: pan.zx + dx, y: pan.zy + dy };
    apply();
  };
  const onUp = () => {
    if (pan?.moved) { panned = true; setTimeout(() => { panned = false; }, 0); }
    pan = null;
    pane.classList.remove('panning');
  };
  pane.addEventListener('wheel', onWheel, { passive: false });
  pane.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  pane.addEventListener('dblclick', reset);
  return {
    reset,
    justPanned: () => panned,
    destroy() {
      pane.removeEventListener('wheel', onWheel);
      pane.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      pane.removeEventListener('dblclick', reset);
    },
  };
}
