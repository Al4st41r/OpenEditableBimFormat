/**
 * detailGame.js
 *
 * Pure logic for the detail game (#131): turn a detail's cut solids into parts, choose the anchor, shuffle, and
 * score a placement (location, construction order, continuity of the air and water barriers).
 * Detail space, metres, y up. No DOM, no Three.js.
 */
import { drawRole } from '../detail-review/detailSvg.js';
import { tagsOf } from '../detail-review/overlays.js';

// Continuity channels: the barrier tags, plus 'fire' for a cavity barrier or firestop (fire_role).
export const BARRIERS = ['air', 'water', 'vapour', 'fire'];
const FIRE_ROLES = ['cavity-barrier', 'firestop'];
const WEIGHTS = { location: 50, order: 25, barriers: 25 };
const lookup = (m, id) => (m instanceof Map ? m.get(id) : m?.[id]);

const ringArea = (pts) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; }
  return a / 2;
};

/** Distance from point p to segment ab. */
function segPointDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

const segsCross = (a, b, c, d) => {
  const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
};

function inside(p, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/**
 * True when two polygons overlap (including one inside the other) or come within eps of each other.
 * @param {Array<{x,y}>} a
 * @param {Array<{x,y}>} b
 * @param {number} [eps] metres
 */
export function polygonsTouch(a, b, eps = 0) {
  if (!a.length || !b.length) return false;
  if (inside(a[0], b) || inside(b[0], a)) return true;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const r = b[j], s = b[(j + 1) % b.length];
      if (segsCross(p, q, r, s)) return true;
      if (segPointDist(p, r, s) <= eps || segPointDist(q, r, s) <= eps || segPointDist(r, p, q) <= eps || segPointDist(s, p, q) <= eps) return true;
    }
  }
  return false;
}

const shift = (poly, dx, dy) => (dx || dy ? poly.map((p) => ({ x: p.x + dx, y: p.y + dy })) : poly);
const partsTouch = (a, b, eps, offA = {}, offB = {}) =>
  a.polygons.some((pa) => b.polygons.some((pb) => polygonsTouch(shift(pa, offA.dx ?? 0, offA.dy ?? 0), shift(pb, offB.dx ?? 0, offB.dy ?? 0), eps)));

/**
 * The parts of a detail: one per member layer and one per region, from the solids the 2D drawing cuts.
 * @param {object} model - from buildAxoModel
 * @param {{ materials: Map<string, object>, profiles: Map<string, object>, detail: object }} ctx
 * @returns {{ parts: Array<{ id: string, label: string, materialId: string, kind: 'member'|'region',
 *   polygons: Array<Array<{x,y}>>, centroid: {x,y}, bbox: {minX,minY,maxX,maxY}, area: number, tags: object,
 *   barriers: string[], sequence: number|null, colour: string }>, bounds: object|null, warnings: string[] }}
 */
export function buildParts(model, ctx = {}) {
  const groups = new Map();
  for (const prism of model.prisms ?? []) {
    if (drawRole(prism, model.plane, model.cutHeight) !== 'cut' || !(prism.points?.length >= 3)) continue;
    const member = prism.kind === 'member';
    const id = member ? `member:${prism.role}:${prism.layer}` : `region:${prism.regionIndex ?? prism.id}`;
    if (!groups.has(id)) groups.set(id, { id, prism, member, polygons: [], tags: [] });
    const g = groups.get(id);
    g.polygons.push(prism.points.map((p) => ({ x: p.x, y: p.y })));
    g.tags.push(tagsOf(prism, ctx).tags);
  }

  const parts = [];
  for (const g of groups.values()) {
    const { prism } = g;
    let area = 0, cx = 0, cy = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const poly of g.polygons) {
      const a = ringArea(poly);
      let sx = 0, sy = 0;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length], f = p.x * q.y - q.x * p.y;
        sx += (p.x + q.x) * f; sy += (p.y + q.y) * f;
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
      if (a) { area += Math.abs(a); cx += (sx / (6 * a)) * Math.abs(a); cy += (sy / (6 * a)) * Math.abs(a); }
    }
    const tags = Object.assign({}, ...g.tags);
    const seqs = g.tags.map((t) => t.sequence).filter(Number.isInteger);
    const barriers = [...new Set([
      ...g.tags.flatMap((t) => (t.barrier ?? []).filter((b) => BARRIERS.includes(b))),
      ...(g.tags.some((t) => FIRE_ROLES.includes(t.fire_role)) ? ['fire'] : []),
    ])];
    const mat = lookup(ctx.materials, prism.materialId);
    parts.push({
      id: g.id, label: mat?.name ?? prism.materialId ?? g.id, materialId: prism.materialId, kind: g.member ? 'member' : 'region',
      role: prism.role, regionIndex: prism.regionIndex, layer: prism.layer,
      polygons: g.polygons, centroid: area ? { x: cx / area, y: cy / area } : { x: minX, y: minY },
      bbox: { minX, minY, maxX, maxY }, area, tags, barriers,
      sequence: seqs.length ? Math.min(...seqs) : null, colour: mat?.colour_hex ?? '#999999',
    });
  }

  // Two parts sharing a label are told apart by role or region number.
  const count = new Map();
  for (const p of parts) count.set(p.label, (count.get(p.label) ?? 0) + 1);
  for (const p of parts) {
    if (count.get(p.label) > 1) p.label += p.kind === 'member' ? ` (${p.role})` : ` (region ${(p.regionIndex ?? 0) + 1})`;
  }
  // Two layers of one member in the same material still share a label: number them by layer.
  const again = new Map();
  for (const p of parts) again.set(p.label, (again.get(p.label) ?? 0) + 1);
  for (const p of parts) {
    if (again.get(p.label) > 1 && Number.isInteger(p.layer)) p.label += ` layer ${p.layer + 1}`;
    delete p.role; delete p.regionIndex; delete p.layer;
  }
  parts.sort((a, b) => (a.sequence ?? Infinity) - (b.sequence ?? Infinity) || a.id.localeCompare(b.id));

  const bbs = parts.map((p) => p.bbox);
  const bounds = bbs.length
    ? { minX: Math.min(...bbs.map((b) => b.minX)), minY: Math.min(...bbs.map((b) => b.minY)), maxX: Math.max(...bbs.map((b) => b.maxX)), maxY: Math.max(...bbs.map((b) => b.maxY)) }
    : null;
  return { parts, bounds, warnings: [...(model.warnings ?? [])] };
}

/**
 * The anchor: the largest part among those with the lowest sequence number; with no sequence tags, the largest part.
 * @returns {string|null} part id
 */
export function chooseAnchor(parts) {
  const seqs = parts.map((p) => p.sequence).filter((s) => s !== null);
  const pool = seqs.length ? parts.filter((p) => p.sequence === Math.min(...seqs)) : parts;
  return pool.reduce((best, p) => (!best || p.area > best.area ? p : best), null)?.id ?? null;
}

/** A new array in a seeded random order (mulberry32 Fisher-Yates); the same integer seed gives the same order. */
export function shuffle(ids, seed = 1) {
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

/**
 * Score a placement.
 * @param {object[]} parts - from buildParts
 * @param {Object<string, { dx: number, dy: number, order: number }>} placements - a part missing is unplaced
 * @param {{ tolerance?: number, touch?: number, anchorId?: string }} [opts] metres
 * @returns {{ location: { score, max, wrong: string[], unplaced: string[] },
 *   order: { score, max, scored: boolean, outOfOrder: Array<{a, b}> },
 *   barriers: Object<string, { scored: boolean, score: number, max: number, breaks: Array<{a, b}>, parts: string[] }>,
 *   total: number, complete: boolean }}
 */
export function scoreGame(parts, placements, opts = {}) {
  const { tolerance = 0.01, touch = 0.002 } = opts;
  const anchorId = opts.anchorId ?? chooseAnchor(parts);
  const at = (id) => placements[id] ?? (id === anchorId ? { dx: 0, dy: 0, order: 0 } : null);
  const orderOf = (id) => (id === anchorId ? 0 : at(id)?.order);
  const off = (id) => at(id) ?? {};
  const decoys = (opts.decoyIds ?? []).filter((id) => placements[id]);   // parts from other details, placed by mistake

  const location = { score: 0, max: 0, wrong: [], unplaced: [] };
  for (const p of parts) {
    if (p.id === anchorId) continue;
    location.max++;
    const pl = at(p.id);
    if (!pl) location.unplaced.push(p.id);
    else if (Math.hypot(pl.dx, pl.dy) <= tolerance) location.score++;
    else location.wrong.push(p.id);
  }

  for (const id of decoys) { location.max++; location.wrong.push(id); }

  const order = { score: 0, max: 0, scored: false, outOfOrder: [] };
  const seq = parts.filter((p) => p.sequence !== null);
  order.scored = new Set(seq.map((p) => p.sequence)).size >= 2;
  if (order.scored) {
    for (let i = 0; i < seq.length; i++) for (let j = i + 1; j < seq.length; j++) {
      const [a, b] = seq[i].sequence < seq[j].sequence ? [seq[i], seq[j]] : [seq[j], seq[i]];
      if (a.sequence === b.sequence) continue;
      order.max++;
      const oa = orderOf(a.id), ob = orderOf(b.id);
      if (oa === undefined || ob === undefined) continue;
      if (oa < ob) order.score++; else order.outOfOrder.push({ a: a.id, b: b.id });
    }
  }

  const barriers = {};
  for (const name of BARRIERS) {
    const members = parts.filter((p) => p.barriers.includes(name));
    const res = { scored: members.length > 0, score: 0, max: 0, breaks: [], parts: members.map((p) => p.id) };
    barriers[name] = res;
    if (!members.length) continue;
    const edges = [];
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
      if (partsTouch(members[i], members[j], touch)) edges.push([members[i], members[j]]);
    }
    if (!edges.length) {
      // No pair touches: the barrier scores when every part is where it belongs.
      res.max = 1;
      res.score = members.every((p) => at(p.id) && Math.hypot(at(p.id).dx, at(p.id).dy) <= tolerance) ? 1 : 0;
      continue;
    }
    for (const [a, b] of edges) {
      res.max++;
      if (at(a.id) && at(b.id) && partsTouch(a, b, touch, off(a.id), off(b.id))) res.score++;
      else res.breaks.push({ a: a.id, b: b.id });
    }
  }

  const fractions = [];
  if (location.max) fractions.push([WEIGHTS.location, location.score / location.max]);
  if (order.scored && order.max) fractions.push([WEIGHTS.order, order.score / order.max]);
  const bs = Object.values(barriers).filter((b) => b.scored && b.max);
  if (bs.length) fractions.push([WEIGHTS.barriers, bs.reduce((s, b) => s + b.score / b.max, 0) / bs.length]);
  const w = fractions.reduce((s, [k]) => s + k, 0);
  const total = w ? Math.round((fractions.reduce((s, [k, f]) => s + k * f, 0) / w) * 100) : 0;

  return { location, order, barriers, total, complete: parts.every((p) => !!at(p.id)) };
}
