/**
 * elementKind.js
 *
 * The kind of member an element is to a Detail, from its IFC type.
 */

const KIND_BY_IFC = {
  IfcWall: 'wall',
  IfcWallStandardCase: 'wall',
  IfcSlab: 'slab',
  IfcBeam: 'beam',
  IfcColumn: 'column',
  IfcRoof: 'roof',
};

/** @returns {'wall'|'slab'|'beam'|'column'|'roof'|'other'} */
export function elementKind(element) {
  return KIND_BY_IFC[element?.ifc_type] ?? 'other';
}
