/**
 * ifcPsets.js — the property sets the browser IFC exporter writes on an element or slab (#248), as the Python
 * exporter does (ifc_exporter._assign_property_set, _fit_common_psets; ifc_mapping.split_properties):
 *
 *   - OEBF_Element { OebfId }: the identity set an OEBF import finds the entity by;
 *   - the properties ifc/mapping.json sends to a property set, in that set; a standard Pset_<X>Common that does not
 *     apply to the entity's class goes to the class's own common set (Pset_SlabCommon on an IfcSlab,
 *     Pset_CoveringCommon on an IfcCovering), a property that set does not define staying in OEBF_Properties (#219);
 *   - every other property in OEBF_Properties, under its OEBF key.
 *
 * Values are typed as IfcOpenShell's edit_pset types them: a property a standard set defines takes the template's
 * measure type (FireRating an IFCLABEL, ThermalTransmittance an IFCTHERMALTRANSMITTANCEMEASURE); any other a string
 * as IFCLABEL, a boolean as IFCBOOLEAN, a whole number as IFCINTEGER and any other number as IFCREAL. JSON cannot tell
 * 52.0 from 52, so a whole number is always an integer here (Python would write 52.0 as IFCREAL).
 */

import { PSET_TEMPLATES } from './psetTemplates.js';

const { kinds: KINDS, supertypes: SUPERTYPES, psets: TEMPLATES } = PSET_TEMPLATES;

export const EMPTY_MAPPING = Object.freeze({ classes: {}, property_sets: {}, materials: {} });

// IFC class names are case-insensitive: 'IFCWALL' and 'IfcWall' are the same class
const CANONICAL = new Map(Object.keys(SUPERTYPES).map(n => [n.toLowerCase(), n]));
const canonical = cls => CANONICAL.get(String(cls ?? '').toLowerCase()) ?? cls;

/** The bundle's ifc/mapping.json (classes, property_sets, materials), or an empty one, as ifc_mapping.load_mapping. */
export async function loadMapping(adapter) {
  let raw;
  try { raw = await adapter.readJson('ifc/mapping.json'); } catch { return EMPTY_MAPPING; }
  if (!raw || typeof raw !== 'object') return EMPTY_MAPPING;
  return Object.fromEntries(Object.keys(EMPTY_MAPPING).map(k => [k, { ...(raw[k] || {}) }]));
}

/** The IFC class an ifc_type is written as: the mapping's, else the ifc_type itself (ifc_mapping.ifc_class). */
export function mappedClass(mapping, ifcType) {
  return mapping?.classes?.[ifcType] ?? ifcType;
}

/** True when class `cls` is `target` or one of its subtypes. */
export function isA(cls, target) {
  const want = canonical(target);
  for (let c = canonical(cls); c; c = SUPERTYPES[c]) if (c === want) return true;
  return false;
}

/** The IFC4 Pset_<Class>Common name for the class or its nearest supertype (IfcWallStandardCase: Pset_WallCommon), or null. */
export function commonPsetFor(cls) {
  for (let c = canonical(cls); c; c = SUPERTYPES[c]) {
    const name = `Pset_${c.slice(3)}Common`;
    if (TEMPLATES[name]) return name;
  }
  return null;
}

/** [{ pset: {name: value} }, { key: value }]: the mapped properties by set, and the rest (split_properties). */
export function splitProperties(mapping, properties) {
  const mapped = {}, rest = {};
  for (const [key, value] of Object.entries(properties ?? {})) {
    const target = mapping?.property_sets?.[key];
    if (target) (mapped[target.pset] ??= {})[target.name] = value;
    else rest[key] = value;
  }
  return [mapped, rest];
}

/**
 * Move the properties the mapping puts in another class's common set into the entity's own (#219), as
 * ifc_exporter._fit_common_psets. Returns [{ pset: {name: value} }, { key: value } for OEBF_Properties].
 */
export function fitCommonPsets(cls, mapped, mapping, properties) {
  const keys = new Map();   // "pset\u0000name" -> OEBF key
  for (const k of Object.keys(properties ?? {})) {
    const t = mapping?.property_sets?.[k];
    if (t) keys.set(`${t.pset}\u0000${t.name}`, k);
  }
  const out = {}, moved = {};
  for (const [psetName, props] of Object.entries(mapped)) {
    const source = psetName.startsWith('Pset_') && psetName.endsWith('Common') ? TEMPLATES[psetName] : null;
    if (!source || source.applies.some(a => isA(cls, a))) {
      Object.assign(out[psetName] ??= {}, props);
      continue;
    }
    const target = commonPsetFor(cls);
    const allowed = target ? TEMPLATES[target].props : {};
    for (const [name, value] of Object.entries(props)) {
      if (Object.hasOwn(allowed, name)) (out[target] ??= {})[name] = value;
      else moved[keys.get(`${psetName}\u0000${name}`) ?? name] = value;
    }
  }
  return [out, moved];
}

/**
 * [[pset name, { property: value }]] for an entity's `properties` on class `cls`: the mapped sets, then
 * OEBF_Properties (ifc_exporter._assign_property_set). Empty when there are no properties.
 */
export function propertySets(cls, properties, mapping = EMPTY_MAPPING) {
  if (!properties || !Object.keys(properties).length) return [];
  const [split, rest0] = splitProperties(mapping, properties);
  const [mapped, moved] = fitCommonPsets(cls, split, mapping, properties);
  const rest = { ...rest0, ...moved };
  const sets = Object.entries(mapped);
  if (Object.keys(rest).length) sets.push(['OEBF_Properties', rest]);
  return sets;
}

// ── Values ────────────────────────────────────────────────────────────────

/** A value as Python's str() writes it (ifc_exporter._ifc_value turns anything not a bool or number into text). */
function pyStr(v) {
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (v == null) return 'None';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Python truthiness, as bool() casts a value to an IfcBoolean template. */
function pyTruthy(v) {
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object') return Object.keys(v).length > 0;
  return !!v;
}

/** [measure type, kind] IfcOpenShell would pick for a property with no template (get_primary_measure_type). */
function inferredType(v) {
  if (typeof v === 'boolean') return ['IfcBoolean', 'b'];
  if (typeof v === 'number' && Number.isFinite(v)) return Number.isInteger(v) ? ['IfcInteger', 'i'] : ['IfcReal', 'd'];
  return ['IfcLabel', 's'];
}

/**
 * { type, kind, value } for a property: its IFC measure type (the template's, else inferred), the kind of value it
 * holds ('s' text, 'b' boolean, 'l' logical, 'i' integer, 'd' real) and the value cast to it. A value the template's
 * numeric type cannot take (text that is not a number) is written as inferred rather than failing the export.
 */
export function typedValue(psetName, propName, value) {
  const raw = typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ? value : pyStr(value);
  const type = TEMPLATES[psetName]?.props?.[propName];
  const kind = type ? KINDS[type] : null;
  if (kind === 's') return { type, kind, value: pyStr(raw) };
  if (kind === 'b' || kind === 'l') return { type, kind, value: pyTruthy(raw) };
  if (kind === 'd' || kind === 'i') {
    const n = Number(raw);
    if (Number.isFinite(n) && String(raw).trim() !== '') return { type, kind, value: kind === 'i' ? Math.trunc(n) : n };
  }
  const [t, k] = inferredType(raw);
  return { type: t, kind: k, value: k === 's' ? pyStr(raw) : raw };
}
