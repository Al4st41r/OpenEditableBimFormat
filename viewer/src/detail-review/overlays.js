/**
 * overlays.js
 *
 * Colour overlays for the detail review view: each overlay reads one classification field and colours every solid
 * by it, in both the 2D drawing and the 3D view. Pure: no DOM, no Three.js.
 *
 * Tags for a solid come from its material's `classification`, overridden field by field by the `tags` of the
 * profile assembly layer (a member) or the detail region it was drawn from.
 *
 * A solid with no classification at all has "no data" and is drawn hatched grey, so gaps in the tagging show.
 * For overlays where absence is meaningful (a layer that is not a barrier), a classified solid without the field is
 * "none" and drawn light grey.
 *
 * The "overlap" overlay is not a classification: it marks the regions that `oebf check` reports as region-overlap
 * (the same rule, aiRules.js regionOverlaps), so a reviewer sees where two regions cover the same area (#292, #119).
 */

import { regionOverlaps } from '../editor/aiRules.js';

export const NO_DATA = { key: 'no-data', label: 'No data', colour: null };
/** The colour of a solid that is classified but not part of the overlay. Views draw it faded. */
export const NONE_COLOUR = '#e4e4e4';

const PACKAGE_COLOURS = {
  groundworks: ['Groundworks', '#8c6d46'],
  concrete: ['Concrete', '#8a8f98'],
  'timber-frame': ['Timber frame', '#d9a441'],
  cladding: ['Cladding', '#4f8a8b'],
  interiors: ['Interiors', '#9b6fb0'],
  mep: ['MEP', '#d1495b'],
  other: ['Other', '#b0b0b0'],
};

const SHEARING_COLOURS = {
  site: ['Site', '#7f6a4f'],
  structure: ['Structure', '#3b6ea8'],
  skin: ['Skin', '#4f8a8b'],
  services: ['Services', '#d1495b'],
  'space-plan': ['Space plan', '#d9a441'],
  stuff: ['Stuff', '#9b6fb0'],
};

/** CI/SfB table 1, by the first digit of the element code. */
// Group titles as CI/SfB Table 1 (1976) words them; see docs/sfb-codes.md.
export const SFB_GROUPS = {
  1: ['(1-) Ground, substructure', '#8c6d46'],
  2: ['(2-) Primary elements, carcass', '#3b6ea8'],
  3: ['(3-) Secondary elements, completion', '#4f8a8b'],
  4: ['(4-) Finishes', '#d9a441'],
  5: ['(5-) Services, mainly piped and ducted', '#d1495b'],
  6: ['(6-) Services, mainly electrical', '#e07a3f'],
  7: ['(7-) Fittings', '#9b6fb0'],
  8: ['(8-) Loose furniture, equipment', '#b07a8c'],
  9: ['(9-) External, other elements', '#7a9a50'],
};

const BARRIER_ORDER = ['water', 'air', 'vapour', 'breathable'];
const BARRIER_COLOURS = { water: '#1f77b4', air: '#2ca02c', vapour: '#9467bd', breathable: '#17becf' };

const FIRE_COLOURS = {
  firestop: ['Firestop', '#d62728'],
  'cavity-barrier': ['Cavity barrier', '#ff7f0e'],
  'fire-rated': ['Fire-rated material', '#e6b800'],
};

/**
 * Carbon, in kgCO2e (A1-A3), from a material's `properties.carbon` snapshot (copied from CarbonBench).
 * @returns {{ perKg: number|null, perM3: number|null }} null when it cannot be worked out (no factor, a per-m2 factor,
 *   or no density)
 */
export function carbonValues(material) {
  const c = material?.properties?.carbon;
  if (!c || typeof c.factor !== 'number') return { perKg: null, perM3: null };
  const d = typeof c.density_kg_m3 === 'number' && c.density_kg_m3 > 0 ? c.density_kg_m3 : null;
  if (c.unit === 'kgCO2e/kg') return { perKg: c.factor, perM3: d ? c.factor * d : (c.density_kg_m3 === 0 ? 0 : null) };
  if (c.unit === 'kgCO2e/m3') return { perKg: d ? c.factor / d : null, perM3: c.factor };
  return { perKg: null, perM3: null };
}

/** Bins and a sequential palette (light to dark) for the carbon overlay. Fixed, so details are comparable. */
export const CARBON_BINS = {
  kg: { unit: 'kgCO2e/kg', edges: [0.2, 0.5, 1, 2, 5] },
  m3: { unit: 'kgCO2e/m3', edges: [50, 150, 400, 1000, 3000] },
};
const CARBON_COLOURS = ['#ffffb2', '#fed976', '#feb24c', '#fd8d3c', '#f03b20', '#bd0026'];

function carbonBin(value, edges) {
  let i = 0;
  while (i < edges.length && value >= edges[i]) i += 1;
  const fmt = (n) => String(n);
  const label = i === 0 ? `under ${fmt(edges[0])}` : i === edges.length ? `${fmt(edges.at(-1))} or more` : `${fmt(edges[i - 1])} to ${fmt(edges[i])}`;
  return { key: `bin-${i}`, label, colour: CARBON_COLOURS[i], order: i };
}

/** Dark (first) to light (last) ramp for the construction sequence, as RGB stops. */
const SEQUENCE_RAMP = [[8, 48, 107], [33, 113, 181], [107, 174, 214], [189, 215, 231], [222, 235, 247]];

/** A colour along the ramp, t from 0 (first, darkest) to 1 (last, lightest). */
export function sequenceColour(t) {
  const x = Math.min(Math.max(t, 0), 1) * (SEQUENCE_RAMP.length - 1);
  const i = Math.min(Math.floor(x), SEQUENCE_RAMP.length - 2);
  const f = x - i;
  const c = SEQUENCE_RAMP[i].map((v, k) => Math.round(v + (SEQUENCE_RAMP[i + 1][k] - v) * f));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** @type {Array<{ id: string, label: string, absentMeansNone: boolean, valueOf: (tags: object, ctx: { material?: object, options?: object }) => ({ key: string, label: string, colour: string }|null) }>} */
export const OVERLAYS = [
  {
    id: 'package',
    label: 'Subcontractor packages',
    absentMeansNone: false,
    valueOf(tags) {
      const e = PACKAGE_COLOURS[tags.package];
      return e ? { key: tags.package, label: e[0], colour: e[1] } : null;
    },
  },
  {
    id: 'barrier',
    label: 'Waterproofing and air barriers',
    absentMeansNone: true,
    valueOf(tags) {
      const list = BARRIER_ORDER.filter((b) => tags.barrier?.includes(b));
      if (!list.length) return null;
      return { key: list.join('+'), label: list.map((b) => b[0].toUpperCase() + b.slice(1)).join(' + '), colour: BARRIER_COLOURS[list[0]] };
    },
  },
  {
    id: 'fire',
    label: 'Fire strategy',
    absentMeansNone: true,
    valueOf(tags) {
      const e = FIRE_COLOURS[tags.fire_role];
      return e ? { key: tags.fire_role, label: e[0], colour: e[1] } : null;
    },
  },
  {
    id: 'shearing',
    label: 'Shearing layers',
    absentMeansNone: false,
    valueOf(tags) {
      const e = SHEARING_COLOURS[tags.shearing_layer];
      return e ? { key: tags.shearing_layer, label: e[0], colour: e[1], order: Object.keys(SHEARING_COLOURS).indexOf(tags.shearing_layer) } : null;
    },
  },
  {
    id: 'sfb',
    label: 'SfB elements',
    absentMeansNone: false,
    // grouped by the first digit of the code, so the legend stays short; the code itself is in the side panel
    valueOf(tags) {
      const m = /^\((\d)/.exec(tags.sfb ?? '');
      const e = m && SFB_GROUPS[m[1]];
      return e ? { key: `sfb-${m[1]}`, label: e[0], colour: e[1], order: Number(m[1]) } : null;
    },
  },
  {
    id: 'sequence',
    label: 'Construction sequence',
    absentMeansNone: false,
    // Colours depend on the other steps in the detail (first is darkest, last lightest), so they are set afterwards.
    assignColours(entries) {
      const n = entries.length;
      entries.forEach((e, i) => {
        e.colour = sequenceColour(n === 1 ? 0 : i / (n - 1));
        e.label = `Step ${e.order}${n > 1 && i === 0 ? ' (first)' : ''}${n > 1 && i === n - 1 ? ' (last)' : ''}`;
      });
    },
    valueOf(tags) {
      return Number.isInteger(tags.sequence) ? { key: `step-${tags.sequence}`, label: `Step ${tags.sequence}`, colour: null, order: tags.sequence } : null;
    },
  },
  {
    id: 'carbon',
    label: 'Carbon (A1-A3, CarbonBench)',
    absentMeansNone: false,
    needsClassification: false, // reads the material's carbon snapshot, not its tags
    options: { unit: ['kg', 'm3'] },
    valueOf(tags, { material, options } = {}) {
      const unit = options?.unit === 'm3' ? 'm3' : 'kg';
      const v = carbonValues(material)[unit === 'm3' ? 'perM3' : 'perKg'];
      if (v === null) return null;
      const bin = carbonBin(v, CARBON_BINS[unit].edges);
      return { ...bin, label: `${bin.label} ${CARBON_BINS[unit].unit}` };
    },
  },
  {
    id: 'overlap',
    label: 'Overlapping regions (oebf check)',
    absentMeansNone: true,
    needsClassification: false, // reads the detail's region geometry, not tags
    valueOf(tags, { prism, detail, materials } = {}) {
      if (prism?.kind !== 'region' || !Number.isInteger(prism.regionIndex)) return null;
      return overlappingRegions(detail, materials).has(prism.regionIndex)
        ? { key: 'overlap', label: 'Overlaps another region (region-overlap)', colour: '#d62728' }
        : null;
    },
  },
];

const _overlapCache = new WeakMap();

/**
 * The indices of the regions of a detail that overlap another region, by the region-overlap design rule (parameters at
 * their defaults; membrane regions, a region wholly inside another and regions of different priority are exempt).
 * Cached per detail object. @returns {Set<number>}
 */
export function overlappingRegions(detail, materials) {
  if (!detail || typeof detail !== 'object') return new Set();
  const hit = _overlapCache.get(detail);
  if (hit && hit.materials === materials) return hit.set;
  const entries = materials instanceof Map ? [...materials.entries()] : Object.entries(materials ?? {});
  const membranes = new Set(entries.filter(([, m]) => m?.category === 'membrane').map(([id]) => id));
  const set = new Set();
  try {
    for (const { i, j } of regionOverlaps(detail, membranes)) { set.add(i); set.add(j); }
  } catch { /* a region that cannot be read: the validator reports it */ }
  _overlapCache.set(detail, { materials, set });
  return set;
}

export const overlayById = (id) => OVERLAYS.find((o) => o.id === id) ?? null;

const lookup = (m, id) => (m instanceof Map ? m.get(id) : m?.[id]);

/**
 * The merged tags for one solid, and whether any classification exists for it.
 * @param {object} prism - from buildAxoModel
 * @param {{ materials?: Map<string, object>, profiles?: Map<string, object>, detail?: object }} ctx
 * @returns {{ tags: object, classified: boolean }}
 */
export function tagsOf(prism, { materials, profiles, detail } = {}) {
  const base = lookup(materials, prism.materialId)?.classification;
  let override;
  if (prism.kind === 'member') override = lookup(profiles, prism.profileId)?.assembly?.[prism.layer]?.tags;
  else if (Number.isInteger(prism.regionIndex)) override = detail?.geometry?.regions?.[prism.regionIndex]?.tags;
  return { tags: { ...(base ?? {}), ...(override ?? {}) }, classified: base !== undefined || override !== undefined };
}

/** The overlay value for one solid: an entry, NONE, or NO_DATA. */
export function valueFor(overlay, prism, ctx, options) {
  const { tags, classified } = tagsOf(prism, ctx);
  if (!classified && overlay.needsClassification !== false) return NO_DATA;
  const v = overlay.valueOf(tags, { material: lookup(ctx?.materials, prism.materialId), options, prism, detail: ctx?.detail, materials: ctx?.materials });
  if (v) return v;
  return overlay.absentMeansNone ? { key: 'none', label: 'None', colour: NONE_COLOUR } : NO_DATA;
}

/**
 * Colours and a legend for a model.
 * @returns {{ colours: Map<string, string|null>, legend: Array<{ key, label, colour, count }>, noData: number }}
 *   colours: solid id -> colour, or null for no data
 */
export function applyOverlay(overlayId, model, ctx, options) {
  const overlay = overlayById(overlayId);
  const colours = new Map();
  if (!overlay) return { colours, legend: [], noData: 0 };
  const counts = new Map();
  const values = new Map();
  for (const p of model.prisms) {
    const v = valueFor(overlay, p, ctx, options);
    values.set(p.id, v.key);
    const e = counts.get(v.key) ?? { ...v, count: 0 };
    e.count += 1;
    counts.set(v.key, e);
  }
  // A scale overlay colours by rank among the values this detail uses, so the gradient always spans first to last.
  if (overlay.assignColours) overlay.assignColours([...counts.values()].filter((e) => e.order !== undefined).sort((a, b) => a.order - b.order));
  for (const p of model.prisms) colours.set(p.id, counts.get(values.get(p.id)).colour);
  // No data last, then "none", and otherwise by bin order (a scale) or by label.
  const rank = (e) => (e.key === 'no-data' ? 2 : e.key === 'none' ? 1 : 0);
  const legend = [...counts.values()].sort((a, b) => rank(a) - rank(b) || (a.order ?? 0) - (b.order ?? 0) || a.label.localeCompare(b.label));
  return { colours, legend, noData: counts.get('no-data')?.count ?? 0 };
}
