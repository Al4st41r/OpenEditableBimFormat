/**
 * ifcMeshColour377.test.js — a mesh whose product names no material takes a material of the colour its body is drawn
 * in, as ifc_importer._mesh_material (#377; parity in ifc-tools/tests/test_mesh_colour_377.py).
 */

import { describe, it, expect } from 'vitest';
import { importIfcText } from './ifcImporter.js';

/** STEP lines of an IFC4 file of one storey; `add(body)` appends an entity and returns its reference. */
function file() {
  const lines = [];
  const add = (body) => `#${lines.push(body)}`;
  const origin = add('IFCCARTESIANPOINT((0.,0.,0.))');
  const axes = add(`IFCAXIS2PLACEMENT3D(${origin},$,$)`);
  const place = add(`IFCLOCALPLACEMENT($,${axes})`);
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${axes},$)`);
  const unit = add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const units = add(`IFCUNITASSIGNMENT((${unit}))`);
  const project = add(`IFCPROJECT('p',$,'P',$,$,$,$,(${context}),${units})`);
  const storey = add(`IFCBUILDINGSTOREY('s',$,'G',$,$,${place},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES('a',$,$,$,${project},(${storey}))`);
  const products = [];

  /** A wedge (sloping top, so no sweep) as a faceted brep. */
  const brep = () => {
    const at = (x, y, z) => add(`IFCCARTESIANPOINT((${x}.,${y}.,${z}.))`);
    const low = [at(0, 0, 0), at(2, 0, 0), at(2, 1, 0), at(0, 1, 0)];
    const high = [at(0, 0, 1), at(2, 0, 2), at(2, 1, 2), at(0, 1, 1)];
    const loops = [[...low].reverse(), high, ...low.map((p, i) => [p, low[(i + 1) % 4], high[(i + 1) % 4], high[i]])];
    const faces = loops.map((loop) => {
      const bound = add(`IFCFACEOUTERBOUND(${add(`IFCPOLYLOOP((${loop.join(',')}))`)},.T.)`);
      return add(`IFCFACE((${bound}))`);
    });
    return add(`IFCFACETEDBREP(${add(`IFCCLOSEDSHELL((${faces.join(',')}))`)})`);
  };
  const style = (item, [r, g, b], transparency = null) => {
    const rgb = add(`IFCCOLOURRGB($,${r},${g},${b})`);
    const shading = add(`IFCSURFACESTYLESHADING(${rgb},${transparency ?? '$'})`);
    add(`IFCSTYLEDITEM(${item},(${add(`IFCSURFACESTYLE($,.BOTH.,(${shading}))`)}),$)`);
  };
  const representation = (item, type = 'Brep') => add(`IFCSHAPEREPRESENTATION(${context},'Body','${type}',(${item}))`);
  const proxy = (item, type) => {
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${representation(item, type)}))`);
    const ref = add(`IFCBUILDINGELEMENTPROXY('g${products.length}',$,'P${products.length}',$,$,${place},${shape},$,$)`);
    products.push(ref);
    return ref;
  };
  const material = (product, name) => add(`IFCRELASSOCIATESMATERIAL('m${product}',$,$,$,(${product}),${add(`IFCMATERIAL('${name}',$,$)`)})`);
  const typed = (product, maps) => {
    const type = add(`IFCBUILDINGELEMENTPROXYTYPE('t${product}',$,'T',$,$,$,(${maps.join(',')}),$,$,.ELEMENT.)`);
    add(`IFCRELDEFINESBYTYPE('r${product}',$,$,$,(${product}),${type})`);
  };
  const map = (item) => add(`IFCREPRESENTATIONMAP(${axes},${representation(item)})`);
  const mapped = (source) => {
    const operator = add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${origin},$,$)`);
    return add(`IFCMAPPEDITEM(${source},${operator})`);
  };
  const text = () => {
    add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('c',$,$,$,(${products.join(',')}),${storey})`);
    return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.map((l, i) => `#${i + 1}=${l};`).join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
  };
  return { brep, style, proxy, material, typed, map, mapped, text };
}

async function run(f) {
  const store = new Map();
  const adapter = {
    async readJson(path) { if (!store.has(path)) throw new Error(`Missing: ${path}`); return JSON.parse(store.get(path)); },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
  const result = await importIfcText(f.text(), adapter, {});
  const meshes = result.objectIds.map((id) => {
    const object = JSON.parse(store.get(`objects/${id}.json`));
    return JSON.parse(store.get(`symbols/${object.symbol_id}.json`)).mesh.material_id;
  });
  return { ...result, meshes };
}

const colourMaterial = (id, name, hex, opacity) => ({
  id, type: 'Material', name, category: 'imported', colour_hex: hex,
  ...(opacity === undefined ? {} : { opacity }), ifc_material_name: `Colour ${hex}`, properties: {}, interactions: {},
});

describe('a mesh whose product names no material', () => {
  it('takes a material of its body colour, and no placeholder', async () => {
    const f = file();
    const item = f.brep();
    f.style(item, ['1.', '0.', '0.']);
    f.proxy(item);
    const { meshes, materials, report } = await run(f);
    expect(meshes).toEqual(['mat-colour-ff0000']);
    expect(materials).toEqual([colourMaterial('mat-colour-ff0000', 'Colour #ff0000', '#ff0000')]);
    expect(report.material_colours).toEqual([]);
  });

  // transparency, the opacity kept, the id's suffix (Python rounds halves to even)
  it.each([
    ['0.5', 0.5, 50], ['0.875', 0.125, 12], ['0.625', 0.375, 38], ['1.', 0, 0],
  ])('at transparency %s has opacity %s and suffix %s', async (transparency, opacity, suffix) => {
    const f = file();
    const item = f.brep();
    f.style(item, ['0.', '0.', '1.'], transparency);
    f.proxy(item);
    const { meshes, materials } = await run(f);
    const id = `mat-colour-0000ff-${suffix}`;
    expect(meshes).toEqual([id]);
    expect(materials).toEqual([colourMaterial(id, `Colour #0000ff at ${opacity} opacity`, '#0000ff', opacity)]);
  });

  it('with no colour either, takes the placeholder', async () => {
    const f = file();
    f.proxy(f.brep());
    const { meshes, materials } = await run(f);
    expect(meshes).toEqual(['mat-imported']);
    expect(materials.map((m) => m.id)).toEqual(['mat-imported']);
  });

  it('writes one material for two meshes of one colour', async () => {
    const f = file();
    for (const transparency of [null, null]) {
      const item = f.brep();
      f.style(item, ['0.', '1.', '0.'], transparency);
      f.proxy(item);
    }
    const { meshes, materials } = await run(f);
    expect(meshes).toEqual(['mat-colour-00ff00', 'mat-colour-00ff00']);
    expect(materials.map((m) => m.id)).toEqual(['mat-colour-00ff00']);
  });

  it('takes the colour of its type when its own body has none', async () => {
    const f = file();
    const typeItem = f.brep();
    f.style(typeItem, ['1.', '1.', '0.']);
    f.typed(f.proxy(f.brep()), [f.map(typeItem)]);
    expect((await run(f)).meshes).toEqual(['mat-colour-ffff00']);
  });

  it('takes the colour of the item its mapped item maps', async () => {
    const f = file();
    const source = f.brep();
    f.style(source, ['0.', '1.', '1.']);
    f.proxy(f.mapped(f.map(source)), 'MappedRepresentation');
    expect((await run(f)).meshes).toEqual(['mat-colour-00ffff']);
  });
});

describe('a mesh whose product names a material', () => {
  it('takes it, not the body colour', async () => {
    const f = file();
    const item = f.brep();
    f.style(item, ['1.', '0.', '0.']);
    f.material(f.proxy(item), 'Steel');
    const { meshes, materials } = await run(f);
    expect(meshes).toEqual(['mat-steel']);
    expect(materials.map((m) => m.id)).toEqual(['mat-steel']);
  });
});
