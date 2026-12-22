/**
 * openingModel.js — pure helpers for authoring Opening entities in the editor (doors and windows cut into a wall).
 *
 * An opening sits on a host element: `path_position` metres from the start of the element's path, `width_m` along
 * the path, `height_m` up, and `sill_height_m` above the path (below it when negative, eg a door through an upstand).
 * A slab opening (#258) has a plan outline (`boundary_path_id`) instead, and none of those fields; the wall helpers
 * here leave it out.
 * No DOM, so it is unit-testable.
 */

import { isSlabOpening } from '../loader/loadOpening.js';
import { pointInPolygon } from '../spaces/spaceBoundary.js';

export const OPENING_IFC_TYPES = ['IfcDoor', 'IfcWindow', 'IfcOpeningElement'];

/** Starting sizes by IFC type: width, height and sill in metres. */
export const OPENING_DEFAULTS = {
  IfcDoor: { width_m: 0.9, height_m: 2.1, sill_height_m: 0 },
  IfcWindow: { width_m: 1.2, height_m: 1.2, sill_height_m: 0.9 },
  IfcOpeningElement: { width_m: 1.0, height_m: 1.0, sill_height_m: 0 },
};

export function openingFieldSpecs() {
  return [
    { key: 'ifc_type',        label: 'IFC type',    kind: 'enum', options: OPENING_IFC_TYPES },
    { key: 'description',     label: 'Description', kind: 'text' },
    { key: 'path_position',   label: 'Position',    kind: 'length', hint: 'Metres from the start of the wall path' },
    { key: 'width_m',         label: 'Width',       kind: 'length', positive: true },
    { key: 'height_m',        label: 'Height',      kind: 'length', positive: true },
    { key: 'sill_height_m',   label: 'Cill height', kind: 'length', hint: 'Above the wall path; negative cuts below it' },
  ];
}

/** The fields of a slab opening the editor edits in place (#258); its outline is a path, edited as one. */
export function slabOpeningFieldSpecs() {
  return openingFieldSpecs().filter((f) => f.key === 'ifc_type' || f.key === 'description');
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** A free id of the form `opening-<kind>-<host>[-n]`, eg opening-door-wall-south-gf. */
export function nextOpeningId(existingIds, hostId, ifcType) {
  const kind = ifcType === 'IfcDoor' ? 'door' : ifcType === 'IfcWindow' ? 'window' : 'opening';
  const host = slug(hostId).replace(/^element-/, '');
  const base = `opening-${kind}-${host}`;
  const taken = new Set(existingIds ?? []);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * A new Opening entity centred on the given distance along the host's path (or its middle).
 * @param {{ id: string, hostId: string, pathId: string, pathLength: number, ifcType?: string, centre?: number }} args
 */
export function newOpening({ id, hostId, pathId, pathLength, ifcType = 'IfcDoor', centre }) {
  const d = OPENING_DEFAULTS[ifcType] ?? OPENING_DEFAULTS.IfcOpeningElement;
  const c = centre ?? pathLength / 2;
  const position = Math.max(0, Math.min(c - d.width_m / 2, Math.max(0, pathLength - d.width_m)));
  return {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id, type: 'Opening',
    description: ifcType === 'IfcDoor' ? 'Door' : ifcType === 'IfcWindow' ? 'Window' : 'Opening',
    host_element_id: hostId, path_id: pathId, path_position: round(position),
    width_m: d.width_m, height_m: d.height_m, sill_height_m: d.sill_height_m, ifc_type: ifcType,
  };
}

const round = (v) => Math.round(v * 1e6) / 1e6;

/**
 * Problems with an opening against the length of its host path (empty when it is fine). The editor still saves a
 * flagged opening and shows the messages, so a wall that is shortened later does not lose its doors.
 *
 * @returns {string[]}
 */
export function openingProblems(opening, pathLength) {
  const out = [];
  if (isSlabOpening(opening)) return out;   // no position or size along a wall (#258)
  if (!(opening.width_m > 0)) out.push('Width must be greater than zero.');
  if (!(opening.height_m > 0)) out.push('Height must be greater than zero.');
  if (!(opening.path_position >= 0)) out.push('Position cannot be before the start of the wall.');
  if (pathLength !== undefined && opening.path_position + opening.width_m > pathLength + 1e-9) {
    out.push(`Runs ${round(opening.path_position + opening.width_m - pathLength)} m past the end of the wall.`);
  }
  return out;
}

/** Openings of a host element, left to right along its path (wall openings only: a slab opening has no position). */
export function openingsOf(openings, hostId) {
  return (openings ?? []).filter((o) => o.host_element_id === hostId && !isSlabOpening(o)).sort((a, b) => a.path_position - b.path_position);
}

/** Two openings on the same wall that overlap along the path, as pairs of ids. */
export function overlappingOpenings(openings) {
  const out = [];
  for (let i = 0; i < openings.length; i++) {
    for (let j = i + 1; j < openings.length; j++) {
      const a = openings[i], b = openings[j];
      if (a.host_element_id !== b.host_element_id || isSlabOpening(a) || isSlabOpening(b)) continue;
      if (a.path_position < b.path_position + b.width_m - 1e-9 && b.path_position < a.path_position + a.width_m - 1e-9) out.push([a.id, b.id]);
    }
  }
  return out;
}

/** model.json with an opening id added (once) or removed. */
export function withOpeningRegistered(model, id) {
  return { ...model, openings: [...new Set([...(model.openings ?? []), id])] };
}

export function withOpeningUnregistered(model, id) {
  return { ...model, openings: (model.openings ?? []).filter((x) => x !== id) };
}

// ── Slab openings (#313) ────────────────────────────────────────────────────

/** A free id of the form `opening-slab-<slab>[-n]`, eg opening-slab-first-floor. */
export function nextSlabOpeningId(existingIds, slabId) {
  const host = slug(slabId).replace(/^slab-/, '');
  const base = host ? `opening-slab-${host}` : 'opening-slab';
  const taken = new Set(existingIds ?? []);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * A new slab Opening entity: the closed outline at `pathId` taken through the whole depth of the slab. It carries
 * none of the wall fields (path_id, path_position, width_m, height_m, sill_height_m).
 */
export function newSlabOpening({ id, slabId, pathId, ifcType = 'IfcOpeningElement', description = 'Slab opening' }) {
  return {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id, type: 'Opening', description,
    host_element_id: slabId, boundary_path_id: pathId, ifc_type: ifcType,
  };
}

const SAME = 1e-9;
const samePoint = (a, b) => Math.abs(a.x - b.x) <= SAME && Math.abs(a.y - b.y) <= SAME;

/** The ring of plan points without a repeated closing point. */
function distinctRing(points) {
  const pts = (points ?? []).map((p) => ({ x: p.x, y: p.y }));
  if (pts.length > 1 && samePoint(pts[0], pts[pts.length - 1])) pts.pop();
  return pts;
}

/**
 * A closed Path through plan points at height z, one line segment per edge including the closing one. A last point
 * that repeats the first is dropped. Throws when fewer than three points remain.
 */
export function closedOutlinePath(id, points, z) {
  const ring = distinctRing(points);
  if (ring.length < 3) throw new Error('A closed outline needs at least three points.');
  const segments = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return { type: 'line', start: { x: a.x, y: a.y, z }, end: { x: b.x, y: b.y, z } };
  });
  return { $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json', id, type: 'Path', closed: true, segments };
}

/** The distinct ring points [{x, y}] of a closed line path (the start of each segment). */
export function outlinePoints(pathData) {
  const segs = pathData?.segments ?? [];
  const pts = segs.filter((s) => s.start).map((s) => ({ x: s.start.x, y: s.start.y }));
  if (segs.length && segs[segs.length - 1].end) {
    const e = segs[segs.length - 1].end;
    pts.push({ x: e.x, y: e.y });
  }
  return distinctRing(pts);
}

const onSegment = (p, a, b) => {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (Math.abs(cross) > 1e-9 * Math.max(1, len)) return false;
  const dot = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y);
  return dot >= -1e-9 && dot <= len * len + 1e-9;
};

/** Whether p is inside the ring or on its boundary. */
function insideOrOn(p, ring) {
  for (let i = 0; i < ring.length; i++) if (onSegment(p, ring[i], ring[(i + 1) % ring.length])) return true;
  return pointInPolygon(p, ring);
}

/**
 * Problems with a slab opening's outline against its host slab's outline (empty when it is fine). The editor still
 * saves a flagged opening and shows the messages.
 *
 * @returns {string[]}
 */
export function slabOpeningProblems(outlinePath, slabPath) {
  const ring = outlinePoints(outlinePath);
  if (ring.length < 3) return ['The outline needs at least three corners.'];
  const out = [];
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    twice += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(twice) < 1e-9) out.push('The outline encloses no area.');
  const slab = outlinePoints(slabPath);
  if (slab.length >= 3) {
    const outside = ring.filter((p) => !insideOrOn(p, slab)).length;
    if (outside > 0) {
      out.push(`${outside} of the ${ring.length} corners lie outside the slab, so that part cuts nothing.`);
    }
  }
  return out;
}
