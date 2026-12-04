/**
 * materialOpacity.js — A material's own opacity (materials.schema.json `opacity`, 0 to 1) on a Three.js material (#269).
 *
 * Below 1 the material is see-through and writes no depth, so the solids behind it still draw (air is 0.15). At 0 the
 * faces draw nothing, but the mesh is still there to pick, and its outline is drawn (OUTLINE_ONLY below). The value is
 * kept in `material.userData.opacity`, so a mode that changes the opacity for a while (X-ray, renderMode.js) can put
 * it back. A missing or non-numeric value is 1; 0 is a value, never "missing".
 */

/** The opacity a material asks for, 0 to 1; anything that is not a number is 1. */
export function opacityOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

/** A material's opacity from a material map (an object or a Map, id -> material), 1 if it has none. */
export function materialOpacityIn(materials, id) {
  const m = materials instanceof Map ? materials.get(id) : materials?.[id];
  return opacityOf(m?.opacity);
}

/**
 * Give a Three.js material its own opacity, and keep it in userData for later. Returns the material.
 * @param {import('three').Material} material
 * @param {number|undefined} value
 */
export function applyOpacity(material, value) {
  const o = opacityOf(value);
  material.userData.opacity = o;
  material.opacity = o;
  material.transparent = o < 1;
  material.depthWrite = o >= 1;   // a see-through face must not hide the faces behind it
  material.needsUpdate = true;
  return material;
}

/** The opacity a material was built with (applyOpacity), 1 if none was kept. */
export const ownOpacity = (material) => opacityOf(material?.userData?.opacity);

/** userData flag on an 'edges' child: its solid has opacity 0, so the outline is shown in every render mode. */
export const OUTLINE_ONLY = 'outlineOnly';
