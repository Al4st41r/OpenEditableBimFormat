/**
 * aiCommands.js — run the bundle command language in spec/commands.json in the browser
 * (a port of ifc-tools/src/oebf/commands.py).
 *
 * `store` is { readJson(path), writeJson(path, data), deleteFile(path), listDir(dir) } (a storage adapter will do).
 * Validation, dry runs and rolling back are the caller's job: this module checks the parameters, runs the commands
 * in order through the store and throws on the first bad one.
 */

import CATALOGUE from '../../../spec/commands.json';
import { isNotFound } from './storageAdapter.js';
import { pathLength } from './aiRules.js';

export const COMMAND_CATALOGUE = CATALOGUE;

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = v => typeof v === 'number' && Number.isFinite(v);

class CommandError extends Error {
  constructor(message) { super(message); this.name = 'CommandError'; }
}

const TYPE_CHECKS = {
  slug: v => typeof v === 'string' && SLUG.test(v),
  string: v => typeof v === 'string',
  boolean: v => typeof v === 'boolean',
  object: isObj,
  number: isNumber,
  point: v => Array.isArray(v) && (v.length === 2 || v.length === 3) && v.every(isNumber),
  points: v => Array.isArray(v) && v.length >= 2
    && v.every(p => Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(isNumber)),
};

function checkParams(cmd, spec, index) {
  const name = cmd.command;
  for (const [key, p] of Object.entries(spec.parameters)) {
    if (p.required && !(key in cmd)) throw new CommandError(`command ${index} (${name}): missing ${key}`);
  }
  for (const key of Object.keys(cmd)) {
    if (key !== 'command' && !(key in spec.parameters)) {
      throw new CommandError(`command ${index} (${name}): unknown parameter ${key}`);
    }
  }
  for (const [key, value] of Object.entries(cmd)) {
    const kind = spec.parameters[key]?.type;
    const ok = kind in TYPE_CHECKS ? TYPE_CHECKS[kind](value) : true;
    if (!ok) throw new CommandError(`command ${index} (${name}): ${key} is not a valid ${kind}`);
  }
}

// ── Store helpers ────────────────────────────────────────────────────────────

async function exists(store, path) {
  try { await store.readJson(path); return true; }
  catch (err) { if (isNotFound(err)) return false; throw err; }
}

async function jsonFiles(store, dir) {
  let entries;
  try { entries = await store.listDir(dir); }
  catch (err) { if (isNotFound(err)) return []; throw err; }
  return (entries ?? []).map(e => (typeof e === 'string' ? e : e?.name))
    .filter(n => typeof n === 'string' && n.endsWith('.json')).sort();
}

// ── The commands ─────────────────────────────────────────────────────────────

async function addPath(store, c) {
  const target = `paths/${c.id}.json`;
  if (await exists(store, target)) throw new CommandError(`path ${c.id} already exists`);
  const pts = c.points.map(p => ({ x: p[0], y: p[1], z: p.length === 3 ? p[2] : 0.0 }));
  const pairs = pts.slice(0, -1).map((a, i) => [a, pts[i + 1]]);
  if (c.closed) pairs.push([pts.at(-1), pts[0]]);
  await store.writeJson(target, {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/path.schema.json', id: c.id, type: 'Path',
    ...('description' in c ? { description: c.description } : {}),
    closed: Boolean(c.closed ?? false),
    segments: pairs.map(([start, end]) => ({ type: 'line', start, end })),
  });
  return `added path ${c.id} (${pairs.length} segment${pairs.length !== 1 ? 's' : ''})`;
}

function firstStorey(node) {
  if (isObj(node)) {
    if (node.type === 'Storey') return node;
    for (const child of node.children ?? []) {
      const found = firstStorey(child);
      if (found) return found;
    }
  }
  return null;
}

/** The children list of a storey (in the model hierarchy) or a group file, and a function that saves it. */
async function parentChildren(store, model, groupId) {
  const walk = node => {
    if (isObj(node)) {
      if (node.id === groupId && Array.isArray(node.children)) return node;
      for (const child of node.children ?? []) {
        if (isObj(child)) { const hit = walk(child); if (hit) return hit; }
      }
    }
    return null;
  };
  const node = walk(model.hierarchy);
  if (node) return { children: node.children, save: () => store.writeJson('model.json', model) };
  const gfile = `groups/${groupId}.json`;
  if (await exists(store, gfile)) {
    const group = await store.readJson(gfile);
    if (!Array.isArray(group.children)) group.children = [];
    return { children: group.children, save: () => store.writeJson(gfile, group) };
  }
  throw new CommandError(`there is no storey or group called ${groupId}`);
}

async function addElement(store, c) {
  for (const [kind, key] of [['paths', 'path_id'], ['profiles', 'profile_id']]) {
    if (!(await exists(store, `${kind}/${c[key]}.json`))) throw new CommandError(`${key} ${c[key]} does not exist`);
  }
  if (await exists(store, `elements/${c.id}.json`)) throw new CommandError(`element ${c.id} already exists`);
  let model = await store.readJson('model.json');
  const parent = c.parent_group_id || firstStorey(model.hierarchy)?.id;
  if (!parent) throw new CommandError('the model has no storey; give parent_group_id');
  const { children, save } = await parentChildren(store, model, parent);
  await store.writeJson(`elements/${c.id}.json`, {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json', id: c.id, type: 'Element', description: c.description,
    ifc_type: c.ifc_type ?? 'IfcWall', path_id: c.path_id, profile_id: c.profile_id,
    sweep_mode: 'perpendicular', cap_start: 'junction', cap_end: 'junction',
    start_offset: 0.0, end_offset: 0.0, parent_group_id: parent,
    ...('properties' in c ? { properties: c.properties } : {}),
  });
  children.push(c.id);
  await save();
  model = await store.readJson('model.json');
  if (!Array.isArray(model.elements)) model.elements = [];
  model.elements.push(c.id);
  await store.writeJson('model.json', model);
  return `added element ${c.id} to ${parent}`;
}

async function setElementProfile(store, c) {
  const f = `elements/${c.element_id}.json`;
  if (!(await exists(store, f))) throw new CommandError(`element ${c.element_id} does not exist`);
  if (!(await exists(store, `profiles/${c.profile_id}.json`))) throw new CommandError(`profile ${c.profile_id} does not exist`);
  const el = await store.readJson(f);
  el.profile_id = c.profile_id;
  await store.writeJson(f, el);
  return `${c.element_id} now uses ${c.profile_id}`;
}

async function removeElement(store, c) {
  const f = `elements/${c.element_id}.json`;
  if (!(await exists(store, f))) throw new CommandError(`element ${c.element_id} does not exist`);
  await store.deleteFile(f);
  const model = await store.readJson('model.json');
  model.elements = (model.elements ?? []).filter(e => e !== c.element_id);
  const strip = node => {
    if (isObj(node) && Array.isArray(node.children)) {
      node.children = node.children.filter(ch => ch !== c.element_id);
      for (const ch of node.children) strip(ch);
    }
  };
  strip(model.hierarchy);
  await store.writeJson('model.json', model);
  for (const name of await jsonFiles(store, 'groups')) {
    const path = `groups/${name}`;
    const group = await store.readJson(path);
    if ((group.children ?? []).includes(c.element_id)) {
      group.children = group.children.filter(ch => ch !== c.element_id);
      await store.writeJson(path, group);
    }
  }
  return `removed element ${c.element_id}`;
}

// ── Placing: add_opening, add_object and place_object ───────────────────────────

const TOL = 1e-6;      // m: as rules.TOL, an opening may end this far past its wall's end
const ARC_STEPS = 64;  // chords an arc is split into when a point is projected onto it

/** Python's round(x, n): as toFixed, but an exact tie (only an odd multiple of 2^-(n+1)) goes to the even digit. */
function round(x, n) {
  const s = x.toFixed(n);
  const tie = Math.abs((x * 2 ** (n + 1)) % 2) === 1 && Number(s.at(-1)) % 2 === 1;
  return (tie ? Number((Number(s) - Math.sign(x) * 10 ** -n).toFixed(n)) : Number(s)) + 0;
}

/** round(x, 4) as text, a whole number without its .0 (the same text as commands.py). */
function fmt(x) {
  const r = round(x, 4);
  return String(r);
}

const pt = p => `(${fmt(p[0])}, ${fmt(p[1])})`;
const mod = (a, n) => ((a % n) + n) % n;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const orZero = v => (v ? v : 0);

/** ARC_STEPS + 1 plan points along the arc through s, m and e and the arc length between two of them; null if in line. */
function arcPoints(s, m, e) {
  const ax = s.x, ay = s.y, bx = m.x, by = m.y, cx = e.x, cy = e.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return null;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  const [a0, a1, a2] = [[ax, ay], [bx, by], [cx, cy]].map(([x, y]) => Math.atan2(y - uy, x - ux));
  let sweep = mod(a2 - a0, 2 * Math.PI);
  if (mod(a1 - a0, 2 * Math.PI) > sweep) sweep -= 2 * Math.PI;   // the arc runs clockwise
  const pts = [];
  for (let i = 0; i <= ARC_STEPS; i++) {
    pts.push([ux + r * Math.cos(a0 + sweep * i / ARC_STEPS), uy + r * Math.sin(a0 + sweep * i / ARC_STEPS)]);
  }
  return { pts, step: r * Math.abs(sweep) / ARC_STEPS };
}

const isXY = q => isObj(q) && isNumber(q.x) && isNumber(q.y);

/** The path as plan chords [a, b, start s, length along], measured as path_length measures a path_position. */
function pieces(path) {
  const out = [];
  let acc = 0;
  for (const seg of path.segments ?? []) {
    const ends = has(seg, 'start') ? [seg.start, seg.end]
      : [(seg.points?.length ? seg.points : [null])[0], (seg.points?.length ? seg.points : [null]).at(-1)];
    if (!ends.every(isXY)) {
      throw new CommandError(`path ${path.id} has a segment without a start and an end, so a point cannot be placed on it`);
    }
    const [s, e] = ends;
    const mid = seg.mid;
    const arc = seg.type === 'arc' && isXY(mid) ? arcPoints(s, mid, e) : null;
    const dz = orZero(e.z ?? 0) - orZero(s.z ?? 0);
    if (arc) {
      const step = Math.hypot(arc.step, dz / (arc.pts.length - 1));   // with its rise (#371)
      for (let i = 0; i < arc.pts.length - 1; i++) {
        out.push([arc.pts[i], arc.pts[i + 1], acc, step]);
        acc += step;
      }
    } else {
      const L = Math.sqrt((e.x - s.x) ** 2 + (e.y - s.y) ** 2 + dz ** 2);
      out.push([[s.x, s.y], [e.x, e.y], acc, L]);
      acc += L;
    }
  }
  return out;
}

/** [distance from the path in plan, distance along it, nearest plan point] for a plan point. */
function project(path, point) {
  let best = null;
  for (const [a, b, s0, L] of pieces(path)) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const q = dx * dx + dy * dy;
    const t = q < 1e-18 ? 0 : Math.min(1, Math.max(0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / q));
    const near = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(point[0] - near[0], point[1] - near[1]);
    if (best === null || d < best[0] - 1e-12) best = [d, s0 + L * t, near];
  }
  if (best === null) throw new CommandError(`path ${path.id} has no segments`);
  return best;
}

/** The plan point at distance s along the path (clamped to its ends). */
function pointAt(path, s) {
  const ps = pieces(path);
  for (let i = 0; i < ps.length; i++) {
    const [a, b, s0, L] = ps[i];
    if (s <= s0 + L || i === ps.length - 1) {
      const t = L < 1e-12 ? 0 : Math.min(1, Math.max(0, (s - s0) / L));
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
  }
  return null;
}

/** The host element, its path and the element's start and end along the path (after its offsets). */
async function wall(store, hostId) {
  const f = `elements/${hostId}.json`;
  if (!(await exists(store, f))) throw new CommandError(`element ${hostId} does not exist`);
  const host = await store.readJson(f);
  const pf = `paths/${host.path_id}.json`;
  if (!host.path_id || !(await exists(store, pf))) throw new CommandError(`element ${hostId} has no path to place on`);
  const path = await store.readJson(pf);
  const length = pathLength(path);
  if (length === null) throw new CommandError(`path ${path.id} has a segment that cannot be measured`);
  const so = isNumber(host.start_offset) ? host.start_offset : 0;
  const eo = isNumber(host.end_offset) ? host.end_offset : 0;
  return { host, path, lo: so, hi: length - eo };
}

/** How far from the path the wall's further face is (half its thickness for a centred profile), and a note. */
async function reach(store, host) {
  const pf = `profiles/${host.profile_id}.json`;
  const prof = host.profile_id && (await exists(store, pf)) ? await store.readJson(pf) : {};
  let width = prof.width;
  if (!(isNumber(width) && width > 0)) {
    width = (prof.assembly ?? []).filter(l => isObj(l) && isNumber(l.thickness)).reduce((a, l) => a + l.thickness, 0);
  }
  if (!(width > 0)) {
    throw new CommandError(`cannot tell how thick element ${host.id} is (profile ${host.profile_id ?? 'None'} gives no width); give path_position instead of point`);
  }
  let ox = isObj(prof.origin) ? prof.origin.x : undefined;
  ox = isNumber(ox) && ox >= 0 && ox <= width ? ox : width / 2;
  const r = Math.max(ox, width - ox);
  const note = Math.abs(r - width / 2) < 1e-9 ? `half its ${fmt(width)} m thickness`
    : `its further face, the profile being ${fmt(width)} m thick`;
  return { reach: r, note };
}

/** The distance along the host path of a plan point on the wall; throws with the nearest point if off it. */
async function along(store, host, path, point) {
  const { reach: r, note } = await reach(store, host);
  const [d, s, near] = project(path, point);
  if (d > r + TOL) {
    throw new CommandError(
      `point ${pt(point)} is ${fmt(d)} m from the path of element ${host.id}; it must be within ${fmt(r)} m `
      + `(${note}). The nearest point on the path is ${pt(near)}, ${fmt(s)} m along ${path.id}`);
  }
  return s;
}

const placeHint = (path, lo, hi, what) =>
  `${what} between ${fmt(lo)} and ${fmt(hi)} m along ${path.id}, `
  + `that is between ${pt(pointAt(path, lo))} and ${pt(pointAt(path, hi))}`;

async function register(store, key, id) {
  const model = await store.readJson('model.json');
  if (!Array.isArray(model[key])) model[key] = [];
  model[key].push(id);
  await store.writeJson('model.json', model);
}

async function addOpening(store, c) {
  if (has(c, 'path_position') === has(c, 'point')) {
    throw new CommandError(has(c, 'point') ? 'give either path_position or point, not both' : 'give path_position or point');
  }
  for (const key of ['width_m', 'height_m']) {
    if (c[key] <= 0) throw new CommandError(`${key} must be more than 0`);
  }
  if (await exists(store, `openings/${c.id}.json`)) throw new CommandError(`opening ${c.id} already exists`);
  const { host, path, lo, hi } = await wall(store, c.host_element_id);
  const w = c.width_m;
  if (w > hi - lo + TOL) {
    throw new CommandError(`an opening ${fmt(w)} m wide does not fit in element ${host.id}, which runs from `
      + `${fmt(lo)} to ${fmt(hi)} m along ${path.id} (${fmt(hi - lo)} m)`);
  }
  let pos, how;
  if (has(c, 'point')) {
    const centre = await along(store, host, path, c.point);
    pos = centre - w / 2;
    if (pos < lo - TOL || pos + w > hi + TOL) {
      throw new CommandError(
        `an opening ${fmt(w)} m wide centred at ${fmt(centre)} m along ${path.id} would run from ${fmt(pos)} to `
        + `${fmt(pos + w)} m, past the end of element ${host.id} (${fmt(lo)} to ${fmt(hi)} m). `
        + placeHint(path, lo + w / 2, hi - w / 2, 'Centre it'));
    }
    how = `centred at ${pt(c.point.slice(0, 2))}`;
  } else {
    pos = c.path_position;
    if (pos < lo - TOL || pos + w > hi + TOL) {
      throw new CommandError(
        `the opening would run from ${fmt(pos)} to ${fmt(pos + w)} m along ${path.id}, past the end of element `
        + `${host.id} (${fmt(lo)} to ${fmt(hi)} m); give a path_position between ${fmt(lo)} and ${fmt(hi - w)}`);
    }
    how = 'by path_position';
  }
  pos = round(pos, 6);
  await store.writeJson(`openings/${c.id}.json`, {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/opening.schema.json', id: c.id, type: 'Opening',
    ...('description' in c ? { description: c.description } : {}),
    host_element_id: host.id, path_id: path.id, path_position: pos,
    width_m: w, height_m: c.height_m, sill_height_m: c.sill_height_m ?? 0.0,
    ifc_type: c.ifc_type ?? 'IfcOpeningElement',
  });
  await register(store, 'openings', c.id);
  return `added opening ${c.id} in ${host.id} at ${fmt(pos)} m along ${path.id} (${how})`;
}

async function addObject(store, c) {
  const placed = ['opening_id', 'path_position', 'point'].filter(k => has(c, k));
  if (placed.length !== 1) {
    throw new CommandError(!placed.length ? 'give one of opening_id, path_position or point'
      : `give only one of opening_id, path_position or point (got ${placed.join(', ')})`);
  }
  const symbol = await newObjectSymbol(store, c);
  const { host, path, lo, hi } = await wall(store, c.host_element_id);
  let centre, how;
  if (has(c, 'opening_id')) {
    const of = `openings/${c.opening_id}.json`;
    if (!(await exists(store, of))) throw new CommandError(`opening ${c.opening_id} does not exist`);
    const o = await store.readJson(of);
    if (o.host_element_id !== host.id) {
      throw new CommandError(`opening ${c.opening_id} is in ${o.host_element_id ?? 'None'}, not ${host.id}`);
    }
    if (!(isNumber(o.path_position) && isNumber(o.width_m))) {
      throw new CommandError(`opening ${c.opening_id} has no path_position and width_m to centre on`);
    }
    centre = o.path_position + o.width_m / 2;
    how = `in ${c.opening_id}`;
  } else {
    if (has(c, 'point')) {
      centre = await along(store, host, path, c.point);
      how = `at ${pt(c.point.slice(0, 2))}`;
    } else {
      centre = c.path_position;
      how = 'by path_position';
    }
    if (centre < lo - TOL || centre > hi + TOL) {
      throw new CommandError(`${fmt(centre)} m along ${path.id} is past the end of element ${host.id} `
        + `(${fmt(lo)} to ${fmt(hi)} m). ${placeHint(path, lo, hi, 'Place it')}`);
    }
  }
  centre = round(centre, 6);
  const target = await objectParent(store, c, await store.readJson('model.json'), host.parent_group_id);
  await writeObject(store, c, symbol, target,
    { host_element_id: host.id, path_id: path.id, path_position: centre, ...('opening_id' in c ? { opening_id: c.opening_id } : {}) },
    'base_height_m' in c ? { base_height_m: c.base_height_m } : {});
  return `added object ${c.id} to ${target.parent}, ${how}, centred at ${fmt(centre)} m along ${path.id}`;
}

/** The symbol of an object about to be added: its id must be free and the symbol must exist. */
async function newObjectSymbol(store, c) {
  if (await exists(store, `objects/${c.id}.json`)) throw new CommandError(`object ${c.id} already exists`);
  const sf = `symbols/${c.symbol_id}.json`;
  if (!(await exists(store, sf))) throw new CommandError(`symbol ${c.symbol_id} does not exist`);
  return store.readJson(sf);
}

/** The storey or group a new object goes in, its children list and the function that saves it. */
async function objectParent(store, c, model, hostParent) {
  const parent = c.parent_group_id || hostParent || firstStorey(model.hierarchy)?.id;
  if (!parent) throw new CommandError('the model has no storey; give parent_group_id');
  return { parent, ...(await parentChildren(store, model, parent)) };
}

/** Write the object file and list it in its parent and in model.json. */
async function writeObject(store, c, symbol, { parent, children, save }, placement, tail) {
  await store.writeJson(`objects/${c.id}.json`, {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json', id: c.id, type: 'Object',
    ...('description' in c ? { description: c.description } : {}),
    ifc_type: c.ifc_type || symbol.ifc_type || 'IfcBuildingElementProxy',
    symbol_id: c.symbol_id, ...placement,
    parameter_overrides: c.parameter_overrides ?? {}, parent_group_id: parent,
    ...tail,
    ...('properties' in c ? { properties: c.properties } : {}),
  });
  children.push(c.id);
  await save();
  await register(store, 'objects', c.id);
}

/**
 * The level of a storey in metres: elevation in the model hierarchy, else z_m (or elevation_m) of a storey group
 * file. null when groupId is not a storey with a level.
 */
async function storeyLevel(store, model, groupId) {
  const walk = node => {
    if (isObj(node)) {
      if (node.id === groupId) return node;
      for (const child of node.children ?? []) {
        const hit = walk(child);
        if (hit) return hit;
      }
    }
    return null;
  };
  const node = walk(model.hierarchy);
  let levels = [];
  if (node) {
    if (node.type === 'Storey') levels = [node.elevation];
  } else if (await exists(store, `groups/${groupId}.json`)) {
    const group = await store.readJson(`groups/${groupId}.json`);
    if (group.ifc_type === 'IfcBuildingStorey') levels = [group.z_m, group.elevation_m];
  }
  return levels.find(isNumber) ?? null;
}

/** deg turned into [0, 360) and rounded to 6 decimals (the same result as commands.py). */
function rotation(deg) {
  let r = deg % 360;
  if (r < 0) r += 360;
  r = round(r, 6);
  return r >= 360 ? 0 : r;
}

async function placeObject(store, c) {
  if (has(c, 'host_element_id') === has(c, 'position')) {
    throw new CommandError(has(c, 'position') ? 'give either host_element_id or position, not both'
      : 'give host_element_id (on a wall) or position (free-standing)');
  }
  if (has(c, 'host_element_id')) {
    if (has(c, 'rotation_deg')) {
      throw new CommandError('rotation_deg cannot be used with host_element_id: a hosted object follows its wall');
    }
    return addObject(store, c);
  }
  const hosted = ['opening_id', 'path_position', 'point', 'base_height_m'].filter(k => has(c, k));
  if (hosted.length) {
    throw new CommandError(`${hosted.join(', ')} cannot be used with position: a free-standing object has no host wall`);
  }
  const symbol = await newObjectSymbol(store, c);
  const model = await store.readJson('model.json');
  const target = await objectParent(store, c, model);
  const xyz = [...c.position];
  if (xyz.length === 2) {
    const level = await storeyLevel(store, model, target.parent);
    if (level === null) throw new CommandError(`${target.parent} is not a storey with a level; give position as [x, y, z]`);
    xyz.push(level);
  }
  const [x, y, z] = xyz.map(v => round(v, 6));
  const turn = rotation(c.rotation_deg ?? 0);
  await writeObject(store, c, symbol, target, { position: { x, y, z }, ...(turn ? { rotation_deg: turn } : {}) }, {});
  const turned = turn ? `, turned ${fmt(turn)}°` : '';
  return `added object ${c.id} to ${target.parent}, free-standing at (${fmt(x)}, ${fmt(y)}, ${fmt(z)})${turned}`;
}

const HANDLERS = {
  add_path: addPath, add_element: addElement,
  set_element_profile: setElementProfile, remove_element: removeElement,
  add_opening: addOpening, add_object: addObject, place_object: placeObject,
};

/**
 * Run commands ({ command: 'add_path', ... }) in order through `store`. Accepts an array or { commands: [...] }.
 * Returns { messages } (one line per command). Throws an Error on the first bad command; earlier commands have
 * already written, so the caller rolls back.
 */
export async function applyCommands(store, commands) {
  const list = isObj(commands) ? commands.commands : commands;
  if (!Array.isArray(list) || !list.length) {
    throw new CommandError('expected {"commands": [...]} with at least one command');
  }
  const cat = COMMAND_CATALOGUE.commands;
  list.forEach((cmd, i) => {
    if (!isObj(cmd) || !Object.prototype.hasOwnProperty.call(cat, cmd.command)) {
      const shown = isObj(cmd) ? `'${cmd.command}'` : JSON.stringify(cmd);
      throw new CommandError(`command ${i + 1}: unknown command ${shown} (known: ${Object.keys(cat).join(', ')})`);
    }
    checkParams(cmd, cat[cmd.command], i + 1);
  });
  const messages = [];
  for (let i = 0; i < list.length; i++) {
    const cmd = list[i];
    try {
      messages.push(await HANDLERS[cmd.command](store, cmd));
    } catch (err) {
      if (err instanceof CommandError) throw new CommandError(`command ${i + 1} (${cmd.command}): ${err.message}`);
      throw err;
    }
  }
  return { messages };
}
