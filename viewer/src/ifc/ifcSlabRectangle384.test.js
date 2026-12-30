/**
 * ifcSlabRectangle384.test.js — an IfcSlab extruding an IfcRectangleProfileDef is imported as a Slab (#384), as the
 * Python importer: its opening is a slab opening with a boundary path. An upright wall lining stays an Element.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';

const DIR = fileURLToPath(new URL('../../../fixtures/ifc/', import.meta.url));
const fixture = (name) => readFileSync(`${DIR}${name}`, 'utf8');

async function importText(text) {
  const store = new Map();
  const result = await importIfcText(text, {
    async readJson(p) { if (!store.has(p)) throw new Error(`Missing: ${p}`); return JSON.parse(store.get(p)); },
    async writeJson(p, data) { store.set(p, JSON.stringify(data)); },
    async writeRaw(p, raw) { store.set(p, raw); },
  });
  const read = (p) => JSON.parse(store.get(p));
  return { ...result, read };
}

const ringOf = (path) => path.segments.map(s => [s.start.x, s.start.y]);

/** The same corners, whatever corner the ring starts at and whichever way it runs. */
function expectRing(got, want) {
  const sorted = (ring) => ring.map(p => p.map(v => Math.round(v * 1e3) / 1e3)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  expect(sorted(got)).toEqual(sorted(want));
}

/**
 * A file in metres with one product of `cls` extruding a rectangle `x` by `y`, `depth` along the extrusion direction.
 * `position` is the profile's Position; `axis` the solid's placement axis (local Z), up by default.
 */
function single({ cls = 'IFCCOVERING', x, y, depth, position = '#5', axis = '$', predefined = '.CLADDING.' }) {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('r.ifc','',(''),(''),'','Other tool','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCPROJECT('0Proj00000000000000000',$,'P',$,$,$,$,$,#2);
#4=IFCCARTESIANPOINT((0.,0.));
#5=IFCAXIS2PLACEMENT2D(#4,$);
#6=IFCRECTANGLEPROFILEDEF(.AREA.,$,${position},${x},${y});
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCDIRECTION(${axis === '$' ? '(0.,0.,1.)' : axis});
#10=IFCDIRECTION((1.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#7,#9,#10);
#12=IFCEXTRUDEDAREASOLID(#6,#11,#8,${depth});
#13=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#12));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#15=IFCAXIS2PLACEMENT3D(#7,$,$);
#16=IFCLOCALPLACEMENT($,#15);
#17=${cls}('1Prod00000000000000000',$,'Part',$,$,#16,#14,$,${predefined});
ENDSEC;
END-ISO-10303-21;
`;
}

describe('import: a slab drawn as a rectangle profile (#384)', () => {
  it('reads slab-rectangle.ifc as a Slab whose opening is cut by its boundary path', async () => {
    const { slabIds, elementIds, openingIds, read } = await importText(fixture('slab-rectangle.ifc'));
    expect(slabIds).toHaveLength(1);
    expect(elementIds).toHaveLength(0);
    expect(openingIds).toHaveLength(1);
    const opening = read(`openings/${openingIds[0]}.json`);
    expect(opening.host_element_id).toBe(slabIds[0]);
    expect(opening.boundary_path_id).toBeTruthy();
    expect(opening.path_position).toBeUndefined();
    expectRing(ringOf(read(`paths/${opening.boundary_path_id}.json`)), [[3.8, 1.7], [4.2, 1.7], [4.2, 2.3], [3.8, 2.3]]);
  });

  it.each(['attributes-ifc4.ifc', 'attributes-ifc2x3.ifc'])('reads the ground floor slab of %s as a Slab', async (name) => {
    const { slabIds, read } = await importText(fixture(name));
    expect(slabIds).toHaveLength(1);
    const slab = read(`slabs/${slabIds[0]}.json`);
    expect(slab.thickness_m).toBeCloseTo(0.2, 6);
    expect(slab.elevation_m).toBeCloseTo(0.2, 6);
    expectRing(ringOf(read(`paths/${slab.boundary_path_id}.json`)), [[10, 0], [14, 0], [14, 3], [10, 3]]);
  });

  it('keeps an upright wall lining covering as an Element', async () => {
    const { slabIds, elementIds } = await importText(single({ x: '5.', y: '0.0125', depth: '3.' }));
    expect(slabIds).toHaveLength(0);
    expect(elementIds).toHaveLength(1);
  });

  it('reads a flat rectangular covering as a Slab', async () => {
    const { slabIds, elementIds, read } = await importText(single({ x: '4.', y: '3.', depth: '0.012', predefined: '.FLOORING.' }));
    expect(elementIds).toHaveLength(0);
    expect(slabIds).toHaveLength(1);
    expect(read(`slabs/${slabIds[0]}.json`).thickness_m).toBeCloseTo(0.012, 6);
  });

  it('puts no depth guard on an IfcSlab', async () => {
    const { slabIds } = await importText(single({ cls: 'IFCSLAB', x: '2.', y: '0.3', depth: '0.5', predefined: '.FLOOR.' }));
    expect(slabIds).toHaveLength(1);
  });

  it('keeps an IfcSlab whose rectangle section is extruded horizontally as an Element', async () => {
    const { slabIds, elementIds } = await importText(single({ cls: 'IFCSLAB', x: '2.', y: '0.2', depth: '5.', axis: '(1.,0.,0.)', predefined: '.FLOOR.' }).replace('#10=IFCDIRECTION((1.,0.,0.));', '#10=IFCDIRECTION((0.,1.,0.));'));
    expect(slabIds).toHaveLength(0);
    expect(elementIds).toHaveLength(1);
  });

  it('reads a rectangle profile with no Position', async () => {
    const { slabIds, read } = await importText(single({ cls: 'IFCSLAB', x: '4.', y: '2.', depth: '0.2', position: '$', predefined: '.FLOOR.' }));
    expect(slabIds).toHaveLength(1);
    const slab = read(`slabs/${slabIds[0]}.json`);
    expectRing(ringOf(read(`paths/${slab.boundary_path_id}.json`)), [[-2, -1], [2, -1], [2, 1], [-2, 1]]);
  });
});
