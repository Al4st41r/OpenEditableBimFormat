import { describe, test, expect } from 'vitest';
import { materialFields, materialFromAnswers, addToContext, similarNote, materialFooter, NEW_MATERIAL, IMPORT_MATERIAL } from './newMaterial.js';
import { saveNewMaterials, saveMaterialEdit } from './detailStore.js';
import { withOpacityPercent } from '../editor/materialForm.js';
import { checkFields } from '../ui/dialog.js';
import { MemoryAdapter } from '../editor/storageAdapter.js';
import { readExample, makeMemoryAdapter } from './testUtils.js';

const existing = [
  { id: 'mat-oak', type: 'Material', name: 'Oak', category: 'timber', colour_hex: '#B08040', interactions: {} },
  { id: 'mat-brick', type: 'Material', name: 'Brick', category: 'masonry', colour_hex: '#A04030', interactions: {} },
];
const answers = (over = {}) => ({ name: 'Oak flooring', id: 'mat-oak-flooring', colour: '#c8a96e', category: '', ...over });
const errors = (over) => checkFields(materialFields(existing), answers(over));

describe('the New material form', () => {
  test('valid answers give no errors', () => expect(errors()).toEqual({}));

  test('the id starts as one that is free, and a taken id is refused', () => {
    expect(materialFields(existing).find((f) => f.name === 'id').value).toBe('mat-material');
    expect(errors({ id: 'mat-oak' }).id).toMatch(/already used/);
  });

  test('an id must be mat- then lowercase letters, numbers and hyphens (the schema pattern)', () => {
    expect(errors({ id: 'oak-flooring' }).id).toMatch(/mat-/);
    expect(errors({ id: 'mat-Oak' }).id).toBeTruthy();
    expect(errors({ id: 'mat-oak floor' }).id).toBeTruthy();
    expect(errors({ id: '' }).id).toBeTruthy();
  });

  test('the id follows the name, avoiding ids already in the library', () => {
    const follow = materialFields(existing).find((f) => f.name === 'id').follow;
    expect(follow.from).toBe('name');
    expect(follow.make('Oak flooring')).toBe('mat-oak-flooring');
    expect(follow.make('Oak')).toBe('mat-oak-2');
  });

  test('a name is needed and the colour must be a hex colour', () => {
    expect(errors({ name: ' ' }).name).toBeTruthy();
    expect(errors({ colour: 'red' }).colour).toMatch(/hex/);
    expect(errors({ colour: '#abc' })).toEqual({});
    expect(errors({ colour: '' }).colour).toBeTruthy();
  });

  test('the category hint lists those in use', () => {
    expect(materialFields(existing).find((f) => f.name === 'category').hint).toMatch(/masonry, timber/);
  });

  test('similar names are noted', () => {
    expect(similarNote(existing, 'oak')).toMatch(/Oak/);
    expect(similarNote(existing, 'Glass')).toBe('');
  });
});

describe('materialFromAnswers', () => {
  const schema = readExample('../../spec/schema/materials.schema.json');
  const item = schema.properties.materials.items;

  test('builds a library entry that the materials schema accepts', () => {
    const m = materialFromAnswers(answers(), existing);
    expect(m).toEqual({ id: 'mat-oak-flooring', type: 'Material', name: 'Oak flooring', category: 'custom', colour_hex: '#C8A96E', interactions: {} });
    for (const k of item.required) expect(m[k]).toBeTruthy();
    expect(Object.keys(m).every((k) => k in item.properties)).toBe(true);
    expect(m.id).toMatch(new RegExp(item.properties.id.pattern));
    expect(m.colour_hex).toMatch(new RegExp(item.properties.colour_hex.pattern));
  });

  test('keeps the category and the chosen id', () => {
    const m = materialFromAnswers(answers({ id: 'mat-floor', category: ' timber ' }), existing);
    expect(m.id).toBe('mat-floor');
    expect(m.category).toBe('timber');
  });
});

describe('colour, IFC name and specification fields (#197)', () => {
  const fields = materialFields(existing);

  test('the colour is a colour field (swatch and hex), the specification a textarea', () => {
    expect(fields.find((f) => f.name === 'colour').type).toBe('colour');
    expect(fields.find((f) => f.name === 'properties').type).toBe('textarea');
    expect(fields.map((f) => f.name)).toEqual(['name', 'id', 'colour', 'category', 'opacity', 'ifcMaterialName', 'properties']);
  });

  test('the optional fields may be blank', () => {
    expect(errors({ ifcMaterialName: '', properties: '' })).toEqual({});
  });

  test('they end up on the material as in the 3D editor', () => {
    const m = materialFromAnswers(answers({ ifcMaterialName: ' Oak ', properties: 'fire: D-s2, d0\nnote without colon\ndensity: 470 kg/m3' }), existing);
    expect(m.ifc_material_name).toBe('Oak');
    expect(m.properties).toEqual({ fire: 'D-s2, d0', density: '470 kg/m3' });
  });

  test('left blank they are left off', () => {
    const m = materialFromAnswers(answers({ ifcMaterialName: '', properties: '' }), existing);
    expect('ifc_material_name' in m).toBe(false);
    expect('properties' in m).toBe(false);
  });
});

describe('addToContext', () => {
  test('adds the material to the map and the id list once', () => {
    const ctx = { materials: { 'mat-oak': existing[0] }, materialIds: ['mat-oak'] };
    const m = materialFromAnswers(answers(), existing);
    expect(addToContext(ctx, m)).toBe(true);
    expect(ctx.materialIds).toEqual(['mat-oak', 'mat-oak-flooring']);
    expect(ctx.materials['mat-oak-flooring']).toBe(m);
    expect(addToContext(ctx, m)).toBe(false);
    expect(ctx.materialIds).toHaveLength(2);
  });

  test('the new-material and import option values can never be a material id', () => {
    expect(NEW_MATERIAL).not.toMatch(/^mat-/);
    expect(IMPORT_MATERIAL).not.toMatch(/^mat-/);
    expect(IMPORT_MATERIAL).not.toBe(NEW_MATERIAL);
  });
});

describe('saveNewMaterials', () => {
  test('adds to materials/library.json and leaves the existing entries as they were', async () => {
    const a = await makeMemoryAdapter();
    const before = await a.readJson('materials/library.json');
    const m = materialFromAnswers(answers(), before.materials);
    expect(await saveNewMaterials(a, [m, before.materials[0]])).toEqual([m]);
    const after = await a.readJson('materials/library.json');
    expect(after.materials).toEqual([...before.materials, m]);
    expect(after.$schema).toBe(before.$schema);
  });

  test('a bundle with no library gets one', async () => {
    const a = new MemoryAdapter(new Map(), 'b');
    const m = materialFromAnswers(answers(), []);
    await saveNewMaterials(a, [m]);
    expect(await a.readJson('materials/library.json')).toEqual({ $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/materials.schema.json', materials: [m] });
  });

  test('nothing to add writes nothing', async () => {
    const a = new MemoryAdapter(new Map(), 'b');
    expect(await saveNewMaterials(a, [])).toEqual([]);
    await expect(a.readJson('materials/library.json')).rejects.toThrow();
  });
});

describe('the list under the New material form', () => {
  test('lists every material with its colour', () => {
    const f = materialFooter(existing, { name: '' });
    expect(f.rows).toEqual([
      { label: 'Oak', colour: '#B08040', highlight: false },
      { label: 'Brick', colour: '#A04030', highlight: false },
    ]);
    expect(f.note).toBe('');
  });
  test('highlights materials with a similar name and says so', () => {
    const f = materialFooter(existing, { name: 'brick' });
    expect(f.rows.map((r) => r.highlight)).toEqual([false, true]);
    expect(f.note).toMatch(/an existing material/);
  });
});

describe('opacity, editable down to 0 % (#269)', () => {
  const opacityField = () => materialFields(existing).find((f) => f.name === 'opacity');

  test('the dialog asks for Opacity (%), 100 by default', () => {
    expect(opacityField()).toMatchObject({ label: 'Opacity (%)', type: 'number', value: '100' });
    expect(errors({ opacity: '100' })).toEqual({});
  });

  test('0 to 100 is accepted, anything else refused', () => {
    for (const v of ['0', '15', '100', '37.5']) expect(errors({ opacity: v }).opacity).toBeUndefined();
    for (const v of ['-1', '101', 'half']) expect(errors({ opacity: v }).opacity).toBeTruthy();
  });

  test('it suggests 15 for an air material and 100 for any other', () => {
    const { follow } = opacityField();
    expect(follow.from).toBe('category');
    expect(follow.make('air')).toBe('15');
    expect(follow.make('timber')).toBe('100');
  });

  test('the dialog writes opacity 0 and 0.15, and nothing at 100', () => {
    expect(materialFromAnswers(answers({ opacity: '0' }), existing).opacity).toBe(0);
    expect(materialFromAnswers(answers({ opacity: '15' }), existing).opacity).toBe(0.15);
    expect('opacity' in materialFromAnswers(answers({ opacity: '100' }), existing)).toBe(false);
    expect('opacity' in materialFromAnswers(answers({ opacity: '100', category: 'air' }), existing)).toBe(false);
  });

  test('a material of opacity 0 is within the materials schema', () => {
    const schema = readExample('../../spec/schema/materials.schema.json');
    const { minimum, maximum } = schema.properties.materials.items.properties.opacity;
    const m = materialFromAnswers(answers({ opacity: '0' }), existing);
    expect(m.opacity).toBeGreaterThanOrEqual(minimum);
    expect(m.opacity).toBeLessThanOrEqual(maximum);
  });
});

describe('an existing material\'s opacity (#269)', () => {
  test('saveMaterialEdit changes the one material in the library and keeps the rest', async () => {
    const a = await makeMemoryAdapter();
    const before = await a.readJson('materials/library.json');
    const id = before.materials[0].id;
    const saved = await saveMaterialEdit(a, id, (m) => withOpacityPercent(m, '0'));
    expect(saved.opacity).toBe(0);
    const after = await a.readJson('materials/library.json');
    expect(after.materials[0]).toEqual({ ...before.materials[0], opacity: 0 });
    expect(after.materials.slice(1)).toEqual(before.materials.slice(1));
    await saveMaterialEdit(a, id, (m) => withOpacityPercent(m, '100'));
    expect('opacity' in (await a.readJson('materials/library.json')).materials[0]).toBe(false);
  });

  test('saveMaterialEdit: a material not in the library is an error', async () => {
    const a = await makeMemoryAdapter();
    await expect(saveMaterialEdit(a, 'mat-nowhere', (m) => m)).rejects.toThrow(/not in the materials library/);
  });
});
