/**
 * loadSlab.js
 *
 * Builds flat slab mesh data (typed arrays) from a Slab entity and its
 * closed boundary Path.
 *
 * Geometry:
 *   The boundary polygon has N unique vertices (the closing vertex that
 *   duplicates the first is stripped). The slab solid has:
 *     - Top face    (N verts, indices 0..N-1)      normal = (0, 0, +1)
 *     - Bottom face (N verts, indices N..2N-1)     normal = (0, 0, -1)
 *     - N side quads (4 verts each, separate for flat normals)
 *                   indices 2N..6N-1
 *
 *   Total vertices : 6N
 *   Total triangles: top (N-2) + bottom (N-2) + sides (2N) = 4N - 4
 *   Total indices  : (4N-4) × 3 = 12N - 12
 *
 * Coordinate system: right-hand, Z-up.
 * Top face is at elevation_m; bottom face at elevation_m - thickness_m.
 * The top and bottom faces are ear-clipped, so collinear vertices may give
 * fewer than N - 2 triangles each; the index array is trimmed to fit.
 *
 * A slab with edge slopes (#338) has one top and one bottom face per sloping edge (roofSlopes.js) and an upright side
 * wherever a face meets the outline; elevation_m is then the top face at the outline.
 */
import { polygonTriangles } from '../geometry/polygonTriangles.js';
import { hasEdgeSlopes, roofFaces } from '../geometry/roofSlopes.js';

/**
 * Extract unique polygon vertices from a closed path's line segments.
 * The last point (closing edge's end) is stripped when it equals the first.
 *
 * @param {object} pathData - parsed OEBF path JSON
 * @returns {{ x: number, y: number }[]}  2-D polygon vertices
 */
function _polygonFromPath(pathData) {
  const pts = [];
  for (const seg of pathData.segments) {
    if (seg.type !== 'line') continue; // arc segments deferred to v0.2
    pts.push({ x: seg.start.x, y: seg.start.y });
  }
  return pts;
}

/** Whether the middle of the plan segment p-q lies on the outline. */
function _onOutline(outline, p, q) {
  const x = (p.x + q.x) / 2, y = (p.y + q.y) / 2;
  return outline.some((a, i) => {
    const b = outline[(i + 1) % outline.length], dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(a.x + dx * t - x, a.y + dy * t - y) < 1e-6;
  });
}

/** The typed arrays of a slab with edge slopes (#338): flat-shaded, each face with its own vertices. */
function _roofArrays(faces, outline, topZ, thickness) {
  const positions = [], normals = [], indices = [];
  const add = (pts, n, tris) => {
    const base = positions.length / 3;
    for (const p of pts) { positions.push(...p); normals.push(...n); }
    for (const t of tris) indices.push(...t.map(i => base + i));
  };
  for (const { poly } of faces) {
    const tris = polygonTriangles(poly);
    const top = poly.map(p => [p.x, p.y, topZ + p.rise]);
    const low = ([x, y, z]) => [x, y, z - thickness];
    // Newell's normal: it points up, as the face runs counter-clockwise in plan
    const n = [0, 0, 0];
    top.forEach((a, i) => {
      const b = top[(i + 1) % top.length];
      n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    });
    const l = Math.hypot(...n) || 1;
    add(top, n.map(v => v / l), tris);
    add(top.map(low), n.map(v => -v / l), tris.map(([a, b, c]) => [a, c, b]));
    poly.forEach((p, i) => {
      const j = (i + 1) % poly.length, q = poly[j], len = Math.hypot(q.x - p.x, q.y - p.y);
      if (!_onOutline(outline, p, q)) return;   // a ridge, hip or valley
      add([low(top[i]), low(top[j]), top[j], top[i]], [(q.y - p.y) / len, -(q.x - p.x) / len, 0], [[0, 1, 2], [0, 2, 3]]);
    });
  }
  return { vertices: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}

/**
 * Build slab mesh data (typed arrays, no Three.js dependency).
 *
 * @param {object} slabData  - parsed slab entity JSON
 * @param {object} pathData  - parsed boundary path JSON (must be closed)
 * @returns {{ vertices: Float32Array, normals: Float32Array,
 *             indices: Uint32Array, materialId: string,
 *             elementId: string, description: string }}
 */
export function buildSlabMeshData(slabData, pathData) {
  const poly    = _polygonFromPath(pathData);
  const N       = poly.length;
  const topZ    = slabData.elevation_m ?? 0.0;
  const botZ    = topZ - slabData.thickness_m;

  const meta = {
    materialId:  slabData.material_id,
    elementId:   slabData.id,
    description: slabData.description ?? '',
    ...(slabData.function ? { function: slabData.function } : {}),
  };

  if (hasEdgeSlopes(slabData)) {
    const roof = roofFaces(slabData, pathData);
    if (!roof.error) return { ..._roofArrays(roof.faces, poly, topZ, slabData.thickness_m), ...meta };
    console.warn(`[OEBF] Slab ${slabData.id}: edge slopes give no roof (${roof.error}); drawn flat`);
  }

  // --- Allocate buffers ---
  const totalVerts   = 6 * N;
  const totalIndices = (4 * N - 4) * 3;
  const positions = new Float32Array(totalVerts * 3);
  const normals   = new Float32Array(totalVerts * 3);
  const indices   = new Uint32Array(totalIndices);

  let vi = 0; // vertex write cursor (in floats ÷ 3 → vertex index)
  let ii = 0; // index write cursor

  function writeVert(x, y, z, nx, ny, nz) {
    const base = vi * 3;
    positions[base]     = x;  positions[base + 1] = y;  positions[base + 2] = z;
    normals[base]       = nx; normals[base + 1]   = ny; normals[base + 2]   = nz;
    return vi++;
  }

  // --- Top face (N verts, indices 0..N-1) ---
  const topBase = vi;
  for (const p of poly) writeVert(p.x, p.y, topZ, 0, 0, 1);

  // Ear-clipped, so an L-shaped or other non-convex slab is filled correctly (#170)
  const faceTris = polygonTriangles(poly);
  for (const [a, b, c] of faceTris) {
    indices[ii++] = topBase + a;
    indices[ii++] = topBase + b;
    indices[ii++] = topBase + c;
  }

  // --- Bottom face (N verts, indices N..2N-1) reversed winding ---
  const botBase = vi;
  for (const p of poly) writeVert(p.x, p.y, botZ, 0, 0, -1);

  for (const [a, b, c] of faceTris) {
    indices[ii++] = botBase + a;
    indices[ii++] = botBase + c;
    indices[ii++] = botBase + b;
  }

  // --- Side faces (N quads, 4 separate verts per quad for flat normals) ---
  for (let i = 0; i < N; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % N];

    // Outward normal: perpendicular to edge in XY, pointing away from polygon
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.sqrt(ex * ex + ey * ey) || 1;
    // Rotate edge 90° clockwise for outward normal (CCW polygon convention)
    const nx = ey / len;
    const ny = -ex / len;

    const v0 = writeVert(a.x, a.y, topZ, nx, ny, 0);  // top-left
    const v1 = writeVert(b.x, b.y, topZ, nx, ny, 0);  // top-right
    const v2 = writeVert(b.x, b.y, botZ, nx, ny, 0);  // bottom-right
    const v3 = writeVert(a.x, a.y, botZ, nx, ny, 0);  // bottom-left

    indices[ii++] = v0; indices[ii++] = v1; indices[ii++] = v2;
    indices[ii++] = v0; indices[ii++] = v2; indices[ii++] = v3;
  }

  return {
    vertices:    positions,
    normals,
    // ear clipping drops collinear vertices, so there may be fewer than N - 2 face triangles
    indices:     ii === indices.length ? indices : indices.slice(0, ii),
    ...meta,
  };
}
