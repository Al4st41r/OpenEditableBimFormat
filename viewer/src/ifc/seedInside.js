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
