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
import { isNotFound } from '../editor/storageAdapter.js';

const { kinds: KINDS, supertypes: SUPERTYPES, psets: TEMPLATES, attributes: ATTRIBUTES } = PSET_TEMPLATES;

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

const SECTIONS = Object.keys(EMPTY_MAPPING);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** True when `doc` is a mapping document with at least one entry: what an export carries in OEBF_Bundle.Mapping (#353). */
export function hasMappingEntries(doc) {
  return isObject(doc) && SECTIONS.some(k => isObject(doc[k]) && Object.keys(doc[k]).length > 0);
}

/**
 * ifc/mapping.json as it is on disk (#353): { doc } (null when there is none), or { unreadable: true } when the file is
 * there but is not a JSON object, so an import leaves it alone.
 */
export async function readMappingDocument(adapter) {
  try {
    const doc = await adapter.readJson('ifc/mapping.json');
    return isObject(doc) ? { doc } : { unreadable: true };
  } catch (err) {
    if (err instanceof SyntaxError) return { unreadable: true };
    if (isNotFound(err) || !adapter.readRaw) return { doc: null };
    try { await adapter.readRaw('ifc/mapping.json'); return { unreadable: true }; } catch { return { doc: null }; }
  }
}

/**
 * A file's OEBF_Bundle.Mapping (#353) with only what the schema allows: the IFC is untrusted. An entry of the wrong
 * shape is dropped; so is a reserved IFC attribute key, `__proto__` and a number as a property key (an object lists
 * numbers first, ahead of the bundle's own keys).
 */
export function cleanMapping(raw) {
  const source = isObject(raw) ? raw : {};
  const section = (name, keep) => Object.fromEntries(Object.entries(isObject(source[name]) ? source[name] : {})
    .filter(([k]) => k !== '__proto__')
    .map(([k, v]) => [k, keep(v, k)])
    .filter(([, v]) => v !== undefined));
  const allowed = (v, list) => v === undefined || list.includes(v);
  return {
    ...(typeof source.description === 'string' ? { description: source.description } : {}),
    classes: section('classes', v => (typeof v === 'string' && /^Ifc[A-Za-z0-9]+$/.test(v) ? v : undefined)),
    property_sets: section('property_sets', (v, k) => {
      if (RESERVED_KEYS.includes(k) || /^\d+$/.test(k) || !isObject(v) || typeof v.pset !== 'string' || typeof v.name !== 'string'
        || !allowed(v.quantity, QUANTITY_KINDS) || !allowed(v.unit, QUANTITY_UNITS)) return undefined;
      return { pset: v.pset, name: v.name, ...(v.quantity ? { quantity: v.quantity } : {}), ...(v.unit ? { unit: v.unit } : {}) };
    }),
    materials: section('materials', v => (typeof v === 'string' && v ? v : undefined)),
  };
}

/** The entries of `extra` whose key `have` does not already hold: the bundle's own entry always wins (#353). */
function newEntries(have, extra) {
  return Object.fromEntries(Object.entries(extra ?? {}).filter(([k]) => !Object.hasOwn(have ?? {}, k)));
}

/** The bundle's mapping, then the file's entries for keys it does not have, in that order (#353). */
export function mergeMapping(mapping, file) {
  return Object.fromEntries(SECTIONS.map(k => [k, { ...mapping[k], ...newEntries(mapping[k], file[k]) }]));
}

const SCHEMA_URL = 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/ifc-mapping.schema.json';

/**
 * ifc/mapping.json after an import (#353): `doc` (the file on disk, or null) with the entries of the imported file's
 * mapping and of the property rebuilder added, or null when there is nothing to add. A file material name is kept only
 * for a material in `materialIds`, the library after the import.
 */
export function mappingDocument(doc, file, added, materialIds) {
  const extra = {
    classes: file.classes,
    property_sets: { ...file.property_sets, ...added },
    materials: Object.fromEntries(Object.entries(file.materials).filter(([id]) => materialIds.has(id))),
  };
  const sections = {};
  for (const k of SECTIONS) {
    const more = newEntries(doc?.[k], extra[k]);
    if (Object.keys(more).length) sections[k] = { ...doc?.[k], ...more };
  }
  if (!Object.keys(sections).length) return null;
  const description = doc ? {}
    : { description: file.description ?? 'Property sets read from the imported IFC, so they are written back to the same sets on export' };
  return { $schema: SCHEMA_URL, type: 'IfcMapping', ...description, ...doc, ...sections };
}

/** The IFC class an ifc_type is written as: the mapping's, else the ifc_type itself (ifc_mapping.ifc_class). */
export function mappedClass(mapping, ifcType) {
  return mapping?.classes?.[ifcType] ?? ifcType;
}

/**
 * The IFC material name: the mapping's, else the library entry's ifc_material_name, else its name, else the id
 * (ifc_mapping.material_name, #282, #315). `library` is the material's library entry (a plain name is taken as its name).
 */
export function materialName(mapping, materialId, library) {
  const libraryName = library && typeof library === 'object' ? (library.ifc_material_name || library.name) : library;
  return mapping?.materials?.[materialId] || libraryName || materialId;
}

/**
 * { name, count, predefined } for a concrete IFC4 product class: its canonical name, how many attributes its STEP
 * entity takes and the index of its PredefinedType (-1 when it has none). Null for a class that is not a concrete
 * IfcProduct subtype.
 */
export function productAttributes(cls) {
  const name = canonical(cls);
  const a = ATTRIBUTES[name];
  return a ? { name, count: a[0], predefined: a[1] } : null;
}

/** True when class `cls` is `target` or one of its subtypes. */
export function isA(cls, target) {
  const want = canonical(target);
  for (let c = canonical(cls); c; c = SUPERTYPES[c]) if (c === want) return true;
  return false;
}

/** The class (canonical name) and each of its supertypes, nearest first: IfcWallStandardCase, IfcWall, IfcBuildingElement... */
export function supertypes(cls) {
  const out = [];
  for (let c = canonical(cls); c; c = SUPERTYPES[c]) out.push(c);
  return out;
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

const QUANTITY_KINDS = ['length', 'area', 'volume', 'count', 'weight', 'time'];
const QUANTITY_UNITS = ['m', 'm2', 'm3', 'kg', 's'];
const isQuantityKey = (mapping, key) => QUANTITY_KINDS.includes(mapping?.property_sets?.[key]?.quantity);

/** The properties that are not source quantities (a mapping entry with `quantity`): those are written by quantitySets. */
function withoutQuantities(mapping, properties) {
  return Object.fromEntries(Object.entries(properties).filter(([k]) => !isQuantityKey(mapping, k)));
}

/**
 * [[pset name, [{ name, quantity, value }]]] for the entity's properties the mapping marks as quantities (an entry with
 * `quantity`), by the quantity set they came from. A value that is not a finite number is skipped. These bypass
 * fitCommonPsets.
 */
export function quantitySets(properties, mapping = EMPTY_MAPPING) {
  const sets = new Map();
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (!isQuantityKey(mapping, key) || typeof value !== 'number' || !Number.isFinite(value)) continue;
    const t = mapping.property_sets[key];
    if (!sets.has(t.pset)) sets.set(t.pset, []);
    sets.get(t.pset).push({ name: t.name, quantity: t.quantity, value });
  }
  return [...sets];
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
  properties = withoutQuantities(mapping, properties);
  if (!Object.keys(properties).length) return [];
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

// ── Import (#281) ─────────────────────────────────────────────────────────

const OEBF_ID = /^[a-z0-9][a-z0-9-]*$/;
// the IFC attribute keys (ifcAttributes.IFC_ATTRIBUTE_KEYS, #323) and a group's LongName (#325): never given a mapping entry
const RESERVED_KEYS = ['ifc_description', 'ifc_object_type', 'ifc_tag', 'ifc_type_name', 'ifc_long_name'];
const isCommon = pset => pset.startsWith('Pset_') && pset.endsWith('Common');

/** An IFC property name as an OEBF property key: FireRating -> fire_rating (ifc_reconstruct._key). */
export function propertyKey(name) {
  return String(name).replace(/(?<=[a-z0-9])(?=[A-Z])/g, '_').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** A parsed IfcPropertySingleValue nominal value as JSON: .T./.F. as booleans; .U., lists and refs as undefined. */
function plainValue(v) {
  if (v?.type === 'enum') return v.value === 'T' ? true : v.value === 'F' ? false : undefined;
  if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return v;
  return undefined;
}

/** { property: value } for one parsed IFCPROPERTYSET: its IFCPROPERTYSINGLEVALUEs with a plain value. */
export function readPropertySet(entities, pset) {
  const props = {};
  for (const ref of Array.isArray(pset?.attrs[4]) ? pset.attrs[4] : []) {
    const p = ref?.id != null ? entities.get(ref.id) : null;
    if (p?.type !== 'IFCPROPERTYSINGLEVALUE' || typeof p.attrs[0] !== 'string') continue;
    const value = plainValue(p.attrs[2]);
    if (value !== undefined) props[p.attrs[0]] = value;
  }
  return props;
}

/**
 * Map(product entity id -> { pset name: { property: value } }) from the parsed STEP entities: each
 * IFCRELDEFINESBYPROPERTIES followed to its IFCPROPERTYSET of IFCPROPERTYSINGLEVALUEs. Quantity sets, type property
 * sets (ifcAttributes.withTypePropertySets merges those) and complex properties are not read.
 */
export function readPropertySets(entities) {
  const out = new Map();
  for (const [, rel] of entities) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const pset = rel.attrs[5]?.id != null ? entities.get(rel.attrs[5].id) : null;
    if (pset?.type !== 'IFCPROPERTYSET' || typeof pset.attrs[2] !== 'string') continue;
    const props = readPropertySet(entities, pset);
    for (const product of Array.isArray(rel.attrs[4]) ? rel.attrs[4] : []) {
      if (product?.id == null) continue;
      const sets = out.get(product.id) ?? {};
      sets[pset.attrs[2]] = { ...(sets[pset.attrs[2]] ?? {}), ...props };
      out.set(product.id, sets);
    }
  }
  return out;
}

// ── Quantity sets ─────────────────────────────────────────────────────────

const QUANTITY_CLASSES = {
  IFCQUANTITYLENGTH: ['length', 'm', 'length'],
  IFCQUANTITYAREA: ['area', 'm2', 'area'],
  IFCQUANTITYVOLUME: ['volume', 'm3', 'volume'],
  IFCQUANTITYCOUNT: ['count', null, null],
  IFCQUANTITYWEIGHT: ['weight', 'kg', 'mass'],
  IFCQUANTITYTIME: ['time', 's', 'time'],
};
const SI_PREFIX = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10,
  DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12,
  FEMTO: 1e-15, ATTO: 1e-18 };
const UNIT_TYPES = { length: 'LENGTHUNIT', area: 'AREAUNIT', volume: 'VOLUMEUNIT', mass: 'MASSUNIT', time: 'TIMEUNIT' };
const DIMENSION = { length: 1, area: 2, volume: 3, mass: 1, time: 1 };

function siScale(unit, kind) {
  const prefix = unit.attrs[2]?.value;
  const multiplier = (prefix ? (SI_PREFIX[prefix] ?? 1) : 1) ** DIMENSION[kind];
  return kind === 'mass' && unit.attrs[3]?.value === 'GRAM' ? multiplier / 1000 : multiplier;
}

function unitScale(entities, unit, kind, depth = 0) {
  if (unit.type === 'IFCSIUNIT') return siScale(unit, kind);
  if (unit.type === 'IFCCONVERSIONBASEDUNIT' && depth < 4) {
    const measure = unit.attrs[3]?.id != null ? entities.get(unit.attrs[3].id) : null;
    const base = measure?.attrs[1]?.id != null ? entities.get(measure.attrs[1].id) : null;
    const value = typeof measure?.attrs[0] === 'number' ? measure.attrs[0] : 1;
    return value * (base ? unitScale(entities, base, kind, depth + 1) : 1);
  }
  return 1;
}

/**
 * { length, area, volume, mass, time }: SI units (m, m2, m3, kg, s) per file unit, from the first IfcProject's
 * UnitsInContext (else any IfcUnitAssignment). A unit the file does not set is 1.
 */
export function unitScales(entities) {
  let assignment = null;
  for (const [, e] of entities) {
    if (e.type === 'IFCPROJECT') { assignment = e.attrs[8]?.id != null ? entities.get(e.attrs[8].id) : null; break; }
  }
  if (assignment?.type !== 'IFCUNITASSIGNMENT') {
    assignment = [...entities.values()].find(e => e.type === 'IFCUNITASSIGNMENT') ?? null;
  }
  const out = {};
  for (const [kind, type] of Object.entries(UNIT_TYPES)) {
    out[kind] = 1;
    for (const ref of Array.isArray(assignment?.attrs[0]) ? assignment.attrs[0] : []) {
      const u = ref?.id != null ? entities.get(ref.id) : null;
      if (u && u.attrs[1]?.value === type) { out[kind] = unitScale(entities, u, kind); break; }
    }
  }
  return out;
}

/**
 * Map(product entity id -> { set name: { quantity name: { quantity, unit, value } } }) from each
 * IFCRELDEFINESBYPROPERTIES that leads to an IFCELEMENTQUANTITY: its simple quantities with a finite number, the value
 * in SI units (`raw * scale`; a count unchanged, with no unit). Sets named OEBF_ are skipped.
 */
export function readQuantitySets(entities, scales = unitScales(entities)) {
  const out = new Map();
  for (const [, rel] of entities) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const qto = rel.attrs[5]?.id != null ? entities.get(rel.attrs[5].id) : null;
    if (qto?.type !== 'IFCELEMENTQUANTITY' || typeof qto.attrs[2] !== 'string' || qto.attrs[2].startsWith('OEBF_')) continue;
    const quantities = {};
    for (const ref of Array.isArray(qto.attrs[5]) ? qto.attrs[5] : []) {
      const q = ref?.id != null ? entities.get(ref.id) : null;
      const kind = q ? QUANTITY_CLASSES[q.type] : null;
      if (!kind || typeof q.attrs[0] !== 'string') continue;
      const raw = q.attrs[3];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      const [quantity, unit, dimension] = kind;
      const value = dimension ? raw * (scales[dimension] ?? 1) : raw;
      quantities[q.attrs[0]] = unit ? { quantity, unit, value } : { quantity, value };
    }
    if (!Object.keys(quantities).length) continue;
    for (const product of Array.isArray(rel.attrs[4]) ? rel.attrs[4] : []) {
      if (product?.id == null) continue;
      const sets = out.get(product.id) ?? {};
      sets[qto.attrs[2]] = { ...(sets[qto.attrs[2]] ?? {}), ...quantities };
      out.set(product.id, sets);
    }
  }
  return out;
}

/** The OEBF id an OEBF export recorded in OEBF_Element.OebfId, when it is a valid id (ifc_importer._oebf_id). */
export function oebfIdOf(psets) {
  const v = psets?.OEBF_Element?.OebfId;
  return typeof v === 'string' && OEBF_ID.test(v) ? v : null;
}

/**
 * Rebuilds OEBF properties from imported property sets, as the Python importer (Rebuilt.properties): a property in a
 * standard or other tool's set becomes a key of its own (FireRating -> fire_rating; the set's name in front when two
 * sets on one entity share a name, or the key is already mapped to another set), recorded so ifc/mapping.json can
 * send it back to the same set on export. A property the bundle's mapping already places keeps that key. OEBF_Properties
 * comes back under its own OEBF keys; the other OEBF_ sets (identity, junctions, bundle) are not properties.
 */
export class PropertyRebuilder {
  constructor(mapping = EMPTY_MAPPING) {
    this.mapping = { ...(mapping?.property_sets ?? {}) };   // key -> { pset, name }
    this.added = {};
    // two keys for one target: the first (the bundle's own, before an imported file's, #353) takes it
    this.reverse = new Map(Object.entries(this.mapping).reverse().map(([k, t]) => [`${t.pset}\u0000${t.name}`, k]));
    // a property mapped to one common set that export moved to the entity's own (fitCommonPsets): name -> key
    this.commonByName = new Map();
    for (const [k, t] of Object.entries(this.mapping)) {
      if (isCommon(t.pset) && !this.commonByName.has(t.name)) this.commonByName.set(t.name, k);
    }
  }

  /** { key: value } for one product's property sets (from readPropertySets). */
  properties(psets, qtos = null) {
    if (!psets && !qtos) return {};
    psets ??= {};
    const entries = [];
    for (const [pset, props] of Object.entries(psets)) {
      if (pset.startsWith('OEBF_')) continue;
      for (const [name, value] of Object.entries(props)) if (name !== 'id') entries.push([pset, name, value]);
    }
    const counts = {};
    for (const [, name] of entries) counts[propertyKey(name)] = (counts[propertyKey(name)] ?? 0) + 1;
    const own = psets.OEBF_Properties ?? {};   // OEBF's own keys keep the bare key; a common set's goes under its set
    const out = {};
    for (const [pset, name, value] of entries) {
      let key = this.reverse.get(`${pset}\u0000${name}`) ?? (isCommon(pset) ? this.commonByName.get(name) : undefined);
      if (!key) {
        key = counts[propertyKey(name)] === 1 ? propertyKey(name) : `${propertyKey(pset)}_${propertyKey(name)}`;
        const known = this.mapping[key];
        if ((known && (known.pset !== pset || known.name !== name)) || Object.hasOwn(own, key)) key = `${propertyKey(pset)}_${key}`;
        if (!key || key in out) continue;
        if (!this.mapping[key] && !RESERVED_KEYS.includes(key)) {   // a reserved IFC attribute key is never mapped (#323)
          this.mapping[key] = this.added[key] = { pset, name };
          this.reverse.set(`${pset}\u0000${name}`, key);
        }
      }
      if (!(key in out)) out[key] = value;
    }
    for (const [set, quantities] of Object.entries(qtos ?? {})) {
      for (const [name, { quantity, unit, value }] of Object.entries(quantities)) {
        const known = this.reverse.get(`${set}\u0000${name}`);
        let key = known;
        if (!key) {
          key = [propertyKey(set), propertyKey(name), unit].filter(Boolean).join('_');
          const other = this.mapping[key];
          if (other && (other.pset !== set || other.name !== name)) key = `${propertyKey(set)}_${key}`;
        }
        if (!key || key in out || Object.hasOwn(own, key)) continue;
        out[key] = value;
        if (!this.mapping[key]) {
          this.mapping[key] = this.added[key] = { pset: set, name, quantity, ...(unit ? { unit } : {}) };
          this.reverse.set(`${set}\u0000${name}`, key);
        }
      }
    }
    return { ...out, ...own };
  }
}
