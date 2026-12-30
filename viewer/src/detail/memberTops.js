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
 * at a corner, a wall above and a wall below a floor), a plan detail tells them apart by direction (#274): the
 * detail is placed at the junction as the model places it (buildDetailFrame, with the corner's walls when it is a
 * corner: cornerContext.js), each member's arm (the way it runs from the detail origin: local +x for extent
 * 'forward', -x for 'backward', both for 'centred', turned by its rotation) is taken into plan, and the member stands
 * for the element whose path leaves the junction along it (an arm of wallArms in geometry/mitreSectors.js, within
 * ARM_COS). Only when that leaves no element or several (a section detail, members that run the same way) is the
 * match ambiguous: when those elements' tops differ there, the member keeps its profile height, with a warning; in a
 * plan, tops that agree at the junction but slope differently give the member that height without `planes` (drawn
 * level), also with a warning. Nothing is returned when the junction cannot be placed (no location, a datum that
 * needs a slab the context lacks): the views then behave as before.
 *
 * Mitres (#274). `mitres` gives the walls whose tops the detail's regions take (the rules in regionWalls.js, shared with
 * the model's placed detail, detailToGeometry.js): { J, list, walls, sole?, paths? }, `walls` being
 * { [elementId]: { heightM, planes, standing } } in a plan, { [elementId]: { lines, standing } } in a section. In a
 * plan detail at two or more walls, `list` gives the sectors about the junction that each wall's top applies in
 * (mitreSectors in geometry/mitreSectors.js, as the model splits its regions, #268), in detail space:
 * [{ wall, d0, d1 }], `wall` being the element id. The detail 3D (detailAxo.js) splits a region on them, whether or not
 * it overlaps a member (#275). Where no split can be made (a single wall, #275; one of the walls has no horizontal
 * run, #278) and in a section (#278), `list` is empty and `paths` gives each wall's path in planAxes' coordinates
 * (regionWalls.js): each region takes the top of the wall nearest its centroid, as in the model; `sole` names the wall
 * when there is only one. In a plan, a wall with no top of its own takes its profile's height_limit_m as a level top,
 * as the model does (withProfileTop in loadDetails.js); in a section it has no entry in `walls`, so the regions
 * nearest it are drawn whole (#370: a roof or floor may sit on the wall). `standing` is how high a plan region stands where no plane of the
 * wall's top applies: its profile's height_limit_m, else extrusion_m (wallStanding, #278). Null when the frame cannot
 * be placed or is not upright. A plan junction whose walls have no top of their own but a profile height still gives
 * `mitres` (the walls standing at those heights), with no member tops (#275); a section junction with no own top
 * gives none (#370).
 */

import { topPlanes, topZ } from '../geometry/wallTop.js';
import { buildDetailFrame } from './detailFrame.js';
import { cornerContext } from './cornerContext.js';
import { mitreSectors, wallArms } from '../geometry/mitreSectors.js';
import { resolveMember } from '../detail-editor/referenceOps.js';
import { planAxes, standingWalls } from './regionWalls.js';

const get = (src, id) => (src instanceof Map ? src.get(id) : src?.[id]);
const EPS = 1e-6;
const UPRIGHT = 1 - 1e-6;
/** A member's arm and an element's arm agree when they are within about 20 degrees of each other (#274). */
const ARM_COS = Math.cos((20 * Math.PI) / 180);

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
 *   levels?: Array<{id, elevation}>, model?: object, slabs?: object[], profiles?: Object<string, object>|Map }} ctx
 *   profiles (by id) place a corner detail as the model does, and give a wall with no top its profile's height
 * @returns {{ tops: Map<string, { elementId: string, heightM?: number,
 *   planes?: Array<{c0: number, cx: number, cy: number, boundary?: Array<{x, y}>}>, lines?: Array<{c0: number, c1: number}> }>,
 *   mitres: { J: {x, y}|null, list: Array<{ wall: string, d0: {x, y}, d1: {x, y}|null }>, sole?: string,
 *     walls: Object<string, { heightM: number, planes: object[], standing?: number }> }|null,
 *   junctionId: string|null, warnings: string[] }}
 */
export function memberTops(detail, junction, ctx = {}) {
  const tops = new Map();
  const warnings = [];
  const out = { tops, mitres: null, junctionId: junction?.id ?? null, warnings };
  if (!detail || !junction) return out;

  const elementIds = junction.elements ?? [];
  const pathOf = (id) => get(ctx.elementPaths, id);
  const planesOf = (id) => topPlanes(get(ctx.elements, id)?.top, pathOf(id));
  const plane = detail.plane ?? 'section';
  /** A wall's profile's height_limit_m, the level top the model gives a wall with no top (withProfileTop in loadDetails.js). */
  const profileHeight = (id) => {
    const h = get(ctx.profiles, get(ctx.elements, id)?.profile_id)?.height_limit_m;
    return typeof h === 'number' && h > 0 ? h : null;
  };
  // nothing to do unless an element of the junction has a top, or (the regions of a plan only, #275, #370) its profile
  // gives it one
  const ownTop = elementIds.some((id) => planesOf(id).length);
  if (!ownTop && !(plane === 'plan' && elementIds.some((id) => profileHeight(id) !== null))) return out;

  let frame;
  try {
    const paths = ctx.elementPaths instanceof Map ? ctx.elementPaths : new Map(Object.entries(ctx.elementPaths ?? {}));
    // placed as the model places it: by the corner's walls when it is a corner (#207)
    const corner = cornerContext(detail, junction, { elementOf: (id) => get(ctx.elements, id), pointsOf: (id) => paths.get(id), profileOf: (id) => get(ctx.profiles, id) });
    frame = buildDetailFrame(detail, junction, { model: ctx.model ?? modelOfLevels(ctx.levels), grids: ctx.grids ?? [], elementPaths: paths, slabs: ctx.slabs, corner });
  } catch (err) {
    if (ownTop) warnings.push(`The tops of the walls at junction "${junction.id}" are not shown: ${err.message}`);
    return out;
  }
  const { origin: o, u, v } = frame;
  // world plan point -> detail space (the inverse of origin + u * x + v * y; u and v need not be orthonormal)
  const det = u.x * v.y - u.y * v.x;
  const toDetail = ([X, Y]) => {
    const dx = X - o.x, dy = Y - o.y;
    return { x: (dx * v.y - dy * v.x) / det, y: (u.x * dy - u.y * dx) / det };
  };

  /** What one element's top gives the member: a height (plan) or lines (section); null when it has no top. */
  const topOf = (id, planes = planesOf(id)) => {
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

  // a member's arms in plan, and the elements leaving the junction along one of them (#274)
  const armsOf = new Map(elementIds.map((id) => [id, pathOf(id)?.length ? wallArms(pathOf(id), o)?.dirs ?? [] : []]));
  const byDirection = (m, ids) => {
    if (plane !== 'plan' || ids.length < 2) return ids;
    const t = ((resolveMember(detail, m).placement?.rotation_deg ?? 0) * Math.PI) / 180;
    const run = { x: Math.cos(t), y: Math.sin(t) };
    const local = m.extent === 'forward' ? [run] : m.extent === 'backward' ? [{ x: -run.x, y: -run.y }] : [run, { x: -run.x, y: -run.y }];
    const arms = local.map((d) => ({ x: u.x * d.x + v.x * d.y, y: u.y * d.x + v.y * d.y }));
    const along = ids.filter((id) => armsOf.get(id).some((e) => arms.some((a) => a.x * e.x + a.y * e.y >= ARM_COS * Math.hypot(a.x, a.y))));
    return along.length === 1 ? along : ids;
  };

  for (const m of detail.members ?? []) {
    const ids = byDirection(m, elementIds.filter((id) => get(ctx.elements, id)?.profile_id === m.profile_id));
    if (!ids.length) continue;
    const found = ids.map((id) => topOf(id));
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

  // The walls whose tops the regions take (detail/regionWalls.js): in a plan at two or more walls, split on the mitres
  // between them (#274, as the model splits them, #268); otherwise (a single wall, #275; a split that cannot be made,
  // #278; a section, #278) the wall nearest each region. Only when the frame is upright, as the model requires.
  const upright = plane === 'plan' ? frame.w.z > UPRIGHT : frame.v.z > UPRIGHT;
  const toPlan = upright ? planAxes(frame, plane) : null;
  if (toPlan) {
    // in a plan, a wall with no top stands at its profile's height, as the model gives it (withProfileTop in
    // loadDetails.js); a section is cut by own tops only (#370)
    const regionTopOf = (id) => {
      const h = profileHeight(id);
      return topOf(id) ?? (plane === 'plan' && h !== null ? topOf(id, topPlanes({ height_at_start_m: h, height_at_end_m: h }, pathOf(id))) : null);
    };
    const all = elementIds.filter((id) => pathOf(id)?.length).map((id) => ({ id, points: pathOf(id).map((p) => toPlan([p.x, p.y])), top: regionTopOf(id) }));
    const walls = plane === 'plan' ? standingWalls(all, { x: 0, y: 0 }, (w) => w.top?.heightM) : all;   // #393
    const sectors = plane === 'plan' && walls.length >= 2 ? mitreSectors(walls, { x: 0, y: 0 }) : null;
    if (walls.length) {
      const extrusion = detail.geometry?.extrusion_m;
      const byWall = {};
      for (const { id, top } of walls) {
        const h = profileHeight(id);
        // where its top sets no height, a plan region stands at the wall's profile height, else at extrusion_m (#278)
        const standing = h ?? (extrusion > 0 ? extrusion : null);
        if (top) byWall[id] = { ...top, ...(standing !== null ? { standing } : {}) };
      }
      out.mitres = sectors
        ? { J: sectors.J, list: sectors.list.map(({ wall, d0, d1 }) => ({ wall: wall.id, d0, d1 })), walls: byWall }
        : { J: null, list: [], ...(walls.length === 1 ? { sole: walls[0].id } : {}), paths: Object.fromEntries(walls.map((w) => [w.id, w.points])), walls: byWall };
    }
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
