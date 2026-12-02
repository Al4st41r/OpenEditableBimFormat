/**
 * memberTops.js — an element's sloping top (#187) in the detail views (#222). Pure: no DOM, no Three.js.
 *
 * A detail is shared by every junction that uses it, so on its own it knows no wall and draws each member to its
 * profile's height_limit_m. Once a junction is chosen (the workspace's Show in model stepper, or the only junction
 * that uses the detail), each member is matched to the junction element it stands for, and that element's `top`
 * (one plane or a list, the lowest wins: geometry/wallTop.js) is read at the junction:
 *
 *   plan     heightM: the height of the top above the detail's datum at the junction point. It replaces the profile's
 *            height_limit_m as the member's height where nothing finer is used (whether the plan's cut height cuts it:
 *            drawRole in detailSvg.js).
 *            planes: each top plane as its height above the datum over detail space, h = c0 + cx * x + cy * y (a world
 *            point is origin + u * x + v * y), so the 3D view can slope the member's top along it (#253). A bounded
 *            plane carries its `boundary` mapped into detail space ([{x, y}, ...]); it applies only inside it.
 *   section  lines: the top where the section cuts the wall, one line per plane, in detail space: y = c0 + c1 * x.
 *            A top that slopes across the wall gives a sloping line. The member is cut below the lowest of them.
 *
 * A member is matched to the junction elements with its profile. When more than one has it (two walls of one type
 * at a corner, a wall above and a wall below a floor) and their tops differ there, the match is ambiguous and the
 * member keeps its profile height, with a warning. In a plan, tops that agree at the junction but slope differently
 * give the member that height without `planes` (drawn level), also with a warning. Nothing is returned when the
 * junction cannot be placed (no location, a datum that needs a slab the context lacks): the views then behave as before.
 */

import { topPlanes, topZ } from '../geometry/wallTop.js';
import { buildDetailFrame } from './detailFrame.js';

const get = (src, id) => (src instanceof Map ? src.get(id) : src?.[id]);
const EPS = 1e-6;

/**
 * The junction whose elements the detail is shown against: the chosen one when it uses the detail, else the only
 * junction that uses it, else null.
 * @param {string} detailId
 * @param {object[]} junctions
 * @param {string|null} [chosenId]
 */
export function junctionForDetail(detailId, junctions, chosenId = null) {
  const using = (junctions ?? []).filter((j) => j.detail_id === detailId);
  return using.find((j) => j.id === chosenId) ?? (using.length === 1 ? using[0] : null);
}

/** The model.json shape levelResolver reads, from the detail editor's level list. */
const modelOfLevels = (levels = []) => ({
  hierarchy: { type: 'Project', id: 'p', children: levels.map((l) => ({ type: 'Storey', id: l.id, elevation: l.elevation, children: [] })) },
});

/**
 * @param {object} detail
 * @param {object|null} junction
 * @param {{ elements: Object<string, object>|Map, elementPaths: Object<string, Array>|Map, grids?: object[],
 *   levels?: Array<{id, elevation}>, model?: object, slabs?: object[] }} ctx
 * @returns {{ tops: Map<string, { elementId: string, heightM?: number,
 *   planes?: Array<{c0: number, cx: number, cy: number, boundary?: Array<{x, y}>}>, lines?: Array<{c0: number, c1: number}> }>,
 *   junctionId: string|null, warnings: string[] }}
 */
export function memberTops(detail, junction, ctx = {}) {
  const tops = new Map();
  const warnings = [];
  const out = { tops, junctionId: junction?.id ?? null, warnings };
  if (!detail || !junction) return out;

  const elementIds = junction.elements ?? [];
  const pathOf = (id) => get(ctx.elementPaths, id);
  const planesOf = (id) => topPlanes(get(ctx.elements, id)?.top, pathOf(id));
  // nothing to do unless an element of the junction has a top
  if (!elementIds.some((id) => planesOf(id).length)) return out;

  let frame;
  try {
    const paths = ctx.elementPaths instanceof Map ? ctx.elementPaths : new Map(Object.entries(ctx.elementPaths ?? {}));
    frame = buildDetailFrame(detail, junction, { model: ctx.model ?? modelOfLevels(ctx.levels), grids: ctx.grids ?? [], elementPaths: paths, slabs: ctx.slabs });
  } catch (err) {
    warnings.push(`The tops of the walls at junction "${junction.id}" are not shown: ${err.message}`);
    return out;
  }
  const { origin: o, u, v } = frame;
  // world plan point -> detail space (the inverse of origin + u * x + v * y; u and v need not be orthonormal)
  const det = u.x * v.y - u.y * v.x;
  const toDetail = ([X, Y]) => {
    const dx = X - o.x, dy = Y - o.y;
    return { x: (dx * v.y - dy * v.x) / det, y: (u.x * dy - u.y * dx) / det };
  };
  const plane = detail.plane ?? 'section';

  /** What one element's top gives the member: a height (plan) or lines (section); null when it has no top. */
  const topOf = (id) => {
    const planes = planesOf(id);
    if (!planes.length) return null;
    if (plane === 'plan') {
      return {
        heightM: topZ(planes, o.x, o.y) - o.z,
        planes: planes.map((p) => {
          const z = (x, y) => topZ([{ point: p.point, n: p.n }], x, y);   // the plane itself, boundary or not
          const z0 = z(o.x, o.y);
          const c = { c0: z0 - o.z, cx: z(o.x + u.x, o.y + u.y) - z0, cy: z(o.x + v.x, o.y + v.y) - z0 };
          return p.boundary && Math.abs(det) > 1e-12 ? { ...c, boundary: p.boundary.map(toDetail) } : c;
        }),
      };
    }
    return {
      lines: planes.map((p) => {
        const z0 = topZ([p], o.x, o.y);
        return { c0: z0 - o.z, c1: topZ([p], o.x + u.x, o.y + u.y) - z0 };
      }),
    };
  };
  const near = (a, b) => a === b || Math.abs(a - b) < EPS;
  const samePoints = (a, b) => (!a && !b) || (!!a && !!b && a.length === b.length && a.every((p, i) => near(p.x, b[i].x) && near(p.y, b[i].y)));
  const same = (a, b) => (a === null || b === null ? a === b
    : a.heightM !== undefined ? near(a.heightM, b.heightM) && a.planes.length === b.planes.length
      && a.planes.every((p, i) => near(p.c0, b.planes[i].c0) && near(p.cx, b.planes[i].cx) && near(p.cy, b.planes[i].cy) && samePoints(p.boundary, b.planes[i].boundary))
      : a.lines.length === b.lines.length && a.lines.every((l, i) => Math.abs(l.c0 - b.lines[i].c0) < EPS && Math.abs(l.c1 - b.lines[i].c1) < EPS));

  for (const m of detail.members ?? []) {
    const ids = elementIds.filter((id) => get(ctx.elements, id)?.profile_id === m.profile_id);
    if (!ids.length) continue;
    const found = ids.map(topOf);
    if (found.every((t) => t === null)) continue;
    if (plane === 'plan' && found.every((t) => t !== null && near(t.heightM, found[0].heightM)) && !found.every((t) => same(t, found[0]))) {
      // the tops agree at the junction but not away from it: the member is drawn level, at the junction's height
      warnings.push(`Member "${m.role}" could be any of ${ids.join(', ')}, whose tops agree at junction "${junction.id}" but not along the wall: drawn level at the junction's height`);
      tops.set(m.role, { elementId: ids[0], heightM: found[0].heightM });
      continue;
    }
    if (!found.every((t) => same(t, found[0]))) {
      warnings.push(`Member "${m.role}" could be any of ${ids.join(', ')}, whose tops differ at junction "${junction.id}": drawn to its profile's height`);
      continue;
    }
    tops.set(m.role, { elementId: ids[0], ...found[0] });
  }
  return out;
}

/**
 * Cut a polygon (detail space) to the part on or below the line y = c0 + c1 * x (Sutherland-Hodgman, one edge).
 * Returns [] when nothing is left.
 */
export function clipBelowLine(points, { c0, c1 }) {
  const d = (p) => c0 + c1 * p.x - p.y;   // >= 0 is kept
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const da = d(a), db = d(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
  }
  return out.length >= 3 ? out : [];
}

/** A key for a tops map, so a live model rebuilds when the tops change. */
export function topsKey(tops) {
  return tops?.size ? JSON.stringify([...tops].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : '';
}
