/**
 * aiRules.js — the second tier of validation in the browser: design rules on a bundle that already passes its
 * schemas and cross-references (#286). A port of ifc-tools/src/oebf/rules.py; the codes, file paths, pointers and
 * messages are the same, so `oebf check` and the editor report a bundle alike.
 *
 * Errors are a model that cannot be built as drawn (an opening wider than its wall); warnings are a design question
 * for a person (a membrane that stops at a junction). A rule skips any entity whose data it cannot read, and a rule
 * that throws on malformed data is skipped whole, as check_rules does; the first tier reports those.
 *
 * Plain JSON in, no three.js: the module runs in the browser and under Node.
 */

import { convexParts } from '../geometry/convexParts.js';
import { resolveTopAttachSync } from '../geometry/topAttach.js';
import { topPlanes, topZ } from '../geometry/wallTop.js';
import { parsePath } from '../loader/loadPath.js';

const TOL = 1e-6;            // m: an opening may end this far past its wall's end
const OVERLAP_AREA = 1e-8;   // m² (0.01 mm²): less than this is a shared edge, not an overlap

/** As validate.py KIND_BY_IFC (the same map is private to detail/elementKind.js). */
const KIND_BY_IFC = {
  IfcWall: 'wall', IfcWallStandardCase: 'wall', IfcSlab: 'slab',
  IfcBeam: 'beam', IfcColumn: 'column', IfcRoof: 'roof',
};

// ── Python semantics ─────────────────────────────────────────────────────────
// The rules read JSON as Python does, so that malformed data makes the same rule give up: `.get` on something that
// is not a dict, a dict lookup with a list or dict key, or arithmetic on a string all throw here as there.

const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number';
const hasOwn = (d, k) => Object.prototype.hasOwnProperty.call(d, k);

/** Python `d.get(k, dflt)`: throws when d is not a dict (AttributeError) or k cannot be a key (TypeError). */
function get(d, k, dflt = null) {
  if (!isDict(d)) throw new TypeError(`.get on ${typeof d}`);
  return lookup(d, k, dflt);
}

/** A dict lookup by a value from JSON: lists and dicts cannot be keys; a JSON dict has only string keys. */
function lookup(d, k, dflt = null) {
  if (k !== null && typeof k === 'object') throw new TypeError('unhashable key');
  return typeof k === 'string' && hasOwn(d, k) ? d[k] : dflt;
}

/** Python == on JSON values: by value, None for a missing key. */
const pyEq = (a, b) => (a !== null && typeof a === 'object') || (b !== null && typeof b === 'object')
  ? JSON.stringify(a) === JSON.stringify(b) : (a ?? null) === (b ?? null);

/** Python `in` on a dict, with the same key rules as lookup. */
const has = (d, k) => lookup(d, k, hasOwn) !== hasOwn;

/** A set key for a hashable JSON value (Python: True == 1, so a boolean keys as its number). */
function hkey(v) {
  if (v === null || v === undefined) return 'N';
  if (typeof v === 'string') return `s:${v}`;
  if (typeof v === 'number' || typeof v === 'boolean') return `n:${Number(v)}`;
  throw new TypeError('unhashable');
}

/** Python iteration over a JSON value: a list, the characters of a string, the keys of a dict. */
function iter(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return Array.from(v);
  if (isDict(v)) return Object.keys(v);
  throw new TypeError('not iterable');
}

/** Python truthiness of a JSON value. */
function truthy(v) {
  if (v === null || v === undefined) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return Boolean(v);
}

/** A number for arithmetic, as Python allows it: a number or a boolean. */
function arith(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return Number(v);
  throw new TypeError('not a number');
}

/** Python's % on floats: the result takes the sign of the divisor. */
const mod = (a, n) => ((a % n) + n) % n;

/** Python `round(x, n)` on a float: correctly rounded, a tie to even. */
function pyRound(x, n) {
  if (!Number.isFinite(x)) return x;
  const exact = Math.abs(x).toFixed(100);   // the exact binary value, for any |x| this module rounds
  const dot = exact.indexOf('.');
  const rest = exact.slice(dot + 1 + n);
  if (/^50*$/.test(rest)) {                 // an exact tie: keep the even digit
    const kept = exact.slice(0, dot + 1 + n).replace('.', '');
    const last = Number(kept[kept.length - 1]);
    const down = Number((Number(kept) / 10 ** n).toFixed(n));
    const v = last % 2 === 0 ? down : Number(((Number(kept) + 1) / 10 ** n).toFixed(n));
    return x < 0 ? -v : v;
  }
  return Number(x.toFixed(n));
}

/** Python's repr of a float: whole numbers keep `.0`, an exponent from 1e16 and below 1e-4. */
function floatRepr(x) {
  if (Object.is(x, -0)) return '-0.0';
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'nan' : (x > 0 ? 'inf' : '-inf');
  const a = Math.abs(x);
  if (a !== 0 && (a >= 1e16 || a < 1e-4)) {
    const [m, e] = x.toExponential().split('e');
    const exp = Number(e);
    return `${m}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
  }
  const s = String(x);
  return Number.isInteger(x) ? `${s}.0` : s;
}

/**
 * Python's `str(round(x, n))`. `isFloat` false is a Python int (a whole JSON number read as one): round gives it back
 * unchanged. JSON.parse keeps no difference between 4 and 4.0, so a whole JSON number counts as an int.
 */
const roundStr = (x, n, isFloat = true) => (isFloat ? floatRepr(pyRound(x, n)) : String(x));
const isFloatJson = (v) => !Number.isInteger(v);

/** Python's str() of a JSON value in an f-string. */
function pyStr(v) {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return pyRepr(v);
}

function pyRepr(v) {
  if (typeof v === 'string') {
    const q = v.includes("'") && !v.includes('"') ? '"' : "'";
    return q + v.replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), `\\${q}`) + q;
  }
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(', ')}]`;
  if (isDict(v)) return `{${Object.entries(v).map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`).join(', ')}}`;
  return pyStr(v);
}

/** Python's sorted() on keys of one type (mixed types throw, as they do there). */
function pySorted(keys) {
  if (keys.every((k) => typeof k === 'string')) return [...keys].sort();
  if (keys.every((k) => typeof k === 'number' || typeof k === 'boolean')) return [...keys].sort((a, b) => a - b);
  throw new TypeError('unorderable');
}

/** An RFC 6901 JSON pointer from tokens; ~ becomes ~0 and / becomes ~1 (validate.py _pointer). */
const pointer = (...tokens) => tokens.map((t) => `/${String(t).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');

/** A bundle folder's ids in the order rules.py reads its files: sorted by file name. */
const ids = (folder) => Object.keys(folder).sort((a, b) => {
  const x = `${a}.json`, y = `${b}.json`;
  return x < y ? -1 : x > y ? 1 : 0;
});

// ── geometry ─────────────────────────────────────────────────────────────────

/**
 * The length of a path along the straight chord of each segment, as ifc_openings.point_along measures an opening's
 * path_position; an arc segment is measured along its arc when it gives a centre or a mid point. Null when a segment
 * cannot be read.
 */
export function pathLength(path) {
  let total = 0;
  for (const seg of iter(get(path, 'segments', []))) {
    if (!isDict(seg)) throw new TypeError('segment is not a dict');
    let pts;
    if (has(seg, 'start')) pts = [get(seg, 'start'), get(seg, 'end')];
    else {
      const raw = get(seg, 'points');
      const list = truthy(raw) ? raw : [null];
      if (typeof list === 'string') pts = [list[0], list[list.length - 1]];
      else if (Array.isArray(list)) pts = [list[0], list[list.length - 1]];
      else throw new TypeError('points cannot be indexed');
    }
    if (!pts.every((p) => isDict(p) && num(get(p, 'x')) && num(get(p, 'y')))) return null;
    const [s, e] = pts;
    const z = (p) => { const v = get(p, 'z', 0); return truthy(v) ? arith(v) : 0; };
    const dz = z(e) - z(s);
    const chord = Math.sqrt((e.x - s.x) ** 2 + (e.y - s.y) ** 2 + dz ** 2);
    const mid = get(seg, 'mid');
    if (get(seg, 'type') === 'arc' && isDict(mid) && num(get(mid, 'x')) && num(get(mid, 'y'))) {
      const arc = arcLength(s, mid, e);
      total += arc ? Math.hypot(arc, dz) : chord;   // with its rise (#371)
    } else total += chord;
  }
  return total;
}

/** The length of the circular arc through s, m and e in plan; null when the three points are in line. */
function arcLength(s, m, e) {
  const ax = s.x, ay = s.y, bx = m.x, by = m.y, cx = e.x, cy = e.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return null;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  const [a0, a1, a2] = [[ax, ay], [bx, by], [cx, cy]].map(([x, y]) => Math.atan2(y - uy, x - ux));
  let sweep = mod(a2 - a0, 2 * Math.PI);
  if (mod(a1 - a0, 2 * Math.PI) > sweep) sweep = 2 * Math.PI - sweep;   // the mid point is on the other side: clockwise
  return r * sweep;
}

/** Signed area of a polygon of { x, y }: positive when counter-clockwise (wall_top._area). */
function area(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

/** The part of a convex polygon where f(x, y) >= 0, f linear (Sutherland-Hodgman; wall_top._clip_half). */
function clipHalf(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const fp = f(p.x, p.y), fq = f(q.x, q.y);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const u = fp / (fp - fq);
      out.push({ x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u });
    }
  }
  return out;
}

/** The area two simple polygons [{ x, y }, ...] share: each is split into convex parts and each pair is clipped. */
export function overlapArea(a, b) {
  const pa = convexParts(a.map((p) => ({ x: Number(p.x), y: Number(p.y) })));
  const pb = convexParts(b.map((p) => ({ x: Number(p.x), y: Number(p.y) })));
  if (!pa || !pa.length || !pb || !pb.length) return 0;
  let total = 0;
  for (const p of pa) {
    for (const q of pb) {
      let out = p;
      for (let k = 0; k < q.length; k++) {
        const s = q[k], e = q[(k + 1) % q.length];
        out = clipHalf(out, (x, y) => (e.x - s.x) * (y - s.y) - (e.y - s.y) * (x - s.x));
        if (out.length < 3) break;
      }
      if (out.length >= 3) total += Math.abs(area(out));
    }
  }
  return total;
}

// ── openings ─────────────────────────────────────────────────────────────────

/**
 * An opening must fit along its host wall: no wider than the wall's path, and within it. A slab opening (no wall
 * host) is checked by checkSlabOpenings.
 */
function checkOpenings(b, add) {
  for (const oid of ids(b.openings)) {
    const o = b.openings[oid];
    const rel = `openings/${oid}.json`;
    const host = lookup(b.elements, get(o, 'host_element_id'));
    if (host === undefined || host === null) continue;
    if (!pyEq(get(o, 'path_id'), get(host, 'path_id'))) {
      add('opening-path-host', rel, `path "${pyStr(get(o, 'path_id'))}" is not the path of host element "${pyStr(get(o, 'host_element_id'))}" `
        + `("${pyStr(get(host, 'path_id'))}"), so the opening is placed along a different line from its wall`, '/path_id');
    }
    const path = lookup(b.paths, get(host, 'path_id'));
    const width = get(o, 'width_m'), pos = get(o, 'path_position');
    const length = truthy(path) ? pathLength(path) : null;
    if (length === null || !num(width) || !num(pos)) continue;
    const [so, eo] = offsets(host);
    const end = length - eo;
    const off = so !== 0 || eo !== 0;
    if (width > (length - so - eo) + TOL) {
      add('opening-too-wide', rel, off
        ? `width_m (${pyStr(width)}) is wider than host element "${pyStr(o.host_element_id)}", whose path is ${roundStr(length, 4)} m long `
          + `less its start_offset ${trim(so)} and end_offset ${trim(eo)}, `
          + `so the wall is ${trim(length - so - eo)} m long`
        : `width_m (${pyStr(width)}) is wider than host element `
          + `"${pyStr(o.host_element_id)}", whose path is ${roundStr(length, 4)} m long`, '/width_m');
    } else if (pos < so - TOL || pos + width > end + TOL) {
      const run = `the opening runs from ${roundStr(pos, 4, isFloatJson(pos))} to `
        + `${roundStr(pos + width, 4, isFloatJson(pos) || isFloatJson(width))} m along the path, `;
      add('opening-outside-host', rel, off
        ? `${run}but host element "${pyStr(o.host_element_id)}" runs from ${trim(so)} to ${trim(end)} m `
          + `(path length ${trim(length)} m less start_offset ${trim(so)} and end_offset ${trim(eo)})`
        : `${run}but host element "${pyStr(o.host_element_id)}" runs from 0 to ${roundStr(length, 4)} m`, '/path_position');
    }
  }
}

/** Python `_trim`: round(x, 4) as text, a whole number without its .0. */
const trim = (x) => String(pyRound(x, 4));

/** An element's start_offset and end_offset (metres removed from each end of its path); 0 when not a number. */
function offsets(element) {
  const so = get(element, 'start_offset'), eo = get(element, 'end_offset');
  return [num(so) ? so : 0, num(eo) ? eo : 0];
}

const DEFAULT_WALL_HEIGHT = 2.7;   // m: ifc_exporter.WALL_HEIGHT, a wall whose profile gives no height_limit_m

/** The wall element hosting an opening (null for a slab opening, or a host that is not a wall). */
function wallOpening(b, o) {
  if (truthy(get(o, 'boundary_path_id'))) return null;
  const host = lookup(b.elements, get(o, 'host_element_id'));
  if (host === undefined || host === null || kindOf(host) !== 'wall') return null;
  return host;
}

/** An opening's sill_height_m: 0 when absent, null when present but not a number. */
function sillOf(o) {
  const sill = get(o, 'sill_height_m');
  if (sill === null) return 0;
  return num(sill) ? sill : null;
}

// the points each segment type of the path schema needs; a spline has a list of them instead
const SEGMENT_POINTS = { line: ['start', 'end'], arc: ['start', 'mid', 'end'], bezier: ['start', 'cp1', 'cp2', 'end'] };

const isPoint = (p) => isDict(p) && ['x', 'y', 'z'].every((k) => Number.isFinite(p[k]));

/**
 * Whether every segment of a path has the type and points the path schema requires: the twin of _path_readable in
 * rules.py. A guess at the missing part would move every distance after it (#373).
 */
function pathReadable(path) {
  return isDict(path) && Array.isArray(path.segments) && path.segments.every((seg) => {
    if (!isDict(seg)) return false;
    if (seg.type === 'spline') return Array.isArray(seg.points) && seg.points.length >= 2 && seg.points.every(isPoint);
    return typeof seg.type === 'string' && hasOwn(SEGMENT_POINTS, seg.type)
      && SEGMENT_POINTS[seg.type].every((k) => isPoint(seg[k]));
  });
}

/** The host with its `top_attach` resolved from the loaded bundle, silently; its own `top` when that gives nothing. */
function attachedHost(b, host) {
  const read = (rel) => {
    const [, folder, id] = /^(slabs|elements|paths|profiles)\/(.*)\.json$/s.exec(rel);
    if (!hasOwn(b[folder], id)) return null;
    return folder === 'paths' && !pathReadable(b[folder][id]) ? null : b[folder][id];
  };
  try {
    return resolveTopAttachSync(host, read, { warn: () => {} });
  } catch {
    return host;   // malformed data the first tier reports
  }
}

/**
 * The host's path, tessellated, and the planes of its top (none for a wall with neither `top` nor a usable
 * `top_attach`); null when a wall with a top has no readable path of two points or more.
 */
function hostTop(b, host) {
  const { top } = attachedHost(b, host);
  if (!truthy(top)) return { points: [], planes: [] };
  try {
    const path = lookup(b.paths, get(host, 'path_id'));
    if (!pathReadable(path)) return null;
    const { points } = parsePath(path);
    if (points.length < 2) return null;
    return { points, planes: topPlanes(top, points) };
  } catch {
    return null;
  }
}

/** The point `s` metres along a polyline by its 3D length, held to the ends. */
function pointAlong(points, s) {
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    const d = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
    if (d > 0 && s <= run + d) {
      const t = Math.max(0, s - run) / d;
      return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t };
    }
    run += d;
  }
  return points[points.length - 1];
}

/**
 * The lowest height of a wall with a sloping or attached top over an opening, sampled at its start, middle and end and
 * measured from the path at its middle, where the viewer's cut puts the sill. A sample no plane covers has the
 * profile height `limit` there. `s` is the sample's distance when the top gave the height, else null.
 */
function lowestHeight(points, planes, pos, width, limit) {
  const datum = pointAlong(points, pos + width / 2).z;
  let low = null;
  for (const s of [pos, pos + width / 2, pos + width]) {
    const p = pointAlong(points, s);
    const t = topZ(planes, p.x, p.y);
    const wall = Number.isFinite(t) ? t - datum : p.z + limit - datum;
    if (low === null || wall < low.wall - 1e-9) low = { wall, s: Number.isFinite(t) ? s : null };
  }
  return low;
}

/**
 * A wall opening's top (sill_height_m + height_m) must not be above the wall's height: the profile's height_limit_m
 * (2.7 m when absent or 0), or under a sloping `top` or a `top_attach` (#341) the lowest height over the opening.
 */
function checkOpeningHeights(b, add) {
  for (const oid of ids(b.openings)) {
    const o = b.openings[oid];
    const host = wallOpening(b, o);
    const sill = sillOf(o), height = get(o, 'height_m');
    if (host === null || sill === null || !num(height)) continue;
    const shape = hostTop(b, host);
    const pid = get(host, 'profile_id');
    const profile = lookup(b.profiles, pid);
    if (shape === null || profile === undefined || profile === null) continue;
    const limit = get(profile, 'height_limit_m');
    let wall, source, wallFloat;
    if (num(limit) && limit > 0) {
      wall = limit; wallFloat = isFloatJson(limit); source = `profile "${pyStr(pid)}" height_limit_m`;
    } else {
      wall = DEFAULT_WALL_HEIGHT; wallFloat = true; source = `the default, as profile "${pyStr(pid)}" has no height_limit_m`;
    }
    const { points, planes } = shape;
    if (planes.length) {
      const pos = get(o, 'path_position'), width = get(o, 'width_m');
      if (!num(pos) || !num(width)) continue;
      const low = lowestHeight(points, planes, pos, width, wall);
      wall = low.wall; wallFloat = true;
      if (low.s !== null) source = `its sloping or attached top, ${trim(low.s)} m along the path`;
    }
    const top = sill + height;
    if (top > wall + TOL) {
      add('opening-too-tall', `openings/${oid}.json`, `sill_height_m (${pyStr(sill)}) + height_m (${pyStr(height)}) puts the top of the `
        + `opening at ${roundStr(top, 4, isFloatJson(sill) || isFloatJson(height))} m, above the ${roundStr(wall, 4, wallFloat)} m height of `
        + `host element "${pyStr(o.host_element_id)}" (${source})`, '/height_m');
    }
  }
}

/**
 * Two openings of one wall should not overlap: they overlap when their spans along the path and their vertical ranges
 * (sill_height_m to sill_height_m + height_m) both overlap, so a window above a door is fine. Reported once per pair,
 * on the later opening id. An opening without a numeric height_m is not compared.
 */
function checkOpeningOverlaps(b, add) {
  const byHost = new Map();
  for (const oid of Object.keys(b.openings).sort()) {
    const o = b.openings[oid];
    const sill = sillOf(o);
    if (wallOpening(b, o) === null || sill === null) continue;
    if (!(num(get(o, 'path_position')) && num(get(o, 'width_m')) && num(get(o, 'height_m')))) continue;
    const key = hkey(o.host_element_id);
    if (!byHost.has(key)) byHost.set(key, []);
    byHost.get(key).push({ oid, o, sill });
  }
  for (const group of byHost.values()) {
    group.forEach((a, i) => {
      for (const { oid: bid, o, sill: bsill } of group.slice(i + 1)) {
        const aEnd = a.o.path_position + a.o.width_m, bEnd = o.path_position + o.width_m;
        const along = Math.min(aEnd, bEnd) - Math.max(a.o.path_position, o.path_position);
        const up = Math.min(a.sill + a.o.height_m, bsill + o.height_m) - Math.max(a.sill, bsill);
        if (along > TOL && up > TOL) {
          const fAlong = [a.o.path_position, a.o.width_m, o.path_position, o.width_m].some(isFloatJson);
          const fUp = [a.sill, a.o.height_m, bsill, o.height_m].some(isFloatJson);
          add('opening-overlap', `openings/${bid}.json`, `overlaps opening "${a.oid}" on host element "${pyStr(a.o.host_element_id)}" `
            + `by ${roundStr(along, 4, fAlong)} m along the path and ${roundStr(up, 4, fUp)} m in height`, '/path_position');
        }
      }
    });
  }
}

/** A closed path's outline in plan as [[x, y]]: the start of each segment, an arc's mid point and a spline's points. */
function planRing(path) {
  const ring = [];
  for (const seg of iter(get(path, 'segments', []))) {
    if (!isDict(seg)) throw new TypeError('segment is not a dict');
    let pts;
    if (has(seg, 'points')) {
      const raw = get(seg, 'points');
      if (!truthy(raw)) pts = [];
      else if (Array.isArray(raw) || typeof raw === 'string') pts = Array.from(raw).slice(0, -1);
      else throw new TypeError('points cannot be sliced');
    } else {
      pts = [get(seg, 'start')];
      if (get(seg, 'type') === 'arc' && truthy(get(seg, 'mid'))) pts.push(seg.mid);
    }
    for (const p of pts) {
      if (!(isDict(p) && num(get(p, 'x')) && num(get(p, 'y')))) return null;
      ring.push([p.x, p.y]);
    }
  }
  return ring.length >= 3 ? ring : null;
}

/** Whether (x, y) is inside the ring or on its edge (within tol). */
function insideRing(ring, x, y, tol = 1e-6) {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
    if (Math.hypot(ax + t * dx - x, ay + t * dy - y) <= tol) return true;
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * dx / dy) inside = !inside;
  }
  return inside;
}

/** A slab opening's outline should lie inside its host slab's outline (#258); one that does not cuts nothing there. */
function checkSlabOpenings(b, add) {
  for (const oid of ids(b.openings)) {
    const o = b.openings[oid];
    const slab = lookup(b.slabs, get(o, 'host_element_id'));
    const outline = lookup(b.paths, get(o, 'boundary_path_id'));
    const boundary = lookup(b.paths, get(slab ?? {}, 'boundary_path_id'));
    if (!has(o, 'boundary_path_id') || !(truthy(slab) && truthy(outline) && truthy(boundary))) continue;
    const ring = planRing(outline), hostRing = planRing(boundary);
    if (ring === null || hostRing === null) continue;
    const out = ring.filter(([x, y]) => !insideRing(hostRing, x, y));
    if (out.length) {
      const [x, y] = out[0];
      add('opening-outside-slab', `openings/${oid}.json`,
        `${out.length} of the ${ring.length} points of boundary path "${pyStr(o.boundary_path_id)}" lie outside host slab `
        + `"${pyStr(o.host_element_id)}" (the first at x ${roundStr(x, 4, isFloatJson(x))}, y ${roundStr(y, 4, isFloatJson(y))})`,
        '/boundary_path_id');
    }
  }
}

// ── junctions and their details ──────────────────────────────────────────────

const kindOf = (element) => lookup(KIND_BY_IFC, get(element, 'ifc_type'), 'other');

/** A profile's band layers as (material, thickness) in order, as a comparable key; null when it is not a profile. */
function buildUp(profile) {
  if (!isDict(profile)) return null;
  const layers = iter(get(profile, 'assembly', [])).filter((l) => isDict(l) && get(l, 'type') !== 'region');
  return JSON.stringify(layers.map((l) => {
    const t = get(l, 'thickness');
    return [hkey(get(l, 'material_id')), pyRound(truthy(t) ? arith(t) : 0, 4)];
  }));
}

/**
 * A junction's detail must be drawn for what the junction joins: a member of each kind of element, drawn for the same
 * build-up, and for the junction's rule. A detail may have more members than the junction has elements, and one
 * member may stand for two elements of the same kind, so only a kind with no member at all counts. Warnings.
 */
function checkDetailFit(b, add) {
  for (const jid of ids(b.junctions)) {
    const j = b.junctions[jid];
    const detail = lookup(b.details, get(j, 'detail_id'));
    if (get(j, 'type') !== 'Junction' || detail === undefined || detail === null) continue;
    const rel = `junctions/${jid}.json`, did = j.detail_id;
    const members = iter(get(detail, 'members', [])).filter(isDict);
    iter(get(j, 'elements', [])).forEach((eid, i) => {
      const e = lookup(b.elements, eid);
      if (e === undefined || e === null) return;
      const kind = kindOf(e);
      const have = members.filter((m) => get(m, 'kind') === kind);
      if (!have.length) {
        const kinds = members.map((m) => pyStr(get(m, 'kind'))).sort().join(', ') || 'none';
        add('detail-kind-missing', rel, `detail "${pyStr(did)}" has no ${kind} member, so it is not drawn for "${pyStr(eid)}" `
          + `(members: ${kinds})`, `/elements/${i}`);
        return;
      }
      const mine = buildUp(lookup(b.profiles, get(e, 'profile_id')));
      const ups = new Set(have.map((m) => buildUp(lookup(b.profiles, get(m, 'profile_id')))));
      if (mine !== null && !ups.has(null) && !ups.has(mine)) {
        const names = have.map((m) => pyStr(get(m, 'profile_id'))).sort().join(', ');
        add('detail-profile-mismatch', rel, `element "${pyStr(eid)}" uses profile "${pyStr(get(e, 'profile_id'))}", whose layers differ from `
          + `every ${kind} member of detail "${pyStr(did)}" (${names}), so the detail was drawn for a different build-up`, `/elements/${i}`);
      }
    });
    const rule = get(get(detail, 'condition', {}), 'rule');
    if (truthy(rule) && truthy(get(j, 'rule')) && !pyEq(rule, j.rule)) {
      add('detail-rule-mismatch', rel, `the junction rule is "${pyStr(j.rule)}" but detail "${pyStr(did)}" is drawn for "${pyStr(rule)}"`, '/rule');
    }
  }
}

// ── stale details (#300) ─────────────────────────────────────────────────────

/**
 * What a detail member records of its profile when the detail is drawn (#300): the profile's width and the across-size
 * of each layer in assembly order, a band layer's thickness and a region layer's width across the profile (its
 * vertices' x extent). checkDetailDrawnFor compares the record with the profile as it is now. rules.py drawn_for.
 */
export function drawnFor(profile) {
  const layers = [];
  for (const layer of iter(get(profile, 'assembly', []))) {
    if (get(layer, 'type') === 'region') {
      const xs = iter(get(layer, 'vertices', [])).filter((v) => isDict(v) && num(get(v, 'x'))).map((v) => v.x);
      layers.push(xs.length ? pyRound(Math.max(...xs) - Math.min(...xs), 4) : 0);
    } else {
      const t = get(layer, 'thickness');
      layers.push(num(t) ? pyRound(t, 4) : 0);
    }
  }
  const width = get(profile, 'width');
  return { width_m: num(width) ? pyRound(width, 4) : pyRound(layers.reduce((s, v) => s + v, 0), 4), layers };
}

export const mm = (values) => values.map((v) => trim(v * 1000)).join(', ');
const same = (a, c) => num(a) && num(c) && pyRound(a, 4) === pyRound(c, 4);
const THERMAL_KEYS = ['u_value', 'thermal_transmittance', 'r_value'];

/**
 * The staleness test of a profile record (drawn_for, stands_for.drawn_for, property_basis) against the profile as it
 * is now: null when they match, else { now, wasWidth, wasLayers }. A record field that is absent is not compared.
 */
export function recordStale(record, profile) {
  const now = drawnFor(profile);
  const wasWidth = get(record, 'width_m'), wasLayers = get(record, 'layers');
  const staleW = wasWidth !== null && !same(wasWidth, now.width_m);
  const staleL = Array.isArray(wasLayers)
    && (wasLayers.length !== now.layers.length || !wasLayers.every((a, k) => same(a, now.layers[k])));
  return staleW || staleL ? { now, wasWidth, wasLayers } : null;
}

/** A stale record in words: `0.29 m wide with layers 102, 75, 100, 13 mm`, or `an unrecorded width`. */
function wasText({ wasWidth, wasLayers }) {
  const was = num(wasWidth) ? `${trim(wasWidth)} m wide` : 'an unrecorded width';
  return Array.isArray(wasLayers) && wasLayers.every(num) ? `${was} with layers ${mm(wasLayers)} mm` : was;
}

const nowText = ({ now }) => `${trim(now.width_m)} m wide with layers ${mm(now.layers)} mm`;

/** A detail's regions, as a list; none when the detail has no geometry. */
const regionsOf = (d) => iter(get(get(d, 'geometry', {}), 'regions', []));

/**
 * A detail drawn for one build-up still describes it after the profile changes (#300): each member may record
 * drawn_for, the profile as it was drawn, and each region that stands for a profile's layer may record it in
 * stands_for (#343); a member or region whose profile no longer matches the record is stale. One without the record is
 * not checked. A member's message names the junctions where the detail is placed, and any element using the profile
 * that carries a thermal property with no property_basis of its own, as information only.
 */
function checkDetailDrawnFor(b, add) {
  const placed = new Map();
  for (const jid of pySorted(Object.keys(b.junctions))) {
    const did = get(b.junctions[jid], 'detail_id');
    if (typeof did === 'string') {
      if (!placed.has(did)) placed.set(did, []);
      placed.get(did).push(jid);
    }
  }
  for (const did of ids(b.details)) {
    const d = b.details[did];
    const where = placed.has(did) ? `placed at ${placed.get(did).join(', ')}` : 'placed at no junction';
    iter(get(d, 'members', [])).forEach((m, i) => {
      const rec = isDict(m) ? get(m, 'drawn_for') : null;
      const profile = isDict(rec) ? lookup(b.profiles, get(m, 'profile_id')) : null;
      if (!isDict(profile)) return;
      const stale = recordStale(rec, profile);
      if (!stale) return;
      const pid = m.profile_id;
      let msg = `member "${pyStr(get(m, 'role'))}" was drawn for profile "${pyStr(pid)}" ${wasText(stale)}; the profile is now `
        + `${nowText(stale)}, so the layer_ends, placements, clip and regions of detail "${did}" may describe `
        + `the old build-up (${where})`;
      const found = new Map();
      for (const eid of Object.keys(b.elements)) {
        const e = b.elements[eid];
        if (!pyEq(get(e, 'profile_id'), pid)) continue;
        const props = get(e, 'properties');
        const basis = get(e, 'property_basis');
        for (const k of truthy(props) ? iter(props) : []) {
          if (isDict(basis) && isDict(lookup(basis, k))) continue;   // property-stale covers it
          if (typeof k === 'string' && THERMAL_KEYS.some((t) => k.toLowerCase().includes(t))) found.set(`${eid}\u0000${k}`, [eid, k]);
        }
      }
      const thermal = [...found.values()].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
      if (thermal.length) msg += `; ${thermal.map(([eid, k]) => `${k} of "${eid}"`).join(', ')} may also need recalculating`;
      add('detail-stale', `details/${did}.json`, msg, pointer('members', i, 'drawn_for'));
    });
    regionsOf(d).forEach((r, i) => {
      const stands = isDict(r) ? get(r, 'stands_for') : null;
      const rec = isDict(stands) ? get(stands, 'drawn_for') : null;
      const profile = isDict(rec) ? lookup(b.profiles, get(stands, 'profile_id')) : null;
      if (!isDict(profile)) return;
      const stale = recordStale(rec, profile);
      if (!stale) return;
      add('detail-stale', `details/${did}.json`, `region ${i} (${pyStr(get(r, 'material_id'))}) stands for layer ${pyStr(get(stands, 'layer'))} `
        + `of profile "${pyStr(stands.profile_id)}", drawn when it was ${wasText(stale)}; the profile is now ${nowText(stale)}, so the region `
        + `may describe the old build-up (${where})`, pointer('geometry', 'regions', i, 'stands_for', 'drawn_for'));
    });
  }
}

const LAYER_FIELDS = ['layer_ends', 'layer_units', 'layer_bonds', 'layer_starts'];

/**
 * A detail member's per-layer settings name layers by number; after a layer is removed from the profile a number may
 * name no layer (#300), and the setting is ignored. A region's stands_for names a layer of its profile likewise.
 */
function checkDetailLayers(b, add) {
  for (const did of ids(b.details)) {
    const d = b.details[did];
    iter(get(d, 'members', [])).forEach((m, i) => {
      const profile = lookup(b.profiles, get(m, 'profile_id'));
      if (!isDict(profile)) return;
      const have = iter(get(profile, 'assembly', [])).filter(isDict).map((l) => get(l, 'layer'));
      const names = have.map(pyStr).join(', ');
      const refs = [];
      const ins = get(m, 'insertion');
      if (isDict(ins) && has(ins, 'layer')) refs.push(['insertion', ins.layer, pointer('members', i, 'insertion', 'layer')]);
      for (const field of LAYER_FIELDS) {
        const list = get(m, field);
        iter(truthy(list) ? list : []).forEach((e, k) => {
          if (isDict(e) && has(e, 'layer')) refs.push([field, e.layer, pointer('members', i, field, k, 'layer')]);
        });
      }
      for (const [field, n, ptr] of refs) {
        if (!have.some((h) => pyEq(h, n))) {
          add('detail-layer-missing', `details/${did}.json`, `member "${pyStr(get(m, 'role'))}" ${field} names layer ${pyStr(n)}, but profile `
            + `"${pyStr(m.profile_id)}" has layers ${names}, so the setting is ignored`, ptr);
        }
      }
    });
    regionsOf(d).forEach((r, i) => {
      const stands = isDict(r) ? get(r, 'stands_for') : null;
      if (!isDict(stands) || !has(stands, 'layer')) return;
      const profile = lookup(b.profiles, get(stands, 'profile_id'));
      if (!isDict(profile)) return;
      const have = iter(get(profile, 'assembly', [])).filter(isDict).map((l) => get(l, 'layer'));
      if (have.some((h) => pyEq(h, stands.layer))) return;
      add('detail-layer-missing', `details/${did}.json`, `region ${i} (${pyStr(get(r, 'material_id'))}) stands for layer `
        + `${pyStr(stands.layer)}, but profile "${pyStr(stands.profile_id)}" has layers ${have.map(pyStr).join(', ')}`,
      pointer('geometry', 'regions', i, 'stands_for', 'layer'));
    });
  }
}

// ── stale properties (#343) ──────────────────────────────────────────────────

/**
 * An element's property worked out for one build-up (a U-value) may be wrong after the profile changes:
 * property_basis records, per property name, the profile's width and layers the value was worked out for.
 */
function checkPropertyStale(b, add) {
  for (const eid of ids(b.elements)) {
    const e = b.elements[eid];
    const basis = isDict(e) ? get(e, 'property_basis') : null;
    if (!isDict(basis)) continue;
    const props = get(e, 'properties');
    const pid = get(e, 'profile_id');
    for (const key of pySorted(Object.keys(basis))) {
      if (!isDict(props) || !has(props, key) || !isDict(basis[key])) continue;
      const profile = lookup(b.profiles, pid);
      if (!isDict(profile)) continue;
      const stale = recordStale(basis[key], profile);
      if (!stale) continue;
      add('property-stale', `elements/${eid}.json`, `${key} was worked out for profile "${pyStr(pid)}" ${wasText(stale)}; the profile is now `
        + `${nowText(stale)}, so the value may need recalculating`, pointer('property_basis', key));
    }
  }
}

/** material id -> layer name for each membrane layer of a profile (function membrane, or a membrane material). */
function membranesOf(profile, materials) {
  const out = new Map();
  for (const layer of iter(get(profile, 'assembly', []))) {
    const mid = get(layer, 'material_id');
    if (truthy(mid) && (get(layer, 'function') === 'membrane' || get(lookup(materials, mid, {}), 'category') === 'membrane')) {
      if (!out.has(hkey(mid))) out.set(hkey(mid), [mid, truthy(get(layer, 'name')) ? layer.name : mid]);
    }
  }
  return out;
}

/**
 * A membrane must not stop at a junction (#127). An element in the junction's priority runs through, so its membrane
 * does too. An element that ends at the junction must hand each membrane on: another element of the junction has a
 * layer in the same material, or the junction's detail draws a region in it to close the gap.
 */
function checkMembraneContinuity(b, add) {
  for (const jid of ids(b.junctions)) {
    const j = b.junctions[jid];
    if (get(j, 'type') !== 'Junction') continue;
    let els = [];
    iter(get(j, 'elements', [])).forEach((eid, i) => {
      if (has(b.elements, eid)) els.push([i, eid, lookup(b.profiles, get(b.elements[eid], 'profile_id'))]);
    });
    els = els.filter(([, , p]) => isDict(p)).map(([i, eid, p]) => [i, eid, membranesOf(p, b.materials)]);
    if (els.length < 2) continue;
    const priority = get(j, 'priority');
    const through = new Set(iter(truthy(priority) ? priority : []).map(hkey));
    const found = lookup(b.details, get(j, 'detail_id'));
    const detail = truthy(found) ? found : {};
    const drawn = new Set(iter(get(get(detail, 'geometry', {}), 'regions', [])).filter(isDict).map((r) => hkey(get(r, 'material_id'))));
    for (const [i, eid, mems] of els) {
      if (through.has(hkey(eid))) continue;
      const entries = new Map([...mems.values()].map(([mid, name]) => [mid, name]));
      for (const mid of pySorted([...entries.keys()])) {
        const k = hkey(mid);
        if (drawn.has(k) || els.some(([, oid, other]) => oid !== eid && other.has(k))) continue;
        const how = truthy(detail) ? `detail "${pyStr(j.detail_id)}" draws no region in it` : 'the junction has no detail to draw it';
        add('membrane-discontinuous', `junctions/${jid}.json`,
          `membrane "${pyStr(entries.get(mid))}" (${pyStr(mid)}) of "${pyStr(eid)}" stops at this junction: no other element here has a layer in ${pyStr(mid)} and ${how}`,
          `/elements/${i}`);
      }
    }
  }
}

// ── detail regions ───────────────────────────────────────────────────────────

/** A region's polygon as [{ x, y }], parameters at their defaults; null when a vertex cannot be read. */
function regionPolygon(region, params) {
  const pts = [];
  for (const v of iter(get(region, 'vertices', []))) {
    const xy = [];
    for (const axis of ['x', 'y']) {
      let c = isDict(v) ? get(v, axis) : null;
      if (isDict(c)) {
        const spec = lookup(params, get(c, 'param'), {});
        const dflt = isDict(spec) ? get(spec, 'default') : null;
        // value = offset + scale * parameter (detail.schema.json, "coordinate")
        c = num(dflt) ? arith(get(c, 'offset', 0)) + arith(get(c, 'scale', 1)) * dflt : null;
      }
      if (!num(c)) return null;
      xy.push(c);
    }
    pts.push({ x: xy[0], y: xy[1] });
  }
  return pts.length >= 3 ? pts : null;
}

function bbox(poly) {
  const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const regionPriority = (region) => { const p = get(region, 'priority', 0); return num(p) ? p : 0; };

/**
 * The overlapping regions of one detail as [{ i, j, area }] (i < j region indices, area in m²), as
 * check_region_overlaps judges them: a region wholly inside another, a membrane region (`membraneIds`, a Set of
 * membrane material ids) and two regions with different priorities are exempt. Parameters take their defaults.
 */
export function regionOverlaps(detail, membraneIds) {
  const params = isDict(get(detail, 'parameters')) ? detail.parameters : {};
  const regions = get(get(detail, 'geometry', {}), 'regions', []);
  const polys = [];
  iter(regions).forEach((r, ri) => {
    if (!isDict(r)) return;
    const p = regionPolygon(r, params);
    if (!p) return;
    const mid = get(r, 'material_id');
    hkey(mid);   // an unhashable material id throws, as `not in membrane` does
    if (typeof mid === 'string' && membraneIds.has(mid)) return;
    polys.push([ri, p, r, bbox(p)]);
  });
  const out = [];
  for (let n = 0; n < polys.length; n++) {
    const [ri, p, r, bp] = polys[n];
    for (const [rj, q, s, bq] of polys.slice(n + 1)) {
      if (bp[2] <= bq[0] || bq[2] <= bp[0] || bp[3] <= bq[1] || bq[3] <= bp[1]) continue;
      if (regionPriority(r) !== regionPriority(s)) continue;
      const shared = overlapArea(p, q);
      const inside = shared >= Math.min(Math.abs(area(p)), Math.abs(area(q))) - OVERLAP_AREA;
      if (shared > OVERLAP_AREA && !inside) out.push({ i: ri, j: rj, area: shared });
    }
  }
  return out;
}

/**
 * Two regions of one detail should not cover the same area (#279): the drawing shows only the later one, and
 * quantities count the shared area twice. Exemptions as regionOverlaps.
 */
function checkRegionOverlaps(b, add) {
  const membrane = new Set(Object.keys(b.materials).filter((mid) => get(b.materials[mid], 'category') === 'membrane'));
  for (const did of ids(b.details)) {
    const d = b.details[did];
    const regions = get(get(d, 'geometry', {}), 'regions', []);
    for (const { i, j, area: shared } of regionOverlaps(d, membrane)) {
      add('region-overlap', `details/${did}.json`,
        `regions ${i} (${pyStr(get(regions[i], 'material_id'))}) and ${j} (${pyStr(get(regions[j], 'material_id'))}) overlap by ${roundStr(shared * 1e6, 1)} mm²`,
        pointer('geometry', 'regions', j));
    }
  }
}

const RULES = [checkOpenings, checkOpeningHeights, checkOpeningOverlaps, checkSlabOpenings, checkDetailFit, checkDetailDrawnFor,
  checkDetailLayers, checkPropertyStale, checkMembraneContinuity, checkRegionOverlaps];
const FOLDERS = ['paths', 'profiles', 'elements', 'slabs', 'junctions', 'details', 'openings'];

/**
 * Run every design rule. `b` = { paths, profiles, elements, slabs, junctions, details, openings } each {id: doc},
 * plus b.materials = {id: material}. `add(code, path, message, pointer)` records a problem. A rule that throws on
 * malformed data is skipped (the problems it recorded before it threw stay), as check_rules does.
 */
export function checkRules(b, add) {
  const bundle = { materials: isDict(b.materials) ? b.materials : {} };
  for (const f of FOLDERS) bundle[f] = isDict(b[f]) ? b[f] : {};
  for (const rule of RULES) {
    try {
      rule(bundle, add);
    } catch {
      // malformed data the first tier reports; the rule cannot judge it
    }
  }
}
