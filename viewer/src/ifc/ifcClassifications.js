/**
 * ifcClassifications.js — classification references read from an IFC file (#322), as
 * ifc-tools/src/oebf/ifc_classifications.py does (rules: docs/plans/2026-12-19-ifc-classifications.md).
 *
 * An item is { system, identification, name, uri }, with only the fields that are set (never an empty string).
 */

const SITE_TYPES = ['IFCSITE'];
const BUILDING_TYPES = [
  'IFCBUILDING', 'IFCFACILITY', 'IFCBRIDGE', 'IFCROAD', 'IFCRAILWAY', 'IFCMARINEFACILITY', 'IFCFACILITYPART',
  'IFCFACILITYPARTCOMMON', 'IFCBRIDGEPART', 'IFCROADPART', 'IFCRAILWAYPART', 'IFCMARINEFACILITYPART',
];
const MAX_HOPS = 10;

const _str = v => (typeof v === 'string' && v ? v : null);
const _key = item => JSON.stringify([item.system ?? null, item.identification ?? null, item.name ?? null, item.uri ?? null]);

/** `items` with a repeat (all four fields equal) dropped, the first staying. Appends to `into` when given. */
export function dedupe(items, into = []) {
  const seen = new Set(into.map(_key));
  for (const item of items) {
    const k = _key(item);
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
    this._cache = new Map();
    const ids = [...entities.keys()].sort((a, b) => a - b);
    for (const id of ids) {
      const e = entities.get(id);
      if (e.type === 'IFCRELASSOCIATESCLASSIFICATION') {
        const relating = e.attrs[5];
        if (relating?.id == null) continue;
        for (const ref of Array.isArray(e.attrs[4]) ? e.attrs[4] : []) {
          if (ref?.id == null) continue;
          if (!this.assoc.has(ref.id)) this.assoc.set(ref.id, []);
          this.assoc.get(ref.id).push(relating.id);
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
      const system = source?.type === 'IFCCLASSIFICATION' ? _str(source.attrs[3]) : null;
      if (system) item.system = system;
      if (_str(node.attrs[1])) item.identification = node.attrs[1];
      if (_str(node.attrs[2])) item.name = node.attrs[2];
      if (_str(node.attrs[0])) item.uri = node.attrs[0];
    } else if (node.type === 'IFCCLASSIFICATION') {
      // IFC4 Location / IFC4.3 Specification at 5; IFC2X3 has no such attribute
      if (_str(node.attrs[3])) item.system = node.attrs[3];
      if (_str(node.attrs[5])) item.uri = node.attrs[5];
    } else {
      return null;
    }
    return Object.keys(item).length ? item : null;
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

  _joined(types) {
    const ids = [...this.entities.keys()].filter(id => types.includes(this.entities.get(id).type)).sort((a, b) => a - b);
    const out = [];
    for (const id of ids) dedupe(this.own(id), out);
    return out;
  }

  /** Every IfcSite's items, joined; [] for none. */
  site() { return this._joined(SITE_TYPES); }

  /** Every IfcBuilding, IfcFacility and IfcFacilityPart (and subtype) item, joined; [] for none. */
  building() { return this._joined(BUILDING_TYPES); }
}

/** `{ classifications }` for a product when it has any, else `{}`; spread into an entity document. */
export function classificationsDoc(classes, product) {
  const list = product && classes ? classes.of(product.id) : [];
  return list.length ? { classifications: list.map(i => ({ ...i })) } : {};
}
