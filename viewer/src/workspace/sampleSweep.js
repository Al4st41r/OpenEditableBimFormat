/**
 * sampleSweep.js — The 3D view of a profile in the workspace (#225): the profile swept along a straight sample
 * length, built the way the model editor builds a wall. Pure: no DOM, no Three.js.
 *
 *   wall, or a slab with its layers across x   buildProfileShape + sweepProfile, as loadBundle sweeps an element: the
 *       bands rise to the profile's height limit (2.7 m without one), and a region that repeats is laid in courses
 *       along the sample (brick courses, studs) by the sweep's own coursing.
 *   slab aligned to a face (stacked, #195)     laid flat: the bands stacked from the origin face (buildMemberShapes in
 *       section, as the detail drawings stack them), across the plan width, swept along the sample. Region layers are
 *       drawn in the same frame (x from the left edge, y into the slab), each as one piece: how a region repeats on a
 *       real slab is still open (#221).
 *
 * The path runs along world +x from the origin, so profile x lies along world -y (the sweep's binormal) and profile y
 * is world z. The model has the shape AxoViewer.setModel takes: one solid per layer, `mesh` in world space, and lines
 * for the height limit and FFL.
 */

import { buildProfileShape, profileSweepHeight } from '../loader/loadProfile.js';
import { sweepProfile } from '../geometry/sweep.js';
import { buildMemberShapes, isStackedSlab } from '../detail-editor/memberShapes.js';

export const DEFAULT_SAMPLE_LENGTH_M = 1.2;
export const MIN_SAMPLE_LENGTH_M = 0.1;
export const MAX_SAMPLE_LENGTH_M = 20;

/** A sample length within bounds; anything that is not a positive number gives the default. */
export function clampSampleLength(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SAMPLE_LENGTH_M;
  return Math.min(MAX_SAMPLE_LENGTH_M, Math.max(MIN_SAMPLE_LENGTH_M, n));
}

const layerKey = (layer, i) => layer.layer ?? i + 1;

/**
 * The profile's section as the sample sweeps it: one shape per layer drawn, with the index of its layer in the
 * profile's assembly (the profile editor's layer list).
 * @returns {{ stacked: boolean, shapes: Array<{ index, kind: 'band'|'region', points, materialId, function, repeat?, rowTop? }> }}
 */
export function sampleSection(profile) {
  const assembly = profile?.assembly;
  if (!Array.isArray(assembly)) throw new Error(`Profile "${profile?.id}" has no assembly`);
  if (isStackedSlab(profile)) {
    const built = buildMemberShapes({ role: 'sample', placement: {} }, profile, { plane: 'section' });
    const shapes = built.shapes.map((s) => ({ index: s.layer, kind: 'band', points: s.points, materialId: s.materialId, function: s.function }));
    const originX = profile.origin?.x ?? (profile.width ?? 1) / 2;
    const down = profile.alignment === 'top-face' ? -1 : 1;
    assembly.forEach((layer, index) => {
      if (layer.type !== 'region' || !Array.isArray(layer.vertices) || layer.vertices.length < 3) return;
      shapes.push({ index, kind: 'region', points: layer.vertices.map((v) => ({ x: v.x - originX, y: down * v.y })), materialId: layer.material_id, function: layer.function });
    });
    return { stacked: true, shapes };
  }
  const indexOf = new Map(assembly.map((l, i) => [layerKey(l, i), i]));
  const shapes = buildProfileShape(profile).map((s) => ({
    ...s, index: indexOf.get(s.layer), kind: s.width > 0 ? 'band' : 'region',
  }));
  return { stacked: false, shapes };
}

function meshBounds(meshes) {
  const b = { min: { x: Infinity, y: Infinity, z: Infinity }, max: { x: -Infinity, y: -Infinity, z: -Infinity } };
  for (const m of meshes) {
    const v = m.vertices;
    for (let i = 0; i < v.length; i += 3) {
      b.min.x = Math.min(b.min.x, v[i]); b.max.x = Math.max(b.max.x, v[i]);
      b.min.y = Math.min(b.min.y, v[i + 1]); b.max.y = Math.max(b.max.y, v[i + 1]);
      b.min.z = Math.min(b.min.z, v[i + 2]); b.max.z = Math.max(b.max.z, v[i + 2]);
    }
  }
  return Number.isFinite(b.min.x) ? b : null;
}

/** A closed outline at height z around the plan of the sample, as segments. */
function ring(b, z, kind) {
  const c = [[b.min.x, b.min.y], [b.max.x, b.min.y], [b.max.x, b.max.y], [b.min.x, b.max.y]];
  return c.map(([x, y], i) => ({ kind, a: { x, y, z }, b: { x: c[(i + 1) % 4][0], y: c[(i + 1) % 4][1], z } }));
}

/**
 * @param {object} profile - profile JSON (as the profile editor builds it from its unsaved state)
 * @param {{ length?: number }} [opts]
 * @returns {{ plane: 'sweep', kind: 'wall'|'slab'|'stacked-slab', length: number, height: number|null,
 *   prisms: Array<{ id, kind: 'member'|'region', layer, materialId, function, points, mesh, w0, w1 }>,
 *   lines: Array<{ kind: 'limit'|'ffl', a, b }>, bounds: object|null, clip: null, refLines: [], warnings: string[] }}
 *   prisms[].layer is the layer's index in the profile's assembly; a band is a 'member' solid, a region a 'region'.
 */
export function buildSampleSweep(profile, { length = DEFAULT_SAMPLE_LENGTH_M } = {}) {
  const L = clampSampleLength(length);
  const { stacked, shapes } = sampleSection(profile);
  const path = [{ x: 0, y: 0, z: 0 }, { x: L, y: 0, z: 0 }];
  const meshes = sweepProfile(path, shapes);
  const prisms = meshes.map((m, i) => {
    const s = shapes[i];
    return {
      id: `layer-${s.index}`, kind: s.kind === 'band' ? 'member' : 'region', layer: s.index,
      materialId: m.materialId, function: s.function, points: s.points, w0: 0, w1: L,
      mesh: { vertices: m.vertices, normals: m.normals, indices: m.indices },
    };
  });
  const bounds = meshBounds(meshes);
  const lines = [];
  const height = stacked ? null : profileSweepHeight(profile);
  if (bounds && !stacked) {
    if (profile.height_limit_m > 0) lines.push(...ring(bounds, profile.height_limit_m, 'limit'));
    if (Number.isFinite(profile.ffl_m)) {
      // the FFL along both faces of the sample
      lines.push({ kind: 'ffl', a: { x: 0, y: bounds.min.y, z: profile.ffl_m }, b: { x: L, y: bounds.min.y, z: profile.ffl_m } },
        { kind: 'ffl', a: { x: 0, y: bounds.max.y, z: profile.ffl_m }, b: { x: L, y: bounds.max.y, z: profile.ffl_m } });
    }
  }
  const warnings = shapes.length ? [] : ['This profile has no layers to sweep.'];
  return {
    plane: 'sweep', kind: stacked ? 'stacked-slab' : profile.profile_type === 'slab' ? 'slab' : 'wall',
    length: L, height, prisms, lines, bounds, clip: null, refLines: [], warnings,
  };
}

/** The solids drawn from one layer of the profile (by its index in the layer list). */
export function solidIdsOfLayer(model, index) {
  if (!model || !Number.isInteger(index)) return [];
  return model.prisms.filter((p) => p.layer === index).map((p) => p.id);
}

/** The layer index a solid was swept from, or null. */
export function layerOfSolid(model, id) {
  const p = id ? model?.prisms.find((x) => x.id === id) : null;
  return p ? p.layer : null;
}

/**
 * The sample sweep of the profile on screen, rebuilt only when the profile or the length has changed (as liveModel.js
 * does for a detail). update() says whether the profile is the one shown before, so the 3D pane keeps its camera
 * through an edit and frames a newly opened profile.
 */
export function createSampleLive({ build = buildSampleSweep } = {}) {
  let key = null;
  let model = null;
  let profileId = null;
  return {
    current: () => model,
    /**
     * @param {object|null} profile
     * @param {number} length
     * @returns {{ model: object|null, changed: boolean, sameProfile: boolean, error: string|null }}
     */
    update(profile, length) {
      const next = profile ? JSON.stringify([profile, length]) : '';
      const sameProfile = !!profile && profile.id === profileId;
      if (next === key) return { model, changed: false, sameProfile, error: null };
      key = next;
      profileId = profile?.id ?? null;
      if (!profile) { model = null; return { model, changed: true, sameProfile: false, error: null }; }
      try {
        model = build(profile, { length });
        return { model, changed: true, sameProfile, error: null };
      } catch (err) {
        // a half-made edit can fail to sweep; the pane keeps the last sample it could draw
        return { model, changed: false, sameProfile, error: err.message };
      }
    },
    reset() { key = null; model = null; profileId = null; },
  };
}
