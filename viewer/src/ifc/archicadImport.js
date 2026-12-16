/**
 * archicadImport.js — what an IFC from Archicad (or any tool) names beyond the geometry (#132), read from the parsed
 * STEP entities as ifc-tools/src/oebf/archicad_import.py does: the authoring application, presentation layers,
 * classifications, the ARCHICAD-classified building element proxies Archicad writes for Morphs and objects, and the
 * ArchiCADProperties "Element ID" a description falls back to (#312).
 */

export const ARCHICAD_PSET = 'ArchiCADProperties';

// ARCHICAD classification item -> the STEP class an Archicad proxy is read as (archicad_import.PROXY_TYPES)
const PROXY_TYPES = { wall: 'IFCWALL', slab: 'IFCSLAB', beam: 'IFCBEAM', column: 'IFCCOLUMN', roof: 'IFCROOF' };

const _text = (v) => (typeof v === 'string' ? v : '');
const _isArchicadApp = a => /archicad|graphisoft/i.test(`${_text(a.attrs[2])} ${_text(a.attrs[3])}`);

/** True when an IFCAPPLICATION names Archicad or Graphisoft, or a product has an ArchiCADProperties set (`psets` from readPropertySets). */
export function isArchicad(entities, psets) {
  for (const e of entities.values()) if (e.type === 'IFCAPPLICATION' && _isArchicadApp(e)) return true;
  for (const sets of psets?.values() ?? []) if (sets && ARCHICAD_PSET in sets) return true;
  return false;
}

/** The ArchiCADProperties "Element ID" of a product's sets, or null. */
export function archicadElementId(sets) {
  const v = sets?.[ARCHICAD_PSET]?.['Element ID'];
  return v === undefined || v === null || v === '' ? null : String(v);
}

/** IfcRoot.Name, else the Archicad Element ID, else `fallback` (archicad_import.description). */
export function description(product, sets, fallback) {
  return _text(product.attrs[2]) || archicadElementId(sets) || fallback;
}

/** 'ApplicationFullName' with the version when the name lacks it, from the IFCAPPLICATION (Archicad's wins); null when none. */
export function authoringApplication(entities) {
  const apps = [...entities.values()].filter(e => e.type === 'IFCAPPLICATION');
  const text = _text;
  const app = apps.find(_isArchicadApp) ?? apps.find(a => text(a.attrs[2]).trim());
  if (!app) return null;
  // IFC4 IfcApplication: ApplicationDeveloper, Version, ApplicationFullName, ApplicationIdentifier
  let name = text(app.attrs[2]).trim();
  const version = text(app.attrs[1]).trim();
  if (name && version && !name.includes(version)) name = `${name} ${version}`;
  return name || null;
}

/**
 * Reads layers and classifications once for a file; `properties(entity)` is { layer, classification,
 * classification_system, archicad_classification } for a product, with the keys it has.
 */
export class ArchicadExtras {
  constructor(entities) {
    this.entities = entities;
    this.layerOf = new Map();   // representation or item id -> layer name
    this.classOf = new Map();   // product id -> { item, system }
    for (const e of entities.values()) {
      if (e.type === 'IFCPRESENTATIONLAYERASSIGNMENT' || e.type === 'IFCPRESENTATIONLAYERWITHSTYLE') {
        if (typeof e.attrs[0] !== 'string' || !e.attrs[0]) continue;
        for (const ref of Array.isArray(e.attrs[2]) ? e.attrs[2] : []) if (ref?.id != null && !this.layerOf.has(ref.id)) this.layerOf.set(ref.id, e.attrs[0]);
      } else if (e.type === 'IFCRELASSOCIATESCLASSIFICATION') {
        const found = this._classification(e.attrs[5]);
        if (!found) continue;
        for (const ref of Array.isArray(e.attrs[4]) ? e.attrs[4] : []) if (ref?.id != null && !this.classOf.has(ref.id)) this.classOf.set(ref.id, found);
      }
    }
  }

  _classification(ref) {
    let node = ref?.id != null ? this.entities.get(ref.id) : null;
    if (!node || node.type !== 'IFCCLASSIFICATIONREFERENCE') return null;
    // IFC4 IfcClassificationReference: Location, Identification, Name, ReferencedSource; IFC2X3 has ItemReference at 1
    const str = v => (typeof v === 'string' && v ? v : null);
    const item = str(node.attrs[1]) ?? str(node.attrs[2]);
    let hops = 0;
    while (node && node.type !== 'IFCCLASSIFICATION' && hops++ < 10) {
      const next = node.attrs[3];
      node = next?.id != null ? this.entities.get(next.id) : null;
    }
    const system = node?.type === 'IFCCLASSIFICATION' ? str(node.attrs[3]) : null;
    return item || system ? { item, system } : null;
  }

  /** The name of the layer the product, one of its representations or their items is on. */
  layer(product) {
    const shape = product.attrs[6]?.id != null ? this.entities.get(product.attrs[6].id) : null;
    const reps = (shape?.type === 'IFCPRODUCTDEFINITIONSHAPE' && Array.isArray(shape.attrs[2])) ? shape.attrs[2] : [];
    for (const r of reps) {
      if (this.layerOf.has(r.id)) return this.layerOf.get(r.id);
      const rep = this.entities.get(r.id);
      for (const item of Array.isArray(rep?.attrs[3]) ? rep.attrs[3] : []) if (this.layerOf.has(item.id)) return this.layerOf.get(item.id);
    }
    return null;
  }

  properties(product, productId) {
    const out = {};
    const layer = this.layer(product);
    if (layer) out.layer = layer;
    const found = this.classOf.get(productId);
    if (found) {
      if (found.item) out.classification = found.item;
      if (found.system) out.classification_system = found.system;
      if (found.item && found.system && /archicad/i.test(found.system)) out.archicad_classification = found.item;
    }
    return out;
  }

  /**
   * The STEP class an IFCBUILDINGELEMENTPROXY is read as from its ARCHICAD classification (Wall, Slab, Beam, Column,
   * Roof: IFCWALL ...), as archicad_import.proxy_type; null for any other product, an unclassified proxy or one
   * classified in another system. The caller checks the file is from Archicad.
   */
  proxyType(product, productId) {
    if (product.type !== 'IFCBUILDINGELEMENTPROXY') return null;
    const found = this.classOf.get(productId);
    if (!found?.item) return null;
    if (found.system && !/archicad/i.test(found.system)) return null;
    return PROXY_TYPES[found.item.trim().toLowerCase()] ?? null;
  }
}
