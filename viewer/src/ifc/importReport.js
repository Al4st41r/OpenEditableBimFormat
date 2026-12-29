/**
 * importReport.js — what each IFC product became on a browser import (#317), the port of the Python importer's
 * ImportReport (ifc-tools/src/oebf/ifc_import_report.py, #298): imported as an OEBF entity, folded into another, or
 * skipped with a reason. Every IfcProduct in the file gets exactly one outcome, so the summary per class accounts for
 * all of them. toDict() has the shape of ImportReport.to_dict(); importReportView.js shows it in the editor.
 *
 * Class tests go through ifcClassTree.js (generated from the IFC schemas), so a subclass takes its parent's rule.
 */

import { isA, isProduct, ifcCase } from './ifcClassTree.js';
import { IMPORTER } from '../appVersion.js';

/** Warnings per (class, reason) before the rest are counted in one line, as WARNINGS_PER_REASON in Python. */
export const WARNINGS_PER_REASON = 10;

/** The skip reason of a product whose GlobalId the bundle already holds from an earlier import (#327). */
export const DUPLICATE_REASON = 'its GlobalId is already in the bundle; the first import is kept';

/** Classes that are never imported, with the reason (SKIPPED_CLASSES in ifc_import_report.py; keep them identical). */
export const SKIPPED_CLASSES = [
  ['IfcSpatialZone', 'OEBF has no zone entity yet; spaces are imported (#302)'],
  ['IfcReinforcingElement', 'reinforcement (bars, mesh, tendons) is not imported'],
  ['IfcVirtualElement', 'a virtual element is a boundary with no material'],
  ['IfcPort', 'a port is a connection point with no shape'],
  ['IfcAnnotation', 'annotation is drawing content, not part of the model'],
  ['IfcGrid', "IFC grids are not read; an OEBF export's grids come back from its OEBF_Bundle record"],
  ['IfcStructuralItem', 'structural analysis items are not imported'],
  ['IfcProjectionElement', 'projections are not imported; only openings cut a host'],
];

/**
 * Spatial structure, folded into the bundle's hierarchy (FOLDED_CLASSES in ifc_import_report.py). Sites, buildings,
 * facilities and facility parts are hierarchy nodes of their own (#326): the importer reports each as imported,
 * `as: 'spatial'`, with its node id.
 */
export const FOLDED_CLASSES = [
  ['IfcBuildingStorey', 'a storey group of its own (#299)'],
  ['IfcSpatialStructureElement', "the bundle's building"],
];

/** The reason a STEP type is never imported, or null. */
export function skipReason(stepType, schema) {
  for (const [cls, reason] of SKIPPED_CLASSES) if (isA(stepType, cls, schema)) return reason;
  return null;
}

/** What a spatial structure STEP type is folded into, or null. */
export function foldedInto(stepType, schema) {
  for (const [cls, into] of FOLDED_CLASSES) if (isA(stepType, cls, schema)) return into;
  return null;
}

const text = (v) => (typeof v === 'string' && v ? v : null);

/** "IfcWall Wall-001", else its GlobalId, else its STEP id. */
export function productLabel(e) {
  return `${ifcCase(e.type)} ${text(e.attrs?.[2]) ?? text(e.attrs?.[0]) ?? `#${e.id}`}`;
}

export class ImportReport {
  /**
   * @param {string} source  the IFC file's name
   * @param {string|null} schema  the file's FILE_SCHEMA (IFC2X3, IFC4, IFC4X3_ADD2...)
   * @param {string[]} [warnings]  the import's warnings list, which skipped() adds to
   */
  constructor(source, schema = null, warnings = []) {
    this.source = String(source);
    this.schema = schema;
    this.warnings = warnings;
    this._outcomes = new Map();   // STEP id -> outcome
    this._warned = new Map();     // "class|reason" -> count
    this._materialColours = [];   // see setMaterialColours
    this._groups = new Set();     // STEP ids of the IFC groups (#325): not products, so counted apart
    this._duplicates = [];        // products and groups whose GlobalId the bundle already held (#327)
    this.georeferenceDiffers = [];   // the file's georeference where it differs from the bundle's (#360, bundleMove.js)
  }

  _set(e, outcome, ifcClass = ifcCase(e.type)) {
    const previous = this._outcomes.get(e.id);
    // an import wins over anything recorded before it; otherwise the first outcome stands
    if (!previous || (outcome.outcome === 'imported' && previous.outcome !== 'imported')) {
      this._outcomes.set(e.id, { ifc_class: ifcClass, global_id: text(e.attrs?.[0]), name: text(e.attrs?.[2]), ...outcome });
    }
  }

  /**
   * The colours the importer gave its materials (ifcColours.js): `entries` are {material, colour_hex, opacity?, source,
   * products, other_colours}. Stored sorted by material name; a material whose products disagreed adds one warning.
   */
  setMaterialColours(entries) {
    this._materialColours = [...entries].sort((a, b) => (a.material < b.material ? -1 : a.material > b.material ? 1 : 0));
    for (const m of this._materialColours) {
      const others = Object.entries(m.other_colours);
      if (!others.length) continue;
      this.warnings.push(`Material ${m.material}: kept ${m.colour_hex} (${m.products} products); also ${others.map(([h, n]) => `${h} (${n})`).join(', ')}`);
    }
  }

  has(e) { return this._outcomes.has(e.id); }

  /**
   * `kind` is element, slab, object, opening, space, group (an assembly, #324) or spatial (a hierarchy node, #326).
   * `extra` adds to the outcome: `{ mesh: true }` for a product whose body was kept as a mesh (#328), counted in
   * totals.meshes.
   */
  imported(e, kind, oebfId, extra = null) { this._set(e, { outcome: 'imported', as: kind, id: oebfId, ...(extra ?? {}) }); }

  /**
   * An IFC group (#325, IfcZone, IfcSystem...) imported as group `oebfId`, `ifcClass` in IFC casing (ifcClassTree.js
   * knows products only), with `members` [found, kept] and a note of them, `2 of 3 members kept`, as
   * ifc_import_report.py. It has a row in classes() as a product has; toDict lists it under `groups` and counts it in
   * totals.groups, apart from the products.
   */
  importedGroup(e, ifcClass, oebfId, found, kept) {
    this._groups.add(e.id);
    this._set(e, { outcome: 'imported', as: 'group', id: oebfId, members: [found, kept],
      note: `${kept} of ${found} member${found === 1 ? '' : 's'} kept` }, ifcClass);
  }

  /**
   * A product or group whose GlobalId the bundle already holds (#327), as entity `keptId` from file `keptFrom`. The
   * first import is kept: a product is not written again and is counted as skipped with DUPLICATE_REASON, anything this
   * import has referring to it pointing at `keptId`; a group (`childrenAdded` given) takes this import's children and
   * keeps its own outcome. Each is listed in toDict().duplicates.
   */
  duplicate(e, keptId, keptFrom, childrenAdded = null) {
    const ifcClass = this._outcomes.get(e.id)?.ifc_class ?? ifcCase(e.type);
    this._duplicates.push({
      global_id: text(e.attrs?.[0]), id: keptId, ifc_class: ifcClass, kept_from: keptFrom ?? null, dropped_from: this.source,
      ...(childrenAdded == null ? {} : { children_added: childrenAdded }),
    });
    if (childrenAdded == null) {
      this._set(e, { outcome: 'skipped', reason: DUPLICATE_REASON, detail: `${keptId}${keptFrom ? ` from ${keptFrom}` : ''}`, id: keptId, duplicate: true });
    }
  }

  /** {dropped, merged}: products not written again and groups that took new children, of the duplicates (#327). */
  duplicateCount() {
    const merged = this._duplicates.filter(d => d.children_added !== undefined).length;
    return { dropped: this._duplicates.length - merged, merged };
  }

  /** The OEBF id the product with STEP id `stepId` was imported as (or is kept as, #327), or null. */
  importedId(stepId) {
    const o = this._outcomes.get(stepId);
    return o?.outcome === 'imported' || o?.duplicate ? o.id : null;
  }

  folded(e, into) { this._set(e, { outcome: 'folded', into }); }

  /** A product that is not imported, with a warning (at most WARNINGS_PER_REASON per class and reason). */
  skipped(e, reason, detail = null) {
    if (this.has(e)) return;
    this._set(e, { outcome: 'skipped', reason, ...(detail ? { detail } : {}) });
    const key = `${ifcCase(e.type)}|${reason}`;
    const n = (this._warned.get(key) ?? 0) + 1;
    this._warned.set(key, n);
    if (n <= WARNINGS_PER_REASON) this.warnings.push(`skipped ${productLabel(e)}: ${reason}${detail ? ` (${detail})` : ''}`);
  }

  /**
   * Give every IfcProduct of `entities` (the parsed STEP map) not yet accounted for an outcome: folded for the
   * spatial structure, skipped (with its class's reason, or 'not imported') for the rest; then the count of the
   * warnings held back.
   */
  finish(entities) {
    for (const [, e] of entities) {
      if (this.has(e) || !isProduct(e.type, this.schema)) continue;
      const reason = skipReason(e.type, this.schema);   // before foldedInto, as in Python
      const into = reason ? null : foldedInto(e.type, this.schema);
      if (into) this.folded(e, into);
      else this.skipped(e, reason ?? 'the importer does not read this class');
    }
    for (const [key, n] of [...this._warned].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (n <= WARNINGS_PER_REASON) continue;
      const [cls, reason] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
      this.warnings.push(`skipped ${n - WARNINGS_PER_REASON} more ${cls}: ${reason}`);
    }
  }

  /** One row per IFC class, sorted by class: found, imported (count per kind), folded, folded_into, skipped, reasons. */
  classes() {
    const rows = new Map();
    for (const o of this._outcomes.values()) {
      if (!rows.has(o.ifc_class)) rows.set(o.ifc_class, { ifc_class: o.ifc_class, found: 0, imported: {}, folded: 0, folded_into: {}, skipped: 0, reasons: {} });
      const row = rows.get(o.ifc_class);
      row.found += 1;
      if (o.outcome === 'imported') row.imported[o.as] = (row.imported[o.as] ?? 0) + 1;
      else if (o.outcome === 'folded') { row.folded += 1; row.folded_into[o.into] = (row.folded_into[o.into] ?? 0) + 1; }
      else { row.skipped += 1; row.reasons[o.reason] = (row.reasons[o.reason] ?? 0) + 1; }
    }
    return [...rows.keys()].sort().map((k) => rows.get(k));
  }

  toDict() {
    const order = (a, b) =>
      (a.ifc_class < b.ifc_class ? -1 : a.ifc_class > b.ifc_class ? 1 : (a.global_id ?? '') < (b.global_id ?? '') ? -1 : (a.global_id ?? '') > (b.global_id ?? '') ? 1 : 0);
    const products = [...this._outcomes].filter(([id]) => !this._groups.has(id)).map(([, o]) => o).sort(order);
    const groups = [...this._outcomes].filter(([id]) => this._groups.has(id)).map(([, o]) => o).sort(order);
    const count = (k) => products.filter((p) => p.outcome === k).length;
    return {
      source: this.source,
      schema: this.schema,
      importer: { ...IMPORTER },
      // the products only; the IFC groups (#325) are counted apart, so the product count does not change
      totals: {
        found: products.length, imported: count('imported'), folded: count('folded'), skipped: count('skipped'), groups: groups.length,
        duplicates: this._duplicates.length,
        // products whose body is not a sweep and was kept as a mesh (#328)
        meshes: products.filter((p) => p.mesh).length,
      },
      classes: this.classes(),
      products,
      groups,
      // GlobalIds the bundle already held (#327): the first import kept, sorted as the products
      duplicates: [...this._duplicates].sort(order),
      material_colours: this._materialColours,
      georeference_differs: this.georeferenceDiffers,
    };
  }
}
