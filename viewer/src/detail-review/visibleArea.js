/**
 * visibleArea.js
 *
 * Overlap-aware areas and volumes for a detail's solids. Regions are drawn over members and small items over large
 * ones, so a plain sum of polygon areas counts the overlaps twice. Here each solid owns only the part of it that no
 * solid above it in the paint order covers: the part you see in the 2D drawing. Pure: no DOM, no Three.js.
 *
 * Paint order: lower priority first, then larger solids first, so a small item is drawn over (and wins against) a large
 * one; ties keep the model order. A region's `priority` (detail schema; members and regions without one have 0) lets a
 * large region win an overlap all the same. The 2D drawing and the 3D pick use the same order (detailSvg.js,
 * axoScene.js), so what is counted is what is drawn.
 *
 * The area of a polygon minus the union of others is found by a scanline: break the plane into horizontal slabs at
 * every vertex and every crossing of two edges. Inside a slab no edge starts, ends or crosses another, so the covered
 * length varies linearly with y and its value at the slab's mid-height times the slab's height is exact.
 * Polygons are simple (or read even-odd) and straight-edged; no general polygon boolean is needed.
 *
 * A plan prism may carry a sloping top (`topPlane` { c0, cx, cy }, #253: the top at (x, y) is c0 + cx * x + cy * y,
 * kept within w0..w1, so w1 is only its highest point). At a height w such a prism is only the part of its outline
 * where the top is above w (`sectionAt`), so its volume is the area under the sloping top, not the outline times w1.
 */

import { signedArea } from '../detail/regionGeometry.js';

const EPS = 1e-12;

/** A solid's priority: its own whole number, else 0. */
export const priorityOf = (p) => (Number.isInteger(p?.priority) ? p.priority : 0);

/** The solids in paint order (first drawn first, last on top). Returns a new array. */
export function paintOrder(prisms) {
  return prisms
    .map((p, i) => ({ p, i, pr: priorityOf(p), area: Math.abs(signedArea(p.points)) }))
    .sort((a, b) => a.pr - b.pr || b.area - a.area || a.i - b.i)
    .map((e) => e.p);
}

/** x intervals where a horizontal line at y is inside the polygon (even-odd), sorted and disjoint. */
export function intervalsAt(poly, y) {
  const xs = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if ((a.y > y) !== (b.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
  }
  xs.sort((p, q) => p - q);
  const out = [];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] > xs[i]) out.push([xs[i], xs[i + 1]]);
  return out;
}

function merge(intervals) {
  const s = [...intervals].sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Length of `own` (disjoint intervals) not inside any of `cover` (merged, sorted). */
function uncoveredLength(own, cover) {
  let len = 0;
  for (const [a, b] of own) {
    let x = a;
    for (const [c, d] of cover) {
      if (d <= x) continue;
      if (c >= b) break;
      if (c > x) len += c - x;
      x = Math.max(x, d);
      if (x >= b) break;
    }
    if (x < b) len += b - x;
  }
  return len;
}

/** y of the proper crossing of segments ab and cd, or null. */
function crossingY(a, b, c, d) {
  const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: d.x - c.x, y: d.y - c.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < EPS) return null;
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
  return t > 0 && t < 1 && u > 0 && u < 1 ? a.y + t * r.y : null;
}

const edgesOf = (poly) => poly.map((a, i) => [a, poly[(i + 1) % poly.length]]);

function yRange(poly) {
  let lo = Infinity, hi = -Infinity;
  for (const p of poly) { lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); }
  return [lo, hi];
}

export function bbox(poly) {
  const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const p of poly) {
    b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x);
    b.minY = Math.min(b.minY, p.y); b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

const boxesOverlap = (a, b) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

/**
 * Area of `poly` not covered by any polygon in `covers`.
 * @param {Array<{x:number,y:number}>} poly
 * @param {Array<Array<{x:number,y:number}>>} covers
 */
export function visibleArea(poly, covers = []) {
  if (poly.length < 3) return 0;
  const own = bbox(poly);
  const near = covers.filter((c) => c.length >= 3 && boxesOverlap(own, bbox(c)));
  if (!near.length) return Math.abs(signedArea(poly));

  const [lo, hi] = yRange(poly);
  const ys = new Set([lo, hi]);
  for (const c of near) for (const p of c) if (p.y > lo && p.y < hi) ys.add(p.y);
  const edges = [poly, ...near].map(edgesOf);
  // Crossings between the polygon and a cover, and between two covers (both change the covered length's slope).
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      for (const [a, b] of edges[i]) {
        for (const [c, d] of edges[j]) {
          const y = crossingY(a, b, c, d);
          if (y !== null && y > lo && y < hi) ys.add(y);
        }
      }
    }
  }
  const sorted = [...ys].sort((a, b) => a - b);
  let area = 0;
  for (let k = 0; k + 1 < sorted.length; k++) {
    const h = sorted[k + 1] - sorted[k];
    if (h <= EPS) continue;
    const ym = (sorted[k] + sorted[k + 1]) / 2;
    const own2 = intervalsAt(poly, ym);
    if (!own2.length) continue;
    const cover = merge(near.flatMap((c) => intervalsAt(c, ym)));
    area += uncoveredLength(own2, cover) * h;
  }
  return area;
}

/** Keep the part of a polygon where f(p) >= 0, f linear in x and y (Sutherland-Hodgman, one edge). [] when nothing is left. */
export function clipHalf(points, f) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const da = f(a), db = f(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
  }
  return out.length >= 3 ? out : [];
}

/** The height of a sloping top { c0, cx, cy } over a plan point. */
export const topAt = (t, p) => t.c0 + t.cx * p.x + t.cy * p.y;

/** A prism's outline at height w: the whole outline, or with a sloping top the part where the top is above w. */
export function sectionAt(prism, w) {
  const t = prism.topPlane;
  return t ? clipHalf(prism.points, (p) => topAt(t, p) - w) : prism.points;
}

/** Every point where an edge of one polygon properly crosses an edge of another. */
function crossings(polys) {
  const out = [];
  const edges = polys.map(edgesOf);
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      for (const [a, b] of edges[i]) {
        for (const [c, d] of edges[j]) {
          const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: d.x - c.x, y: d.y - c.y };
          const den = r.x * s.y - r.y * s.x;
          if (Math.abs(den) < EPS) continue;
          const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
          const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
          if (t > 0 && t < 1 && u > 0 && u < 1) out.push({ x: a.x + t * r.x, y: a.y + t * r.y });
        }
      }
    }
  }
  return out;
}

/**
 * The volume each solid owns once overlaps are given to the solid painted over it.
 * Solids are prisms: a polygon in the drawing plane and a range w0..w1 across it. Two solids only compete where both
 * their polygons and their w ranges overlap.
 *
 * A prism with a sloping top (`topPlane`) only fills the part of its outline under the top: its section at w is
 * `sectionAt`. The visible area is then a piecewise quadratic in w, which changes form only where the top passes a
 * vertex of the outlines involved or a crossing of their edges; between those heights Simpson's rule is exact. That
 * holds while one sloping plane is involved (pieces of one member under the same plane included); with several
 * distinct planes each span is also split into four, which keeps the error far below a drawing's precision.
 * @param {Array<{ id: string, points: Array<{x,y}>, w0: number, w1: number, topPlane?: {c0,cx,cy} }>} prisms
 * @returns {Map<string, number>} id -> volume (m3)
 */
export function visibleVolumes(prisms) {
  const order = paintOrder(prisms);
  const boxes = new Map(order.map((p) => [p, bbox(p.points)]));
  const out = new Map();
  order.forEach((p, i) => {
    const above = order.slice(i + 1).filter((q) => q.w0 < p.w1 && p.w0 < q.w1 && boxesOverlap(boxes.get(p), boxes.get(q)));
    // Break the w range where a solid above starts or stops; in each part the covers are fixed.
    const inRange = (w) => w > p.w0 && w < p.w1;
    const breaks = [p.w0, p.w1, ...above.flatMap((q) => [q.w0, q.w1]).filter(inRange)];
    const sloped = [p, ...above].filter((q) => q.topPlane);
    const planes = [];
    for (const q of sloped) {
      if (!planes.some((t) => t.c0 === q.topPlane.c0 && t.cx === q.topPlane.cx && t.cy === q.topPlane.cy)) planes.push(q.topPlane);
    }
    if (planes.length) {
      // the heights where a sloping top passes a vertex or a crossing of the outlines involved
      const polys = [p, ...above].map((q) => q.points);
      const marks = [...polys.flat(), ...crossings(polys)];
      for (const t of planes) for (const m of marks) { const w = topAt(t, m); if (inRange(w)) breaks.push(w); }
    }
    const ws = [...new Set(breaks)].sort((a, b) => a - b);
    const areaAt = (w, covers) => {
      const own = sectionAt(p, w);
      return own.length >= 3 ? visibleArea(own, covers.map((q) => sectionAt(q, w)).filter((c) => c.length >= 3)) : 0;
    };
    const steps = planes.length > 1 ? 4 : 1;
    let vol = 0;
    for (let k = 0; k + 1 < ws.length; k++) {
      const dw = ws[k + 1] - ws[k];
      if (dw <= EPS) continue;
      const wm = (ws[k] + ws[k + 1]) / 2;
      const covers = above.filter((q) => q.w0 < wm && wm < q.w1);
      if (!planes.length) { vol += visibleArea(p.points, covers.map((q) => q.points)) * dw; continue; }
      const h = dw / steps;
      for (let s = 0; s < steps; s++) {
        const a = ws[k] + s * h;
        vol += (h / 6) * (areaAt(a, covers) + 4 * areaAt(a + h / 2, covers) + areaAt(a + h, covers));
      }
    }
    out.set(p.id, vol);
  });
  return out;
}
