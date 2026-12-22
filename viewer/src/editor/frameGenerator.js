/**
 * frameGenerator.js — parametric grid frame generator (#104).
 *
 * Pure functions, no DOM and no Three.js: from a small set of parameters (bay widths each way, storey heights,
 * column, beam, floor and roof sizes) build every entity of a column-and-beam frame on a rectangular grid:
 *
 *   - one Grid (numbered axes run north-south, lettered axes run east-west) with an elevation per level;
 *   - a storey Group per level (reusing an existing storey at the same height);
 *   - columns at every intersection on every storey, modelled as short wall sweeps as in the NMB example
 *     (a horizontal path as long as the column's width, a wall profile as wide as its depth, and an element
 *     `top` that sets its height);
 *   - beams along every grid line between adjacent intersections at every level above the ground;
 *   - a floor slab at every level (the ground slab is optional) and a flat roof slab on the top level;
 *   - a butt junction at the head of every column, located on the grid, joining it to the beams it carries;
 *   - a frame Group (IfcElementAssembly) that lists every element and slab and keeps the parameters in
 *     properties.generator, so the frame can be regenerated later.
 *
 * Levels: level 0 is at z = 0; level k is at the sum of the first k storey heights; the last level is the roof.
 * A slab's top face is at its level, so a beam's underside is at z_k - slab thickness - beam depth, and a
 * column runs from its storey's level up to the underside of the beams above it.
 *
 * Only a flat roof is supported: any other roof type is treated as flat (normaliseFrameParams sets 'flat').
 *
 * Materials are not written: material ids are passed in and must exist in the bundle's library.
 */

import { schemaId } from '../schemaId.js';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export const FRAME_LIMITS = {
  maxBays: 20, maxStoreys: 20, minSpacing: 0.5, maxSpacing: 30, minHeight: 2, maxHeight: 10, minSize: 0.05, maxSize: 2,
};

export const DEFAULT_FRAME_PARAMS = {
  prefix: 'frame',
  origin: { x: 0, y: 0 },
  baysX: [6, 6, 6],          // bay widths along x (between the numbered axes)
  baysY: [6, 6],             // bay widths along y (between the lettered axes)
  storeyHeights: [3.5, 3.5], // floor-to-floor heights from level 0; the roof level is their sum
  column: { width_m: 0.3, depth_m: 0.3, material_id: 'mat-unset' },  // width along x, depth along y
  beam:   { width_m: 0.2, depth_m: 0.4, material_id: 'mat-unset' },
  floor:  { thickness_m: 0.2, material_id: 'mat-unset', ground_slab: true },
  roof:   { type: 'flat', thickness_m: 0.25, material_id: 'mat-unset' },
  junctions: true,
};

/** The least clear height a column keeps under its beams; storey heights are raised to keep it. */
const MIN_COLUMN_CLEAR_M = 0.5;

// ── Small helpers ────────────────────────────────────────────────────────────

const r6 = (v) => { const n = Math.round(v * 1e6) / 1e6; return Object.is(n, -0) ? 0 : n; };
const mm = (v) => { const n = Math.round(v * 1000) / 1000; return Object.is(n, -0) ? 0 : n; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pt = (x, y, z) => ({ x: r6(x), y: r6(y), z: r6(z) });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A finite number from a number or numeric string, else the fallback. */
function num(v, fallback) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

function str(v, fallback) {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : fallback;
}

function bool(v, fallback) {
  return typeof v === 'boolean' ? v : fallback;
}

/** A prefix that fits the id pattern: lower case, other characters become hyphens. */
function cleanPrefix(v) {
  const s = String(v ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return ID_PATTERN.test(s) ? s : DEFAULT_FRAME_PARAMS.prefix;
}

function cleanList(v, defaults, lo, hi, maxCount) {
  if (!Array.isArray(v) || v.length === 0) return [...defaults];
  return v.slice(0, maxCount).map((x, i) => mm(clamp(num(x, defaults[i] ?? defaults[0]), lo, hi)));
}

const cumulative = (start, widths) => widths.reduce((acc, w) => { acc.push(acc.at(-1) + w); return acc; }, [start]);

// ── Public helpers ───────────────────────────────────────────────────────────

/** `count` copies of `spacing`. */
export function uniformBays(count, spacing) {
  const n = Math.max(0, Math.floor(num(count, 0)));
  return Array.from({ length: n }, () => spacing);
}

/**
 * Parameters merged over DEFAULT_FRAME_PARAMS, with counts and sizes clamped to FRAME_LIMITS, numbers rounded to
 * 1 mm and bad values replaced by the defaults. Never throws; returns a new object.
 *
 * Each storey height is raised, if need be, so that its columns keep at least MIN_COLUMN_CLEAR_M under the slab
 * and beams above. Any roof type other than 'flat' becomes 'flat' (the only one supported).
 */
export function normaliseFrameParams(params) {
  const p = isObj(params) ? params : {};
  const D = DEFAULT_FRAME_PARAMS;
  const L = FRAME_LIMITS;
  const size = (v, d) => mm(clamp(num(v, d), L.minSize, L.maxSize));
  const sub = (k) => (isObj(p[k]) ? p[k] : {});

  const column = {
    width_m: size(sub('column').width_m, D.column.width_m),
    depth_m: size(sub('column').depth_m, D.column.depth_m),
    material_id: str(sub('column').material_id, D.column.material_id),
  };
  const beam = {
    width_m: size(sub('beam').width_m, D.beam.width_m),
    depth_m: size(sub('beam').depth_m, D.beam.depth_m),
    material_id: str(sub('beam').material_id, D.beam.material_id),
  };
  const floor = {
    thickness_m: size(sub('floor').thickness_m, D.floor.thickness_m),
    material_id: str(sub('floor').material_id, D.floor.material_id),
    ground_slab: bool(sub('floor').ground_slab, D.floor.ground_slab),
  };
  const roof = {
    type: 'flat',
    thickness_m: size(sub('roof').thickness_m, D.roof.thickness_m),
    material_id: str(sub('roof').material_id, D.roof.material_id),
  };

  const storeyHeights = cleanList(p.storeyHeights, D.storeyHeights, L.minHeight, L.maxHeight, L.maxStoreys);
  const n = storeyHeights.length;
  for (let k = 0; k < n; k++) {
    const above = (k + 1 === n ? roof.thickness_m : floor.thickness_m) + beam.depth_m;
    storeyHeights[k] = mm(Math.max(storeyHeights[k], above + MIN_COLUMN_CLEAR_M));
  }

  const origin = sub('origin');
  return {
    prefix: cleanPrefix(p.prefix ?? D.prefix),
    origin: { x: mm(num(origin.x, D.origin.x)), y: mm(num(origin.y, D.origin.y)) },
    baysX: cleanList(p.baysX, D.baysX, L.minSpacing, L.maxSpacing, L.maxBays),
    baysY: cleanList(p.baysY, D.baysY, L.minSpacing, L.maxSpacing, L.maxBays),
    storeyHeights,
    column, beam, floor, roof,
    junctions: bool(p.junctions, D.junctions),
  };
}

/** Bijective base-24 letters without I and O: A..Z, then AA, AB, ... */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function letterName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / LETTERS.length)) s = LETTERS[(n - 1) % LETTERS.length] + s;
  return s;
}

/** Axis ids for nx bays along x (nx + 1 numbered axes) and ny bays along y (ny + 1 lettered axes). */
export function axisIds(nx, ny) {
  return {
    numbers: Array.from({ length: nx + 1 }, (_, i) => String(i + 1)),
    letters: Array.from({ length: ny + 1 }, (_, i) => letterName(i)),
  };
}

/** Levels 0..n: [{ index, z_m, isRoof }]; the last is the roof. */
export function frameLevels(params) {
  const p = normaliseFrameParams(params);
  const zs = cumulative(0, p.storeyHeights);
  return zs.map((z, index) => ({ index, z_m: mm(z), isRoof: index === zs.length - 1 }));
}

// ── Shared layout (used by frameBoxes and buildFrame so they always agree) ───

function layout(params) {
  const p = normaliseFrameParams(params);
  const levels = frameLevels(p);
  const n = levels.length - 1;
  const xs = cumulative(p.origin.x, p.baysX).map(r6);
  const ys = cumulative(p.origin.y, p.baysY).map(r6);
  const { numbers, letters } = axisIds(p.baysX.length, p.baysY.length);

  /** Thickness of the slab at level k (0 when there is none). */
  const slabThickness = (k) => {
    if (k === n) return p.roof.thickness_m;
    if (k === 0) return p.floor.ground_slab ? p.floor.thickness_m : 0;
    return p.floor.thickness_m;
  };
  const hasSlab = (k) => slabThickness(k) > 0;
  /** Underside of the beams at level k >= 1. */
  const beamBottom = (k) => levels[k].z_m - slabThickness(k) - p.beam.depth_m;
  const columnTop = (k) => beamBottom(k + 1);   // a storey-k column stops under the beams of level k + 1
  const overhang = Math.max(p.column.width_m, p.column.depth_m) / 2;
  const extent = { x0: xs[0] - overhang, x1: xs.at(-1) + overhang, y0: ys[0] - overhang, y1: ys.at(-1) + overhang };

  const columns = [];
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < xs.length; i++) {
      for (let j = 0; j < ys.length; j++) {
        columns.push({ k, i, j, x: xs[i], y: ys[j], base: levels[k].z_m, top: columnTop(k) });
      }
    }
  }

  // Beams on the lettered lines (running along x) and on the numbered lines (running along y).
  const beams = [];
  for (let k = 1; k <= n; k++) {
    const z = beamBottom(k);
    for (let j = 0; j < ys.length; j++) {
      for (let i = 0; i + 1 < xs.length; i++) {
        beams.push({ k, along: 'x', line: j, from: i, to: i + 1, a: { x: xs[i], y: ys[j] }, b: { x: xs[i + 1], y: ys[j] }, z });
      }
    }
    for (let i = 0; i < xs.length; i++) {
      for (let j = 0; j + 1 < ys.length; j++) {
        beams.push({ k, along: 'y', line: i, from: j, to: j + 1, a: { x: xs[i], y: ys[j] }, b: { x: xs[i], y: ys[j + 1] }, z });
      }
    }
  }

  const slabs = levels.filter((l) => hasSlab(l.index)).map((l) => ({ k: l.index, isRoof: l.isRoof, top: l.z_m, thickness: slabThickness(l.index) }));

  return { p, levels, n, xs, ys, numbers, letters, slabThickness, columns, beams, slabs, extent };
}

/** Axis-aligned boxes for a cheap live preview, matching what buildFrame writes. */
export function frameBoxes(params) {
  const { p, columns, beams, slabs, extent } = layout(params);
  const out = [];
  const cw = p.column.width_m / 2;
  const cd = p.column.depth_m / 2;
  for (const c of columns) {
    out.push({ kind: 'column', min: pt(c.x - cw, c.y - cd, c.base), max: pt(c.x + cw, c.y + cd, c.top) });
  }
  const bw = p.beam.width_m / 2;
  for (const b of beams) {
    const minX = Math.min(b.a.x, b.b.x); const maxX = Math.max(b.a.x, b.b.x);
    const minY = Math.min(b.a.y, b.b.y); const maxY = Math.max(b.a.y, b.b.y);
    out.push(b.along === 'x'
      ? { kind: 'beam', min: pt(minX, minY - bw, b.z), max: pt(maxX, maxY + bw, b.z + p.beam.depth_m) }
      : { kind: 'beam', min: pt(minX - bw, minY, b.z), max: pt(maxX + bw, maxY, b.z + p.beam.depth_m) });
  }
  for (const s of slabs) {
    out.push({ kind: s.isRoof ? 'roof' : 'slab', min: pt(extent.x0, extent.y0, s.top - s.thickness), max: pt(extent.x1, extent.y1, s.top) });
  }
  return out;
}

// ── Ids ──────────────────────────────────────────────────────────────────────

const levelTag = (k, n) => (k === n ? 'roof' : `l${k}`);

/** Would an id made with this prefix collide with an existing one? Matches the shapes of every id buildFrame makes. */
function prefixTaken(prefix, ids) {
  const exact = new Set([`grid-${prefix}`, `group-${prefix}`, `profile-${prefix}-column`, `profile-${prefix}-beam`]);
  const starts = [`element-${prefix}-col-`, `element-${prefix}-beam-`, `path-${prefix}-col-`, `path-${prefix}-beam-`, `path-${prefix}-slab-`];
  const levelled = new RegExp(`^(slab|storey)-${prefix.replace(/[-]/g, '\\-')}-(l\\d+|roof)$`);
  const junction = new RegExp(`^junction-${prefix.replace(/[-]/g, '\\-')}-\\d+[a-z]+-l\\d+$`);
  for (const id of ids) {
    if (exact.has(id) || starts.some((s) => id.startsWith(s)) || levelled.test(id) || junction.test(id)) return true;
  }
  return false;
}

/** `base`, or base-2, base-3, ... so that no id buildFrame would make with it is in existingIds. */
export function uniquePrefix(base, existingIds) {
  const root = cleanPrefix(base);
  const ids = [...(existingIds ?? [])];
  if (!prefixTaken(root, ids)) return root;
  for (let i = 2; ; i++) {
    const candidate = `${root}-${i}`;
    if (!prefixTaken(candidate, ids)) return candidate;
  }
}

// ── SVG ──────────────────────────────────────────────────────────────────────

/** A one-layer section drawing in the format of the example profiles (metres, origin marked in red). */
function profileSvg(width, height, name, colour) {
  const f = (v) => v.toFixed(3);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     viewBox="0 0 ${f(width)} ${f(height)}"
     width="${Math.round(width * 1000)}mm" height="${Math.round(height * 1000)}mm">
  <!-- ${name}: 0-${Math.round(width * 1000)} mm -->
  <rect x="0.000" y="0" width="${f(width)}" height="${f(height)}" fill="${colour}" stroke="#888" stroke-width="0.002"/>
  <circle cx="${f(width / 2)}" cy="0" r="0.005" fill="red"/>
  <line x1="${f(width / 2)}" y1="-0.020" x2="${f(width / 2)}" y2="0.020" stroke="red" stroke-width="0.002"/>
</svg>
`;
}

// ── buildFrame ───────────────────────────────────────────────────────────────

/**
 * Every entity and file of the frame.
 *
 * @param {object} params - frame parameters (normalised here)
 * @param {{ existingIds?: Iterable<string>, existingStoreys?: Array<{id: string, name?: string, z_m: number}> }} [ctx]
 * @throws {Error} when an id it would create is already in ctx.existingIds
 */
export function buildFrame(params, ctx = {}) {
  const L = layout(params);
  const { p, levels, n, xs, ys, numbers, letters, slabThickness, extent } = L;
  const P = p.prefix;
  const tag = (k) => levelTag(k, n);
  const lc = (s) => s.toLowerCase();

  // Storeys: reuse one already at this height, else a new one.
  const existing = (ctx.existingStoreys ?? []).filter((s) => s && typeof s.id === 'string' && Number.isFinite(s.z_m));
  const storeys = levels.map((l) => {
    const hit = existing.find((s) => Math.abs(s.z_m - l.z_m) <= 0.001);
    if (hit) return { id: hit.id, name: hit.name ?? hit.id, z_m: hit.z_m, isNew: false };
    return { id: `storey-${P}-${tag(l.index)}`, name: l.isRoof ? 'Roof' : `Level ${l.index}`, z_m: l.z_m, isNew: true };
  });
  const storeyId = (k) => storeys[k].id;
  const levelName = (k) => storeys[k].name;

  const gridId = `grid-${P}`;
  const grid = {
    $schema: schemaId('grid'), id: gridId, type: 'Grid',
    description: `Grid frame: ${p.baysX.length} x ${p.baysY.length} bays, ${n} storeys`,
    ifc_type: 'IfcGrid',
    axes: [
      ...numbers.map((id, i) => ({ id, direction: 'y', offset_m: xs[i] })),
      ...letters.map((id, j) => ({ id, direction: 'x', offset_m: ys[j] })),
    ],
    elevations: levels.map((l) => ({ id: storeyId(l.index), z_m: l.z_m, description: levelName(l.index) })),
  };

  const storeyGroups = storeys.filter((s) => s.isNew).map((s) => ({
    $schema: schemaId('group'), id: s.id, type: 'Group', ifc_type: 'IfcBuildingStorey', name: s.name, z_m: s.z_m, description: s.name,
  }));

  // Profiles
  const columnHeights = L.columns.map((c) => r6(c.top - c.base));
  const columnProfileId = `profile-${P}-column`;
  const beamProfileId = `profile-${P}-beam`;
  const columnLimit = r6(Math.max(...columnHeights));
  const profiles = [
    {
      $schema: schemaId('profile'), id: columnProfileId, type: 'Profile',
      description: `Grid frame column, ${Math.round(p.column.width_m * 1000)} x ${Math.round(p.column.depth_m * 1000)} mm`,
      svg_file: `profiles/${columnProfileId}.svg`,
      width: p.column.depth_m, height: null, origin: { x: r6(p.column.depth_m / 2), y: 0 }, alignment: 'center',
      profile_type: 'wall', height_limit_m: columnLimit,
      assembly: [{ layer: 1, name: 'Column', material_id: p.column.material_id, thickness: p.column.depth_m, function: 'structure', type: 'band' }],
    },
    {
      $schema: schemaId('profile'), id: beamProfileId, type: 'Profile',
      description: `Grid frame beam, ${Math.round(p.beam.width_m * 1000)} x ${Math.round(p.beam.depth_m * 1000)} mm`,
      svg_file: `profiles/${beamProfileId}.svg`,
      width: p.beam.width_m, height: null, origin: { x: r6(p.beam.width_m / 2), y: 0 }, alignment: 'center',
      profile_type: 'wall', height_limit_m: p.beam.depth_m,
      assembly: [{ layer: 1, name: 'Beam', material_id: p.beam.material_id, thickness: p.beam.width_m, function: 'structure', type: 'band' }],
    },
  ];
  const svgs = [
    { path: `profiles/${columnProfileId}.svg`, text: profileSvg(p.column.depth_m, columnLimit, 'Column', '#6e8ec8') },
    { path: `profiles/${beamProfileId}.svg`, text: profileSvg(p.beam.width_m, p.beam.depth_m, 'Beam', '#6e8ec8') },
  ];

  const paths = [];
  const elements = [];
  const slabs = [];
  const junctions = [];

  // Columns
  const columnAt = new Map();   // `${k}:${i}:${j}` -> element id
  const cw = p.column.width_m / 2;
  for (const c of L.columns) {
    const key = `${numbers[c.i]}${lc(letters[c.j])}-l${c.k}`;
    const pathId = `path-${P}-col-${key}`;
    const id = `element-${P}-col-${key}`;
    const label = `Column ${numbers[c.i]}${letters[c.j]}, ${levelName(c.k)}`;
    const h = r6(c.top - c.base);
    paths.push({
      $schema: schemaId('path'), id: pathId, type: 'Path', description: label, closed: false,
      segments: [{ type: 'line', start: pt(c.x - cw, c.y, c.base), end: pt(c.x + cw, c.y, c.base) }],
      tags: ['frame', 'column'],
    });
    elements.push({
      $schema: schemaId('element'), id, type: 'Element', description: label, ifc_type: 'IfcColumn',
      path_id: pathId, profile_id: columnProfileId, sweep_mode: 'perpendicular', cap_start: 'flat', cap_end: 'flat',
      top: { type: 'plane', height_at_start_m: h, height_at_end_m: h },
      parent_group_id: storeyId(c.k), properties: { load_bearing: true },
    });
    columnAt.set(`${c.k}:${c.i}:${c.j}`, id);
  }

  // Beams
  const beamsAt = new Map();    // `${k}:${i}:${j}` -> [beam ids touching that intersection]
  const touch = (k, i, j, id) => { const key = `${k}:${i}:${j}`; if (!beamsAt.has(key)) beamsAt.set(key, []); beamsAt.get(key).push(id); };
  for (const b of L.beams) {
    const key = b.along === 'x'
      ? `${lc(letters[b.line])}-${numbers[b.from]}-${numbers[b.to]}-l${b.k}`
      : `${numbers[b.line]}-${lc(letters[b.from])}-${lc(letters[b.to])}-l${b.k}`;
    const label = b.along === 'x'
      ? `Beam on ${letters[b.line]}, ${numbers[b.from]} to ${numbers[b.to]}, ${levelName(b.k)}`
      : `Beam on ${numbers[b.line]}, ${letters[b.from]} to ${letters[b.to]}, ${levelName(b.k)}`;
    const pathId = `path-${P}-beam-${key}`;
    const id = `element-${P}-beam-${key}`;
    paths.push({
      $schema: schemaId('path'), id: pathId, type: 'Path', description: label, closed: false,
      segments: [{ type: 'line', start: pt(b.a.x, b.a.y, b.z), end: pt(b.b.x, b.b.y, b.z) }],
      tags: ['frame', 'beam'],
    });
    elements.push({
      $schema: schemaId('element'), id, type: 'Element', description: label, ifc_type: 'IfcBeam',
      path_id: pathId, profile_id: beamProfileId, sweep_mode: 'perpendicular', cap_start: 'flat', cap_end: 'flat',
      parent_group_id: storeyId(b.k), properties: { load_bearing: true },
    });
    if (b.along === 'x') { touch(b.k, b.from, b.line, id); touch(b.k, b.to, b.line, id); }
    else { touch(b.k, b.line, b.from, id); touch(b.k, b.line, b.to, id); }
  }

  // Slabs
  for (const s of L.slabs) {
    const t = tag(s.k);
    const pathId = `path-${P}-slab-${t}`;
    const id = `slab-${P}-${t}`;
    const z = s.top;
    const corners = [pt(extent.x0, extent.y0, z), pt(extent.x1, extent.y0, z), pt(extent.x1, extent.y1, z), pt(extent.x0, extent.y1, z)];
    const label = s.isRoof ? 'Roof slab' : `Floor slab, ${levelName(s.k)}`;
    paths.push({
      $schema: schemaId('path'), id: pathId, type: 'Path', description: `${label} boundary`, closed: true,
      segments: corners.map((c, i) => ({ type: 'line', start: c, end: corners[(i + 1) % 4] })),
      tags: ['frame', s.isRoof ? 'roof' : 'slab'],
    });
    slabs.push({
      $schema: schemaId('slab'), id, type: 'Slab', description: label, ifc_type: s.isRoof ? 'IfcRoof' : 'IfcSlab',
      boundary_path_id: pathId, thickness_m: s.thickness,
      material_id: s.isRoof ? p.roof.material_id : p.floor.material_id,
      function: 'structure', elevation_m: z, parent_group_id: storeyId(s.k),
      properties: { load_bearing: true }, tags: ['frame', s.isRoof ? 'roof' : 'slab'],
    });
  }

  // Junctions at the head of every column
  if (p.junctions) {
    for (let k = 1; k <= n; k++) {
      for (let i = 0; i < xs.length; i++) {
        for (let j = 0; j < ys.length; j++) {
          const col = columnAt.get(`${k - 1}:${i}:${j}`);
          const els = [col, ...(beamsAt.get(`${k}:${i}:${j}`) ?? [])].filter(Boolean);
          if (els.length < 2) continue;
          junctions.push({
            $schema: schemaId('junction'), id: `junction-${P}-${numbers[i]}${lc(letters[j])}-l${k}`, type: 'Junction',
            description: `Column ${numbers[i]}${letters[j]} to beams, ${levelName(k)}`,
            elements: els, rule: 'butt', priority: [col], trim_method: 'none',
            location: {
              grid_id: gridId, axes: [numbers[i], letters[j]], level_id: storeyId(k),
              level_offset_m: r6(-(slabThickness(k) + p.beam.depth_m)),
            },
          });
        }
      }
    }
  }

  const frameGroup = {
    $schema: schemaId('group'), id: `group-${P}`, type: 'Group', ifc_type: 'IfcElementAssembly', name: 'Grid frame',
    description: `Grid frame generated from parameters: ${p.baysX.length} x ${p.baysY.length} bays, ${n} storeys`,
    children: [...elements.map((e) => e.id), ...slabs.map((s) => s.id)],
    properties: { generator: { kind: 'grid-frame', version: 1, params: structuredClone(p) } },
  };

  // Collisions with the bundle, and within the frame itself
  const created = [grid.id, frameGroup.id, ...storeyGroups.map((g) => g.id), ...profiles.map((x) => x.id),
    ...paths.map((x) => x.id), ...elements.map((x) => x.id), ...slabs.map((x) => x.id), ...junctions.map((x) => x.id)];
  const taken = new Set(ctx.existingIds ?? []);
  const clashes = created.filter((id) => taken.has(id));
  if (clashes.length) {
    const more = clashes.length > 3 ? ` and ${clashes.length - 3} more` : '';
    throw new Error(`The frame would overwrite ids already in the bundle: ${clashes.slice(0, 3).join(', ')}${more}. Use another prefix.`);
  }
  if (new Set(created).size !== created.length) throw new Error('The frame generator made the same id twice.');

  const files = [
    ...profiles.flatMap((pr) => [{ path: `profiles/${pr.id}.json`, data: pr }, svgs.find((s) => s.path === pr.svg_file)]),
    { path: `grids/${grid.id}.json`, data: grid },
    ...storeyGroups.map((g) => ({ path: `groups/${g.id}.json`, data: g })),
    ...paths.map((x) => ({ path: `paths/${x.id}.json`, data: x })),
    ...elements.map((x) => ({ path: `elements/${x.id}.json`, data: x })),
    ...slabs.map((x) => ({ path: `slabs/${x.id}.json`, data: x })),
    ...junctions.map((x) => ({ path: `junctions/${x.id}.json`, data: x })),
    { path: `groups/${frameGroup.id}.json`, data: frameGroup },
  ];

  const newStoreys = storeys.filter((s) => s.isNew).sort((a, b) => a.z_m - b.z_m);
  return {
    grid, storeys, frameGroup, profiles, paths, elements, slabs, junctions, files,
    modelIds: {
      elements: elements.map((e) => e.id), slabs: slabs.map((s) => s.id), junctions: junctions.map((j) => j.id),
      grids: [grid.id], paths: paths.map((x) => x.id), storeys: newStoreys.map((s) => s.id), groups: [frameGroup.id],
    },
    summary: {
      columns: L.columns.length, beams: L.beams.length, slabs: slabs.length, junctions: junctions.length, storeys: newStoreys.length,
    },
  };
}
