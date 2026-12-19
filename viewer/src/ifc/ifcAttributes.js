/**
 * ifcAttributes.js — IFC attributes kept as properties, and type property sets (#323, rules:
 * docs/plans/2026-12-19-ifc-attributes.md), as ifc-tools does.
 *
 * Import: Description, ObjectType, Tag (IfcElement subtypes only) and the Name of the product's type object become the
 * reserved keys ifc_description, ifc_object_type, ifc_tag and ifc_type_name (a non-empty string only); the type
 * object's property sets are merged under the product's own, as ifcopenshell.util.element.get_psets does.
 *
 * Export: exportAttributes takes the four keys out of an entity's properties and says what to write on the product;
 * typeClassFor names the IFC4 type class a product's type object is written as.
 */

import { isA as isAInSchema } from './ifcClassTree.js';
import { isA, productAttributes, supertypes } from './ifcPsets.js';

/** The four reserved keys, in the order the properties panel lists them. */
export const IFC_ATTRIBUTE_KEYS = Object.freeze(['ifc_description', 'ifc_object_type', 'ifc_tag', 'ifc_type_name']);

const _text = v => (typeof v === 'string' && v !== '' ? v : null);

/**
 * Map(product entity id -> type object entity id): for each product, the RelatingType (attr 5) of the first
 * IFCRELDEFINESBYTYPE, by ascending STEP id, whose RelatedObjects (attr 4) include it.
 */
export function typeAssignments(entities) {
  const out = new Map();
  for (const id of [...entities.keys()].sort((a, b) => a - b)) {
    const e = entities.get(id);
    if (e.type !== 'IFCRELDEFINESBYTYPE' || e.attrs[5]?.id == null) continue;
    for (const ref of Array.isArray(e.attrs[4]) ? e.attrs[4] : []) {
      if (ref?.id != null && !out.has(ref.id)) out.set(ref.id, e.attrs[5].id);
    }
  }
  return out;
}

/**
 * `psets` (Map(product id -> { set: { property: value } }) from readPropertySets) with each typed product's type
 * property sets merged in: the type's sets (HasPropertySets, attr 5, IFCPROPERTYSETs read by `readSet`) first, then
 * the product's own, property by property, the occurrence's value winning. Returns a new Map; `psets` is unchanged.
 */
export function withTypePropertySets(entities, psets, typeOf, readSet) {
  const out = new Map(psets);
  const typeSets = new Map();   // type id -> its sets, read once
  for (const [productId, typeId] of typeOf) {
    if (!typeSets.has(typeId)) {
      const type = entities.get(typeId);
      const sets = {};
      for (const ref of Array.isArray(type?.attrs[5]) ? type.attrs[5] : []) {
        const pset = ref?.id != null ? entities.get(ref.id) : null;
        if (pset?.type !== 'IFCPROPERTYSET' || typeof pset.attrs[2] !== 'string') continue;
        sets[pset.attrs[2]] = { ...(sets[pset.attrs[2]] ?? {}), ...readSet(pset) };
      }
      typeSets.set(typeId, sets);
    }
    const inherited = typeSets.get(typeId);
    if (!Object.keys(inherited).length) continue;
    const merged = Object.fromEntries(Object.entries(inherited).map(([k, v]) => [k, { ...v }]));
    for (const [name, props] of Object.entries(psets.get(productId) ?? {})) merged[name] = { ...(merged[name] ?? {}), ...props };
    out.set(productId, merged);
  }
  return out;
}

/** Reads the four attribute keys of products in one parsed IFC file. */
export class IfcAttributes {
  /**
   * @param {Map<number, {type:string, attrs:any[]}>} entities  the parsed STEP entities
   * @param {string|null} schema  the FILE_SCHEMA, for which classes are IfcElement subtypes
   * @param {Map<number, number>} [typeOf]  product id -> type object id (typeAssignments)
   */
  constructor(entities, schema, typeOf = typeAssignments(entities)) {
    this.entities = entities;
    this.schema = schema;
    this.typeOf = typeOf;
  }

  /** { ifc_description, ifc_object_type, ifc_tag, ifc_type_name } for product `e`, with only the keys that have a value. */
  of(e) {
    const out = {};
    const space = e.type === 'IFCSPACE';   // a space's Description is its description (#302); IfcSpace has no Tag
    const description = space ? null : _text(e.attrs[3]);
    if (description) out.ifc_description = description;
    const objectType = _text(e.attrs[4]);
    if (objectType) out.ifc_object_type = objectType;
    const tag = !space && isAInSchema(e.type, 'IfcElement', this.schema) ? _text(e.attrs[7]) : null;
    if (tag) out.ifc_tag = tag;
    const typeId = this.typeOf.get(e.id);
    const typeName = typeId == null ? null : _text(this.entities.get(typeId)?.attrs[2]);
    if (typeName) out.ifc_type_name = typeName;
    return out;
  }
}

// ── Export ────────────────────────────────────────────────────────────────

// The concrete IFC4 type classes of products: [attribute count, indices of required enumerations written .NOTDEFINED.
// (PredefinedType, and IfcDoorType OperationType, IfcWindowType PartitioningType, IfcFurnitureType AssemblyPlace)].
// Most take 10 attributes with PredefinedType at 9 (GlobalId, OwnerHistory, Name, Description, ApplicableOccurrence,
// HasPropertySets, RepresentationMaps, Tag, ElementType, PredefinedType). From IfcOpenShell's IFC4 schema.
const STANDARD_TYPE = [10, [9]];
const TYPE_LAYOUTS = {
  IfcCivilElementType: [9, []], IfcDistributionElementType: [9, []], IfcFurnishingElementType: [9, []],
  IfcDoorType: [13, [9, 10]], IfcWindowType: [13, [9, 10]], IfcFurnitureType: [11, [9, 10]],
  IfcMechanicalFastenerType: [12, [9]], IfcReinforcingBarType: [16, [9]], IfcReinforcingMeshType: [20, [9]],
  IfcSpaceType: [11, [9]], IfcSpatialZoneType: [11, [9]], IfcTendonType: [13, [9]],
};
const TYPE_CLASSES = new Set([
  ...Object.keys(TYPE_LAYOUTS),
  ...[
    'Actuator', 'AirTerminalBox', 'AirTerminal', 'AirToAirHeatRecovery', 'Alarm', 'AudioVisualAppliance', 'Beam',
    'Boiler', 'BuildingElementPart', 'BuildingElementProxy', 'Burner', 'CableCarrierFitting', 'CableCarrierSegment',
    'CableFitting', 'CableSegment', 'Chiller', 'Chimney', 'Coil', 'Column', 'CommunicationsAppliance', 'Compressor',
    'Condenser', 'Controller', 'CooledBeam', 'CoolingTower', 'Covering', 'CurtainWall', 'Damper', 'DiscreteAccessory',
    'DistributionChamberElement', 'DuctFitting', 'DuctSegment', 'DuctSilencer', 'ElectricAppliance',
    'ElectricDistributionBoard', 'ElectricFlowStorageDevice', 'ElectricGenerator', 'ElectricMotor',
    'ElectricTimeControl', 'ElementAssembly', 'Engine', 'EvaporativeCooler', 'Evaporator', 'Fan', 'Fastener', 'Filter',
    'FireSuppressionTerminal', 'FlowInstrument', 'FlowMeter', 'Footing', 'GeographicElement', 'HeatExchanger',
    'Humidifier', 'Interceptor', 'JunctionBox', 'Lamp', 'LightFixture', 'MedicalDevice', 'Member', 'MotorConnection',
    'Outlet', 'Pile', 'PipeFitting', 'PipeSegment', 'Plate', 'ProtectiveDeviceTrippingUnit', 'ProtectiveDevice', 'Pump',
    'Railing', 'RampFlight', 'Ramp', 'Roof', 'SanitaryTerminal', 'Sensor', 'ShadingDevice', 'Slab', 'SolarDevice',
    'SpaceHeater', 'StackTerminal', 'StairFlight', 'Stair', 'SwitchingDevice', 'SystemFurnitureElement', 'Tank',
    'TendonAnchor', 'Transformer', 'TransportElement', 'TubeBundle', 'UnitaryControlElement', 'UnitaryEquipment',
    'Valve', 'VibrationIsolator', 'Wall', 'WasteTerminal',
  ].map(c => `Ifc${c}Type`),
]);

/**
 * { name, count, notDefined } for the IFC4 type class of product class `cls`: its own `<Class>Type`, else its nearest
 * supertype's (IfcWallStandardCase -> IfcWallType); null when there is none (IfcOpeningElement).
 */
export function typeClassFor(cls) {
  const product = productAttributes(cls);
  if (!product) return null;
  for (const c of supertypes(product.name)) {
    const name = `${c}Type`;
    if (TYPE_CLASSES.has(name)) {
      const [count, notDefined] = TYPE_LAYOUTS[name] ?? STANDARD_TYPE;
      return { name, count, notDefined };
    }
  }
  return null;
}

/** True when product class `cls` has a Tag (an IfcElement subtype). */
export function hasTag(cls) {
  return !!productAttributes(cls) && isA(cls, 'IfcElement');
}

/** A property value as the exporters write text: Python's str() (booleans True / False). */
function _asText(v) {
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/**
 * Splits an entity's properties for a product of class `cls` (#323): `attributes` { description, objectType, tag,
 * typeName } to write on the product (text, only those set), and `properties`, the rest, for the property sets.
 * `ifc_tag` stays in the properties when the class has no Tag, `ifc_type_name` when the class has no type class.
 * Properties with none of the four keys come back as the same object.
 */
export function exportAttributes(cls, properties) {
  if (!properties || !IFC_ATTRIBUTE_KEYS.some(k => Object.hasOwn(properties, k))) return { attributes: {}, properties };
  const rest = { ...properties };
  const attributes = {};
  const take = (key, field) => {
    const v = rest[key];
    delete rest[key];
    if (v !== undefined && v !== null && v !== '') attributes[field] = _asText(v);
  };
  take('ifc_description', 'description');
  take('ifc_object_type', 'objectType');
  if (hasTag(cls)) take('ifc_tag', 'tag');
  if (typeClassFor(cls)) take('ifc_type_name', 'typeName');
  return { attributes, properties: rest };
}
