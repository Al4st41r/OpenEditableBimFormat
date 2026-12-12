/**
 * archicadProfile.js — the Archicad export profile (#132), as ifc-tools/src/oebf/archicad.py.
 *
 * Archicad maps each product to a layer (an IfcPresentationLayerAssignment on its Body shape) and to an item of the
 * "ARCHICAD Classification" system (an IfcRelAssociatesClassification). The tables below must match DEFAULT_LAYERS,
 * FALLBACK_LAYER, DEFAULT_CLASSIFICATIONS and FALLBACK_CLASSIFICATION in archicad.py.
 */

export const DEFAULT_LAYERS = {
  IfcWall: 'OEBF - Walls',
  IfcSlab: 'OEBF - Slabs',
  IfcBeam: 'OEBF - Beams',
  IfcColumn: 'OEBF - Columns',
  IfcRoof: 'OEBF - Roofs',
  IfcCovering: 'OEBF - Membranes',
  IfcDoor: 'OEBF - Openings',
  IfcWindow: 'OEBF - Openings',
  IfcOpeningElement: 'OEBF - Openings',
};
export const FALLBACK_LAYER = 'OEBF - Objects';

/** null means no classification (Archicad classifies voids itself). */
export const DEFAULT_CLASSIFICATIONS = {
  IfcWall: 'Wall',
  IfcSlab: 'Slab',
  IfcBeam: 'Beam',
  IfcColumn: 'Column',
  IfcRoof: 'Roof',
  IfcCovering: 'Covering',
  IfcDoor: 'Door',
  IfcWindow: 'Window',
  IfcOpeningElement: null,
};
export const FALLBACK_CLASSIFICATION = 'Element';

export const CLASSIFICATION_NAME = 'ARCHICAD Classification';
export const CLASSIFICATION_EDITION = 'v 2.0';
export const CLASSIFICATION_SOURCE = 'Graphisoft';

// the subtypes the exporter may write, with the class whose table entry they take
const PARENT = {
  IfcWallStandardCase: 'IfcWall', IfcSlabStandardCase: 'IfcSlab', IfcBeamStandardCase: 'IfcBeam',
  IfcColumnStandardCase: 'IfcColumn', IfcDoorStandardCase: 'IfcDoor', IfcWindowStandardCase: 'IfcWindow',
};

function lookup(table, ifcClass, fallback) {
  const cls = PARENT[ifcClass] ?? ifcClass;
  return Object.hasOwn(table, cls) ? table[cls] : fallback;
}

/** The layer of a product: its `properties.layer`, else the default for its IFC class. */
export function layerFor(ifcClass, props) {
  return String(props?.layer || lookup(DEFAULT_LAYERS, ifcClass, FALLBACK_LAYER));
}

/** The ARCHICAD Classification item of a product: `properties.archicad_classification`, else the default; null for none. */
export function classificationFor(ifcClass, props) {
  const item = props?.archicad_classification || lookup(DEFAULT_CLASSIFICATIONS, ifcClass, FALLBACK_CLASSIFICATION);
  return item ? String(item) : null;
}
