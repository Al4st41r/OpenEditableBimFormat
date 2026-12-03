/**
 * snapScene.js
 *
 * The snap engine's scene for the detail editor canvas, built from the canvas
 * model: every vertex and edge of the drawn shapes (member layers and regions),
 * plus the drawing origin's two axes. Whatever is being dragged is excluded, so
 * it does not snap to itself: a whole region or member entirely, a single region vertex only itself and its two
 * edges (the region's remaining points are marked `own`, issue #263).
 */

/**
 * @param {object} model - buildCanvasModel() result
 * @param {{ exclude?: { regionIndex?: number, vertexIndex?: number, memberRole?: string }, lastPoint?: {x, y}|null, step?: number }} [opts]
 * @returns {{ points, segments, axes, lastPoint, step }}
 */
export function buildSnapScene(model, { exclude = {}, lastPoint = null, step = 0 } = {}) {
  const points = [];
  const segments = [];

  for (const prim of model.primitives) {
    const dragged = prim.ref.type === 'region' && prim.ref.index === exclude.regionIndex;
    if (dragged && exclude.vertexIndex === undefined) continue;
    if (prim.ref.type === 'member' && prim.ref.role === exclude.memberRole) continue;
    const pts = prim.points;
    const n = pts.length;
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % n];
      // A single dragged vertex leaves out only itself and its two edges; the region's other points stay
      // targets and are flagged `own` so the engine ranks them first.
      const flag = dragged ? { own: true } : {};
      // The dragged vertex's two neighbours are alignment targets only: snapping onto one would collapse an edge.
      const neighbour = dragged && (i === (exclude.vertexIndex + 1) % n || i === (exclude.vertexIndex + n - 1) % n);
      if (!(dragged && i === exclude.vertexIndex)) points.push({ x: p.x, y: p.y, ...flag, ...(neighbour ? { alignOnly: true } : {}) });
      if (!(dragged && (i === exclude.vertexIndex || (i + 1) % n === exclude.vertexIndex))) {
        segments.push({ a: { x: p.x, y: p.y }, b: { x: q.x, y: q.y }, ...flag });
      }
    });
  }

  return {
    points, segments,
    axes: [
      { orientation: 'vertical', offset: 0, label: 'origin' },
      { orientation: 'horizontal', offset: 0, label: 'origin' },
    ],
    lastPoint: lastPoint ? { x: lastPoint.x, y: lastPoint.y } : null,
    step,
  };
}
