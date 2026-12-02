// toolbarScroll.js — Marks a horizontally scrolling toolbar with classes that say which edge has hidden content,
// so the stylesheet can fade that edge (#241).

/** Which sides of a scroller have content out of sight. */
export function scrollCues({ scrollLeft, clientWidth, scrollWidth }) {
  return {
    left: scrollLeft > 1,
    right: scrollLeft + clientWidth < scrollWidth - 1,
  };
}

/** Keep `scroll-more-left` / `scroll-more-right` on `el` in step with its scroll position and size. */
export function watchToolbarScroll(el) {
  if (!el) return;
  const update = () => {
    const { left, right } = scrollCues(el);
    el.classList.toggle('scroll-more-left', left);
    el.classList.toggle('scroll-more-right', right);
  };
  el.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(update);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
  }
  update();
}
