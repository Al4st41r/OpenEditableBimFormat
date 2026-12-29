/**
 * ifcSpaceBodies372.test.js — the seed of an IfcSpace whose body is neither an upright extrusion nor plain facets
 * (#372): tilted extrusions, revolved solids, advanced BREPs, and bodies cut by booleans, through importIfcText.
 */

import { describe, it, expect } from 'vitest';
import { importIfcText } from './ifcImporter.js';
import { bodyItems, makeReader } from './ifcShapes.js';
import { bodyTriangles } from './bodyTriangles.js';
import { signedVolume } from './solidCsg.js';
import { seedInside, pointInRing } from './seedInside.js';
import { parseStep } from './stepParser.js';

const L_ROOM = [[0, 0], [6, 0], [6, 1], [1, 1], [1, 6], [0, 6]];
const L_SEED = { x: 3, y: 0.5 };   // the middle of the widest chord: the centroid is outside the L
const RECT = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** A STEP writer: metres given, written as metres times `k` (1000 for a file in millimetres). */
function writer(k = 1) {
  const lines = [];
  let n = 100;
  const real = (v) => { const s = String(Number(v.toFixed(9))); return /[.e]/.test(s) ? s : `${s}.`; };
  const add = (entity) => { lines.push(`#${n}=${entity};`); return `#${n++}`; };
  const len = (v) => real(v * k);
  const point = (p) => add(`IFCCARTESIANPOINT((${p.map(len).join(',')}))`);
  const dir = (d) => add(`IFCDIRECTION((${d.map(real).join(',')}))`);
  const place = (o = [0, 0, 0], z = [0, 0, 1], x = [1, 0, 0]) => add(`IFCAXIS2PLACEMENT3D(${point(o)},${dir(z)},${dir(x)})`);
  const polyline = (ring) => { const p = ring.map(point); return add(`IFCPOLYLINE((${[...p, p[0]].join(',')}))`); };
  const profile = (ring, holes = []) => (holes.length
    ? add(`IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,${polyline(ring)},(${holes.map(polyline).join(',')}))`)
    : add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${polyline(ring)})`));
  const self = {
    lines, add, point, dir, place, polyline, profile, len,
    extrusion: (ring, depth, { at = place(), d = [0, 0, 1], holes = [] } = {}) => add(`IFCEXTRUDEDAREASOLID(${profile(ring, holes)},${at},${dir(d)},${len(depth)})`),
    /** A faceted prism on `ring` from z0 to z1, its faces wound inwards when `inward`. */
    brep(ring, z0, z1, inward = false) {
      const low = ring.map(([x, y]) => point([x, y, z0])), high = ring.map(([x, y]) => point([x, y, z1]));
      const loops = [[...low].reverse(), high, ...low.map((p, i) => { const j = (i + 1) % low.length; return [p, low[j], high[j], high[i]]; })];
      const faces = loops.map(l => add(`IFCFACE((${add(`IFCFACEOUTERBOUND(${add(`IFCPOLYLOOP((${(inward ? [...l].reverse() : l).join(',')}))`)},.T.)`)}))`));
      return add(`IFCFACETEDBREP(${add(`IFCCLOSEDSHELL((${faces.join(',')}))`)})`);
    },
    /** The same prism as an advanced BREP of planes and straight edges. */
    advanced(ring, z0, z1) {
      const vertex = (p) => add(`IFCVERTEXPOINT(${point(p)})`);
      const low = ring.map(([x, y]) => vertex([x, y, z0])), high = ring.map(([x, y]) => vertex([x, y, z1]));
      const line = add(`IFCLINE(${point([0, 0, 0])},${add(`IFCVECTOR(${dir([1, 0, 0])},1.)`)})`);
      const plane = add(`IFCPLANE(${place()})`);
      const loops = [[...low].reverse(), high, ...low.map((p, i) => { const j = (i + 1) % low.length; return [p, low[j], high[j], high[i]]; })];
      const faces = loops.map((l) => {
        const edges = l.map((v, i) => add(`IFCORIENTEDEDGE(*,*,${add(`IFCEDGECURVE(${v},${l[(i + 1) % l.length]},${line},.T.)`)},.T.)`));
        return add(`IFCADVANCEDFACE((${add(`IFCFACEOUTERBOUND(${add(`IFCEDGELOOP((${edges.join(',')}))`)},.T.)`)}),${plane},.T.)`);
      });
      return add(`IFCADVANCEDBREP(${add(`IFCCLOSEDSHELL((${faces.join(',')}))`)})`);
    },
    /** A half-space whose material is above (`up`) or below the level z; with `ring`, bounded by it. */
    half(z, up, ring = null) {
      const plane = add(`IFCPLANE(${place([2, 2, z])})`);
      const flag = up ? '.F.' : '.T.';
      return ring ? add(`IFCPOLYGONALBOUNDEDHALFSPACE(${plane},${flag},${place([0, 0, 9])},${polyline(ring)})`) : add(`IFCHALFSPACESOLID(${plane},${flag})`);
    },
    revolution: (ring, at, origin, axis, angle) => add(`IFCREVOLVEDAREASOLID(${profile(ring)},${at},${add(`IFCAXIS1PLACEMENT(${point(origin)},${dir(axis)})`)},${real(angle)})`),
    bool: (op, a, b) => add(`IFCBOOLEANRESULT(.${op}.,${a},${b})`),
    cut: (a, ...bs) => bs.reduce((s, b) => self.bool('DIFFERENCE', s, b), a),
  };
  return self;
}

/** An IFC file with one IfcSpace of the solid(s) `build(writer)` returns, placed at `at`. */
function room(build, { mm = false, at = [0, 0, 0] } = {}) {
  const w = writer(mm ? 1000 : 1);
  const items = [build(w)].flat();
  const placement = w.add(`IFCLOCALPLACEMENT($,${w.place(at)})`);
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj000000000000000000',$,'P',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,${mm ? '.MILLI.' : '$'},.METRE.);
#3=IFCUNITASSIGNMENT((#2,#4));
#4=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#20=IFCBUILDINGSTOREY('storey0000000000000000',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#30=IFCSPACE('spaceguid0000000000001',$,'G02',$,$,${placement},#40,'Kitchen',.ELEMENT.,$,$);
#31=IFCRELAGGREGATES('agg0000000000000000001',$,$,$,#20,(#30));
#40=IFCPRODUCTDEFINITIONSHAPE($,$,(#41));
#41=IFCSHAPEREPRESENTATION($,'Body','SolidModel',(${items.join(',')}));
${w.lines.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
}

async function seedOf(text) {
  const store = new Map();
  await importIfcText(text, {
    async readJson(p) { if (!store.has(p)) throw new Error(`Missing: ${p}`); return JSON.parse(store.get(p)); },
    async writeJson(p, data) { store.set(p, JSON.stringify(data)); },
    async writeRaw(p, t) { store.set(p, t); },
  });
  return JSON.parse(store.get('spaces/space-kitchen.json')).seed;
}

/** The body's triangles and volume. */
function bodyOf(text) {
  const entities = parseStep(text);
  const reader = makeReader(entities);
  const got = bodyTriangles(reader, bodyItems(reader, [...entities.values()].find(e => e.type === 'IFCSPACE')));
  return got && { ...got, volume: Math.abs(signedVolume(got.triangles)) };
}

const BIG = RECT(0, 0, 6, 6), CORNER = RECT(1, 1, 6, 6);
const BUILDS = {
  'a tilted extrusion': (w) => w.extrusion(L_ROOM, 2.5, { d: [0, 0.2, 1] }),
  'a box BREP less a box flush with its floor and ceiling': (w) => w.cut(w.brep(BIG, 0, 2.5), w.brep(CORNER, 0, 2.5)),
  'the same with the cutter wound inwards': (w) => w.cut(w.brep(BIG, 0, 2.5), w.brep(CORNER, 0, 2.5, true)),
  'a box BREP less an extrusion through it': (w) => w.cut(w.brep(BIG, 0, 2.5), w.extrusion(RECT(1, 1, 8, 8), 4, { at: w.place([0, 0, -1]) })),
  'an L BREP cut at the floor and the top': (w) => w.cut(w.brep(L_ROOM, -1, 4), w.half(0, false), w.half(2.5, true)),
  'an L advanced BREP': (w) => w.advanced(L_ROOM, 0, 2.5),
  'an L advanced BREP cut at the top': (w) => w.cut(w.advanced(L_ROOM, 0, 4), w.half(2.5, true)),
  'a box BREP less a bounded half-space': (w) => w.cut(w.brep(BIG, 0, 2.5), w.half(-1, true, CORNER)),
  'a box BREP met by an L': (w) => w.bool('INTERSECTION', w.brep(RECT(-1, -1, 8, 8), 0, 2.5), w.extrusion(L_ROOM, 9, { at: w.place([0, 0, -1]) })),
  'two BREPs joined': (w) => w.bool('UNION', w.brep(RECT(0, 0, 6, 1), 0, 2.5), w.brep(RECT(0, 0, 1, 6), 0, 2.5)),
  'a box BREP less a boolean': (w) => w.cut(w.brep(BIG, 0, 2.5), w.cut(w.brep(RECT(1, 1, 9, 9), -1, 5), w.half(4, true))),
};

describe('browser IFC import: the seed of a room of any body (#372)', () => {
  it.each(Object.entries(BUILDS))('%s', async (name, build) => {
    const text = room(build);
    expect(await seedOf(text)).toEqual(L_SEED);
    expect(bodyOf(text).volume).toBeCloseTo(11 * 2.5 * (name === 'a tilted extrusion' ? 1 / Math.hypot(0.2, 1) : 1), 5);
  });

  it.each(Object.entries(BUILDS))('in millimetres, placed far from the origin: %s', async (_, build) => {
    const seed = await seedOf(room(build, { mm: true, at: [531200, 181400, 12] }));
    expect(seed).toEqual({ x: 531200 + L_SEED.x, y: 181400 + L_SEED.y });
  });

  it('a revolved room whose hull centroid is outside it', async () => {
    // three quarters of a ring 1 m wide, turned about the vertical through (0, 0): profile x = 4..5, y (up) = 0..2.5
    const build = (w) => w.revolution(RECT(4, 0, 5, 2.5), w.place([0, 0, 0], [0, -1, 0]), [0, 0, 0], [0, 1, 0], 1.5 * Math.PI);
    const text = room(build);
    const { triangles, volume } = bodyOf(text);
    expect(volume).toBeCloseTo(18 * 9 * Math.sin(Math.PI / 12) / 2 * 2.5, 6);   // 18 steps of 15 degrees
    const { x, y } = await seedOf(text);
    const r = Math.hypot(x, y);
    expect(r).toBeGreaterThan(4);
    expect(r).toBeLessThan(5);
    const corners = triangles.flat();
    expect(Math.min(...corners.map(p => p[2]))).toBeCloseTo(0, 9);
    // in the swept three quarters, not the open one
    const quadrant = (p) => `${p[0] > 1e-6 ? '+' : '-'}${p[1] > 1e-6 ? '+' : '-'}`;
    expect(corners.filter(p => Math.abs(p[0]) > 1e-6 && Math.abs(p[1]) > 1e-6).map(quadrant)).toContain(quadrant([x, y]));
  });

  it('a full turn is closed without caps, and a profile on the axis leaves no empty triangles', () => {
    const build = (w) => w.revolution(RECT(0, 0, 2, 3), w.place([0, 0, 0], [0, -1, 0]), [0, 0, 0], [0, 1, 0], 2 * Math.PI);
    const { triangles, volume } = bodyOf(room(build));
    expect(volume).toBeCloseTo(12 * 4 * Math.sin(Math.PI / 12) * 3, 6);
    expect(triangles).toHaveLength(24 * 4);
  });

  it('a tilted extrusion with a void is seeded on its floor, not in the void', async () => {
    const hole = RECT(1, 1, 5, 5);
    const { x, y } = await seedOf(room((w) => w.extrusion(BIG, 2.5, { d: [0, 0.01, 1], holes: [hole] })));
    expect(pointInRing([x, y], BIG) && !pointInRing([x, y], hole)).toBe(true);
  });

  it('a cut leaves no scan levels of its own: a sloping floor is seeded as an uncut one', async () => {
    // the floor cut at z = 1 - x / 10 leaves no level base: the widest chord of the plan, half-way up the leg of the L
    const slope = (w) => w.add(`IFCHALFSPACESOLID(${w.add(`IFCPLANE(${w.place([0, 0, 1], [0.1, 0, 1])})`)},.T.)`);
    expect(await seedOf(room((w) => w.cut(w.brep(L_ROOM, 0, 3), slope(w))))).toEqual(L_SEED);
    expect(await seedOf(room((w) => w.cut(w.brep(BIG, 0, 3), slope(w), w.brep(CORNER, 0, 3))))).toEqual(L_SEED);
  });

  it('leaves out a cut it cannot read or that is too large', async () => {
    const ring = Array.from({ length: 9000 }, (_, i) => [3 + 5 * Math.cos(Math.PI * i / 4500), 3 + 5 * Math.sin(Math.PI * i / 4500)]);
    const whole = { x: 3, y: 3 };
    expect(await seedOf(room((w) => w.cut(w.brep(BIG, 0, 2.5), w.add('IFCSPHERE($,1.)'))))).toEqual(whole);
    expect(await seedOf(room((w) => w.cut(w.brep(BIG, 0, 2.5), w.extrusion(ring, 1))))).toEqual(whole);
  });

  it('reads no triangles from a body of another kind', () => {
    expect(bodyOf(room((w) => w.add('IFCSPHERE($,1.)')))).toBeNull();
  });

  it('the expected seed is that of the L outline', () => {
    expect(seedInside(L_ROOM)).toEqual([L_SEED.x, L_SEED.y]);
  });
});
