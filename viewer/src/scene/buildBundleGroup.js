/**
 * buildBundleGroup.js — A loaded bundle (loadBundle / loadBundleZstd) as a THREE.Group, and what a viewer showing two
 * bundles (#352) needs to place and dispose of one.
 */

import * as THREE from 'three';
import { buildThreeMesh } from './buildMesh.js';
import { applyOpacity } from './materialOpacity.js';
import { applyJunctionClipping, buildCustomJunctionMesh, buildJunctionDetailMeshes } from '../junction-renderer.js';
import { ensureDetailMaterials } from '../detail/detailMaterials.js';
import { applyCsgJunctions } from '../junction-csg.js';
import { buildObjectGroup, colourLookup, opacityLookup } from '../loader/loadObject.js';
import { cutOpenings, openingFaces } from '../geometry/openingCut.js';
import { buildOpeningOutline } from '../loader/loadOpening.js';
import { buildArrayGroup } from '../array/arrayRenderer.js';
import { buildSymbolGeometries, symbolMaterials } from '../loader/loadSymbol.js';
import { buildGridLineSegments } from '../loader/loadGrid.js';
import { buildSpaceOverlay } from '../spaces/spaceOverlay.js';

/**
 * Build at identity: caps, CSG and opening cuts work in matrixWorld, so placeGroup() comes afterwards. The space
 * overlay is returned apart, to be added once the model has been measured (a label must not widen the framing).
 *
 * @returns {{ group: THREE.Group, referenceGrid: THREE.Group, spaceOverlay: THREE.Group|null }}
 */
export function buildBundleGroup({ meshes, manifest, junctions, arrays, grids, openings = [], materials = [], objects = [], derivedSpaces = [] }) {
  const group = new THREE.Group();
  group.name = manifest.project_name;
  for (const meshData of meshes) group.add(buildThreeMesh(meshData));
  applyJunctionClipping(group, junctions);
  applyCsgJunctions(group, junctions);

  // Build material map for custom junction rendering
  const matMap = new Map();
  for (const meshData of meshes) {
    if (meshData.materialId && !matMap.has(meshData.materialId)) {
      matMap.set(meshData.materialId, applyOpacity(new THREE.MeshLambertMaterial({
        color: new THREE.Color(meshData.colour ?? '#888888'),
        side: THREE.DoubleSide,
      }), meshData.opacity));
    }
  }
  for (const junction of junctions) {
    if (junction.rule === 'custom' && junction.geomData) {
      const customMesh = buildCustomJunctionMesh(junction.geomData, matMap);
      group.add(customMesh);
    }
  }

  // Junctions drawn from reusable details (junction.detailGeometry, see detail/loadDetails.js).
  // Own material map with a polygon offset so faces flush against a wall do not z-fight.
  const detailMatMap = new Map();
  ensureDetailMaterials(detailMatMap, junctions, materials, (hex, m) => applyOpacity(new THREE.MeshLambertMaterial({
    color: new THREE.Color(hex), side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }), m?.opacity));
  for (const detail of buildJunctionDetailMeshes(junctions, detailMatMap)) group.add(detail);

  // Render arrays (InstancedMesh per symbol layer)
  for (const { arrayDef, pathPoints, symbolDef } of arrays) {
    try {
      const symMatMap = symbolMaterials(symbolDef, materials);
      const sourceGeometries = buildSymbolGeometries(symbolDef, symMatMap);
      const arrayGroup = buildArrayGroup(arrayDef, pathPoints, sourceGeometries);
      group.add(arrayGroup);
    } catch (err) {
      console.warn(`[OEBF] Skipping array render ${arrayDef.id}: ${err.message}`);
    }
  }

  // Render structural grids as subtle line segments
  const referenceGrid = new THREE.Group();
  referenceGrid.name = 'reference-grid';
  group.add(referenceGrid);
  for (const grid of grids) {
    const { positions } = buildGridLineSegments(grid);
    if (positions.length === 0) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color: 0x555555, opacity: 0.5, transparent: true });
    const lines = new THREE.LineSegments(geometry, material);
    lines.userData.gridId = grid.id;
    referenceGrid.add(lines);
  }

  // doors and windows are holes in their walls; a slab opening is a hole through its slab (#258)
  cutOpenings(group, openings.filter((o) => o.opening).map(({ opening, pathData }) => ({ opening, pathData })));

  // Opening outlines (yellow), drawn on the wall faces round the hole now it is cut (#153), or at a slab's top and bottom
  for (const { positions: onPath, openingId, opening, pathData } of openings) {
    const faces = opening ? openingFaces(group, opening, pathData) : null;
    const positions = faces ? buildOpeningOutline(opening, pathData, faces).positions : onPath;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const lines = new THREE.LineSegments(
      geometry,
      new THREE.LineBasicMaterial({ color: 0xddaa44, linewidth: 2 }),
    );
    lines.userData.openingId = openingId;
    group.add(lines);
  }

  const objectColour = colourLookup(materials);
  const objectOpacity = opacityLookup(materials);   // a see-through material is drawn see-through on a door or tie (#272)
  for (const { object, placement, parts } of objects) group.add(buildObjectGroup(placement, object.id, parts, objectColour, objectOpacity));

  return { group, referenceGrid, spaceOverlay: derivedSpaces.length ? buildSpaceOverlay(derivedSpaces) : null };
}

/**
 * Give a freshly built group its place (column-major 4x4, georeference.js). Clipping planes are read in world space,
 * so each is moved by the same matrix, once: planes and their arrays are shared between meshes and outlines.
 * Geometry is not touched. Call once per group.
 */
export function placeGroup(group, matrix) {
  group.matrixAutoUpdate = false;
  group.matrix.fromArray(matrix);
  group.matrixWorldNeedsUpdate = true;
  const planes = new Set();
  group.traverse((o) => {
    for (const m of [o.material ?? []].flat()) for (const p of m.clippingPlanes ?? []) planes.add(p);
  });
  for (const p of planes) p.applyMatrix4(group.matrix);
  group.updateMatrixWorld(true);
}

/** Free a group's geometries, materials and label textures; shared and array materials are fine. */
export function disposeGroup(group) {
  group.traverse((child) => {
    child.geometry?.dispose();
    for (const m of [child.material ?? []].flat()) {
      if (child.isSprite) m.map?.dispose();   // a space label's canvas (#302)
      m.dispose();
    }
  });
}
