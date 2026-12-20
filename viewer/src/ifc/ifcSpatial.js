/**
 * ifcSpatial.js — the IFC spatial classes kept as model.json hierarchy nodes (#326,
 * docs/plans/2026-12-20-spatial-hierarchy-326.md), shared by the browser importer, exporter and validator.
 *
 * Node types: Storey (IfcBuildingStorey), Building (IfcBuilding), Site (IfcSite), Facility (IfcFacility and its
 * subtypes) and FacilityPart (IfcFacilityPart and its subtypes). Site, Building, Facility and FacilityPart are the
 * spatial containers: a product held directly by one is in a container group named after it.
 */

import { isA, ifcCase } from './ifcClassTree.js';

export const FACILITY_CLASSES = ['IfcFacility', 'IfcBridge', 'IfcRoad', 'IfcRailway', 'IfcMarineFacility'];
export const FACILITY_PART_CLASSES = ['IfcFacilityPart', 'IfcBridgePart', 'IfcRoadPart', 'IfcRailwayPart', 'IfcMarinePart', 'IfcFacilityPartCommon'];

/** Hierarchy node types that are spatial containers (not storeys). */
export const CONTAINER_TYPES = ['Site', 'Building', 'Facility', 'FacilityPart'];

/** Id prefix of each node type. */
export const NODE_PREFIX = { Storey: 'storey-', Building: 'building-', Site: 'site-', Facility: 'facility-', FacilityPart: 'facility-part-' };

const canonical = (list, cls) => list.find(c => c.toUpperCase() === String(cls ?? '').toUpperCase()) ?? null;

/** 'Facility' or 'FacilityPart' when `cls` (any casing) names a facility or facility part class, else null. */
export function facilityKind(cls) {
  if (canonical(FACILITY_CLASSES, cls)) return 'Facility';
  if (canonical(FACILITY_PART_CLASSES, cls)) return 'FacilityPart';
  return null;
}

/** True when `ifcType` (a group's ifc_type) is IfcSite, IfcBuilding or a facility or facility part class. */
export function isContainerIfcType(ifcType) {
  return typeof ifcType === 'string' && (/^ifc(site|building)$/i.test(ifcType) || facilityKind(ifcType) !== null);
}

/**
 * [node type, ifc_type] of a spatial element kept as a hierarchy node, else null. In IFC4.3 IfcBuilding is a subtype
 * of IfcFacility: Building wins. An IfcBuilding whose ObjectType names a facility class (an OEBF IFC4 export) is read
 * back as that class.
 */
export function spatialKind(e, schema = null) {
  const t = e.type;
  if (t === 'IFCBUILDINGSTOREY') return ['Storey', 'IfcBuildingStorey'];
  if (t === 'IFCBUILDING') {
    const objectType = typeof e.attrs[4] === 'string' ? e.attrs[4].trim() : '';
    const kind = facilityKind(objectType);
    if (kind) return [kind, canonical(kind === 'Facility' ? FACILITY_CLASSES : FACILITY_PART_CLASSES, objectType)];
    return ['Building', 'IfcBuilding'];
  }
  if (t === 'IFCSITE') return ['Site', 'IfcSite'];
  const part = canonical(FACILITY_PART_CLASSES, t) ?? (isA(t, 'IfcFacilityPart', schema) ? ifcCase(t) : null);
  if (part) return ['FacilityPart', part];
  const facility = canonical(FACILITY_CLASSES, t) ?? (isA(t, 'IfcFacility', schema) ? ifcCase(t) : null);
  if (facility) return ['Facility', facility];
  return null;
}

/** The node's name: IFC Name, else LongName, else the class without `Ifc`. */
export function spatialName(e, ifcType) {
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return text(e.attrs[2]) ?? text(e.attrs[7]) ?? ifcType.replace(/^Ifc/, '');
}
