/**
 * seedInside.js — a point inside an IfcSpace's footprint, the seed of the Space an IFC import writes (#302).
 *
 * A port of ifc-tools/src/oebf/spaces.py seed_inside and point_in_polygon, so that both importers pick the same seed.
 */

const EPS = 1e-9;

/** Whether a plan point [x, y] lies inside a ring [[x, y]] (even-odd rule), as spaces.point_in_polygon. */
export function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/**
 * A plan point [x, y] inside a footprint ring [[x, y]]: the area centroid when it lies inside, else the middle of the
 * widest horizontal chord through the footprint (scan lines half-way between the distinct heights of its corners, and
 * at a quarter and three quarters). null for a ring with no area.
 */
export function seedInside(ring) {
  const r = (ring ?? []).map(([x, y]) => [Number(x), Number(y)]);
  if (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]) r.pop();
  if (r.length < 3) return null;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < r.length; i++) {
    const [px, py] = r[i], [qx, qy] = r[(i + 1) % r.length];
    const cross = px * qy - qx * py;
    a += cross;
    cx += (px + qx) * cross;
    cy += (py + qy) * cross;
  }
  a /= 2;
  if (Math.abs(a) < EPS) return null;
  cx /= 6 * a;
  cy /= 6 * a;
  if (pointInRing([cx, cy], r)) return [cx, cy];
  const ys = [...new Set(r.map((p) => p[1]))].sort((m, n) => m - n);
  let best = null;
  for (let k = 0; k + 1 < ys.length; k++) {
    for (const f of [0.5, 0.25, 0.75]) {
      const y = ys[k] + f * (ys[k + 1] - ys[k]);
      const xs = [];
      for (let i = 0; i < r.length; i++) {
        const [ax, ay] = r[i], [bx, by] = r[(i + 1) % r.length];
        if ((ay > y) !== (by > y)) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
      }
      xs.sort((m, n) => m - n);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        if (best === null || xs[i + 1] - xs[i] > best.width) best = { width: xs[i + 1] - xs[i], point: [(xs[i] + xs[i + 1]) / 2, y] };
      }
    }
  }
  return best ? best.point : null;
}

const MAX_SCAN_LEVELS = 100;   // seedInTriangles: scan at most this many bands between corner heights

/**
 * Whether a plan point is in the union of plan triangles [[[x, y] x3]], clear of its outline by 1 mm (tested at the
 * point and 1 mm off each diagonal, so a point on an edge two triangles share is in), as spaces.in_triangles.
 */
export function inTriangles([x, y], triangles) {
  const covered = (px, py) => triangles.some(([[ax, ay], [bx, by], [cx, cy]]) => {
    const d = [(bx - ax) * (py - ay) - (by - ay) * (px - ax), (cx - bx) * (py - by) - (cy - by) * (px - bx),
      (ax - cx) * (py - cy) - (ay - cy) * (px - cx)];
    return Math.min(...d) >= -1e-12 || Math.max(...d) <= 1e-12;
  });
  return [[0, 0], [1e-3, 1e-3], [-1e-3, 1e-3], [1e-3, -1e-3], [-1e-3, -1e-3]].every(([dx, dy]) => covered(x + dx, y + dy));
}

/**
 * A plan point inside the union of plan triangles: the middle of the widest horizontal chord through it (scan lines
 * as seedInside's). It depends on the union only, not on how it is cut into triangles, so both importers agree; of
 * equal chords the lowest, then the leftmost (as spaces.seed_in_triangles). null without one. `levels` are the heights
 * of the union's corners, when the triangles have others besides (cornerLevels in bodyTriangles.js).
 */
export function seedInTriangles(triangles, levels = null) {
  const ys = [...new Set(levels ?? triangles.flatMap((t) => t.map((p) => Math.round(p[1] * 1e6) / 1e6)))].sort((m, n) => m - n);
  const step = Math.max(1, Math.ceil((ys.length - 1) / MAX_SCAN_LEVELS));
  let best = null;
  for (let k = 0; k + 1 < ys.length; k += step) {
    const y0 = ys[k], y1 = ys[k + 1];
    if (y1 - y0 < 1e-5) continue;
    for (const f of [0.5, 0.25, 0.75]) {
      const y = y0 + f * (y1 - y0);
      const spans = [];
      for (const t of triangles) {
        const xs = [];
        for (let i = 0; i < 3; i++) {
          const [ax, ay] = t[i], [bx, by] = t[(i + 1) % 3];
          if ((ay > y) !== (by > y)) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
        }
        if (xs.length === 2) spans.push([Math.min(...xs), Math.max(...xs)]);
      }
      spans.sort((m, n) => m[0] - n[0] || m[1] - n[1]);
      const merged = [];
      for (const [lo, hi] of spans) {
        const last = merged.at(-1);
        if (last && lo <= last[1] + 1e-6) last[1] = Math.max(last[1], hi);
        else merged.push([lo, hi]);
      }
      for (const [lo, hi] of merged) {
        if (best === null || hi - lo > best.width + 1e-6) best = { width: hi - lo, point: [(lo + hi) / 2, y] };
      }
    }
  }
  return best ? best.point : null;
}
