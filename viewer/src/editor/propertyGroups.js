/**
 * propertyGroups.js — An entity's `properties` grouped for the properties panel (#323,
 * docs/plans/2026-12-19-ifc-attributes.md, "Properties panel"): the IFC attributes (ifc_description, ifc_object_type,
 * ifc_tag, ifc_type_name) under "IFC attributes", then one heading per property set ifc/mapping.json names for the
 * entity's keys (quantity sets included), in order of first appearance, then the rest under "Other". With no mapped
 * key and no IFC attribute key the list stays flat: one group with no heading.
 */

import { IFC_ATTRIBUTE_KEYS } from '../ifc/ifcAttributes.js';

export const IFC_ATTRIBUTES_HEADING = 'IFC attributes';
export const OTHER_HEADING = 'Other';

/**
 * @param {object|null|undefined} properties  the entity's properties
 * @param {{ property_sets?: object }|null} [mapping]  the bundle's ifc/mapping.json, if any
 * @returns {{ heading: string|null, entries: [string, any][] }[]}  no groups for no properties
 */
export function groupProperties(properties, mapping = null) {
  const entries = Object.entries(properties ?? {});
  if (!entries.length) return [];
  const sets = mapping?.property_sets ?? {};
  const psetOf = (key) => (Object.hasOwn(sets, key) && typeof sets[key]?.pset === 'string' ? sets[key].pset : null);
  const isAttribute = (key) => IFC_ATTRIBUTE_KEYS.includes(key);
  if (!entries.some(([k]) => isAttribute(k) || psetOf(k))) return [{ heading: null, entries }];

  const groups = [];
  const attributes = IFC_ATTRIBUTE_KEYS.filter((k) => Object.hasOwn(properties, k)).map((k) => [k, properties[k]]);
  if (attributes.length) groups.push({ heading: IFC_ATTRIBUTES_HEADING, entries: attributes });
  const bySet = new Map();
  const other = [];
  for (const [k, v] of entries) {
    if (isAttribute(k)) continue;
    const pset = psetOf(k);
    if (!pset) { other.push([k, v]); continue; }
    if (!bySet.has(pset)) bySet.set(pset, []);
    bySet.get(pset).push([k, v]);
  }
  for (const [heading, list] of bySet) groups.push({ heading, entries: list });
  if (other.length) groups.push({ heading: OTHER_HEADING, entries: other });
  return groups;
}

/** A property value as the panel shows it: text as it is, anything else as JSON. */
export function propertyText(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}
