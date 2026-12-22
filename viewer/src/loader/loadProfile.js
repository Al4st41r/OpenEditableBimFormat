/**
 * loadProfile.js
 *
 * Builds an array of 2D layer shapes from an OEBF profile's assembly definition.
 * Each shape is a polygon in profile space, ready to be swept along a path by
 * the sweep geometry engine.
 *
 * Profile space convention:
 *   X — runs across the wall thickness, left face = 0 before origin offset applied.
 *   Y — runs along wall height, 0 = base.
 *   Origin.x — distance from the left face to the sweep centreline.
 *
 * Two layer types are supported:
 *   Band layer   — rectangular strip defined by `thickness`. Layers are stacked
 *                  left-to-right using a running cursor.
 *   Region layer — arbitrary polygon defined by `vertices` in profile space
 *                  (metres). The origin offset is applied but the cursor is not
 *                  advanced (region layers are positioned absolutely).
 */

import { layerRepeat } from '../detail-editor/memberShapes.js';

const round6 = (x) => Math.round(x * 1e6) / 1e6;
const UNSET_MATERIAL = 'mat-unset';

/** A library material id as it is written into a bundle: materials.schema.json requires the "mat-" prefix. */
export const bundleMaterialId = (id) => (String(id).startsWith('mat-') ? String(id) : `mat-${id}`);

const MATERIAL_FIELDS = new Set(['id', 'type', 'name', 'category', 'colour_hex', 'opacity', 'ifc_material_name', 'properties', 'interactions']);

/**
 * A material from the editor's default library (viewer/public/library) in the bundle's format
 * (issue #100): prefixed id, type, and the library-only fields (carbon, density, conductivity,
 * source, notes) kept under `properties`, since the schema allows nothing else.
 */
export function libraryMaterialToBundle(lib) {
  const extras = Object.fromEntries(Object.entries(lib).filter(([k]) => !MATERIAL_FIELDS.has(k)));
  return {
    id: bundleMaterialId(lib.id),
    type: 'Material',
    name: lib.name ?? lib.id,
    category: lib.category ?? 'imported',
    colour_hex: lib.colour_hex ?? '#888888',
    ...(typeof lib.opacity === 'number' ? { opacity: lib.opacity } : {}),
    ...(lib.ifc_material_name ? { ifc_material_name: lib.ifc_material_name } : {}),
    properties: { ...extras, ...(lib.properties ?? {}) },
    interactions: lib.interactions ?? {},
  };
}

/**
 * Convert a library profile (layers[], thickness_m, origin_x; see public/library/profiles/)
 * to the bundle profile format (assembly[], thickness, origin) the viewer and schema use.
 * A layer with no material (an air cavity) gets the placeholder 'mat-unset'. origin_x of 0
 * or absent means "centred on the path", like a profile made in the profile editor.
 *
 * With `mapMaterial` (the library browser passes bundleMaterialId) layer material ids are
 * rewritten to match the converted materials; without it they are left as they are.
 */
export function libraryProfileToBundle(lib, { mapMaterial = (id) => id } = {}) {
  const layers = lib.layers ?? [];
  const width = round6(layers.reduce((sum, l) => sum + (l.thickness_m ?? 0), 0));
  const originX = lib.origin_x > 0 ? lib.origin_x : round6(width / 2);
  return {
    '$schema':    'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/profile.schema.json',
    id:           lib.id,
    type:         'Profile',
    description:  lib.description ?? lib.id,
    ...(lib.profile_type ? { profile_type: lib.profile_type } : {}),
    svg_file:     `profiles/${lib.id}.svg`,
    width,
    height:       null,
    origin:       { x: originX, y: 0 },
    alignment:    'center',
    assembly:     layers.map((l, i) => ({
      layer:       i + 1,
      name:        l.name ?? l.id ?? `Layer ${i + 1}`,
      material_id: l.material_id ? mapMaterial(l.material_id) : UNSET_MATERIAL,
      thickness:   l.thickness_m,
      function:    l.function ?? 'structure',
    })),
  };
}

/** The profile in bundle format: bundle profiles are returned as they are, library profiles are converted. */
export function normaliseProfile(profileData) {
  if (Array.isArray(profileData?.assembly)) return profileData;
  if (Array.isArray(profileData?.layers)) return libraryProfileToBundle(profileData);
  throw new Error(`Profile "${profileData?.id}" has neither assembly nor layers, so it cannot be swept`);
}

/** The height of a wall's band layers when the profile gives none (OEBF-GUIDE, "Profile height"). */
export const DEFAULT_WALL_HEIGHT_M = 2.7;

/**
 * How tall a profile's band layers are swept, in metres above the path: the profile's `height_limit_m` when it is
 * above zero (an IFC import puts the wall's height there; the NMB parapet is 0.66 m), else DEFAULT_WALL_HEIGHT_M.
 */
export function profileSweepHeight(profileData) {
  const h = profileData?.height_limit_m;
  return typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : DEFAULT_WALL_HEIGHT_M;
}

/**
 * Build an array of 2D layer shapes from a profile's assembly definition.
 *
 * @param {object} profileData - OEBF profile JSON.
 * @param {number} [wallHeight] - Height of the band layers in metres; by default profileSweepHeight(profileData).
 * @returns {Array<{ points: Array<{x,y}>, materialId: string, width: number, function: string, layer: number }>}
 */
export function buildProfileShape(profileData, wallHeight) {
  profileData = normaliseProfile(profileData);
  if (wallHeight === undefined) wallHeight = profileSweepHeight(profileData);
  const shapes = [];
  const originX = profileData.origin?.x ?? (profileData.width / 2);
  let cursor = 0; // running X position from the left face (before origin offset)

  for (const [index, layer] of profileData.assembly.entries()) {
    const key = layer.layer ?? index + 1;   // the layer's number in the profile, as details refer to it (#206)
    if (layer.type === 'region') {
      // Region layer: arbitrary polygon with explicit vertices in profile space.
      // Must have at least 3 vertices to form a valid polygon.
      if (!Array.isArray(layer.vertices) || layer.vertices.length < 3) continue;
      // a region that repeats (#182) is swept as units in courses up to the profile height (sweep.js)
      const repeat = layerRepeat(layer);
      shapes.push({
        materialId: layer.material_id,
        function:   layer.function,
        layer:      key,
        width:      0,
        // Apply origin offset so region coordinates align with band layers.
        points: layer.vertices.map(v => ({ x: v.x - originX, y: v.y })),
        ...(repeat ? { repeat, rowTop: wallHeight } : {}),
        ...(repeat && typeof layer.joint_material_id === 'string' ? { jointMaterialId: layer.joint_material_id } : {}),
      });
    } else {
      // Band layer: rectangular strip of given thickness.
      const x0 = cursor - originX;
      const x1 = cursor + layer.thickness - originX;
      cursor += layer.thickness;
      shapes.push({
        materialId: layer.material_id,
        function:   layer.function,
        layer:      key,
        width:      layer.thickness,
        // Counter-clockwise rectangle in profile space (XY)
        points: [
          { x: x0, y: 0 },
          { x: x1, y: 0 },
          { x: x1, y: wallHeight },
          { x: x0, y: wallHeight },
        ],
      });
    }
  }

  return shapes;
}
