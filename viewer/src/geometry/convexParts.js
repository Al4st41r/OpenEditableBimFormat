/**
 * Splitting a simple polygon into convex parts (moved from detail-axo/detailAxo.js for #268). Points are { x, y }.
 */

/** Signed area of a polygon of { x, y }: positive when counter-clockwise (own copy, so this file needs no three.js). */
export const signedArea = (pts) => pts.reduce((s, p, i) => {
  const q = pts[(i + 1) % pts.length];
  return s + p.x * q.y - q.x * p.y;
}, 0) / 2;

const ccw = (pts) => (signedArea(pts) < 0 ? [...pts].reverse() : pts);

function isConvex(poly) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], c = poly[(i + 2) % poly.length];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(z) < 1e-15) continue;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}


/** Signed area of the triangle a, b, c (twice it): positive when counter-clockwise. */
const cross3 = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** A polygon's points without repeats and without points on a straight run between their neighbours. */
function tidy(poly) {
  const scale = Math.max(1e-9, ...poly.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))));
  const eps = 1e-12 * scale * scale;
  let pts = poly.filter((p, i) => {
    const q = poly[(i + 1) % poly.length];
    return Math.abs(p.x - q.x) > 1e-12 * scale || Math.abs(p.y - q.y) > 1e-12 * scale;
  });
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
      if (Math.abs(cross3(a, b, c)) <= eps) { pts = pts.filter((_, j) => j !== i); changed = true; break; }
    }
  }
  return pts;
}

/** Whether p lies in the triangle a, b, c (counter-clockwise); `strict` leaves out its edges. */
function inTriangle(p, a, b, c, strict, eps) {
  const d = [cross3(a, b, p), cross3(b, c, p), cross3(c, a, p)];
  return strict ? d.every((v) => v > eps) : d.every((v) => v >= -eps);
}

/**
 * A simple polygon (counter-clockwise) split into convex polygons that tile it: ear clipping into triangles, then a
 * diagonal is removed wherever the two parts on either side of it make a convex polygon (Hertel-Mehlhorn). A convex
 * polygon is returned whole. Null when the polygon cannot be split (it crosses itself).
 */
export function convexParts(polygon) {
  const poly = tidy(ccw(polygon));
  if (poly.length < 3) return null;
  if (isConvex(poly)) return [poly];
  const scale = Math.max(1e-9, ...poly.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))));
  const eps = 1e-12 * scale * scale;
  // ear clipping on vertex indices
  const idx = poly.map((_, i) => i);
  const tris = [];
  while (idx.length > 3) {
    let cut = -1;
    for (const strict of [false, true]) {   // first an ear with no vertex even on its edges; then one with none inside
      for (let k = 0; k < idx.length && cut < 0; k++) {
        const ia = idx[(k + idx.length - 1) % idx.length], ib = idx[k], ic = idx[(k + 1) % idx.length];
        const a = poly[ia], b = poly[ib], c = poly[ic];
        if (!(cross3(a, b, c) > eps)) continue;   // reflex or flat: not an ear
        const blocked = idx.some((j) => j !== ia && j !== ib && j !== ic
          && !(poly[j].x === a.x && poly[j].y === a.y) && !(poly[j].x === c.x && poly[j].y === c.y)
          && inTriangle(poly[j], a, b, c, strict, eps));
        if (!blocked) cut = k;
      }
      if (cut >= 0) break;
    }
    if (cut < 0) return null;
    tris.push([idx[(cut + idx.length - 1) % idx.length], idx[cut], idx[(cut + 1) % idx.length]]);
    idx.splice(cut, 1);
  }
  tris.push([...idx]);
  // remove diagonals where the union stays convex
  let parts = tris;
  const convexIdx = (ids) => isConvex(ids.map((i) => poly[i])) && signedArea(ids.map((i) => poly[i])) > 0;
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const P = parts[i], Q = parts[j];
        for (let a = 0; a < P.length; a++) {
          const u = P[a], v = P[(a + 1) % P.length];
          const b = Q.findIndex((x, k) => x === v && Q[(k + 1) % Q.length] === u);
          if (b < 0) continue;
          // P from v round to u, then Q from u round to v, leaving out the shared ends
          const join = [];
          for (let k = 0; k < P.length; k++) join.push(P[(a + 1 + k) % P.length]);
          for (let k = 2; k < Q.length; k++) join.push(Q[(b + k) % Q.length]);
          if (!convexIdx(join)) continue;
          parts = parts.filter((_, k) => k !== i && k !== j).concat([join]);
          merged = true;
          break outer;
        }
      }
    }
  }
  return parts.map((ids) => ids.map((i) => poly[i]));
}

