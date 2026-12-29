/**
 * georeference.js — model.json's `georeference` block as coordinate maths. Local coordinates are never changed; these
 * functions convert them to the map and relate two bundles that share a projected CRS.
 *
 *   E = eastings + s * (a*x - o*y),  N = northings + s * (o*x + a*y),  H = orthogonal_height + s * z
 *
 * where (a, o) is the x axis direction made unit length and s the scale; E, N and H are in the map unit.
 */

const PREFIX = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10,
  DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12 };

/** Metres per unit of a map unit name: an SI length name with prefix, FOOT, 'US SURVEY FOOT'; else null. */
export function unitMetres(name) {
  const up = String(name ?? '').trim().toUpperCase();
  if (up === 'FOOT') return 0.3048;
  if (up === 'US SURVEY FOOT') return 1200 / 3937;
  const m = /^([A-Z]*?)METRE$/.exec(up);
  if (!m) return null;
  if (!m[1]) return 1;
  return PREFIX[m[1]] ?? null;
}

function frame(georef) {
  const mc = georef?.map_conversion;
  if (!mc) return null;
  const a0 = mc.x_axis_abscissa ?? 1, o0 = mc.x_axis_ordinate ?? 0;
  const len = Math.hypot(a0, o0);
  const s = mc.scale ?? 1;
  if (!(len > 0) || !(s > 0)) return null;
  return { e: mc.eastings, n: mc.northings, h: mc.orthogonal_height, a: a0 / len, o: o0 / len, s };
}

/** Local [x, y, z] metres to map [E, N, H] in the map unit. */
export function localToMap(georef, [x, y, z = 0]) {
  const f = frame(georef);
  if (!f) return null;
  return [f.e + f.s * (f.a * x - f.o * y), f.n + f.s * (f.o * x + f.a * y), f.h + f.s * z];
}

/** Map [E, N, H] in the map unit to local [x, y, z] metres. */
export function mapToLocal(georef, [E, N, H = 0]) {
  const f = frame(georef);
  if (!f) return null;
  const dE = E - f.e, dN = N - f.n;
  return [(f.a * dE + f.o * dN) / f.s, (-f.o * dE + f.a * dN) / f.s, (H - f.h) / f.s];
}

/**
 * The 4x4 column-major matrix (THREE.Matrix4.fromArray) taking bundle B's local coordinates to bundle A's local frame,
 * or null when either has no map_conversion, the projected CRS names differ (case-insensitively; both missing is
 * allowed) or a map unit is unknown.
 */
export function relativeTransform(georefA, georefB) {
  const fa = frame(georefA), fb = frame(georefB);
  if (!fa || !fb) return null;
  const nameA = (georefA.projected_crs?.name ?? '').trim().toLowerCase();
  const nameB = (georefB.projected_crs?.name ?? '').trim().toLowerCase();
  if (nameA !== nameB) return null;
  const ka = unitMetres(georefA.projected_crs?.map_unit ?? 'METRE');
  const kb = unitMetres(georefB.projected_crs?.map_unit ?? 'METRE');
  if (ka == null || kb == null) return null;
  const k = kb / ka;
  // B's map coordinates in A's map unit: scale by kb / ka
  const g = (p) => mapToLocal(georefA, localToMap(georefB, p).map(v => v * k));
  const o = g([0, 0, 0]);
  const cols = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(p => g(p).map((v, i) => v - o[i]));
  return [...cols[0], 0, ...cols[1], 0, ...cols[2], 0, ...o, 1];
}

const BUNDLES = { neither: 'neither bundle', a: 'the first bundle', b: 'the second bundle', tagA: 'first', tagB: 'second' };

/**
 * relativeTransform, with the reason in plain English when there is none: `{ matrix, reason }`, one of them null.
 * "First" is bundle A, "second" bundle B, unless `names` calls them something else (bundleMove.js).
 */
export function alignment(georefA, georefB, names = BUNDLES) {
  const no = (reason) => ({ matrix: null, reason });
  const mcA = georefA?.map_conversion, mcB = georefB?.map_conversion;
  if (!mcA && !mcB) return no(`${names.neither} has a map conversion in its georeference`);
  if (!mcA) return no(`${names.a} has no map conversion in its georeference`);
  if (!mcB) return no(`${names.b} has no map conversion in its georeference`);
  const unusable = (which) => no(`the map conversion of ${which} cannot be used (zero-length x axis, or scale not above 0)`);
  if (!frame(georefA)) return unusable(names.a);
  if (!frame(georefB)) return unusable(names.b);
  const matrix = relativeTransform(georefA, georefB);
  if (matrix) return matrix.every(Number.isFinite) ? { matrix, reason: null }
    : no('a map conversion has no eastings, northings or height');
  const crs = (g) => (g.projected_crs?.name ?? '').trim();
  if (crs(georefA).toLowerCase() !== crs(georefB).toLowerCase()) {
    return no(`their coordinate reference systems differ: ${crs(georefA) || 'none named'} (${names.tagA}) and ${crs(georefB) || 'none named'} (${names.tagB})`);
  }
  for (const [g, which] of [[georefA, names.a], [georefB, names.b]]) {
    const unit = g.projected_crs?.map_unit ?? 'METRE';
    if (unitMetres(unit) == null) return no(`the map unit "${unit}" of ${which} is not known`);
  }
  return no('their georeferences cannot be related');
}
