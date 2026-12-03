/**
 * membrane.js — How membranes and tapes are drawn (issue #127; design: docs/plans/2026-11-12-membranes-design.md).
 *
 * A membrane (DPC, DPM, vapour control layer, breather membrane, tape) is a layer a fraction of a millimetre thick.
 * It keeps its real nominal thickness in the model, so quantities and the layer stack stay true, but it is drawn
 * so that it can always be seen:
 *
 *   2D (profile editor, detail editor, detail review): its outline is stroked with a heavy pen on top of every
 *   other line, so a 0.5 mm sheet reads as one heavy line at any scale.
 *   3D: its faces get the smallest depth bias (every other solid is pushed further back), so where a membrane
 *   shares a plane with another solid the membrane wins, and its outline is always shown so it is visible when
 *   its faces are thinner than a pixel.
 *
 * A layer or solid is a membrane when its function is 'membrane' or its material's category is 'membrane'.
 */

import { PEN_SERIES } from './lineweights.js';

/** Default pen for a membrane line, in millimetres at print scale. A layer's `outline_mm` overrides it. */
export const MEMBRANE_PEN_MM = 0.5;

/** Pen for a membrane line in the "thin" display mode: lighter than the default, still heavier than a hairline. */
export const MEMBRANE_THIN_PEN_MM = 0.25;

/** Ink for membrane lines in 2D and 3D: a dark shade of the membrane function colour (#6ec8c8). */
export const MEMBRANE_INK = '#1f6b6b';

/** The polygon-offset units a membrane's faces get in 3D. Every other solid gets more (buildMesh.depthBiasUnits). */
export const MEMBRANE_DEPTH_UNITS = 1;

/**
 * @param {{ function?: string, material?: { category?: string } }} [item]
 * @returns {boolean}
 */
export function isMembrane({ function: fn, material } = {}) {
  return fn === 'membrane' || material?.category === 'membrane';
}

/**
 * The pen weight of a membrane line, in millimetres: the layer's `outline_mm` when it is a pen in the series,
 * otherwise MEMBRANE_PEN_MM (MEMBRANE_THIN_PEN_MM in thin mode).
 *
 * @param {{ layer?: { outline_mm?: number }, thin?: boolean }} [opts]
 */
export function membranePenMm({ layer, thin = false } = {}) {
  if (thin) return MEMBRANE_THIN_PEN_MM;
  return PEN_SERIES.includes(layer?.outline_mm) ? layer.outline_mm : MEMBRANE_PEN_MM;
}

const r6 = (x) => Math.round(x * 1e6) / 1e6;

/**
 * Where the profile editor draws each membrane layer: a line along the middle of a band layer, or the outline
 * of a region layer. Coordinates are the profile canvas's own (x across the profile from the left face, y as
 * the canvas has it).
 *
 * @param {Array<object>} layers - profile assembly layers
 * @param {object} matMap - material id -> material
 * @param {{ stacked?: boolean, alignment?: string, planWidth?: number, wallHeight?: number }} [opts]
 *   stacked: a face-aligned slab profile, whose bands run across the canvas, profile y measured from the origin face
 *   into the slab (down from a top face, up from a bottom face; #195; see profileCanvas._renderStacked)
 * @returns {Array<{ index: number, closed: boolean, points: Array<{x:number,y:number}> }>}
 */
export function profileMembraneMarks(layers, matMap = {}, { stacked = false, alignment, planWidth = 1, wallHeight = 2.7 } = {}) {
  const marks = [];
  let cursor = 0;
  layers.forEach((layer, index) => {
    const membrane = isMembrane({ function: layer.function, material: matMap[layer.material_id] });
    if (layer.type === 'region') {
      if (membrane && Array.isArray(layer.vertices) && layer.vertices.length >= 3) {
        marks.push({ index, closed: true, points: layer.vertices.map((v) => ({ x: v.x, y: v.y })) });
      }
      return;
    }
    const t = layer.thickness ?? 0;
    const mid = r6(cursor + t / 2);
    cursor = r6(cursor + t);
    if (!membrane) return;
    if (stacked) {
      const y = mid;
      marks.push({ index, closed: false, points: [{ x: 0, y }, { x: planWidth > 0 ? planWidth : 1, y }] });
    } else {
      marks.push({ index, closed: false, points: [{ x: mid, y: 0 }, { x: mid, y: wallHeight }] });
    }
  });
  return marks;
}

/**
 * Polygon offsets (factor and units) of faces in the workspace's 3D pane (AxoViewer). Faces are pushed back, never
 * pulled forward: a member most, a region less, a membrane not at all. So where a DPC region shares a plane with
 * the leaf it crosses the membrane always wins, and its own outline (lines are drawn at true depth) is never
 * hidden behind its faces, which is what keeps a sheet thinner than a pixel steady. The selection highlight
 * (AXO_HIGHLIGHT_OFFSET) is pulled slightly forward so it shows over everything.
 */
export const AXO_MEMBER_OFFSET = 4;
export const AXO_REGION_OFFSET = 2;
export const AXO_MEMBRANE_OFFSET = 0;
export const AXO_HIGHLIGHT_OFFSET = -1;
/** How much further back each solid is pushed than a solid of the same depth class painted over it (#264). */
export const AXO_OVERLAP_STEP = 2;

/**
 * Whether a prism of an axonometric model (buildAxoModel or a profile's sample sweep) is a membrane. Member and
 * sample-sweep prisms carry `function`; region prisms carry `materialId`, looked up in `materials` (id -> material).
 *
 * @param {{ function?: string, materialId?: string }} prism
 * @param {object|Map} [materials]
 */
export function isMembranePrism(prism, materials = {}) {
  const id = prism?.materialId;
  const material = id === undefined ? undefined : (materials instanceof Map ? materials.get(id) : materials?.[id]);
  return isMembrane({ function: prism?.function, material });
}

/** Per prism of a model, in order: true when it is a membrane. */
export function markMembranes(model, materials = {}) {
  return (model?.prisms ?? []).map((p) => isMembranePrism(p, materials));
}

/**
 * The polygon-offset parameters of a 3D face material: `polygonOffset`, `polygonOffsetFactor`, `polygonOffsetUnits`.
 * A membrane is nearest (0), then a region, then a member. `offset`, when given, replaces the class's value (a solid
 * under another of its class: axoOffsets in detail-axo/axoScene.js).
 */
export function axoMaterialParams({ region = false, membrane = false, offset } = {}) {
  const v = offset ?? (membrane ? AXO_MEMBRANE_OFFSET : region ? AXO_REGION_OFFSET : AXO_MEMBER_OFFSET);
  return { polygonOffset: v !== 0, polygonOffsetFactor: v, polygonOffsetUnits: v };
}
