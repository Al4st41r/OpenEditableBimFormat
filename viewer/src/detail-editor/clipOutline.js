// Clip the outline of a polygon against other polygons: the parts of its edges that lie strictly inside a cutter are
// dropped (used for the dashed outline of a reference member, #279). Pure; polygons are arrays of {x, y}.

const EPS = 1e-9;

/** Parameters t in (0, 1) along a-b where it meets the segment c-d (a collinear overlap contributes its ends). */
function crossings(a, b, c, d) {
  const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  const qx = c.x - a.x, qy = c.y - a.y;
  const len2 = rx * rx + ry * ry;
  if (Math.abs(den) < EPS) {
    if (Math.abs(qx * ry - qy * rx) > EPS * Math.max(1, Math.sqrt(len2))) return [];
    return [c, d].map((p) => ((p.x - a.x) * rx + (p.y - a.y) * ry) / len2).filter((t) => t > 0 && t < 1);
  }
  const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
  return t > 0 && t < 1 && u >= -EPS && u <= 1 + EPS ? [t] : [];
}

function distToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** True when p is inside the simple polygon and not on its boundary (within eps). */
function strictlyInside(p, poly, eps) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (distToSegment(p, poly[j], poly[i]) <= eps) return false;
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * The edges of `polygon` minus the parts strictly inside any of `cutters` (polygons, possibly non-convex).
 * Returns open polylines (arrays of {x, y}). Nothing clipped gives one polyline: the closed ring, first point repeated.
 */
export function clipOutline(polygon, cutters, eps = 1e-7) {
  const n = polygon.length;
  if (n < 2) return [];
  const polylines = [];
  let current = null;
  let startsAtRing = false;
  for (let i = 0; i < n; i++) {
    const a = polygon[i], b = polygon[(i + 1) % n];
    const ts = [0, 1];
    for (const c of cutters) {
      for (let k = 0; k < c.length; k++) ts.push(...crossings(a, b, c[k], c[(k + 1) % c.length]));
    }
    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      if (ts[k + 1] - ts[k] < 1e-12) continue;
      const p = { x: a.x + (b.x - a.x) * ts[k], y: a.y + (b.y - a.y) * ts[k] };
      const q = { x: a.x + (b.x - a.x) * ts[k + 1], y: a.y + (b.y - a.y) * ts[k + 1] };
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      if (cutters.some((c) => strictlyInside(mid, c, eps))) { current = null; continue; }
      if (!current) {
        current = [p];
        polylines.push(current);
        if (i === 0 && k === 0) startsAtRing = true;
      }
      current.push(q);
    }
  }
  // the last polyline runs on into the first when both touch the ring's start
  const last = polylines[polylines.length - 1];
  if (polylines.length > 1 && startsAtRing && current === last) {
    polylines.shift().forEach((pt, idx) => { if (idx) last.push(pt); });
  }
  return polylines;
}

/** True when clipOutline left the ring whole (a single closed polyline). */
export function isWholeRing(polylines) {
  // splitting an edge without dropping anything adds points but leaves the ring closed; a clip always opens it
  if (polylines.length !== 1) return false;
  const l = polylines[0], a = l[0], b = l.at(-1);
  return l.length > 2 && Math.hypot(a.x - b.x, a.y - b.y) <= 1e-9;
}
