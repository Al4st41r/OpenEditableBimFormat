/**
 * roofSlopes.js — a roof slab with one slope per edge of its outline (#338).
 *
 * A Slab's optional `edge_slopes_deg` lists one value per segment of its boundary path, in path order: the slope of the
 * roof plane that rises inwards from that edge, in degrees from level, or null for a gable (a vertical end, no plane).
 * `elevation_m` is then the top face at the outline (the eaves line) and `thickness_m` is measured vertically, so the
 * underside is the top face lowered by `thickness_m` and both have the same ridges, hips and valleys in plan.
 *
 * The plan of the faces is the weighted straight skeleton of the outline: the outline shrinks as a level cut through
 * the roof rises, each edge moving in at the cotangent of its slope (a gable stays where it is), and each edge sweeps
 * out its face. Outlines are small, so every event is found by trying every pair.
 *
 * Not supported, and reported as an error rather than drawn wrongly, as the faces would not meet:
 *   - neighbouring edges in one straight line with different slopes
 *   - a gable next to a sloping edge at a re-entrant corner
 *
 * ifc-tools/src/oebf/roof_slopes.py does the same; fixtures/roof-slopes/cases.json is tested against both.
 */

const EPS = 1e-7;          // metres: points closer than this are one point
const PARALLEL = 1e-9;     // sine of the angle under which two edges are parallel

/** How far, in metres, the roof planes of a re-entrant outline run on past it, so a wall on the outline is covered. */
export const ROOF_REACH_M = 1;

const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const area2 = (pts) => pts.reduce((s, p, i) => s + cross(p, pts[(i + 1) % pts.length]), 0);
const r9 = (v) => Math.round(v * 1e9) / 1e9 + 0;

class RoofError extends Error {}

/** Whether a slab gives slopes by edge. */
export const hasEdgeSlopes = (slab) => Array.isArray(slab?.edge_slopes_deg);

/** The outline's edges, counter-clockwise: { a, b, d (unit direction), n (inward normal), index, tan (0 for a gable) }. */
function readEdges(slab, pathData) {
  const segments = pathData?.segments ?? [];
  const slopes = slab.edge_slopes_deg;
  if (segments.some(s => s.type !== 'line')) throw new RoofError('its boundary has a segment that is not a line');
  if (segments.length < 3) throw new RoofError('its boundary has fewer than three edges');
  if (slopes.length !== segments.length) throw new RoofError(`edge_slopes_deg has ${slopes.length} values for ${segments.length} boundary edges`);
  if (slopes.some(v => v !== null && !(typeof v === 'number' && v > 0 && v < 90))) throw new RoofError('a slope is neither null nor between 0 and 90 degrees');
  if (slopes.every(v => v === null)) throw new RoofError('no edge has a slope');
  let pts = segments.map(s => ({ x: s.start.x, y: s.start.y }));
  let items = pts.map((a, i) => ({ a, b: pts[(i + 1) % pts.length], index: i, tan: slopes[i] === null ? 0 : Math.tan(slopes[i] * Math.PI / 180) }));
  if (area2(pts) < 0) items = items.map(e => ({ ...e, a: e.b, b: e.a })).reverse();
  if (items.some(e => dist(e.a, e.b) < EPS)) throw new RoofError('its boundary has an edge with no length');
  items = items.map(withDirection);
  if (!isSimple(items)) throw new RoofError('its boundary crosses itself');
  return items;
}

function withDirection(e) {
  const l = dist(e.a, e.b);
  const d = { x: (e.b.x - e.a.x) / l, y: (e.b.y - e.a.y) / l };
  return { ...e, d, n: { x: -d.y, y: d.x } };
}

/** Whether no two edges that are not neighbours touch. */
function isSimple(edges) {
  const n = edges.length;
  const side = (e, p) => { const s = cross(e.d, sub(p, e.a)); return Math.abs(s) < EPS ? 0 : Math.sign(s); };
  const on = (e, p) => side(e, p) === 0 && dot(sub(p, e.a), e.d) > -EPS && dot(sub(p, e.b), e.d) < EPS;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const e = edges[i], f = edges[j];
      if (side(e, f.a) * side(e, f.b) < 0 && side(f, e.a) * side(f, e.b) < 0) return false;
      if (on(e, f.a) || on(e, f.b) || on(f, e.a) || on(f, e.b)) return false;
    }
  }
  return true;
}

/** Metres an edge moves inwards per metre of height. */
const speed = (e) => (e.tan ? 1 / e.tan : 0);

// ── the shrinking outline ───────────────────────────────────────────────────
// A loop is a list of { edge, p, piece }: `p` is where the edge starts now, and it ends at the next one's `p`. A piece
// is the plan area an edge (or one part of an edge that has been split) sweeps: the paths of its two ends, and the
// parts it was split into.

const newPiece = () => ({ start: [], end: [], parts: null });
const endOf = (loop, i) => loop[(i + 1) % loop.length].p;

/** The velocity in plan, per metre of height, of the corner between edges e and f. */
function cornerVelocity(e, f) {
  const k = cross(e.d, f.d), se = speed(e), sf = speed(f);
  if (Math.abs(k) < PARALLEL) {
    if (dot(e.d, f.d) < 0) throw new RoofError('its faces could not be worked out');
    if (Math.abs(se - sf) > 1e-9) throw new RoofError('two edges in one straight line have different slopes');
    return { x: e.n.x * se, y: e.n.y * se };
  }
  if (k < 0 && (se === 0) !== (sf === 0)) throw new RoofError('a gable meets a sloping edge at a re-entrant corner');
  return { x: (se * f.n.y - sf * e.n.y) / k, y: (sf * e.n.x - se * f.n.x) / k };
}

/** The rise to the next event of a loop: an edge shrinks to nothing, or a re-entrant corner runs into an edge. */
function nextEvent(loop, vel) {
  const n = loop.length;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const { edge, p } = loop[i], q = endOf(loop, i), v = vel[i], w = vel[(i + 1) % n];
    const shrink = -dot(sub(w, v), edge.d);
    if (shrink > 1e-12) best = Math.min(best, dist(p, q) / shrink);
  }
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    if (cross(loop[prev].edge.d, loop[i].edge.d) > -PARALLEL) continue;
    const c = loop[i].p, v = vel[i];
    for (let j = 0; j < n; j++) {
      if (j === i || j === prev) continue;
      const { edge, p } = loop[j];
      const gap = dot(sub(c, p), edge.n), close = speed(edge) - dot(v, edge.n);
      if (gap < -EPS || !(close > 1e-12)) continue;
      const t = Math.max(0, gap) / close;
      if (t >= best) continue;
      const at = { x: c.x + v.x * t, y: c.y + v.y * t };
      const a = { x: p.x + vel[j].x * t, y: p.y + vel[j].y * t };
      const q = endOf(loop, j), w = vel[(j + 1) % n];
      const b = { x: q.x + w.x * t, y: q.y + w.y * t };
      if (dot(sub(at, a), edge.d) > -EPS && dot(sub(at, b), edge.d) < EPS) best = t;
    }
  }
  return best;
}

/** A loop just after an event, as the loops it leaves: edges with no length go, and it is split where it touches itself. */
function settle(loop) {
  let items = loop;
  for (;;) {
    const kept = items.filter((it, i) => dist(it.p, endOf(items, i)) >= EPS);
    if (kept.length === items.length) break;
    items = kept;
    if (!items.length) return [];
  }
  const n = items.length;
  const pts = items.map(it => it.p);
  const round = items.reduce((s, it, i) => s + dist(it.p, endOf(items, i)), 0);
  const twice = area2(pts.map(p => sub(p, pts[0])));
  if (n < 3 || Math.abs(twice) < 4 * EPS * round) return [];
  if (twice < 0) throw new RoofError('its faces could not be worked out');
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (dist(pts[i], pts[j]) >= EPS || (i === 0 && j === n - 1)) continue;
      return [...settle(items.slice(i, j)), ...settle([...items.slice(j), ...items.slice(0, i)])];
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (j === i || j === (i + n - 1) % n) continue;
      const { edge, p, piece } = items[j], q = endOf(items, j), c = pts[i];
      if (Math.abs(dot(sub(c, p), edge.n)) >= EPS || dot(sub(c, p), edge.d) < EPS || dot(sub(c, q), edge.d) > -EPS) continue;
      const one = newPiece(), two = newPiece();
      piece.parts = [one, two];
      one.start.push(p); one.end.push(c); two.start.push(c); two.end.push(q);
      return settle([...items.slice(0, j), { edge, p, piece: one }, { edge, p: c, piece: two }, ...items.slice(j + 1)]);
    }
  }
  return [items];
}

/** The outline of a piece: up the path of its end, over its parts, and back down the path of its start. */
const pieceOutline = (piece) => [...piece.end, ...(piece.parts ? [...pieceOutline(piece.parts[1]), ...pieceOutline(piece.parts[0])] : []), ...[...piece.start].reverse()];

/** A polygon without repeated points and points on a straight run. */
function tidy(poly) {
  let pts = poly;
  for (;;) {
    const kept = [];
    pts.forEach((p, i) => {
      const o = kept.at(-1) ?? pts.at(-1), q = pts[(i + 1) % pts.length];
      const l = dist(o, q);
      if (dist(o, p) < EPS || (l > EPS && Math.abs(cross(sub(q, o), sub(p, o))) / l < EPS && dot(sub(p, o), sub(q, p)) > 0)) return;
      kept.push(p);
    });
    if (kept.length === pts.length || kept.length < 3) return kept;
    pts = kept;
  }
}

/** The plan polygon of each sloping edge's face, as [{ edge, poly }]; throws a RoofError when there is no answer. */
function skeletonFaces(edges) {
  const loop = edges.map(edge => ({ edge, p: edge.a, piece: newPiece() }));
  const roots = loop.map(it => ({ edge: it.edge, piece: it.piece }));
  loop.forEach((it, i) => { it.piece.start.push(it.p); it.piece.end.push(endOf(loop, i)); });
  const open = [loop];
  for (let steps = 0; open.length; steps++) {
    if (steps > 50 * edges.length) throw new RoofError('its faces could not be worked out');
    const now = open.pop(), n = now.length;
    const vel = now.map((it, i) => cornerVelocity(now[(i + n - 1) % n].edge, it.edge));
    const t = nextEvent(now, vel);
    if (!Number.isFinite(t)) throw new RoofError('its slopes do not close the roof');
    const moved = now.map((it, i) => ({ ...it, p: { x: it.p.x + vel[i].x * t, y: it.p.y + vel[i].y * t } }));
    moved.forEach((it, i) => { it.piece.start.push(it.p); it.piece.end.push(endOf(moved, i)); });
    open.push(...settle(moved));
  }
  const faces = roots.filter(r => r.edge.tan).map(r => ({ edge: r.edge, poly: tidy(pieceOutline(r.piece)) })).filter(f => f.poly.length >= 3);
  const whole = area2(edges.map(e => sub(e.a, edges[0].a)));
  const sum = faces.reduce((s, f) => s + area2(f.poly.map(p => sub(p, edges[0].a))), 0);
  if (Math.abs(sum - whole) > 1e-5 * whole) throw new RoofError('its faces could not be worked out');
  return faces;
}

/** Height of an edge's plane above the eaves line at a plan point (negative outside the outline). */
const riseAt = (edge, p) => dot(sub(p, edge.a), edge.n) * edge.tan;

// ── what the rest of the code uses ──────────────────────────────────────────

const attempt = (fn) => { try { return fn(); } catch (err) { if (err instanceof RoofError) return { error: err.message }; throw err; } };

/**
 * The faces of a roof slab with edge slopes.
 * @returns {{ faces: Array<{ index: number, tan: number, poly: Array<{x,y,rise}> }>, rise: number }|{ error: string }}
 *   `index` is the boundary segment the face rises from; `poly` is its plan outline, counter-clockwise, each point with
 *   its height above `elevation_m` on the top face; `rise` is the height of the highest ridge.
 */
export function roofFaces(slab, pathData) {
  return attempt(() => {
    const faces = skeletonFaces(readEdges(slab, pathData)).map(({ edge, poly }) => ({
      index: edge.index, tan: edge.tan, poly: poly.map(p => ({ x: p.x, y: p.y, rise: Math.max(0, riseAt(edge, p)) })),
    }));
    return { faces, rise: Math.max(...faces.flatMap(f => f.poly.map(p => p.rise))) };
  });
}

/**
 * How steeply a face of roofFaces rises along x and y: its height above the eaves line at (x, y) is
 * poly[0].rise + x * (x - poly[0].x) + y * (y - poly[0].y). From Newell's normal, so a sliver does not upset it.
 */
export function faceGradient(poly) {
  const o = poly[0];
  let nx = 0, ny = 0, nz = 0;
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    nx += (p.y - q.y) * (p.rise + q.rise);
    ny += (p.rise - q.rise) * (p.x + q.x - 2 * o.x);
    nz += (p.x - q.x) * (p.y + q.y - 2 * o.y);
  });
  return { x: -nx / nz, y: -ny / nz };
}

/** The outline grown so that each sloping edge drops `drop` down its plane and each gable moves out `out`, or null. */
function grow(edges, drop, out) {
  const n = edges.length;
  const by = edges.map(e => (e.tan ? drop * speed(e) : out));
  const corners = edges.map((f, i) => {
    const h = (i + n - 1) % n, e = edges[h], k = cross(e.d, f.d);
    if (Math.abs(k) < PARALLEL) return { x: f.a.x - f.n.x * by[i], y: f.a.y - f.n.y * by[i] };
    // f.a moved onto both shifted lines
    const c = { x: (-by[h] * f.n.y + by[i] * e.n.y) / k, y: (-by[i] * e.n.x + by[h] * f.n.x) / k };
    return { x: f.a.x + c.x, y: f.a.y + c.y };
  });
  const grown = edges.map((e, i) => ({ ...e, a: corners[i], b: corners[(i + 1) % n] }));
  if (grown.some(e => dot(sub(e.b, e.a), e.d) < EPS)) return null;
  return isSimple(grown) ? grown : null;
}

/**
 * The underside of a roof slab with edge slopes, as planes in the element schema's point-and-normal form.
 *
 * On a convex outline the lowest plane is the roof at every point, so the planes have no boundary and run on past the
 * outline. On a re-entrant one each plane is bounded by its face, taken ROOF_REACH_M past the outline (less where a
 * recess is too narrow for that), so a wall standing on the outline is covered across its whole thickness.
 * @returns {{ planes: object[] }|{ error: string }}
 */
export function roofUnderside(slab, pathData) {
  return attempt(() => {
    const edges = readEdges(slab, pathData);
    let faces = skeletonFaces(edges);   // also reports an outline that has no answer
    const base = (slab.elevation_m ?? 0) - slab.thickness_m;
    const convex = edges.every((e, i) => cross(e.d, edges[(i + 1) % edges.length].d) > -PARALLEL);
    if (!convex) {
      const steepest = Math.min(...edges.filter(e => e.tan).map(speed));
      for (let out = ROOF_REACH_M; out > 0.001; out /= 2) {
        const grown = grow(edges, out / steepest, out);
        const wider = grown && attempt(() => skeletonFaces(grown));
        if (wider && !wider.error) { faces = wider; break; }
      }
    }
    const planes = [], seen = new Set();
    for (const { edge, poly } of faces) {
      const from = edges.find(e => e.index === edge.index);   // the edge itself, not the grown one
      const l = Math.hypot(edge.tan, 1);
      const plane = {
        type: 'plane',
        point: { x: r9(from.a.x), y: r9(from.a.y), z: r9(base) },
        normal: { x: r9(-edge.tan * edge.n.x / l), y: r9(-edge.tan * edge.n.y / l), z: r9(1 / l) },
      };
      if (!convex) { planes.push({ ...plane, boundary: poly.map(p => ({ x: r9(p.x), y: r9(p.y) })) }); continue; }
      // two edges in one line share a plane
      const key = [plane.normal.x, plane.normal.y, dot(from.a, from.n)].map(v => v.toFixed(6)).join();
      if (!seen.has(key)) { seen.add(key); planes.push(plane); }
    }
    return { planes };
  });
}
