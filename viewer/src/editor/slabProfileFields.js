/**
 * slabProfileFields.js — the slab profile fields of the model editor's properties panel and floor tool (#249). Pure.
 *
 * A Slab may name a slab profile aligned to a face (`profile_id`; profile_type 'slab', alignment 'top-face' or
 * 'bottom-face') and the plan direction of profile x (`profile_x_axis`, a vector { x, y }; world +x when absent).
 * See spec/schema/slab.schema.json and geometry/slabProfile.js.
 */
import { isStackedSlab } from '../detail-editor/memberShapes.js';

const EPS = 1e-6;
const round6 = (v) => Math.round(v * 1e6) / 1e6;

/**
 * The ids of the profiles a slab may name: slab profiles aligned to a face, not sub-assemblies, in id order.
 * @param {Iterable<object>} profiles - profile entities
 * @returns {string[]}
 */
export function faceAlignedSlabProfileIds(profiles) {
  return [...profiles].filter(isFaceAlignedSlabProfile).map((p) => p.id).sort();
}

/** Whether a profile is one a slab may name: a slab profile aligned to a face, not a sub-assembly. */
export function isFaceAlignedSlabProfile(p) {
  return !!(p?.id && !p.detail && isStackedSlab(p));
}

/**
 * The options of the slab profile picker: "none" first (removes the field), then the face-aligned slab profiles.
 * A profile the slab names that is not in the list is shown as missing, so the picker never claims another one.
 * @returns {{ value: string, label: string, selected: boolean, disabled?: boolean }[]}
 */
export function slabProfilePickerOptions(ids, current) {
  const opts = [{ value: '', label: '— none —', selected: !current }, ...ids.map((id) => ({ value: id, label: id, selected: id === current }))];
  if (current && !ids.includes(current)) opts.splice(1, 0, { value: current, label: `${current} (missing or not face-aligned)`, selected: true, disabled: true });
  return opts;
}

/** The total thickness of a profile's band layers (regions take no thickness of their own). */
export function slabProfileBandTotal(profile) {
  let total = 0;
  for (const layer of profile?.assembly ?? []) {
    if (layer.type === 'region') continue;
    if (layer.thickness > 0) total += layer.thickness;
  }
  return round6(total);
}

/**
 * A copy of the slab laid up from a profile, or with no profile (profileId '' or null removes profile_id and
 * profile_x_axis, which means nothing without a profile). Naming a profile sets thickness_m to the profile's band
 * total, as the schema asks.
 */
export function withSlabProfile(slab, profileId, profile) {
  const { profile_id, profile_x_axis, ...rest } = slab;
  if (!profileId) return rest;
  const out = { ...rest, profile_id: profileId };
  if (profile_x_axis) out.profile_x_axis = profile_x_axis;
  const total = slabProfileBandTotal(profile);
  if (total > 0) out.thickness_m = total;
  return out;
}

/** A copy of the slab with profile x along `axis` (a plan vector), or with the field removed (world +x) when null. */
export function withSlabAxis(slab, axis) {
  const { profile_x_axis, ...rest } = slab;
  if (!axis) return rest;
  const len = Math.hypot(axis.x, axis.y);
  if (!(len > EPS)) return rest;
  return { ...rest, profile_x_axis: { x: round6(axis.x / len), y: round6(axis.y / len) } };
}

/** The plan direction at an angle in degrees, anticlockwise from world +x. */
export function axisFromAngle(deg) {
  const r = (deg * Math.PI) / 180;
  return { x: round6(Math.cos(r)), y: round6(Math.sin(r)) };
}

/** The angle in degrees (-180, 180] of a plan direction, anticlockwise from world +x; 0 when absent. */
export function angleOfAxis(axis) {
  if (!axis || !(Math.hypot(axis.x ?? 0, axis.y ?? 0) > EPS)) return 0;
  const a = (Math.atan2(axis.y, axis.x) * 180) / Math.PI;
  const r = Math.round(a * 1000) / 1000;
  return r === -180 ? 180 : r;
}

/** The unit direction of each line edge of a slab boundary path, in order: { index (1-based), axis, length }. */
export function slabEdges(pathData) {
  const out = [];
  (pathData?.segments ?? []).forEach((seg, i) => {
    if (seg.type !== 'line') return;
    const dx = seg.end.x - seg.start.x, dy = seg.end.y - seg.start.y;
    const length = Math.hypot(dx, dy);
    if (length > EPS) out.push({ index: i + 1, axis: { x: dx / length, y: dy / length }, length });
  });
  return out;
}

/**
 * The choices of the profile x axis control: world +x (the field absent), along each edge of the boundary, and the
 * current custom direction when it matches none of them. `value`: '' | 'edge-N' | 'custom'.
 * @returns {{ value: string, label: string, selected: boolean, axis: {x,y}|null, disabled?: boolean }[]}
 */
export function slabAxisOptions(slab, pathData) {
  const cur = slab?.profile_x_axis;
  const curLen = cur ? Math.hypot(cur.x ?? 0, cur.y ?? 0) : 0;
  const unit = curLen > EPS ? { x: cur.x / curLen, y: cur.y / curLen } : null;
  const same = (a) => unit && Math.abs(a.x - unit.x) < 1e-4 && Math.abs(a.y - unit.y) < 1e-4;
  const opts = [{ value: '', label: 'World +x (default)', selected: !unit, axis: null }];
  let matched = !unit;
  for (const e of slabEdges(pathData)) {
    const selected = !matched && same(e.axis);
    if (selected) matched = true;
    opts.push({ value: `edge-${e.index}`, label: `Along edge ${e.index} (${angleOfAxis(e.axis)}°)`, selected, axis: e.axis });
  }
  if (!matched) opts.push({ value: 'custom', label: `Custom (${angleOfAxis(unit)}°)`, selected: true, axis: unit, disabled: true });
  return opts;
}
