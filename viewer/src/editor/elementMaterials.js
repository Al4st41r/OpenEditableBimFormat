/**
 * elementMaterials.js — The materials an element or slab uses, for the properties panel's Materials fold (#269).
 *
 * A wall (or any swept element) uses its profile's layer materials and, for a layer drawn as units, the joint
 * material. A slab uses its own material_id and, when it is laid up from a slab profile, that profile's layer
 * materials. Each id is listed once, in the order first met.
 */

/** The material ids of a profile's layers: each layer's material_id, then its joint_material_id if it has one. */
export function profileMaterialIds(profile) {
  const out = [];
  for (const layer of profile?.assembly ?? []) {
    if (layer?.material_id) out.push(layer.material_id);
    if (layer?.joint_material_id) out.push(layer.joint_material_id);
  }
  return out;
}

/**
 * @param {'element'|'slab'} kind
 * @param {object|null} entity  the element or slab JSON
 * @param {object|null} profile its profile (a wall's profile, or a slab's slab profile), if any
 * @returns {string[]} material ids, without repeats
 */
export function elementMaterialIds(kind, entity, profile) {
  const ids = [];
  if (kind === 'slab' && entity?.material_id) ids.push(entity.material_id);
  ids.push(...profileMaterialIds(profile));
  return [...new Set(ids)];
}
