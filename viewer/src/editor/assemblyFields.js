/**
 * assemblyFields.js — the classes an assembly can be given in the editor, and its fields in the properties panel
 * (#357), as specs for the panel's field rows. Pure.
 */

import { predefinedTypes } from '../ifc/predefinedTypes.js';

/** The IfcElement classes offered for an assembly; an imported one of another class keeps it. */
export const ASSEMBLY_CLASSES = Object.freeze([
  'IfcElementAssembly', 'IfcRoof', 'IfcStair', 'IfcRamp', 'IfcCurtainWall', 'IfcRailing', 'IfcBuildingElementProxy',
]);

/** Stands for "no value" in a list: a list's value may not be empty. */
export const NONE = '-';

const withCurrent = (options, current) => (current && !options.includes(current) ? [current, ...options] : options);

/**
 * @param {object} doc - the assembly's group file
 * @param {Array<{ id: string, name: string }>} storeys
 */
export function assemblyFieldSpecs(doc, storeys = []) {
  return [
    { key: 'name', label: 'Name', kind: 'name' },
    { key: 'description', label: 'Description', kind: 'text' },
    { key: 'ifc_type', label: 'IFC type', kind: 'enum', options: withCurrent([...ASSEMBLY_CLASSES], doc.ifc_type) },
    { key: 'ifc_predefined_type', label: 'Predefined type', kind: 'enum',
      options: [NONE, ...withCurrent([...predefinedTypes(doc.ifc_type)], doc.ifc_predefined_type)], labels: { [NONE]: '— none —' },
      hint: 'The IFC4 PredefinedType values of the IFC type' },
    { key: 'parent_group_id', label: 'Storey', kind: 'enum',
      options: [NONE, ...withCurrent(storeys.map((s) => s.id), doc.parent_group_id)],
      labels: { [NONE]: '— that of its first part —', ...Object.fromEntries(storeys.map((s) => [s.id, s.name ?? s.id])) },
      hint: 'The storey the whole is in; its parts keep their own' },
  ];
}

/** The values those fields show. */
export function assemblyFieldView(doc) {
  return {
    name: doc.name ?? '', description: doc.description ?? '', ifc_type: doc.ifc_type,
    ifc_predefined_type: doc.ifc_predefined_type || NONE, parent_group_id: doc.parent_group_id || NONE,
  };
}
