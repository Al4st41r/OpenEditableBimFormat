/**
 * mitreSectors.js — the mitres between the walls of a junction (#268, #274). Pure: no DOM, no Three.js.
 *
 * About the junction point each wall's arm (the way its path leaves the junction; a wall that runs through has two)
 * owns the sector between the bisectors with its neighbouring arms. A region, or a unit of one, that spans two walls
 * is split on these mitres, and each part takes the top of the wall whose sector it lies in. Shared by the model's
 * placed details (detail/detailToGeometry.js, in world plan) and the workspace's detail 3D (detail-axo/detailAxo.js,
 * with the sectors found in detail space by detail/memberTops.js), so both split a region in the same place.
 *
 * Any plan coordinates will do, as long as the walls' paths and the polygons split are in the same ones (or toPlan maps
 * one to the other) and they are a rotation or a reflection of the world plan: both keep the bisectors.
 */

import { signedArea } from '../detail/regionGeometry.js';

const TAU = 2 * Math.PI;
/** The counter-clockwise turn from angle a to angle b, in [0, 2 pi). */
const ccwGap = (a, b) => { const g = (b - a) % TAU; return g < 0 ? g + TAU : g; };

/** Keep the part of a polygon {x, y}[] where f(p) >= 0, f linear; [] when less than a sliver is left. */
function clipHalf(points, f) {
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
  return out.length >= 3 && Math.abs(signedArea(out)) > 1e-12 ? out : [];
}

/**
 * A wall's arms at the junction (#268): the point Q of its path nearest o in plan, the leg Q is on, and the plan
 * directions the wall leaves Q in, one at an end of the path (along the first leg, or back along the last), two where
 * the wall runs through. Null for a path with no horizontal run.
 * @param {Array<{x, y}>} points - the wall's path
 * @param {{x, y}} o - the junction point
 * @returns {{ q: {x, y}, dir: {x, y}, dirs: Array<{x, y}> }|null}
 */
export function wallArms(points, o) {
  const legs = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy);
    if (l > 1e-12) legs.push({ a, dx, dy, l, dir: { x: dx / l, y: dy / l } });
  }
  if (!legs.length) return null;
  let best = null;
  for (const g of legs) {
    const s = Math.max(0, Math.min(1, ((o.x - g.a.x) * g.dx + (o.y - g.a.y) * g.dy) / (g.l * g.l)));
    const q = { x: g.a.x + s * g.dx, y: g.a.y + s * g.dy };
    const d = Math.hypot(q.x - o.x, q.y - o.y);
    if (!best || d < best.d) best = { d, q, dir: g.dir };
  }
  const first = points[0], last = points[points.length - 1];
  const head = legs[0].dir, tail = legs[legs.length - 1].dir;
  const dirs = Math.hypot(best.q.x - first.x, best.q.y - first.y) <= 1e-6 ? [head]
    : Math.hypot(best.q.x - last.x, best.q.y - last.y) <= 1e-6 ? [{ x: -tail.x, y: -tail.y }]
      : [best.dir, { x: -best.dir.x, y: -best.dir.y }];
  return { q: best.q, dir: best.dir, dirs };
}

/**
 * The sectors about the junction point that the walls' tops apply in, split on the mitres (#268), each spanning at
 * most pi so it is the meet of two half-planes: { J, list: [{ wall, d0, d1 }] }, the sector running counter-clockwise
 * from direction d0 to d1 (d1 null for a sector of exactly pi, the half-plane left of d0). A sector wider than pi is
 * given as two, split at its mid angle. Null when the arms are all of one wall (no split).
 * @param {Array<{ points: Array<{x, y}> }>} walls - the junction's walls with a path; each sector's `wall` is one of them
 * @param {{x, y}} o - the junction point (the frame origin)
 */
export function mitreSectors(walls, o) {
  const armed = walls.map((t) => ({ t, arms: wallArms(t.points, o) })).filter((w) => w.arms);
  const arms = armed.flatMap(({ t, arms: a }) => a.dirs.map((dir) => ({ wall: t, dir, angle: Math.atan2(dir.y, dir.x) })));
  if (new Set(arms.map((a) => a.wall)).size < 2) return null;
  // J: where the lines of the first two walls that are not parallel cross; failing that, the frame origin
  let J = null;
  for (let i = 0; i < armed.length && !J; i++) {
    for (let j = i + 1; j < armed.length && !J; j++) {
      const a = armed[i].arms, b = armed[j].arms;
      const cr = a.dir.x * b.dir.y - a.dir.y * b.dir.x;
      if (Math.abs(cr) < 1e-9) continue;
      const s = ((b.q.x - a.q.x) * b.dir.y - (b.q.y - a.q.y) * b.dir.x) / cr;
      J = { x: a.q.x + s * a.dir.x, y: a.q.y + s * a.dir.y };
    }
  }
  J ??= { x: o.x, y: o.y };
  arms.sort((a, b) => a.angle - b.angle);
  const ray = (angle) => ({ x: Math.cos(angle), y: Math.sin(angle) });
  const list = [];
  arms.forEach((arm, k) => {
    const prev = arms[(k + arms.length - 1) % arms.length], next = arms[(k + 1) % arms.length];
    // from the bisector with the clockwise neighbour to the bisector with the counter-clockwise one
    const start = prev.angle + ccwGap(prev.angle, arm.angle) / 2;
    const span = ccwGap(prev.angle, arm.angle) / 2 + ccwGap(arm.angle, next.angle) / 2;
    // a sector of pi is one half-plane: clipping by both rays, on one line, would leave a stray vertex on it
    if (Math.abs(span - Math.PI) <= 1e-9) list.push({ wall: arm.wall, d0: ray(start), d1: null });
    else if (span < Math.PI) list.push({ wall: arm.wall, d0: ray(start), d1: ray(start + span) });
    else {
      list.push({ wall: arm.wall, d0: ray(start), d1: ray(start + span / 2) });
      list.push({ wall: arm.wall, d0: ray(start + span / 2), d1: ray(start + span) });
    }
  });
  return { J, list };
}

/**
 * A polygon split on the mitres: one part per sector it reaches, each { points, wall } with the sector's wall. The
 * parts may all be of one wall (the caller then keeps the polygon whole); [] when it reaches none.
 * @param {Array<{x, y}>} points
 * @param {{ J, list }} sectors - from mitreSectors
 * @param {(p: {x, y}) => {x, y}} [toPlan] - a point of the polygon in the sectors' coordinates (affine), when they differ
 * @returns {Array<{ points: Array<{x, y}>, wall: object }>}
 */
export function splitOnSectors(points, { J, list }, toPlan = (p) => p) {
  // which side of the line through J along d a point lies (toPlan is affine, so this is linear in p)
  const side = (d) => (p) => { const q = toPlan(p); return d.x * (q.y - J.y) - d.y * (q.x - J.x); };
  const parts = [];
  for (const { wall, d0, d1 } of list) {
    let piece = clipHalf(points, side(d0));
    if (piece.length && d1) piece = clipHalf(piece, (p) => -side(d1)(p));
    if (piece.length) parts.push({ points: piece, wall });
  }
  return parts;
}
