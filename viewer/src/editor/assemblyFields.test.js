import { describe, it, expect } from 'vitest';
import { ASSEMBLY_CLASSES, NONE, assemblyFieldSpecs, assemblyFieldView } from './assemblyFields.js';
import { parseFieldValue } from './entityFields.js';
import { productAttributes } from '../ifc/ifcPsets.js';

const spec = (doc, key, storeys) => assemblyFieldSpecs(doc, storeys).find((s) => s.key === key);

describe('assembly fields (#357)', () => {
  it('offers only concrete IFC4 classes', () => {
    for (const c of ASSEMBLY_CLASSES) expect(productAttributes(c)?.name).toBe(c);
  });

  it('lists the predefined types of the class, with none first', () => {
    const roof = spec({ ifc_type: 'IfcRoof' }, 'ifc_predefined_type');
    expect(roof.options[0]).toBe(NONE);
    expect(roof.options).toContain('GABLE_ROOF');
    expect(spec({ ifc_type: 'IfcElementAssembly' }, 'ifc_predefined_type').options).toContain('GIRDER');
  });

  it('keeps an imported class, predefined type and parent that are not in the lists', () => {
    const doc = { ifc_type: 'IfcFooting', ifc_predefined_type: 'ODD', parent_group_id: 'site-1' };
    const storeys = [{ id: 'storey-gf', name: 'Ground' }];
    for (const key of ['ifc_type', 'ifc_predefined_type', 'parent_group_id']) {
      const s = spec(doc, key, storeys);
      expect(s.options).toContain(doc[key]);
      expect(parseFieldValue(s, doc[key])).toEqual({ ok: true, value: doc[key] });
    }
  });

  it('shows a missing value as none', () => {
    expect(assemblyFieldView({ ifc_type: 'IfcRoof', name: 'Roof', description: 'Main roof' }))
      .toEqual({ name: 'Roof', description: 'Main roof', ifc_type: 'IfcRoof', ifc_predefined_type: NONE, parent_group_id: NONE });
  });
});
