/**
 * ifcGroups.js — the IFC group family (#325, rules: docs/plans/2026-12-20-ifc-groups.md): IfcGroup and the subclasses
 * kept as OEBF groups (IfcSystem, IfcDistributionSystem, IfcDistributionCircuit, IfcBuildingSystem, IfcBuiltSystem,
 * IfcZone, IFC2X3 IfcElectricalCircuit and IfcCondition). Not listed, so not imported: IfcStructuralLoadGroup (and
 * IfcStructuralLoadCase), IfcStructuralResultGroup, IfcStructuralAnalysisModel, IfcAsset and IfcInventory.
 *
 * ifcClassTree.js covers IfcProduct subtypes only, so the group classes are cased and laid out here.
 */

// STEP type -> { name: IFC casing, longName: index of LongName, predefined: index of PredefinedType } (IFC4 and
// IFC4X3 layouts; the IFC2X3 classes have neither, and their entities stop at ObjectType, index 4)
export const IFC_GROUP_CLASSES = Object.freeze({
  IFCGROUP:               { name: 'IfcGroup' },
  IFCSYSTEM:              { name: 'IfcSystem' },
  IFCZONE:                { name: 'IfcZone', longName: 5 },
  IFCDISTRIBUTIONSYSTEM:  { name: 'IfcDistributionSystem', longName: 5, predefined: 6 },
  IFCDISTRIBUTIONCIRCUIT: { name: 'IfcDistributionCircuit', longName: 5, predefined: 6 },
  IFCBUILDINGSYSTEM:      { name: 'IfcBuildingSystem', predefined: 5, longName: 6 },
  IFCBUILTSYSTEM:         { name: 'IfcBuiltSystem', predefined: 5, longName: 6 },
  IFCELECTRICALCIRCUIT:   { name: 'IfcElectricalCircuit' },
  IFCCONDITION:           { name: 'IfcCondition' },
});

/** The group class entry of a STEP type (IFCZONE), or null when it is not a kept group class. */
export function groupClass(stepType) {
  return IFC_GROUP_CLASSES[String(stepType).toUpperCase()] ?? null;
}

/** True when an OEBF group's ifc_type is in the group family (any casing). */
export function isGroupFamily(ifcType) {
  return typeof ifcType === 'string' && !!groupClass(ifcType);
}

// IFC4 enumerations of PredefinedType (IfcDistributionSystemEnum, IfcBuildingSystemTypeEnum), without USERDEFINED
// and NOTDEFINED: those are left unset on export
const DISTRIBUTION_SYSTEM = ['AIRCONDITIONING', 'AUDIOVISUAL', 'CHEMICAL', 'CHILLEDWATER', 'COMMUNICATION', 'COMPRESSEDAIR',
  'CONDENSERWATER', 'CONTROL', 'CONVEYING', 'DATA', 'DISPOSAL', 'DOMESTICCOLDWATER', 'DOMESTICHOTWATER', 'DRAINAGE', 'EARTHING',
  'ELECTRICAL', 'ELECTROACOUSTIC', 'EXHAUST', 'FIREPROTECTION', 'FUEL', 'GAS', 'HAZARDOUS', 'HEATING', 'LIGHTING',
  'LIGHTNINGPROTECTION', 'MUNICIPALSOLIDWASTE', 'OIL', 'OPERATIONAL', 'POWERGENERATION', 'RAINWATER', 'REFRIGERATION',
  'SECURITY', 'SEWAGE', 'SIGNAL', 'STORMWATER', 'TELEPHONE', 'TV', 'VACUUM', 'VENT', 'VENTILATION', 'WASTEWATER', 'WATERSUPPLY'];
const BUILDING_SYSTEM = ['FENESTRATION', 'FOUNDATION', 'LOADBEARING', 'OUTERSHELL', 'SHADING', 'TRANSPORT'];

// The IFC4 entity each group class is written as, with its attribute count and the LongName and PredefinedType
// indices: IfcGroup and IfcSystem (GlobalId, OwnerHistory, Name, Description, ObjectType); IfcZone (+ LongName);
// IfcDistributionSystem and IfcDistributionCircuit (+ LongName, PredefinedType); IfcBuildingSystem (+ PredefinedType,
// LongName)
const IFC4_GROUPS = {
  IfcGroup:               { count: 5 },
  IfcSystem:              { count: 5 },
  IfcZone:                { count: 6, longName: 5 },
  IfcDistributionSystem:  { count: 7, longName: 5, predefined: 6, values: DISTRIBUTION_SYSTEM },
  IfcDistributionCircuit: { count: 7, longName: 5, predefined: 6, values: DISTRIBUTION_SYSTEM },
  IfcBuildingSystem:      { count: 7, predefined: 5, longName: 6, values: BUILDING_SYSTEM },
};
const IFC4_FOR = { IfcBuiltSystem: 'IfcBuildingSystem', IfcElectricalCircuit: 'IfcDistributionCircuit' };

/**
 * { name, count, longName?, predefined?, values? }: the IFC4 entity an OEBF group of ifc_type `ifcType` is written as.
 * IfcBuiltSystem becomes IfcBuildingSystem, IfcElectricalCircuit IfcDistributionCircuit, any other class IfcGroup.
 */
export function ifc4GroupClass(ifcType) {
  const cased = groupClass(ifcType)?.name;
  const name = IFC4_FOR[cased] ?? (IFC4_GROUPS[cased] ? cased : 'IfcGroup');
  return { name, ...IFC4_GROUPS[name] };
}
