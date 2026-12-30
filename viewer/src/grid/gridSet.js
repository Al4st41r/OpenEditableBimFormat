/**
 * gridSet.js — the editor's view of a bundle's Grid entities, as pure data.
 *
 * A bundle can hold several grids (the NMB example has a structural grid and a secondary one). Each is kept
 * whole: the editor changes the axes it can draw, and writes back every other field of the grid (description,
 * elevations, IFC type) and every axis it cannot draw (see isDrawable) exactly as it found them. A radial or arc
 * axis that has not been edited is written exactly as found too.
 *
 *   { grids: [{ id, entity, axes: [record] }], activeId }
 *
 * A record is { id, label, direction } with offset_m (x, y), angle_deg (radial) or radius_m (arc); radial and arc
 * records have an origin when the axis has one.
 */

import { isDrawable, isOrthogonal } from './gridAxis.js';

const ORTHOGONAL = new Set(['x', 'y']);
const VALUE_FIELD = { x: 'offset_m', y: 'offset_m', radial: 'angle_deg', arc: 'radius_m' };
const SOURCE = new WeakMap();   // record -> the entity's axis it was read from

export const DEFAULT_GRID_ID = 'grid-reference';

function readAxis(a) {
  const field = VALUE_FIELD[a.direction];
  const record = { id: a.id ?? a.label, label: a.label ?? a.id, direction: a.direction, [field]: a[field] };
  if (!isOrthogonal(a) && a.origin) record.origin = { ...a.origin };
  return record;
}

/** @param {object[]} entities - parsed grids/*.json */
export function loadGridSet(entities) {
  const grids = (entities ?? []).map((entity) => ({
    id: entity.id,
    entity,
    axes: (entity.axes ?? []).filter(isDrawable).map((a) => {
      const record = readAxis(a);
      SOURCE.set(record, a);
      return record;
    }),
  }));
  return { grids, activeId: grids[0]?.id ?? null };
}

const find = (set, gridId) => set.grids.find((g) => g.id === gridId);

/** Every drawable axis of every grid, each tagged with its grid and a key unique across grids. */
export function flattenAxes(set) {
  return set.grids.flatMap((g) => g.axes.map((a) => ({ ...a, gridId: g.id, key: `${g.id}/${a.id}` })));
}

/** The grid that new axes go into; a default grid is made when the bundle has none. */
export function activeGrid(set) {
  let g = set.activeId ? find(set, set.activeId) : null;
  if (!g) {
    g = set.grids[0] ?? addGrid(set, { id: DEFAULT_GRID_ID, description: 'Reference grid' });
    set.activeId = g.id;
  }
  return g;
}

export function setActiveGrid(set, gridId) {
  if (!find(set, gridId)) throw new Error(`Grid "${gridId}" does not exist`);
  set.activeId = gridId;
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Add an empty grid and make it active. A name becomes the id `grid-<name>` (made unique); an id is used as given.
 * @returns the new grid record
 */
export function addGrid(set, { id, name, description } = {}) {
  let gid = id ?? `grid-${slug(name ?? 'grid') || 'grid'}`;
  const base = gid;
  for (let n = 2; find(set, gid); n++) gid = `${base}-${n}`;
  const entity = {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/grid.schema.json', id: gid, type: 'Grid',
    description: description ?? name ?? 'Reference grid', ifc_type: 'IfcGrid', axes: [], elevations: [],
  };
  const g = { id: gid, entity, axes: [] };
  set.grids.push(g);
  set.activeId = gid;
  return g;
}

export function addAxis(set, gridId, { id, label, direction, offset_m }) {
  const g = find(set, gridId);
  if (!g) throw new Error(`Grid "${gridId}" does not exist`);
  if (!ORTHOGONAL.has(direction)) throw new Error(`Axis direction must be x or y, not "${direction}"`);
  if (!Number.isFinite(offset_m)) throw new Error('Axis offset must be a number');
  const axisId = id ?? label;
  if (g.axes.some((a) => a.id === axisId) || (g.entity.axes ?? []).some((a) => a.id === axisId)) {
    throw new Error(`Grid "${gridId}" already has an axis "${axisId}"`);
  }
  const axis = { id: axisId, label: label ?? axisId, direction, offset_m };
  g.axes.push(axis);
  return axis;
}

function checkCurved(a, patch) {
  if (patch.direction !== undefined && patch.direction !== a.direction) throw new Error(`Axis "${a.id}" is ${a.direction}; its direction cannot be changed`);
  if ('angle_deg' in patch && !Number.isFinite(patch.angle_deg)) throw new Error('Axis angle must be a number');
  if ('radius_m' in patch && !(Number.isFinite(patch.radius_m) && patch.radius_m > 0)) throw new Error('Axis radius must be a number above 0');
  if ('origin' in patch && !(Number.isFinite(patch.origin?.x) && Number.isFinite(patch.origin?.y))) throw new Error('Axis centre must be two numbers');
}

export function updateAxis(set, gridId, axisId, patch) {
  const a = find(set, gridId)?.axes.find((x) => x.id === axisId);
  if (!a) throw new Error(`Axis "${axisId}" not found in grid "${gridId}"`);
  if (!isOrthogonal(a)) {
    checkCurved(a, patch);
    const { origin, ...rest } = patch;
    // an absent origin is (0, 0): do not add it for saying so
    if (origin && (a.origin || origin.x !== 0 || origin.y !== 0)) a.origin = { x: origin.x, y: origin.y };
    return Object.assign(a, rest);
  }
  if (patch.direction !== undefined && !ORTHOGONAL.has(patch.direction)) throw new Error(`Axis direction must be x or y, not "${patch.direction}"`);
  return Object.assign(a, patch);
}

export function removeAxis(set, gridId, axisId) {
  const g = find(set, gridId);
  const i = g?.axes.findIndex((a) => a.id === axisId) ?? -1;
  if (i < 0) throw new Error(`Axis "${axisId}" not found in grid "${gridId}"`);
  g.axes.splice(i, 1);
}

/** The axis to write for a record: what it was read from, with what has changed. */
function writeAxis(record) {
  const source = SOURCE.get(record);
  const { id, label, direction, origin } = record;
  if (source && !isOrthogonal(record) && JSON.stringify(readAxis(source)) === JSON.stringify(record)) return source;
  const field = VALUE_FIELD[direction];
  const out = { ...source, id, direction, [field]: record[field] };
  if (source?.label !== undefined || label !== id) out.label = label;
  if (origin) out.origin = { ...origin };
  return out;
}

/** The entity's axes as to be written, each with its record (none for an axis kept unread). x/y ones come first. */
function written(g) {
  const bySource = new Map(g.axes.map((a) => [SOURCE.get(a), a]));
  const orthogonal = g.axes.filter(isOrthogonal);
  const others = [];
  for (const o of g.entity.axes ?? []) {
    if (!isDrawable(o)) others.push({ axis: o });
    else if (!isOrthogonal(o) && bySource.has(o)) others.push({ record: bySource.get(o) });
  }
  return [...orthogonal.map((record) => ({ record })), ...others]
    .map(({ record, axis }) => ({ record, axis: axis ?? writeAxis(record) }));
}

/**
 * The entity to write for one grid: the original with its drawable axes replaced by the edited ones and any other
 * axes kept as they were. Every other field is left as found.
 */
export function serialiseGrid(set, gridId) {
  const g = find(set, gridId);
  if (!g) throw new Error(`Grid "${gridId}" does not exist`);
  return { ...g.entity, axes: written(g).map((w) => w.axis) };
}

/** After a write, the written entity becomes the baseline. */
export function commitGrid(set, gridId) {
  const g = find(set, gridId);
  if (!g) return;
  const out = written(g);
  g.entity = { ...g.entity, axes: out.map((w) => w.axis) };
  for (const { record, axis } of out) if (record) SOURCE.set(record, axis);
}
