/**
 * loadBundle.js
 *
 * Loads an OEBF bundle from a FileSystemDirectoryHandle (File System Access API)
 * and runs the full geometry pipeline for each element:
 *
 *   parsePath → buildProfileShape → sweepProfile (honouring the element's
 *   sweep_mode, caps and offsets) → material colour lookup
 *
 * Returns flat mesh data objects (typed arrays + metadata) ready for
 * buildThreeMesh() in scene/buildMesh.js.
 *
 * Elements that fail to load (missing files, schema errors) are skipped with
 * a console.warn — a partial scene is better than a blank one.
 *
 * See: docs/plans/2026-02-22-oebf-implementation.md — Task 11
 *      github.com issues #17 (bundle loading strategy)
 */

import { shapesForView, coursingOn } from '../scene/coursing.js';
import { parsePath }           from './loadPath.js';
import { buildProfileShape }   from './loadProfile.js';
import { sweepProfile, meshesWithBeds, sweepOptionsFromElement } from '../geometry/sweep.js';
import { junctionBonds }      from '../geometry/junctionBonds.js';
import { buildSlabMeshData }   from './loadSlab.js';
import { usesStackedProfile, buildStackedSlabMeshes } from '../geometry/slabProfile.js';
import { buildOpeningOutline, isSlabOpening, openingPathId, slabFaces } from './loadOpening.js';
import { resolveTopAttach } from '../geometry/topAttach.js';
import { loadObjectPlacement } from './loadObject.js';
import { loadDetails, detailContext } from '../detail/loadDetails.js';
import { isMembrane }        from '../membrane.js';
import { deriveSpaces, readSpaceInputs } from '../spaces/bundleSpaces.js';

/**
 * Load an OEBF bundle from a File System Access API directory handle, or through `readJson` (eg a bundle store).
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @returns {Promise<{ meshes: Array, manifest: object, junctions: Array, arrays: Array, grids: Array, openings: Array, objects: Array, details: Array, spaces: Array, derivedSpaces: Array, materials: Array, georeference: object|null }>}
 */
export async function loadBundle(dirHandle, { readJson = null, courses = coursingOn() } = {}) {
  // a reader in place of the handle: the editor reads through its bundle store, which holds unsaved edits (#223)
  const read = readJson ?? ((rel) => _readJson(dirHandle, rel));
  const manifest  = await read('manifest.json');
  const model     = await read('model.json');
  const materials = await read('materials/library.json');

  const matMap = {};
  for (const m of materials.materials) matMap[m.id] = m;

  const meshes = [];
  const prepared = [];   // elements read; swept below, once the junctions are known (#191)

  for (const elementId of model.elements) {
    try {
      // a top attached to a slab or roof above (#305) becomes one more top plane
      const element  = await resolveTopAttach(await read(`elements/${elementId}.json`), read);
      const pathData = await read(`paths/${element.path_id}.json`);
      const profData = await read(`profiles/${element.profile_id}.json`);

      const parsedPath    = parsePath(pathData);
      const profileShapes = buildProfileShape(profData);
      prepared.push({ id: elementId, element, points: parsedPath.points, shapes: shapesForView(profileShapes, courses), options: sweepOptionsFromElement(element), profile: profData });
    } catch (err) {
      console.warn(`[OEBF] Skipping element ${elementId}: ${err.message}`);
    }
  }

  const junctions = [];
  for (const junctionId of (model.junctions ?? [])) {
    try {
      const junction = await read(`junctions/${junctionId}.json`);
      if (junction.rule === 'custom' && junction.custom_geometry) {
        junction.geomData = await read(`junctions/${junction.custom_geometry}`,
        );
      }
      junctions.push(junction);
    } catch (err) {
      console.warn(`[OEBF] Skipping junction ${junctionId}: ${err.message}`);
    }
  }

  // the details are read first, so a corner can take its layer ends from its detail (#206)
  const readRel = read;
  const detailCtx = await detailContext(readRel, model, new Map(prepared.map(p => [p.profile.id, p.profile])));
  const bonds = junctionBonds(prepared, junctions, { ...detailCtx, courses });
  for (const { id: elementId, element, points, shapes, options } of prepared) {
    try {
      const sweptMeshes = meshesWithBeds(sweepProfile(points, shapes, { ...options, bonds: bonds.get(elementId) }));

      for (const sm of sweptMeshes) {
        const mat = matMap[sm.materialId];
        meshes.push({
          ...sm,
          elementId,
          colour:      mat?.colour_hex ?? '#888888',
          opacity:     mat?.opacity,
          membrane:    isMembrane({ function: sm.function, material: mat }),
          description: element.description,
        });
      }
    } catch (err) {
      console.warn(`[OEBF] Skipping element ${elementId}: ${err.message}`);
    }
  }

  const slabFacesById = new Map();   // for the faces of a slab opening's outline (#258)
  for (const slabId of (model.slabs ?? [])) {
    try {
      const slab     = await read(`slabs/${slabId}.json`);
      const pathData = await read(`paths/${slab.boundary_path_id}.json`);
      slabFacesById.set(slab.id ?? slabId, slabFaces(slab, pathData));
      const mat      = matMap[slab.material_id];
      let profile = null;
      if (slab.profile_id) {
        try { profile = await read(`profiles/${slab.profile_id}.json`); } catch { profile = null; }
        if (!usesStackedProfile(slab, profile)) {
          console.warn(`[OEBF] Slab ${slabId}: profile ${slab.profile_id} is missing or not a slab profile aligned to a face; drawn as a plain slab`);
          profile = null;
        }
      }
      if (profile) {
        for (const entry of buildStackedSlabMeshes(slab, pathData, profile)) {
          const m = matMap[entry.materialId];
          meshes.push({
            ...entry,
            colour: m?.colour_hex ?? '#888888',
            opacity: m?.opacity,
            membrane: isMembrane({ function: entry.function, material: m }),
          });
        }
        continue;
      }
      meshes.push({
        ...buildSlabMeshData(slab, pathData),
        colour: mat?.colour_hex ?? '#888888',
        opacity: mat?.opacity,
        membrane: isMembrane({ function: slab.function, material: mat }),
        description: slab.description ?? '',
      });
    } catch (err) {
      console.warn(`[OEBF] Skipping slab ${slabId}: ${err.message}`);
    }
  }

  const arrays = [];
  for (const arrayId of (model.arrays ?? [])) {
    try {
      const arrayDef   = await read(`arrays/${arrayId}.json`);
      const pathData   = await read(`paths/${arrayDef.path_id}.json`);
      const symbolDef  = await read(`symbols/${arrayDef.source_id}.json`);
      const parsedPath = parsePath(pathData);
      arrays.push({ arrayDef, pathPoints: parsedPath.points, symbolDef });
    } catch (err) {
      console.warn(`[OEBF] Skipping array ${arrayId}: ${err.message}`);
    }
  }

  const grids = [];
  for (const gridId of (model.grids ?? [])) {
    try {
      const grid = await read(`grids/${gridId}.json`);
      grids.push(grid);
    } catch (err) {
      console.warn(`[OEBF] Skipping grid ${gridId}: ${err.message}`);
    }
  }

  const openings = [];
  for (const openingId of (model.openings ?? [])) {
    try {
      const opening  = await read(`openings/${openingId}.json`);
      // a slab opening reads its plan outline, a wall opening its host's path (#258)
      const pathData = await read(`paths/${openingPathId(opening)}.json`);
      const faces = isSlabOpening(opening) ? slabFacesById.get(opening.host_element_id) ?? null : null;
      openings.push({ ...buildOpeningOutline(opening, pathData, faces), opening, pathData });
    } catch (err) {
      console.warn(`[OEBF] Skipping opening ${openingId}: ${err.message}`);
    }
  }

  // Objects (doors, windows) are drawn from their symbol, host path and opening; read those up front
  const objects = [];
  for (const objectId of (model.objects ?? [])) {
    try {
      const object = await read(`objects/${objectId}.json`);
      const files = {};
      // a free-standing object (#316) has a position and no path or opening
      const hosted = !object.position;
      for (const rel of [`symbols/${object.symbol_id}.json`, ...(hosted ? [`paths/${object.path_id}.json`] : []), ...(hosted && object.opening_id ? [`openings/${object.opening_id}.json`] : [])]) {
        files[rel] = await read(rel);
      }
      objects.push({ object, ...loadObjectPlacement(object, (rel) => files[rel]) });
    } catch (err) {
      console.warn(`[OEBF] Skipping object ${objectId}: ${err.message}`);
    }
  }

  const details = await loadDetails({
    readJson: readRel,
    model, junctions, grids, details: detailCtx.details,
  });

  // spaces (#302) are seed points; their boundaries are derived from the walls when needed (spaces/bundleSpaces.js)
  const spaces = [];
  for (const spaceId of (model.spaces ?? [])) {
    try {
      spaces.push(await read(`spaces/${spaceId}.json`));
    } catch (err) {
      console.warn(`[OEBF] Skipping space ${spaceId}: ${err.message}`);
    }
  }

  // their boundaries, areas and perimeters, derived from the walls of their storeys (drawn by spaces/spaceOverlay.js)
  const derivedSpaces = spaces.length ? deriveSpaces(await readSpaceInputs(read, model)) : [];

  return { meshes, manifest, junctions, arrays, grids, openings, objects, details, spaces, derivedSpaces, materials: materials.materials,
    georeference: model.georeference ?? null };
}

/**
 * Read and parse a JSON file from a directory handle, supporting sub-paths.
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {string} relativePath - e.g. "elements/element-wall.json"
 * @returns {Promise<object>}
 */
async function _readJson(dirHandle, relativePath) {
  const parts = relativePath.split('/');
  let handle = dirHandle;
  for (let i = 0; i < parts.length - 1; i++) {
    handle = await handle.getDirectoryHandle(parts[i]);
  }
  const fileHandle = await handle.getFileHandle(parts.at(-1));
  const file = await fileHandle.getFile();
  return JSON.parse(await file.text());
}
