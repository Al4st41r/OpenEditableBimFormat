/**
 * quantities.js — Gross quantities and embodied carbon (A1-A3) of a bundle, by material (#117).
 *
 * Pure: no DOM and no three.js. Volumes come from the same geometry the 3D view sweeps, worked out directly:
 *   - an element's layers: each profile shape's area times the path length (after start and end offsets). A layer
 *     drawn as units in courses (a region with depth_m and repeat_x_m, or repeat_y_m; sweep.js) counts only the units,
 *     laid out as sweep.js lays them (courseRows for the rows, the run spans of each row with its stagger). A band
 *     layer under a sloping top (element.top, wallTop.js) is integrated along the path at the layer's centre line.
 *   - a slab: its boundary's plan area times thickness_m.
 *   - an array: the instance count (arrayDistributor.js) times the volume of each part of its symbol.
 *   - an object: its symbol's parts times count_along x count_up.
 * Quantities are gross: openings are not cut out and junction overlaps are not deducted.
 *
 * Carbon is A1-A3 (cradle to gate) in kgCO2e. Biogenic carbon is reported beside it, never netted off.
 */

import { parsePath } from '../loader/loadPath.js';
import { buildProfileShape } from '../loader/loadProfile.js';
import { symbolParts } from '../loader/symbolParts.js';
import { offsetPolyline } from '../geometry/sweep.js';
import { usesStackedProfile, stackedSlabLayers, slabRegionPieces } from '../geometry/slabProfile.js';
import { courseRows } from '../geometry/courseBond.js';
import { topPlanes, topZ, insertTopBreaks } from '../geometry/wallTop.js';
import { computePathLength } from '../path/pathSampler.js';
import { computeInstanceCount } from '../array/arrayDistributor.js';
import { isAir } from '../materialFill.js';
import { readJsonOr } from '../editor/storageAdapter.js';

const EPS = 1e-9;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const lookup = (m, id) => (m instanceof Map ? m.get(id) : Array.isArray(m) ? m.find((x) => x?.id === id) : m?.[id]);

/** A factor in the given unit as per m3: per kg times the density, per m3 as it is, anything else (per m2) null. */
function perM3(factor, unit, density) {
  if (!isNum(factor)) return null;
  if (unit === 'kgCO2e/kg') return density === null ? null : factor * density;
  if (unit === 'kgCO2e/m3') return factor;
  return null;
}

/**
 * A material's factors per cubic metre.
 * Density: properties.density_kg_m3, else properties.carbon.density_kg_m3. Carbon (A1-A3, kgCO2e/m3): the hand-entered
 * properties.embodied_carbon_kgco2e_m3, else the CarbonBench snapshot (per kg times the density, per m3 as is, per m2
 * not convertible). Biogenic: carbon.biogenic_factor in carbon.biogenic_unit (carbon.unit when that is absent).
 * Air has no mass and no carbon.
 * @param {object|undefined} material
 * @returns {{ densityKgM3: number|null, carbonKgM3: number|null, biogenicKgM3: number|null }}
 */
export function materialFactors(material) {
  if (isAir(material)) return { densityKgM3: 0, carbonKgM3: 0, biogenicKgM3: 0 };
  const props = material?.properties ?? {};
  const c = props.carbon ?? {};
  const nonNeg = (v) => (isNum(v) && v >= 0 ? v : null);
  const densityKgM3 = nonNeg(props.density_kg_m3) ?? nonNeg(c.density_kg_m3);
  const carbonKgM3 = isNum(props.embodied_carbon_kgco2e_m3)
    ? props.embodied_carbon_kgco2e_m3
    : perM3(c.factor, c.unit, densityKgM3);
  const biogenicKgM3 = perM3(c.biogenic_factor, c.biogenic_unit ?? c.unit, densityKgM3);
  return { densityKgM3, carbonKgM3, biogenicKgM3 };
}

/** Area of a polygon in its own plane (shoelace), always positive. */
export function polygonArea(points) {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/**
 * Total length of the units of one course along a run of length L, as sweep.js lays them (repeatRunSpans): units
 * `depth` long every `pitchRun`, the first at `shift`, cut at both ends.
 */
export function unitRunLength(rep, L, shift = 0) {
  if (!rep.alongRun) return L;
  let total = 0;
  const k0 = Math.floor((0 - shift - rep.depth) / rep.pitchRun) + 1;
  for (let k = k0; ; k++) {
    const u0 = shift + k * rep.pitchRun;
    if (u0 >= L - EPS) break;
    const a = Math.max(u0, 0), b = Math.min(u0 + rep.depth, L);
    if (b - a > EPS) total += b - a;
  }
  return total;
}

/** The plan binormal of a segment (tangent x Z), or null for a vertical segment. */
function binormal(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy);
  return l > 1e-9 ? { x: dy / l, y: -dx / l } : null;
}

/**
 * The integral along the path of the height of a band from the path up to the sloping top, at profile x = `xMid`
 * across the wall (trapezoid rule on each leg, split at ridges and subdivided, so a top that dips below the path is
 * clipped at 0 closely).
 */
function heightIntegral(points, planes, xMid, bandTop) {
  const pts = insertTopBreaks(points, planes);
  // bounded planes only cut down (#222): with no unbounded plane the band keeps its profile height where none applies
  const cap = planes.some((p) => !p.boundary) ? Infinity : bandTop;
  const SUB = 16;
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const bn = binormal(a, b) ?? { x: 0, y: 0 };
    const seg = Math.hypot(b.x - a.x, b.y - a.y, (b.z ?? 0) - (a.z ?? 0));
    const h = (t) => {
      const x = a.x + (b.x - a.x) * t + bn.x * xMid, y = a.y + (b.y - a.y) * t + bn.y * xMid;
      const z = (a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * t;
      return Math.max(0, Math.min(topZ(planes, x, y) - z, cap));
    };
    for (let k = 0; k < SUB; k++) total += ((h(k / SUB) + h((k + 1) / SUB)) / 2) * (seg / SUB);
  }
  return total;
}

/** The lowest height of the top above the path along its centre line (sampled), for regions under a sloping top. */
function minTopAbovePath(points, planes) {
  let m = Infinity;
  const pts = insertTopBreaks(points, planes);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const z = (a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * t;
      m = Math.min(m, topZ(planes, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t) - z);
    }
  }
  return m;
}

/** Volume of one symbol part, m3, or null for a shape that is not a box or a cylinder. */
export function partVolume(part) {
  if (part.shape === 'box' && part.size_m) return Math.abs(part.size_m.x * part.size_m.y * part.size_m.z);
  if (part.shape === 'cylinder' && isNum(part.radius_m) && isNum(part.length_m)) return Math.PI * part.radius_m ** 2 * Math.abs(part.length_m);
  return null;
}

/**
 * Quantities of a bundle by material.
 *
 * @param {object} input
 * @param {object[]} [input.materials] - materials/library.json's `materials`
 * @param {object[]} [input.elements], [input.slabs], [input.arrays], [input.objects] - entity JSON
 * @param {object[]|Map<string,object>} [input.profiles], [input.paths], [input.symbols] - by id
 * @param {Array<{id:string, reason:string}>} [input.skipped] - entities already left out (eg files not found)
 * @returns {{ rows: Array<{ materialId: string, name: string, volumeM3: number, areaM2: number|null, massKg: number|null,
 *   carbonKg: number|null, biogenicKg: number|null }>, totals: { volumeM3: number, massKg: number, carbonKg: number,
 *   biogenicKg: number }, missing: { density: string[], carbon: string[], library: string[] },
 *   skipped: Array<{ id: string, reason: string }>, notes: string[] }}
 */
export function computeQuantities({ materials = [], elements = [], profiles = [], paths = [], slabs = [], arrays = [], objects = [], symbols = [], skipped: given = [] } = {}) {
  const acc = new Map();        // materialId -> { volumeM3, areaM2 }
  const skipped = [...given];
  const notes = [];
  const add = (materialId, volume, area = null) => {
    const id = materialId ?? 'mat-unset';
    const a = acc.get(id) ?? { volumeM3: 0, areaM2: null };
    a.volumeM3 += volume;
    if (area !== null) a.areaM2 = (a.areaM2 ?? 0) + area;
    acc.set(id, a);
  };
  const skip = (id, reason) => skipped.push({ id: id ?? '(no id)', reason });
  const pathPoints = (pathId) => {
    const p = lookup(paths, pathId);
    if (!p) return null;
    return parsePath(p);
  };

  for (const element of elements ?? []) {
    const id = element?.id;
    try {
      const parsed = pathPoints(element.path_id);
      if (!parsed) { skip(id, `path ${element.path_id} not found`); continue; }
      const profile = lookup(profiles, element.profile_id);
      if (!profile) { skip(id, `profile ${element.profile_id} not found`); continue; }
      if (parsed.points.length < 2) { skip(id, 'path has fewer than two points'); continue; }
      const points = offsetPolyline(parsed.points, element.start_offset ?? 0, element.end_offset ?? 0);
      const L = computePathLength(points);
      if (!(L > EPS)) { skip(id, 'path has no length'); continue; }
      const shapes = buildProfileShape(profile);
      const planes = topPlanes(element.top, parsed.points);
      const perpendicular = (element.sweep_mode ?? 'perpendicular') === 'perpendicular';
      const vertical = points.some((p, i) => i > 0 && !binormal(points[i - 1], p));
      for (const shape of shapes) {
        const area2d = polygonArea(shape.points);
        const layer = `${id} layer ${shape.layer}`;
        if (shape.repeat && perpendicular && !vertical) {
          if (planes.length) { skip(layer, 'a layer of units under a sloping top is not counted'); continue; }
          const rows = courseRows(shape);
          let run = 0;
          rows.forEach((_, r) => { run += unitRunLength(shape.repeat, L, r % 2 ? shape.repeat.stagger : 0); });
          add(shape.materialId, area2d * run);
        } else if (shape.width > 0) {
          if (planes.length && !vertical) {
            const xMid = (shape.points[0].x + shape.points[1].x) / 2;
            const face = heightIntegral(points, planes, xMid, Math.max(...shape.points.map((p) => p.y)));
            add(shape.materialId, shape.width * face, face);
          } else {
            const height = Math.max(...shape.points.map((p) => p.y)) - Math.min(...shape.points.map((p) => p.y));
            add(shape.materialId, area2d * L, height * L);
          }
        } else {
          if (planes.length && !vertical) {
            const top = Math.max(...shape.points.map((p) => p.y));
            if (top > minTopAbovePath(points, planes) + 1e-6) { skip(layer, 'a region cut by the sloping top is not counted'); continue; }
          }
          add(shape.materialId, area2d * L);
        }
      }
      if (!perpendicular) notes.push(`${id}: ${element.sweep_mode} sweep counted as profile area times path length`);
    } catch (err) {
      skip(id, err.message);
    }
  }

  for (const slab of slabs ?? []) {
    const id = slab?.id;
    try {
      const parsed = pathPoints(slab.boundary_path_id);
      if (!parsed) { skip(id, `boundary path ${slab.boundary_path_id} not found`); continue; }
      const pts = parsed.points.slice();
      if (pts.length > 1) {
        const a = pts[0], b = pts[pts.length - 1];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) pts.pop();
      }
      if (pts.length < 3) { skip(id, 'boundary has fewer than three points'); continue; }
      if (!(isNum(slab.thickness_m) && slab.thickness_m > 0)) { skip(id, 'no thickness_m'); continue; }
      const area = polygonArea(pts);
      if (!(area > EPS)) { skip(id, 'boundary encloses no area'); continue; }
      const slabProfile = slab.profile_id ? lookup(profiles, slab.profile_id) : null;
      if (slab.profile_id && !usesStackedProfile(slab, slabProfile)) notes.push(`${id}: profile ${slab.profile_id} is missing or not aligned to a face; counted as a plain slab`);
      if (usesStackedProfile(slab, slabProfile)) {
        // laid up from the profile: each band over the whole outline, each region piece as section area times length
        const layers = stackedSlabLayers(slab, slabProfile);
        for (const b of layers.bands) add(b.materialId ?? slab.material_id, area * (b.d1 - b.d0), area);
        const { pieces, warnings } = slabRegionPieces(slab, pts, slabProfile);
        for (const w of warnings) notes.push(w);
        for (const piece of pieces) {
          const len = Math.hypot(piece.end.x - piece.start.x, piece.end.y - piece.start.y);
          add(piece.materialId ?? slab.material_id, polygonArea(piece.section) * len);
        }
        continue;
      }
      add(slab.material_id, area * slab.thickness_m, area);
    } catch (err) {
      skip(id, err.message);
    }
  }

  const addParts = (id, symbol, overrides, count) => {
    for (const part of symbolParts(symbol, overrides ?? {})) {
      const v = partVolume(part);
      const name = part.name ? `part "${part.name}"` : 'a part';
      if (v === null) { skip(id, `${name} is a ${part.shape}, which is not counted`); continue; }
      if (!part.material_id) { skip(id, `${name} has no material`); continue; }
      add(part.material_id, v * count);
    }
  };

  for (const arrayDef of arrays ?? []) {
    const id = arrayDef?.id;
    try {
      const symbol = lookup(symbols, arrayDef.source_id);
      if (!symbol) { skip(id, `source ${arrayDef.source_id} is not a symbol in the bundle`); continue; }
      const parsed = pathPoints(arrayDef.path_id);
      if (!parsed) { skip(id, `path ${arrayDef.path_id} not found`); continue; }
      const length = parsed.points.length ? computePathLength(parsed.points) : 0;
      const count = computeInstanceCount(arrayDef, length);
      if (!(count > 0)) continue;
      addParts(id, symbol, {}, count);
    } catch (err) {
      skip(id, err.message);
    }
  }

  for (const object of objects ?? []) {
    const id = object?.id;
    try {
      const symbol = lookup(symbols, object.symbol_id);
      if (!symbol) { skip(id, `symbol ${object.symbol_id} not found`); continue; }
      const n = (v) => (Number.isInteger(v) && v > 0 ? v : 1);
      addParts(id, symbol, object.parameter_overrides, n(object.array?.count_along) * n(object.array?.count_up));
    } catch (err) {
      skip(id, err.message);
    }
  }

  const rows = [];
  const missing = { density: [], carbon: [], library: [] };
  const totals = { volumeM3: 0, massKg: 0, carbonKg: 0, biogenicKg: 0 };
  for (const [materialId, { volumeM3, areaM2 }] of acc) {
    const material = lookup(materials, materialId);
    if (!material) missing.library.push(materialId);
    const f = materialFactors(material);
    const times = (factor) => (factor === null ? null : factor * volumeM3);
    const row = {
      materialId,
      name: material?.name ?? materialId,
      volumeM3,
      areaM2,
      massKg: times(f.densityKgM3),
      carbonKg: times(f.carbonKgM3),
      biogenicKg: times(f.biogenicKgM3),
    };
    if (row.massKg === null) missing.density.push(materialId);
    if (row.carbonKg === null) missing.carbon.push(materialId);
    totals.volumeM3 += volumeM3;
    totals.massKg += row.massKg ?? 0;
    totals.carbonKg += row.carbonKg ?? 0;
    totals.biogenicKg += row.biogenicKg ?? 0;
    rows.push(row);
  }
  rows.sort((a, b) => (b.carbonKg ?? -Infinity) - (a.carbonKg ?? -Infinity) || b.volumeM3 - a.volumeM3);
  return { rows, totals, missing, skipped, notes };
}

/**
 * Read what computeQuantities needs through a storage adapter (or the editor's bundle store, so unsaved edits count):
 * model.json's elements, slabs, arrays and objects, the paths, profiles and symbols they name, and the material
 * library. A file that is not there is left out (the entity is listed as skipped); a file that cannot be read is too.
 * @param {{ readJson: (path: string) => Promise<object> }} adapter
 */
export async function readQuantityInputs(adapter) {
  const skipped = [];
  const read = async (path, id) => {
    try {
      const data = await readJsonOr(adapter, path, null);
      if (data === null && id) skipped.push({ id, reason: `${path} not found` });
      return data;
    } catch (err) {
      if (id) skipped.push({ id, reason: `${path} could not be read: ${err.message}` });
      return null;
    }
  };
  const model = (await read('model.json')) ?? {};
  const library = (await read('materials/library.json')) ?? {};
  const list = async (key, dir) => {
    const out = [];
    for (const id of Array.isArray(model[key]) ? model[key] : []) {
      if (typeof id !== 'string') continue;
      const data = await read(`${dir}/${id}.json`, id);
      if (data) out.push({ ...data, id: data.id ?? id });
    }
    return out;
  };
  const elements = await list('elements', 'elements');
  const slabs = await list('slabs', 'slabs');
  const arrays = await list('arrays', 'arrays');
  const objects = await list('objects', 'objects');

  const byId = async (ids, dir) => {
    const map = new Map();
    for (const id of new Set(ids.filter((x) => typeof x === 'string'))) {
      const data = await read(`${dir}/${id}.json`);
      if (data) map.set(id, data);
    }
    return map;
  };
  const paths = await byId([...elements.map((e) => e.path_id), ...slabs.map((s) => s.boundary_path_id), ...arrays.map((a) => a.path_id)], 'paths');
  const profiles = await byId([...elements.map((e) => e.profile_id), ...slabs.map((sl) => sl.profile_id)], 'profiles');
  const symbols = await byId([...arrays.map((a) => a.source_id), ...objects.map((o) => o.symbol_id)], 'symbols');
  return { materials: library.materials ?? [], elements, slabs, arrays, objects, paths, profiles, symbols, skipped };
}
