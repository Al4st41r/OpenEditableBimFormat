/**
 * junctionAssign.js
 *
 * Assigning a Detail to a junction, as pure functions on junction objects:
 * choosing and checking a location (grid axes plus level), suggesting one from
 * where the junction is, per-junction parameter overrides, the mirror flag, and
 * whether the junction's elements actually fit the detail (risk X4).
 */

import { applyJunctionFields, validateJunctionFields, DETAIL_FIELDS } from './junctionFields.js';
import { junctionPoint } from '../detail/junctionPosition.js';
import { junctionReadings, matchKinds } from '../detail/junctionMembers.js';
import { isDrawable, isOrthogonal, axesProblem, intersectAxes } from '../grid/gridAxis.js';

const tidy = (x) => Math.round(x * 1e9) / 1e9 + 0;
const argmin = (items, key) => items.reduce((best, it) => (best === null || key(it) < key(best) ? it : best), null);

/** @returns {string[]} problems; empty when the location resolves on these grids and levels */
export function validateLocation(location, { grids = [], levels = [] } = {}) {
  const problems = [];
  const grid = grids.find((g) => g.id === location.grid_id);
  if (!grid) problems.push(`Grid "${location.grid_id}" not found`);
  else {
    const axes = location.axes.map((id) => {
      const a = grid.axes.find((x) => x.id === id);
      if (!a) problems.push(`Axis "${id}" not found in grid "${grid.id}"`);
      return a;
    });
    const problem = axes.length === 2 && axes.every(Boolean) ? axesProblem(...axes) : null;
    if (problem) problems.push(problem);
  }
  if (!levels.some((l) => l.id === location.level_id)) problems.push(`Level "${location.level_id}" not found`);
  return problems;
}

const RANK = { y: 0, radial: 1, x: 2, arc: 3 };

/** The nearest place on an x/y grid: the nearest axis each way. */
function nearestCrossing(point, axes) {
  const ns = axes.filter((a) => a.direction === 'y');   // runs north-south, at x = offset
  const ew = axes.filter((a) => a.direction === 'x');   // runs east-west, at y = offset
  if (!ns.length || !ew.length) return null;
  const a = argmin(ns, (ax) => Math.abs(point.x - ax.offset_m));
  const b = argmin(ew, (ax) => Math.abs(point.y - ax.offset_m));
  return { axes: [a.id, b.id], distance: Math.hypot(point.x - a.offset_m, point.y - b.offset_m) };
}

/** The nearest place on a grid with radial or arc axes: every pair of axes that meets. */
function nearestMeeting(point, axes) {
  const ranked = axes.filter(isDrawable).sort((a, b) => RANK[a.direction] - RANK[b.direction]);
  let best = null;
  ranked.forEach((a, i) => {
    for (const b of ranked.slice(i + 1)) {
      let q;
      try { q = intersectAxes(a, b); } catch { continue; }
      const distance = Math.hypot(point.x - q.x, point.y - q.y);
      if (!best || distance < best.distance - 1e-9) best = { axes: [a.id, b.id], distance };
    }
  });
  return best;
}

/**
 * The grid intersection and level nearest to a point.
 * Axis order is [north-south axis, east-west axis], eg ["2", "B"]; a radial axis comes before an arc or an x axis.
 *
 * @returns {{ grid_id, axes, level_id, level_offset_m, distance, exact }|null} exact: within `tolerance` metres
 */
export function nearestGridLocation(point, { grids = [], levels = [] } = {}, tolerance = 0.3) {
  if (levels.length === 0) return null;
  let best = null;
  for (const grid of grids) {
    const found = (grid.axes.every(isOrthogonal) ? nearestCrossing : nearestMeeting)(point, grid.axes);
    if (found && (!best || found.distance < best.distance)) best = { grid_id: grid.id, ...found };
  }
  if (!best) return null;
  const level = argmin(levels, (l) => Math.abs((point.z ?? 0) - l.elevation));
  return {
    ...best, distance: tidy(best.distance), level_id: level.id,
    level_offset_m: tidy((point.z ?? 0) - level.elevation), exact: best.distance <= tolerance,
  };
}

/** Where a junction without a location probably is, as a grid location (from its elements' paths, or ctx.survey for a section junction). */
export function suggestLocation(junction, ctx) {
  const elementPaths = ctx.elementPaths instanceof Map ? ctx.elementPaths : new Map(Object.entries(ctx.elementPaths ?? {}));
  const point = junctionPoint({ elements: junction.elements }, { elementPaths, survey: ctx.survey });
  return point ? nearestGridLocation(point, ctx) : null;
}

function checkOverride(detail, name, value) {
  const p = detail.parameters?.[name];
  if (!p) throw new Error(`Detail "${detail.id}" has no parameter "${name}"`);
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Override "${name}" must be a number`);
  if ((p.min !== undefined && value < p.min) || (p.max !== undefined && value > p.max)) {
    throw new Error(`Override "${name}" = ${value} is outside the range ${p.min ?? '-inf'} to ${p.max ?? 'inf'}`);
  }
}

function checkLocationShape(location) {
  const problems = validateJunctionFields({ location });
  if (problems.length) throw new Error(`Invalid location: ${problems[0].message}`);
}

export function assignDetail(junction, detail, { location, overrides = {}, mirrored = false } = {}) {
  if (!location) throw new Error('A location is required to assign a detail');
  checkLocationShape(location);
  for (const [name, value] of Object.entries(overrides)) checkOverride(detail, name, value);
  return applyJunctionFields(junction, { detail_id: detail.id, location, detail_overrides: overrides, detail_mirrored: mirrored });
}

export const unassignDetail = (junction) => applyJunctionFields(junction, Object.fromEntries(DETAIL_FIELDS.map((k) => [k, null])));

/** Set one parameter override for this junction; null clears it. */
export function setOverride(junction, detail, name, value) {
  const next = { ...(junction.detail_overrides ?? {}) };
  if (value === null) delete next[name];
  else { checkOverride(detail, name, value); next[name] = value; }
  return applyJunctionFields(junction, { detail_overrides: next });
}

export const setMirrored = (junction, mirrored) => applyJunctionFields(junction, { detail_mirrored: !!mirrored });

export function setLocation(junction, location) {
  checkLocationShape(location);
  return applyJunctionFields(junction, { location });
}

/**
 * Warnings when a junction's elements do not match the detail's members.
 * Members match elements by kind, primary first within a kind (design note E3); members left over
 * take the other elements in order. A floor build-up counts as one element unless the detail
 * has a member for each layer.
 * Geometry is not affected; the detail is drawn from its own regions.
 */
export function detailFit(detail, junction, elements = {}) {
  const warnings = [];
  const primary = junction.priority?.[0] ?? junction.elements[0];
  const ordered = [primary, ...junction.elements.filter((id) => id !== primary)];
  const members = detail.members ?? [];
  const wanted = members.map((m) => m.kind);
  const readings = junctionReadings(ordered, elements);
  const parts = readings.find((r) => r.length === members.length && matchKinds(wanted, r).every(Boolean)) ?? readings.at(-1);
  if (parts.length !== members.length) {
    const grouped = parts.some((p) => p.ids.length > 1) ? ' (a floor build-up counted as one)' : '';
    warnings.push(`The detail has ${members.length} members but the junction has ${parts.length} elements${grouped}`);
  }

  const matched = matchKinds(wanted, parts);
  const unused = parts.filter((p) => !matched.includes(p));
  members.forEach((m, i) => {
    const part = matched[i] ?? unused.shift();
    if (!part) return;
    const [id] = part.ids;
    const single = part.ids.length === 1;
    if (single && !elements[id]) { warnings.push(`Element "${id}" for member "${m.role}" was not found`); return; }
    const name = single ? id : `the build-up ${part.ids.join(', ')}`;
    if (!part.kinds.includes(m.kind)) warnings.push(`Member "${m.role}" expects a ${m.kind} but ${name} is a ${part.kinds.join(' and ')}`);
    const profiles = [...new Set(part.ids.map((x) => elements[x]?.profile_id).filter(Boolean))];
    if (profiles.length && !profiles.includes(m.profile_id)) warnings.push(`Member "${m.role}" uses profile ${m.profile_id} but ${name} uses ${profiles.join(', ')}`);
  });
  return warnings;
}
