/**
 * ifcBodies377.test.js — the approximation of an irregular body (#377): ties in boxAxis and meshAxis settled by rule,
 * surface models read, and a warning when an item of the body cannot be read.
 */

import { describe, it, expect } from 'vitest';
import { importIfcText } from './ifcImporter.js';
import { baseRing, bodyItems, boxAxis, centreline, makeReader } from './ifcShapes.js';
import { meshAxis, meshPoints } from './ifcMesh.js';
import { parseStep } from './stepParser.js';

const RECT = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const turned = (ring, deg) => {
  const [c, s] = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
  return ring.map(([x, y]) => [x * c - y * s - 77.3, x * s + y * c + 93.1]);
};
const points = (ring) => [0, 2.5].flatMap(z => ring.map(([x, y]) => [x, y, z]));
const heading = ({ start, end }) => Math.atan2(end[1] - start[1], end[0] - start[0]) * 180 / Math.PI;

describe('boxAxis ties', () => {
  it.each([[0, 0], [20, -70], [45, -45], [70, -20], [90, 0], [-20, -20]])('runs a square turned %d degrees at %d', (turn, angle) => {
    const box = boxAxis(points(turned(RECT(0, 0, 1, 1), turn)));
    expect(heading(box)).toBeCloseTo(angle, 2);
    expect(box.thickness).toBeCloseTo(1, 4);
    expect(box.height).toBeCloseTo(2.5, 6);
  });

  it('takes the long side of a rectangle, running to +Y when it is north-south', () => {
    expect(heading(boxAxis(points(turned(RECT(0, 0, 4, 0.3), 90))))).toBeCloseTo(90, 2);
    expect(heading(boxAxis(points(turned(RECT(0, 0, 4, 0.3), 200))))).toBeCloseTo(20, 2);
  });

  it('takes the smallest angle of a hexagon', () => {
    const hexagon = Array.from({ length: 6 }, (_, i) => [Math.cos(i * Math.PI / 3), Math.sin(i * Math.PI / 3)]);
    expect(heading(boxAxis(points(turned(hexagon, 0))))).toBeCloseTo(-60, 2);
  });

  it('keeps the first pair of runs of a square outline unless another is thinner by more than noise', () => {
    const ring = RECT(0, 0, 1, 1 - 1e-7);
    const got = centreline(ring.map((p, i) => ({ type: 'line', start: p, end: ring[(i + 1) % 4] })));
    // the first caps are the bottom and top edges, so the centreline runs north-south
    expect(got.centre[0].start[0]).toBeCloseTo(got.centre[0].end[0], 6);
  });
});

/** An IFC file with one IfcWall of the items `build(add, faces)` returns. */
function wallFile(build) {
  const lines = [];
  let n = 100;
  const add = (entity) => { lines.push(`#${n}=${entity};`); return `#${n++}`; };
  const real = (v) => (Number.isInteger(v) ? `${v}.` : String(v));
  const point = (p) => add(`IFCCARTESIANPOINT((${p.map(real).join(',')}))`);
  /** The faces of an upright prism on `ring` from 0 to 2.5. */
  const faces = (ring) => {
    const low = ring.map(([x, y]) => point([x, y, 0])), high = ring.map(([x, y]) => point([x, y, 2.5]));
    const loops = [[...low].reverse(), high, ...low.map((p, i) => { const j = (i + 1) % low.length; return [p, low[j], high[j], high[i]]; })];
    return loops.map(l => add(`IFCFACE((${add(`IFCFACEOUTERBOUND(${add(`IFCPOLYLOOP((${l.join(',')}))`)},.T.)`)}))`)).join(',');
  };
  const items = build(add, faces);
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj000000000000000000',$,'P',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#20=IFCBUILDINGSTOREY('storey0000000000000000',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#30=IFCWALL('wallguid00000000000001',$,'W',$,$,$,#40,$,$);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('rel0000000000000000001',$,$,$,(#30),#20);
#40=IFCPRODUCTDEFINITIONSHAPE($,$,(#41));
#41=IFCSHAPEREPRESENTATION($,'Body','Brep',(${items.join(',')}));
${lines.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
}

const brep = (add, faces, ring) => add(`IFCFACETEDBREP(${add(`IFCCLOSEDSHELL((${faces(ring)}))`)})`);
const shellModel = (add, faces, ring) => add(`IFCSHELLBASEDSURFACEMODEL((${add(`IFCCLOSEDSHELL((${faces(ring)}))`)}))`);
const faceModel = (add, faces, ring) => add(`IFCFACEBASEDSURFACEMODEL((${add(`IFCCONNECTEDFACESET((${faces(ring)}))`)}))`);
const csgSolid = (add) => add(`IFCCSGSOLID(${add('IFCBLOCK($,1.,1.,1.)')})`);

function wallOf(text) {
  const entities = parseStep(text);
  const reader = makeReader(entities);
  return { reader, items: bodyItems(reader, [...entities.values()].find(e => e.type === 'IFCWALL')) };
}

async function importOf(text) {
  const store = new Map();
  const result = await importIfcText(text, {
    async readJson(p) { if (!store.has(p)) throw new Error(`Missing: ${p}`); return JSON.parse(store.get(p)); },
    async writeJson(p, data) { store.set(p, JSON.stringify(data)); },
    async writeRaw(p, t) { store.set(p, t); },
  });
  const docs = (folder) => [...store].filter(([p]) => p.startsWith(`${folder}/`) && p.endsWith('.json')).map(([, d]) => JSON.parse(d));
  return { warnings: result.warnings, profiles: docs('profiles') };
}

describe('surface models', () => {
  it.each([['shell-based', shellModel], ['face-based', faceModel]])('reads a %s surface model', (_, model) => {
    const { reader, items } = wallOf(wallFile((add, faces) => [model(add, faces, RECT(0, 0, 4, 0.3))]));
    expect(meshPoints(reader, items)).not.toBeNull();
    const axis = meshAxis(reader, items);
    expect(axis.thickness).toBeCloseTo(0.3, 6);
    expect(axis.height).toBeCloseTo(2.5, 6);
    expect(axis.segments[0].start[1]).toBeCloseTo(0.15, 6);
  });

  it('reads a surface model beside a brep', async () => {
    const got = await importOf(wallFile((add, faces) => [brep(add, faces, RECT(0, 0, 4, 0.3)), shellModel(add, faces, RECT(1, 0, 2, 1))]));
    expect(got.profiles.map(p => p.width)).toEqual([1]);
  });
});

describe('unread items', () => {
  it('warns that an approximation was made without them', async () => {
    const got = await importOf(wallFile((add, faces) => [brep(add, faces, RECT(0, 0, 4, 0.3)), csgSolid(add)]));
    const warning = got.warnings.find(w => w.includes('IFCCSGSOLID in its body cannot be read'));
    expect(warning).toContain('read without it');
    expect(warning).toContain('uv run oebf ifc-import');
    expect(got.profiles.map(p => p.width)).toEqual([0.3]);
  });

  it('says nothing when every item is read', async () => {
    const got = await importOf(wallFile((add, faces) => [shellModel(add, faces, RECT(0, 0, 4, 0.3))]));
    expect(got.warnings.filter(w => w.includes('cannot be read here'))).toEqual([]);
  });
});

describe('baseRing with T-junctions split', () => {
  it('reads a base of 45,000 triangles without testing every edge against every corner', () => {
    // a 150 x 150 grid of squares, and a strip along y = 0 whose one long edge meets 149 corners part-way
    const N = 150, tris = [];
    const square = (x0, y0, x1, y1) => tris.push([[x0, y0, 0], [x1, y0, 0], [x1, y1, 0]], [[x0, y0, 0], [x1, y1, 0], [x0, y1, 0]]);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) square(i, j, i + 1, j + 1);
    square(0, -1, N, 0);
    const began = performance.now();
    const ring = baseRing(tris, 0, 1e-6, true);
    expect(performance.now() - began).toBeLessThan(10000);   // about 1 s on a Pi; far longer when every pair is tested
    // the outline runs round both: the corners of the grid's three free sides and the strip's two outer corners
    expect(ring).toHaveLength(3 * N + 1 + 2);
  }, 60000);
});
