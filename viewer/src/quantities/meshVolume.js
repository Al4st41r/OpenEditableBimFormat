/**
 * meshVolume.js — Volumes of the swept meshes, after junction trim planes and inside opening boxes (#235).
 *
 * The quantities panel measures the meshes the 3D view draws (sweep.js), so a layer cut at a corner, bonded in
 * courses, swept fixed or twisted, or cut down by a sloping top is counted as it is drawn.
 *
 * Volume by the divergence theorem with the field F = (0, 0, z - c): V = sum over the boundary of (z - c) n_z dA. A
 * face on a vertical plane has n_z = 0, and a face on the horizontal plane z = c has z - c = 0, so neither adds
 * anything. The volume of a closed mesh cut by vertical planes, and below z = c, is then the sum over its triangles,
 * each clipped to the kept side, with no cap faces to build. Junction trim planes are vertical where the paths are
 * level; a trim plane that is not vertical is cut with its cap (junction-trimmer.js trimMeshByPlanes) first.
 *
 * Pure: no DOM and no three.js.
 */

import { trimMeshByPlanes } from '../junction-trimmer.js';
import { frameAlong } from '../path/pathSampler.js';
import { parsePath } from '../loader/loadPath.js';

/** How far across the wall an opening's box reaches (openingCut.js CUT_DEPTH_M, repeated here to keep three.js out). */
export const OPENING_DEPTH_M = 1.5;

const VERTICAL_EPS = 1e-9;

/** Sutherland-Hodgman: the part of a polygon (arrays [x, y, z]) on the kept side of a plane, dot(p - o, n) >= 0. */
function clipPolygon(poly, n, o) {
  const out = [];
  const d = (p) => (p[0] - o[0]) * n[0] + (p[1] - o[1]) * n[1] + (p[2] - o[2]) * n[2];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = d(a), db = d(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  return out;
}

/** A mesh with any plane that is not vertical cut off (with its cap), and the vertical planes left to clip. */
function splitPlanes(mesh, planes) {
  const vertical = [], sloping = [];
  for (const p of planes) (Math.abs(p.normal[2]) <= VERTICAL_EPS ? vertical : sloping).push(p);
  if (!sloping.length) return { mesh, vertical };
  const v = mesh.vertices, ix = mesh.indices;
  const vertices = [];
  for (let i = 0; i < v.length; i += 3) vertices.push([v[i], v[i + 1], v[i + 2]]);
  const faces = [];
  for (let i = 0; i < ix.length; i += 3) faces.push([ix[i], ix[i + 1], ix[i + 2]]);
  const trimmed = trimMeshByPlanes({ vertices, faces }, sloping);
  return {
    mesh: {
      vertices: Float64Array.from(trimmed.vertices.flat()),
      indices: Uint32Array.from(trimmed.faces.flatMap((f) => (f.length === 3 ? f : f.slice(1).flatMap((_, k) => (k < f.length - 2 ? [f[0], f[k + 1], f[k + 2]] : []))))),
    },
    vertical,
  };
}

/**
 * The volume, m3, of the part of a closed triangle mesh on the kept side of every plane (dot(p - origin, normal) >= 0)
 * and, when `below` is given, below z = below.
 *
 * @param {{ vertices: ArrayLike<number>, indices: ArrayLike<number> }} mesh - x, y, z per vertex; three indices per triangle
 * @param {Array<{ normal: number[], origin: number[] }>} [planes]
 * @param {number|null} [below]
 * @returns {number}
 */
export function meshVolume(mesh, planes = [], below = null) {
  const { mesh: m, vertical } = splitPlanes(mesh, planes);
  const v = m.vertices, ix = m.indices;
  if (!ix?.length) return 0;
  // measured from a point near the mesh, so Float32 coordinates far from the origin keep their precision
  const c = below ?? v[2];
  const ox = v[0], oy = v[1];
  const planesLocal = vertical.map((p) => ({ n: p.normal, o: [p.origin[0] - ox, p.origin[1] - oy, p.origin[2] - c] }));
  if (below !== null) planesLocal.push({ n: [0, 0, -1], o: [0, 0, 0] });
  const pt = (i) => [v[i * 3] - ox, v[i * 3 + 1] - oy, v[i * 3 + 2] - c];
  let total = 0;
  for (let t = 0; t < ix.length; t += 3) {
    let poly = [pt(ix[t]), pt(ix[t + 1]), pt(ix[t + 2])];
    for (const p of planesLocal) {
      poly = clipPolygon(poly, p.n, p.o);
      if (poly.length < 3) break;
    }
    if (poly.length < 3) continue;
    const p0 = poly[0];
    for (let k = 1; k < poly.length - 1; k++) {
      const p1 = poly[k], p2 = poly[k + 1];
      const areaZ = ((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])) / 2;
      total += areaZ * (p0[2] + p1[2] + p2[2]) / 3;
    }
  }
  return total;
}

/**
 * The box an opening cuts through its host (as openingCut.js openingBox and cutterOf place it): `width_m` along the
 * wall direction at the middle of the opening, OPENING_DEPTH_M across, from the sill up `height_m`.
 *
 * @returns {{ planes: Array<{ normal: number[], origin: number[] }>, z0: number, z1: number } | null} the four
 *   vertical faces as planes facing in, and the sill and head heights; null for an opening that starts past the end of
 *   its path, which the 3D view does not cut
 */
export function openingBoxPlanes(opening, pathData) {
  const parsed = parsePath(pathData);
  if (!(opening.path_position < parsed.length)) return null;
  const { point, angle } = frameAlong(parsed.points, opening.path_position + opening.width_m / 2);
  const u = [Math.cos(angle), Math.sin(angle), 0], w = [-Math.sin(angle), Math.cos(angle), 0];
  const at = (dir, s) => [point[0] + dir[0] * s, point[1] + dir[1] * s, point[2]];
  const neg = (dir) => dir.map((x) => -x);
  const hw = opening.width_m / 2, hd = OPENING_DEPTH_M / 2;
  const z0 = point[2] + (opening.sill_height_m ?? 0);
  return {
    planes: [
      { normal: u, origin: at(u, -hw) }, { normal: neg(u), origin: at(u, hw) },
      { normal: w, origin: at(w, -hd) }, { normal: neg(w), origin: at(w, hd) },
    ],
    z0,
    z1: z0 + opening.height_m,
  };
}

/** The volume of the part of a mesh (inside `planes`) that an opening's box takes out. */
export function openingVolume(mesh, planes, box) {
  const inside = [...planes, ...box.planes];
  return Math.max(0, meshVolume(mesh, inside, box.z1) - meshVolume(mesh, inside, box.z0));
}
