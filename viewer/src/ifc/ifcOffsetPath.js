/**
 * ifcOffsetPath.js — a wall's path after its start_offset and end_offset, for the IFC exporter (#315).
 * The same as ifc_exporter._offset_path: positive metres are removed from that end, measured along the path;
 * negative metres extend it along the end tangent (an arc gets a straight piece along its tangent, rising as the
 * arc does). Offsets that would use up the whole path are ignored, and a path with an offset is no longer closed.
 */

import { circleThrough, arcSweep } from './ifcWallPlan.js';

const v = (p) => [Number(p.x), Number(p.y), Number(p.z ?? 0)];
const p = (a, like = {}) => ({ ...like, x: a[0], y: a[1], z: a[2] });
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const along = (a, t, d) => [a[0] + t[0] * d, a[1] + t[1] * d, a[2] + t[2] * d];
const unit = (a) => { const n = Math.max(norm(a), 1e-12); return [a[0] / n, a[1] / n, a[2] / n]; };

export function segKind(seg) {
  if (seg.type === 'arc' && seg.mid && circleThrough([+seg.start.x, +seg.start.y], [+seg.mid.x, +seg.mid.y], [+seg.end.x, +seg.end.y])) return 'arc';
  return seg.points?.length ? 'points' : 'line';
}

/** { c, r, a0, sweep (signed), z0, z1, length } of an arc segment. */
export function arcGeom(seg) {
  const [a, m, b] = [seg.start, seg.mid, seg.end].map(v);
  const piece = { start: a, mid: m, end: b };
  const { c, r } = circleThrough(a.slice(0, 2), m.slice(0, 2), b.slice(0, 2));
  const ccw = (m[0] - a[0]) * (b[1] - a[1]) - (m[1] - a[1]) * (b[0] - a[0]) > 0;
  const sweep = arcSweep(piece) * (ccw ? 1 : -1);
  return { c, r, a0: Math.atan2(a[1] - c[1], a[0] - c[0]), sweep, z0: a[2], z1: b[2], length: Math.hypot(Math.abs(sweep) * r, b[2] - a[2]) };
}

function segLength(seg) {
  const kind = segKind(seg);
  if (kind === 'arc') return arcGeom(seg).length;
  const pts = kind === 'points' ? seg.points.map(v) : [v(seg.start), v(seg.end)];
  let sum = 0;
  for (let i = 0; i + 1 < pts.length; i++) sum += norm(sub(pts[i + 1], pts[i]));
  return sum;
}

function reverseSeg(seg) {
  if (seg.points?.length) return { ...seg, points: [...seg.points].reverse() };
  return { ...seg, start: seg.end, end: seg.start };
}

/** The segments with d metres removed from the start (negative: extended along the start tangent). */
function trimStart(segments, d) {
  const segs = [...segments];
  if (d < 0) {
    const seg = segs[0], kind = segKind(seg);
    if (kind === 'line') {
      const a = v(seg.start);
      segs[0] = { ...seg, start: p(along(a, unit(sub(v(seg.end), a)), d), seg.start) };
    } else if (kind === 'points') {
      const pts = seg.points, a = v(pts[0]);
      segs[0] = { ...seg, points: [p(along(a, unit(sub(v(pts[1]), a)), d), pts[0]), ...pts.slice(1)] };
    } else {
      const { a0, sweep, r, z0, z1, length } = arcGeom(seg);
      const sign = sweep > 0 ? 1 : -1, k = Math.abs(sweep) * r;
      const t = [-Math.sin(a0) * sign * k / length, Math.cos(a0) * sign * k / length, (z1 - z0) / length];
      segs.unshift({ type: 'line', start: p(along(v(seg.start), t, d)), end: seg.start });
    }
    return segs;
  }
  let remaining = d;
  while (segs.length > 1 && segLength(segs[0]) <= remaining) remaining -= segLength(segs.shift());
  if (remaining <= 0) return segs;
  const seg = segs[0], kind = segKind(seg);
  if (kind === 'line') {
    const a = v(seg.start), b = v(seg.end), s = sub(b, a);
    segs[0] = { ...seg, start: p(along(a, s, remaining / norm(s)), seg.start) };
  } else if (kind === 'points') {
    const pts = [...seg.points];
    while (pts.length > 2 && norm(sub(v(pts[1]), v(pts[0]))) <= remaining) {
      remaining -= norm(sub(v(pts[1]), v(pts[0])));
      pts.shift();
    }
    const a = v(pts[0]), s = sub(v(pts[1]), a);
    pts[0] = p(along(a, s, remaining / norm(s)), pts[0]);
    segs[0] = { ...seg, points: pts };
  } else {
    const { c, r, a0, sweep, z0, z1, length } = arcGeom(seg);
    const at = (f) => [c[0] + r * Math.cos(a0 + sweep * f), c[1] + r * Math.sin(a0 + sweep * f), z0 + (z1 - z0) * f];
    const f = remaining / length;
    segs[0] = { ...seg, start: p(at(f), seg.start), mid: p(at((1 + f) / 2), seg.mid) };
  }
  return segs;
}

/**
 * The path with startOffset metres removed from its start and endOffset from its end (negative extends). Returns a
 * new path object; the input is never changed. With no offset, or offsets that use up the whole path, the path is
 * returned as it is.
 */
export function offsetPath(pathData, startOffset = 0, endOffset = 0) {
  const s = Number(startOffset) || 0, e = Number(endOffset) || 0;
  const segments = pathData?.segments ?? [];
  if (!segments.length || (Math.abs(s) < 1e-12 && Math.abs(e) < 1e-12)) return pathData;
  if (s + e >= segments.reduce((sum, g) => sum + segLength(g), 0) - 1e-9) return pathData;
  let segs = trimStart(segments, s);
  segs = trimStart(segs.map(reverseSeg).reverse(), e).map(reverseSeg).reverse();
  const out = { ...pathData, segments: segs };
  delete out.closed;
  return out;
}
