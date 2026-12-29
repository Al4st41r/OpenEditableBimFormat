/**
 * ifcClassifications.js — classification references read from an IFC file (#322), as
 * ifc-tools/src/oebf/ifc_classifications.py does (rules: docs/plans/2026-12-19-ifc-classifications.md).
 * Materials, the system_ fields and merging: docs/plans/2026-12-29-ifc-classifications-354.md (#354).
 *
 * An item has any of CLASSIFICATION_FIELDS, only those that are set (never an empty string); the system_ fields only
 * with `system`.
 */

/** The fields of an item, in the order they are written. */
export const CLASSIFICATION_FIELDS = [
  'system', 'system_source', 'system_edition', 'system_edition_date', 'system_uri', 'identification', 'name', 'uri',
];
const MAX_HOPS = 10;

const _str = v => (typeof v === 'string' && v ? v : null);

/** Two items are equal when their keys are: all the fields. */
export const itemKey = item => JSON.stringify(CLASSIFICATION_FIELDS.map(f => item[f] ?? null));

/** `items` with a repeat (all fields equal) dropped, the first staying. Appends to `into` when given. */
export function dedupe(items, into = []) {
  const seen = new Set(into.map(itemKey));
  for (const item of items) {
    const k = itemKey(item);
    if (!seen.has(k)) { seen.add(k); into.push(item); }
  }
  return into;
}

export class IfcClassifications {
  /** @param {Map<number, {type:string, attrs:any[]}>} entities  the parsed STEP entities */
  constructor(entities) {
    this.entities = entities;
    this.assoc = new Map();    // object id -> relating classification refs, in ascending STEP id of the relationship
    this.typeOf = new Map();   // product id -> its type object's id
    this.materialAssoc = new Map();   // IfcMaterial id -> classification refs, in ascending STEP id of the relationship
    this._cache = new Map();
    const ids = [...entities.keys()].sort((a, b) => a - b);
    const classify = (material, relating) => {
      if (relating?.id == null || entities.get(material?.id)?.type !== 'IFCMATERIAL') return;
      if (!this.materialAssoc.has(material.id)) this.materialAssoc.set(material.id, []);
      this.materialAssoc.get(material.id).push(relating.id);
    };
    const list = v => (Array.isArray(v) ? v : []);
    for (const id of ids) {
      const e = entities.get(id);
      if (e.type === 'IFCEXTERNALREFERENCERELATIONSHIP') {
        // Name, Description, RelatingReference, RelatedResourceObjects
        if (entities.get(e.attrs[2]?.id)?.type !== 'IFCCLASSIFICATIONREFERENCE') continue;
        for (const ref of list(e.attrs[3])) classify(ref, e.attrs[2]);
      } else if (e.type === 'IFCMATERIALCLASSIFICATIONRELATIONSHIP') {
        // MaterialClassifications, ClassifiedMaterial
        for (const relating of list(e.attrs[0])) classify(e.attrs[1], relating);
      } else if (e.type === 'IFCRELASSOCIATESCLASSIFICATION') {
        const relating = e.attrs[5];
        if (relating?.id == null) continue;
        for (const ref of Array.isArray(e.attrs[4]) ? e.attrs[4] : []) {
          if (ref?.id == null) continue;
          if (!this.assoc.has(ref.id)) this.assoc.set(ref.id, []);
          this.assoc.get(ref.id).push(relating.id);
          classify(ref, relating);   // a material here is not valid IFC, but some tools write it
        }
      } else if (e.type === 'IFCRELDEFINESBYTYPE') {
        const type = e.attrs[5];
        if (type?.id == null) continue;
        for (const ref of Array.isArray(e.attrs[4]) ? e.attrs[4] : []) if (ref?.id != null && !this.typeOf.has(ref.id)) this.typeOf.set(ref.id, type.id);
      }
    }
  }

  /** One relating classification (reference or classification) as an item, or null. */
  _item(id) {
    const node = this.entities.get(id);
    if (!node) return null;
    const item = {};
    if (node.type === 'IFCCLASSIFICATIONREFERENCE') {
      // IFC4 Location, Identification, Name, ReferencedSource; IFC2X3 ItemReference in place of Identification
      let source = node;
      let hops = 0;
      while (source && source.type !== 'IFCCLASSIFICATION' && hops++ < MAX_HOPS) {
        const next = source.attrs[3];
        source = next?.id != null ? this.entities.get(next.id) : null;
      }
      if (source?.type === 'IFCCLASSIFICATION') Object.assign(item, this._system(source));
      if (_str(node.attrs[1])) item.identification = node.attrs[1];
      if (_str(node.attrs[2])) item.name = node.attrs[2];
      if (_str(node.attrs[0])) item.uri = node.attrs[0];
    } else if (node.type === 'IFCCLASSIFICATION') {
      // IFC4 Location / IFC4.3 Specification at 5; IFC2X3 has no such attribute
      Object.assign(item, this._system(node));
      if (_str(node.attrs[5])) item.uri = node.attrs[5];
    } else {
      return null;
    }
    return Object.keys(item).length ? item : null;
  }

  /** `system` and the system_ fields of an IfcClassification; {} when it has no name. */
  _system(node) {
    const system = _str(node.attrs[3]);
    if (!system) return {};
    const out = { system };
    // Source, Edition, EditionDate, Name; IFC4 Description, Location (IFC4.3 Specification)
    const fields = {
      system_source: node.attrs[0], system_edition: node.attrs[1], system_edition_date: this._date(node.attrs[2]),
      system_uri: node.attrs[5],
    };
    for (const [k, v] of Object.entries(fields)) if (_str(v)) out[k] = v;
    return out;
  }

  /** An EditionDate: IFC4's string as it stands, IFC2X3's IfcCalendarDate(day, month, year) as YYYY-MM-DD. */
  _date(v) {
    if (v?.id == null) return v;
    const node = this.entities.get(v.id);
    if (node?.type !== 'IFCCALENDARDATE') return null;
    const [day, month, year] = node.attrs;
    if (![day, month, year].every(Number.isInteger)) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  /** The IfcMaterial's items, de-duplicated. */
  material(id) {
    return dedupe((this.materialAssoc.get(id) ?? []).map(r => this._item(r)).filter(Boolean));
  }

  /** The object's own items (no type), de-duplicated. */
  own(id) {
    return dedupe((this.assoc.get(id) ?? []).map(r => this._item(r)).filter(Boolean));
  }

  /** The product's own items, then its type object's, de-duplicated. */
  of(id) {
    if (!this._cache.has(id)) {
      const items = this.own(id);
      const type = this.typeOf.get(id);
      this._cache.set(id, type == null ? items : dedupe(this.own(type), items));
    }
    return this._cache.get(id);
  }
}

/** `{ classifications }` for a product when it has any, else `{}`; spread into an entity document. */
export function classificationsDoc(classes, product) {
  const list = product && classes ? classes.of(product.id) : [];
  return list.length ? { classifications: list.map(i => ({ ...i })) } : {};
}

/**
 * The library's materials with an import's merged in (#354): a new id is added; a material the library already has
 * keeps its classifications and takes the new ones, none twice. Changes and returns `library`.
 */
export function mergeMaterials(library, imported) {
  const byId = new Map(library.map(m => [m.id, m]));
  for (const m of imported) {
    const have = byId.get(m.id);
    if (!have) {
      library.push(m);
      byId.set(m.id, m);
    } else if (m.classifications?.length) {
      have.classifications = dedupe(m.classifications, [...(have.classifications ?? [])]);
    }
  }
  return library;
}
