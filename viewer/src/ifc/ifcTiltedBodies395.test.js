/**
 * ifcTiltedBodies395.test.js — tilted slab bodies in the browser importer (#395): level and tilted parts in one body, a
 * panel extruded square to its slope, cuts that are not upright, and the cuts of a body kept as a mesh. The files are
 * shared with ifc-tools/tests/test_tilted_bodies_395.py.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/roof-slopes/', import.meta.url));
const foreign = (name) => readFileSync(`${FIXTURES}foreign-${name}-mm.ifc`, 'utf8');
/** `text` with STEP `lines` added to its data. */
const adding = (text, ...lines) => text.replace(/ENDSEC;\s*END-ISO/, `${lines.join('\n')}\nENDSEC;\nEND-ISO`);
const replaced = (text, from, to) => { expect(text).toContain(from); return text.replace(from, to); };

function bundle({ list = true, model = {} } = {}) {
  const store = new Map([['model.json', JSON.stringify(model)]]);
  const read = (path) => JSON.parse(store.get(path));
  const adapter = {
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return read(path);
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
  if (list) adapter.listDir = async (dir) => [...store.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1)).sort();
  const docs = (dir) => [...store.keys()].filter(k => k.startsWith(`${dir}/`)).map(read);
  const ring = (doc) => read(`paths/${doc.boundary_path_id}.json`).segments.map(s => [s.start.x, s.start.y]);
  return { store, adapter, docs, ring, load: (text, sourceFile = 'in.ifc') => importIfcText(text, adapter, { sourceFile }) };
}

const sorted = (ring) => ring.map(p => p.map(v => Math.round(v * 1e3) / 1e3 + 0)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const rect = (x0, y0, x1, y1) => [[x0, y0], [x0, y1], [x1, y0], [x1, y1]];
/** The slope at each edge that has one, by the edge's middle. */
const eaves = (b, slab) => {
  const ring = b.ring(slab);
  return slab.edge_slopes_deg.flatMap((s, i) => {
    const [p, q] = [ring[i], ring[(i + 1) % ring.length]];
    return s === null ? [] : [[Math.round((p[0] + q[0]) * 500) / 1e3, Math.round((p[1] + q[1]) * 500) / 1e3, s]];
  }).sort((m, n) => m[1] - n[1]);
};
const GABLE = 'imp-2v8wiqa2n7drduegat-9ik', LEVEL = `${GABLE}-part-2`;
const PARTS = 'IFCSLAB level-part: its body has level and tilted parts; it was read as 2 slabs';

function meshVolume({ vertices: v, triangles }) {
  return triangles.reduce((sum, t) => {
    const [a, b, c] = t.map(i => v[i]);
    return sum + (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }, 0);
}

/** An IfcOpeningElement in the file's slab (#21), an upright box in millimetres. */
const voiding = (x0, y0, x1, y1, gid = '0voidAAAAAAAAAAAAAAAAA') => {
  const at = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return [
    ...at.map(([x, y], i) => `#${500 + i}=IFCCARTESIANPOINT((${x}.,${y}.));`),
    '#504=IFCPOLYLINE((#500,#501,#502,#503,#500));', '#505=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#504);',
    '#506=IFCCARTESIANPOINT((0.,0.,0.));', '#507=IFCAXIS2PLACEMENT3D(#506,$,$);', '#508=IFCDIRECTION((0.,0.,1.));',
    '#509=IFCEXTRUDEDAREASOLID(#505,#507,#508,9000.);', "#510=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#509));",
    '#511=IFCPRODUCTDEFINITIONSHAPE($,$,(#510));',
    `#512=IFCOPENINGELEMENT('${gid}',$,'Shaft',$,$,$,#511,$,$);`,
    "#513=IFCRELVOIDSELEMENT('0relvoidAAAAAAAAAAAAAA',$,$,$,#21,#512);",
  ];
};
/** The slab and a second one (its level solid alone) in an IfcRoof with no body, both listed by an IfcGroup. */
const GROUPED = [
  "#600=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#56));", '#601=IFCPRODUCTDEFINITIONSHAPE($,$,(#600));',
  "#602=IFCSLAB('0otherAAAAAAAAAAAAAAAA',$,'other',$,$,#81,#601,$,$);",
  "#603=IFCELEMENTASSEMBLY('0roofAAAAAAAAAAAAAAAAA',$,'roof',$,$,$,$,$,$,$);",
  "#604=IFCRELAGGREGATES('0aggAAAAAAAAAAAAAAAAAA',$,$,$,#603,(#21,#602));",
  "#605=IFCGROUP('0phaseAAAAAAAAAAAAAAAA',$,'phase 1',$,$);",
  "#606=IFCRELASSIGNSTOGROUP('0asgAAAAAAAAAAAAAAAAAA',$,$,$,(#21,#602),$,#605);",
];
const OTHER = 'imp-0otheraaaaaaaaaaaaaaaa';

describe('a body with a level part (#395)', () => {
  it('is a slab for each part, one product in the report', async () => {
    const b = bundle();
    const got = await b.load(foreign('level-part'));
    expect(got.warnings).toEqual([PARTS]);
    expect(got.slabIds).toEqual([GABLE, LEVEL]);
    const [gable, level] = b.docs('slabs');
    expect([gable.id, level.id]).toEqual([GABLE, LEVEL]);
    expect(sorted(b.ring(gable))).toEqual(rect(0, 0, 10, 6));
    expect(eaves(b, gable)).toEqual([[5, 0, 45], [5, 6, 45]]);
    expect(sorted(b.ring(level))).toEqual(rect(10, 0, 14, 6));
    expect(level).not.toHaveProperty('edge_slopes_deg');
    for (const slab of [gable, level]) expect(slab).toMatchObject({ thickness_m: 0.2, elevation_m: 3 });
    for (const key of ['ifc_type', 'description', 'material_id', 'properties', 'provenance', 'parent_group_id']) expect(level[key]).toEqual(gable[key]);
    expect(gable.provenance.global_id).toBe('2V8wiqA2n7dRduegat$9iK');
    expect(level.boundary_path_id).not.toBe(gable.boundary_path_id);
    expect([b.docs('elements'), b.docs('objects')]).toEqual([[], []]);
    expect(got.report.products.filter(p => p.ifc_class === 'IfcSlab').map(p => [p.outcome, p.id])).toEqual([['imported', GABLE]]);
    const held = (node) => (node.children ?? []).flatMap(c => (typeof c === 'string' ? [c] : held(c)));
    expect(held(got.hierarchy)).toEqual([GABLE, LEVEL]);
  });

  it('has the cuts of its own solids as openings of the parts they reach', async () => {
    const b = bundle();
    await b.load(foreign('level-part'));   // the file cuts all three solids; the cutter reaches the level one only
    expect(b.docs('openings').map(o => o.host_element_id)).toEqual([LEVEL]);
    for (const o of b.docs('openings')) expect(sorted(b.ring(o))).toEqual(rect(11, 2, 12, 4));
    const own = bundle();
    await own.load(replaced(foreign('level-part'), "'CSG',(#68,#69,#70)", "'CSG',(#33,#45,#70)"));
    expect(own.docs('openings').map(o => o.host_element_id)).toEqual([LEVEL]);
  });

  it.each([
    ['both parts', [9500, 1000, 10500, 2000], [GABLE, LEVEL]],
    ['the level part', [12500, 1000, 13500, 2000], [LEVEL]],
    ['the level part, touching the other', [10000, 1000, 10500, 2000], [LEVEL]],
    ['neither: the first takes it', [20000, 1000, 21000, 2000], [GABLE]],
  ])('an opening element over %s', async (_, box, hosts) => {
    const b = bundle();
    const got = await b.load(adding(foreign('level-part'), ...voiding(...box)));
    const id = 'opening-0voidaaaaaaaaaaaaaaaaa';
    const docs = b.docs('openings').filter(o => o.provenance?.global_id);
    expect(docs.map(o => [o.id, o.host_element_id])).toEqual(hosts.map((h, n) => [n ? `${id}-part-2` : id, h]));
    for (const o of docs) expect(sorted(b.ring(o))).toEqual(rect(...box.map(v => v / 1000)));
    expect(got.openingIds.filter(i => i.startsWith(id))).toEqual(docs.map(o => o.id));
    expect(got.report.products.filter(p => p.ifc_class === 'IfcOpeningElement').map(p => p.id)).toEqual([id]);
  });

  it('is all in the assembly and the IFC group that list the product', async () => {
    const b = bundle();
    const got = await b.load(adding(foreign('level-part'), ...GROUPED));
    const groups = Object.fromEntries(b.docs('groups').map(g => [g.name, g.children]));
    expect(groups.roof).toEqual([GABLE, LEVEL, OTHER]);
    expect(groups['phase 1']).toEqual([GABLE, LEVEL, OTHER]);
    expect(got.report.groups.find(g => g.name === 'phase 1').members).toEqual([2, 2]);   // products, not slabs
  });

  it.each([['listed files', true], ['model.json alone', false]])('is not written again by a second import (%s)', async (_, list) => {
    const b = bundle({ list });
    const text = adding(foreign('level-part'), ...voiding(9500, 1000, 10500, 2000), ...GROUPED);
    const first = await b.load(text);
    const before = new Map(b.store);
    const second = await b.load(text);
    expect([second.slabIds, second.openingIds]).toEqual([[], []]);
    expect([...b.store.keys()]).toEqual([...before.keys()]);
    for (const [path, doc] of before) if (!/^(model|materials|ifc)/.test(path)) expect(b.store.get(path), path).toBe(doc);
    expect(second.report.duplicates.map(d => d.id).sort())
      .toEqual([GABLE, OTHER, 'group-0phaseaaaaaaaaaaaaaaaa', 'group-0roofaaaaaaaaaaaaaaaaa', 'opening-0voidaaaaaaaaaaaaaaaaa'].sort());
    expect(second.warnings).not.toContain(PARTS);
    expect(first.slabIds).toEqual([GABLE, LEVEL, OTHER]);
  });

  it('kept from an earlier import, takes a new opening and a new group of a later file', async () => {
    const b = bundle();
    await b.load(foreign('level-part'));
    const got = await b.load(adding(foreign('level-part'), ...voiding(9500, 1000, 10500, 2000), ...GROUPED), 'later.ifc');
    expect(got.slabIds).toEqual([OTHER]);
    expect(b.docs('openings').filter(o => o.provenance?.global_id).map(o => o.host_element_id)).toEqual([GABLE, LEVEL]);
    expect(b.docs('groups').find(g => g.name === 'phase 1').children).toEqual([GABLE, LEVEL, OTHER]);
  });

  it('gives the further parts a numbered id when theirs is taken', async () => {
    const b = bundle();
    b.store.set(`slabs/${LEVEL}.json`, JSON.stringify({ id: LEVEL, type: 'Slab', description: 'Another' }));
    const got = await b.load(foreign('level-part'));
    expect(got.slabIds).toEqual([GABLE, `${LEVEL}-2`]);
    expect(JSON.parse(b.store.get(`slabs/${LEVEL}.json`)).description).toBe('Another');
    expect((await b.load(foreign('level-part'))).slabIds).toEqual([]);
  });
});

describe('a panel extruded square to its slope (#395)', () => {
  it('is a slab with its top face and volume, its edges upright', async () => {
    const b = bundle();
    const got = await b.load(foreign('square'));
    expect(got.warnings).toEqual(['IFCSLAB square: its edges are cut square to its slope; they were made upright, its top face and volume kept']);
    const [slab] = b.docs('slabs');
    expect(b.docs('slabs')).toHaveLength(1);
    expect(sorted(b.ring(slab))).toEqual(rect(0, 0, 10, 3));
    expect(eaves(b, slab)).toEqual([[5, 0, 45]]);
    expect(slab).toMatchObject({ thickness_m: 0.2828, elevation_m: 3 });
    expect([b.docs('elements'), b.docs('objects')]).toEqual([[], []]);
  });

  it('beside a level solid is a mesh, not a level slab', async () => {
    const b = bundle();
    // the south face run square to its plane, and the level solid
    const text = replaced(replaced(foreign('level-part'), '#33=IFCEXTRUDEDAREASOLID(#27,#31,#32,200.);', '#33=IFCEXTRUDEDAREASOLID(#27,#31,#55,200.);'),
      "'CSG',(#68,#69,#70)", "'CSG',(#33,#56)");
    const got = await b.load(text);
    expect([b.docs('slabs'), b.docs('elements')]).toEqual([[], []]);
    expect(b.docs('objects')).toHaveLength(1);
    expect(meshVolume(b.docs('symbols')[0].mesh)).toBeCloseTo(Math.sqrt(18) * 10 * 0.2 + 24 * 0.2, 2);
    expect(got.warnings).toEqual(['IFCSLAB level-part: its body is tilted solids that give no roof; it was kept as a mesh']);
  });
});

describe('cuts that are not upright (#395)', () => {
  it.each([['slanted-cut', [0, 0, 10, 6], true], ['flat-slanted-cut', [10, 0, 14, 6], false]])('%s: named once, and no opening', async (name, box, pitched) => {
    const b = bundle();
    const got = await b.load(foreign(name));
    const [slab] = b.docs('slabs');
    expect(b.docs('slabs')).toHaveLength(1);
    expect(sorted(b.ring(slab))).toEqual(rect(...box));
    expect('edge_slopes_deg' in slab).toBe(pitched);
    expect(b.docs('openings')).toEqual([]);
    expect(got.warnings).toEqual([`IFCSLAB ${name}: 1 cut in its body is not upright; left out of the slab`]);
  });

  it('counts a half-space too; an upright cut beside them is an opening', async () => {
    const b = bundle();
    const text = replaced(foreign('flat-slanted-cut'), "'CSG',(#44)", "'CSG',(#206)");
    const got = await b.load(adding(text,
      '#200=IFCCARTESIANPOINT((0.,0.,2900.));', '#201=IFCAXIS2PLACEMENT3D(#200,$,$);', '#202=IFCPLANE(#201);', '#203=IFCHALFSPACESOLID(#202,.T.);',
      '#204=IFCBOOLEANRESULT(.DIFFERENCE.,#44,#203);', '#205=IFCEXTRUDEDAREASOLID(#39,#41,#207,9000.);', '#207=IFCDIRECTION((0.,0.,1.));',
      '#206=IFCBOOLEANRESULT(.DIFFERENCE.,#204,#205);'));
    expect(b.docs('openings')).toHaveLength(1);
    expect(got.warnings).toEqual(['IFCSLAB flat-slanted-cut: 2 cuts in its body are not upright; left out of the slab']);
  });
});

describe('cuts in a body kept as a mesh (#395)', () => {
  const KEPT = 'IFCSLAB cut-mesh: its body is tilted solids that give no roof; it was kept as a mesh';

  it('are made, the mesh wound outwards', async () => {
    const b = bundle();
    const got = await b.load(foreign('cut-mesh'));
    expect([b.docs('slabs'), b.docs('elements'), b.docs('openings')]).toEqual([[], [], []]);
    expect(b.docs('symbols')).toHaveLength(1);
    expect(meshVolume(b.docs('symbols')[0].mesh)).toBeCloseTo(5.6, 3);
    expect(got.warnings).toEqual([KEPT]);
  });

  it('are named when they cannot be made, a cutter of two solids once', async () => {
    const torn = replaced(foreign('cut-mesh'), '#56=IFCEXTRUDEDAREASOLID(#52,#54,#55,9000.);', '#56=IFCSPHERE(#54,500.);');
    const b = bundle();
    expect((await b.load(torn)).warnings).toEqual([KEPT, 'IFCSLAB cut-mesh: 1 cut in its body could not be made; left out of its mesh']);
    expect(meshVolume(b.docs('symbols')[0].mesh)).toBeCloseTo(5.8, 1);
    const two = adding(replaced(torn, '#58=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#56);', '#58=IFCBOOLEANRESULT(.DIFFERENCE.,#45,#200);'), '#200=IFCSPHERE(#54,900.);');
    expect((await bundle().load(two)).warnings).toEqual([KEPT, 'IFCSLAB cut-mesh: 2 cuts in its body could not be made; left out of its mesh']);
  });

  it('is no mesh when an item of the body cannot be read', async () => {
    const b = bundle();
    await b.load(adding(replaced(foreign('cut-mesh'), "'CSG',(#57,#58)", "'CSG',(#57,#58,#200)"), '#200=IFCSPHERE(#54,900.);'));
    expect(b.docs('symbols')).toEqual([]);
    expect(b.docs('objects')).toEqual([]);
  });
});
