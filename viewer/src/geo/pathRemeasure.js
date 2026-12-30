/**
 * pathRemeasure.js — an opening or hosted object of a later IFC file measured again along the path of the wall kept
 * from the first file (#388; checked against fixtures/geo/merge-remeasure.json, shared with the Python importer).
 */
import { parsePath } from '../loader/loadPath.js';

const MIN_RUN = 1e-9;       // a segment with no plan run is not projected onto
const BEYOND_TOL = 1e-3;    // 1 mm

const _r4 = (n) => Math.round(n * 1e4) / 1e4 + 0;   // no negative zero

const POINTS = { line: ['start', 'end'], arc: ['start', 'mid', 'end'], bezier: ['start', 'cp1', 'cp2', 'end'] };
const _isPoint = (p) => !!p && ['x', 'y', 'z'].every(k => Number.isFinite(p[k]));

/** Whether every segment has the type and points the path schema requires (as aiRules.pathReadable, #373). */
const _readable = (path) => Array.isArray(path?.segments) && path.segments.every(seg => (seg?.type === 'spline'
  ? Array.isArray(seg.points) && seg.points.length >= 2 && seg.points.every(_isPoint)
  : Object.hasOwn(POINTS, seg?.type ?? '') && POINTS[seg.type].every(k => _isPoint(seg[k]))));

/** The path as a polyline, {points, closed, segments: [{a, b, run, len, plan}]} with `run` the 3D length before each; or null. */
function _polyline(path) {
  if (!_readable(path)) return null;
  const { points, closed } = parsePath(path);
  const segments = [];
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const plan = Math.hypot(b.x - a.x, b.y - a.y), len = Math.hypot(plan, b.z - a.z);
    if (len > 0) segments.push({ a, b, run, len, plan });
    run += len;
  }
  if (!segments.some(s => s.plan > MIN_RUN)) return null;
  return { points, closed, segments, length: run };
}

const _samePoints = (p, q) => p.length === q.length
  && p.every((a, i) => Math.hypot(a.x - q[i].x, a.y - q[i].y, a.z - q[i].z) < MIN_RUN);

const _lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

/** The point `s` metres along a polyline, run on along its first or last segment when outside it. */
function _pointAt({ segments }, s) {
  const seg = segments.find(g => s <= g.run + g.len) ?? segments.at(-1);
  return _lerp(seg.a, seg.b, (s - seg.run) / seg.len);
}

/** The place on the polyline nearest point `p` in plan: {distance (3D, along it), z}. */
function _project({ segments, closed }, p) {
  let best = null;
  segments.forEach(({ a, b, run, len, plan }, i) => {
    if (!(plan > MIN_RUN)) return;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (plan * plan);
    const across = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / plan;
    const score = across + Math.max(0, -t, t - 1) * plan;
    if (best && !(score < best.score - MIN_RUN)) return;   // the first on a tie
    // an open polyline runs on before its start and beyond its end
    const lo = !closed && i === 0 ? -Infinity : 0;
    const hi = !closed && i === segments.length - 1 ? Infinity : 1;
    const u = Math.min(hi, Math.max(lo, t));
    best = { score, distance: run + u * len, z: a.z + (b.z - a.z) * u };
  });
  return best;
}

/**
 * Entity `doc` of `folder` ('openings' or 'objects'), whose path_position is measured along path `fromPath`, measured
 * along `toPath` instead; both paths are in the bundle's frame. Its height keeps its world level, not going below the
 * path. Returns {doc, beyond} (`beyond`: it lies off the end of `toPath`), or null when it cannot be measured.
 * The inputs are not changed; `doc` itself is returned when the two paths are the same.
 */
export function remeasure(folder, doc, fromPath, toPath) {
  const from = _polyline(fromPath), to = _polyline(toPath);
  if (!from || !to || !Number.isFinite(doc?.path_position)) return null;
  if (_samePoints(from.points, to.points)) return { doc, beyond: false };
  const half = folder === 'openings' ? (doc.width_m ?? 0) / 2 : 0;
  const p = _pointAt(from, doc.path_position + half);
  const at = _project(to, p);
  const position = at.distance - half;
  const out = { ...doc, path_position: _r4(position) };
  const key = folder === 'openings' ? 'sill_height_m' : 'base_height_m';
  if (folder === 'openings' || doc[key] !== undefined) out[key] = _r4(Math.max(0, (doc[key] ?? 0) + p.z - at.z));
  return { doc: out, beyond: position < -BEYOND_TOL || at.distance + half > to.length + BEYOND_TOL };
}
