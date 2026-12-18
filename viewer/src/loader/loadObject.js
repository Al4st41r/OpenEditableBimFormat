/**
 * loadObject.js — Draw an OEBF Object (a door or window placed on a wall) in the 3D view.
 *
 * An Object takes its size from its Symbol (`width_m`, `depth_m`, `height_m`, with
 * `parameter_overrides` on top). If it names an Opening it fills that opening: it is centred
 * on it and rests on its sill. Otherwise `path_position` is its centre along the host path.
 * A free-standing object (#316) has no host: it names `position` (the centre of its symbol's bottom face, model
 * coordinates) and `rotation_deg` (about Z, anticlockwise from above; 0 runs the width along +X) instead.
 *
 * Every object is depth-tested, so one inside a wall (a tie, or a door with no opening) is hidden by the wall (#172).
 * Such an object is marked `userData.xrayable`; the editor's X-ray toggle (scene/renderMode.js applyXray) draws it
 * over the wall instead.
 */

import * as THREE from 'three';
import { parsePath } from './loadPath.js';
import { frameAlong } from '../path/pathSampler.js';

export { frameAlong };
import { symbolParts, partsExtent } from './symbolParts.js';
import { instancedEdgesGeometry } from '../scene/instancedEdges.js';
import { applyOpacity, materialOpacityIn } from '../scene/materialOpacity.js';

const MAX_INSTANCES = 500;

/**
 * Where an Object sits, how big it is, and where each of its instances stands.
 * @returns {{ x: number, y: number, z: number, angle: number, width: number, depth: number, height: number,
 *   instances: Array<{ x: number, y: number, z: number, angle: number }> }}
 *   `angle` is the wall direction about Z (radians), or rotation_deg for a free-standing object; the symbol's width
 *   runs along the turned local x. x, y, z is the centre of the first instance's bottom face
 */
export function objectPlacement(object, symbolDef, pathData, openingDef = null) {
  const parts = symbolParts(symbolDef, object.parameter_overrides ?? {});
  const extent = partsExtent(parts);
  if (isFreeObject(object)) return freePlacement(object, extent);
  let width = extent.x;
  let along = object.path_position ?? 0;
  let base = object.base_height_m ?? 0;
  if (openingDef) {
    width = Math.min(width, openingDef.width_m);
    along = openingDef.path_position + openingDef.width_m / 2;
    base = openingDef.sill_height_m ?? 0;
  }
  const grid = object.array ?? {};
  const nAlong = Math.min(MAX_INSTANCES, Math.max(1, grid.count_along ?? 1));
  const nUp = Math.min(MAX_INSTANCES, Math.max(1, grid.count_up ?? 1));
  const points = parsePath(pathData).points;
  const instances = [];
  for (let j = 0; j < nUp && instances.length < MAX_INSTANCES; j++) {
    for (let i = 0; i < nAlong && instances.length < MAX_INSTANCES; i++) {
      const { point, angle } = frameAlong(points, along + i * (grid.spacing_along_m ?? 0));
      instances.push({ x: point[0], y: point[1], z: point[2] + base + j * (grid.spacing_up_m ?? 0), angle });
    }
  }
  return { ...instances[0], width, depth: extent.y, height: extent.z, instances, inOpening: !!openingDef };
}

/** True when an Object stands free (#316): it names a position rather than a host wall and path. */
export function isFreeObject(object) {
  return !!object?.position;
}

/** Instances of a free-standing object: from its position along the turned width (cos r, sin r) and up Z. */
function freePlacement(object, extent) {
  const { x = 0, y = 0, z = 0 } = object.position;
  const angle = ((object.rotation_deg ?? 0) * Math.PI) / 180;
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const grid = object.array ?? {};
  const nAlong = Math.min(MAX_INSTANCES, Math.max(1, grid.count_along ?? 1));
  const nUp = Math.min(MAX_INSTANCES, Math.max(1, grid.count_up ?? 1));
  const sAlong = grid.spacing_along_m ?? 0, sUp = grid.spacing_up_m ?? 0;
  const instances = [];
  for (let j = 0; j < nUp && instances.length < MAX_INSTANCES; j++) {
    for (let i = 0; i < nAlong && instances.length < MAX_INSTANCES; i++) {
      instances.push({ x: x + i * sAlong * ux, y: y + i * sAlong * uy, z: z + j * sUp, angle });
    }
  }
  return { ...instances[0], width: extent.x, depth: extent.y, height: extent.z, instances, inOpening: false };
}

const DEFAULT_COLOUR = 0x8b6b4a;

function partGeometry(part) {
  let g;
  if (part.shape === 'cylinder') {
    g = new THREE.CylinderGeometry(part.radius_m, part.radius_m, part.length_m, 16);   // along Y
    const axis = part.axis ?? 'z';
    if (axis === 'z') g.rotateX(Math.PI / 2); else if (axis === 'x') g.rotateZ(Math.PI / 2);
  } else {
    g = new THREE.BoxGeometry(part.size_m.x, part.size_m.y, part.size_m.z);
  }
  g.translate(part.offset_m.x, part.offset_m.y, part.offset_m.z);
  return g;
}

/**
 * Every instance of an object as one InstancedMesh per part (so a grid of wall ties is a handful of draw calls).
 * Every instance gets edge lines, merged into one LineSegments (#154). Depth-tested like the walls; one not in an
 * opening is marked `userData.xrayable` so X-ray can draw it over its wall (#172).
 * Each part takes its material's opacity (scene/materialOpacity.js, #272): below 1 it is see-through; at 0 its faces
 * draw nothing, but its outline ('object-edges', always shown) stays and the mesh can still be picked.
 *
 * @param {object} placement - from objectPlacement
 * @param {string} id
 * @param {import('./symbolParts.js').Part[]} parts
 * @param {(materialId?: string) => number|string|undefined} [colourOf]
 * @param {(materialId?: string) => number|undefined} [opacityOf]  the material's opacity, 0 to 1 (opacityLookup)
 */
export function buildObjectGroup(placement, id, parts, colourOf = () => undefined, opacityOf = () => undefined) {
  const group = new THREE.Group();
  const { instances } = placement;
  const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 0, 1);
  for (const part of parts) {
    const geometry = partGeometry(part);
    // Standard, as the walls are: the editor lights by its environment map, which a Lambert material ignores,
    // so a face turned from the one direct light (a south-facing door) went black
    const material = applyOpacity(new THREE.MeshStandardMaterial({
      roughness: 0.8, metalness: 0,
      color: colourOf(part.material_id) ?? DEFAULT_COLOUR, side: THREE.DoubleSide,
    }), opacityOf(part.material_id));
    const mesh = new THREE.InstancedMesh(geometry, material, instances.length);
    const matrices = instances.map((inst) => new THREE.Matrix4().compose(
      new THREE.Vector3(inst.x, inst.y, inst.z), q.setFromAxisAngle(up, inst.angle), new THREE.Vector3(1, 1, 1)));
    matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.renderOrder = 3;
    mesh.userData.renderOrder = 3;                     // what the render mode puts back after lines mode
    mesh.frustumCulled = false;   // the bounding sphere of an instanced mesh is its first instance's
    mesh.userData.xrayable = !placement.inOpening;   // in an opening the wall is cut and it is seen through the hole
    group.add(mesh);
    // every instance's outline as one line set (#154); a grid too big to outline keeps its colour in lines mode
    const edgeGeometry = instancedEdgesGeometry(geometry, matrices, 1);
    mesh.userData.outlined = !!edgeGeometry;
    if (edgeGeometry) {
      const edges = new THREE.LineSegments(edgeGeometry, new THREE.LineBasicMaterial({ color: 0x3a2a18 }));
      edges.renderOrder = 4;
      edges.name = 'object-edges';
      edges.userData.colour = 0x3a2a18;
      edges.userData.xrayable = !placement.inOpening;
      group.add(edges);
    }
  }
  group.userData.objectId = id;
  return group;
}

/** Read an Object's symbol, host path and opening through `readJson(relPath)` and work out its parts and placement. */
export function loadObjectPlacement(object, readJson) {
  const symbolDef = readJson(`symbols/${object.symbol_id}.json`);
  const free = isFreeObject(object);   // a free-standing object has no path or opening to read (#316)
  const pathData = free ? null : readJson(`paths/${object.path_id}.json`);
  const openingDef = !free && object.opening_id ? readJson(`openings/${object.opening_id}.json`) : null;
  return { placement: objectPlacement(object, symbolDef, pathData, openingDef), parts: symbolParts(symbolDef, object.parameter_overrides ?? {}) };
}

/** A colour lookup over a bundle's material list: library colour_hex by material id. */
export function colourLookup(materials = []) {
  const byId = new Map(materials.map((m) => [m.id, m.colour_hex]));
  return (id) => byId.get(id);
}

/** An opacity lookup over a bundle's material list: the library material's opacity by id, 1 if it has none (#272). */
export function opacityLookup(materials = []) {
  const byId = new Map(materials.map((m) => [m.id, m]));
  return (id) => materialOpacityIn(byId, id);
}
