/**
 * ifcImportMerge327.test.js — importing several IFC files in turn into the bundle that is open (#327): a product whose
 * GlobalId the bundle already holds is kept from the first import, not written again, and reported as a duplicate;
 * a group of the same GlobalId keeps the first and takes the new children; an id that would replace a different
 * entity gets a suffix; storeys are reused; model.json lists are unioned. Nothing is ever overwritten silently.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { importIfcText } from './ifcImporter.js';
import { DUPLICATE_REASON } from './importReport.js';
import { renderImportReport, reportTable, totalsLine } from '../editor/importReportView.js';

const BSI = fileURLToPath(new URL('../../../ifc-tools/tests/fixtures/buildingsmart/', import.meta.url));

function memoryAdapter(files = {}, { list = false } = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  const adapter = {
    store,
    async readJson(path) {
      if (!store.has(path)) throw new Error(`Missing: ${path}`);
      return JSON.parse(store.get(path));
    },
    async writeJson(path, data) { store.set(path, JSON.stringify(data)); },
    async writeRaw(path, text) { store.set(path, text); },
  };
  if (list) {
    adapter.listDir = async (dir) => [...store.keys()].filter(k => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/'))
      .map(k => k.slice(dir.length + 1));
  }
  return adapter;
}
const read = (a, path) => JSON.parse(a.store.get(path));
const MODEL = { hierarchy: { type: 'Project', id: 'project-root', description: 'Merged', children: [] }, elements: [], slabs: [] };

/** Import `text` as `file` and union the result into model.json, as the editor does after an import. */
async function importInto(a, text, file) {
  const res = await importIfcText(text, a, { sourceFile: file });
  if (a.store.has('model.json')) {
    const m = read(a, 'model.json');
    const union = (k, ids) => { m[k] = [...new Set([...(m[k] ?? []), ...ids])]; };
    union('elements', res.elementIds); union('slabs', res.slabIds); union('openings', res.openingIds);
    union('objects', res.objectIds); union('spaces', res.spaceIds); union('groups', res.groupIds);
    union('storeys', res.storeys.map(s => s.id));
    a.store.set('model.json', JSON.stringify(m));
  }
  return res;
}

/** A small IFC: a site, a building, one storey `Level 1` at `z`, and the given product lines. */
function ifc({ project = 'P', storey = 'Level 1', storeyGid = '0UYR1Xj9X0DObHhaFtDZ00', z = 0, body = [] }) {
  const lines = [
    `#1=IFCPROJECT('2JgJoeURz0pxG8eSFLPu_C',$,'${project}',$,$,$,$,$,#3);`,
    `#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
    `#3=IFCUNITASSIGNMENT((#2));`,
    `#10=IFCBUILDING('036aFqA2n3QACdWzJrqjXp',$,'Building',$,$,$,$,$,$,$,$,$);`,
    `#11=IFCRELAGGREGATES('2mvKIdjEL2Y9u7eZaEFFUX',$,$,$,#1,(#10));`,
    `#21=IFCCARTESIANPOINT((0.,0.,${z}));`, `#22=IFCAXIS2PLACEMENT3D(#21,$,$);`, `#23=IFCLOCALPLACEMENT($,#22);`,
    `#20=IFCBUILDINGSTOREY('${storeyGid}',$,'${storey}',$,$,#23,$,$,.ELEMENT.,$);`,
    `#12=IFCRELAGGREGATES('004Bd5ksz39h4WOBhktUqG',$,$,$,#10,(#20));`,
    ...body,
  ];
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`;
}
const wall = (n, gid, name) => `#${n}=IFCWALL('${gid}',$,'${name}',$,$,$,$,$,$);`;
const contain = (n, products) => `#${n}=IFCRELCONTAINEDINSPATIALSTRUCTURE('rel${String(n).padStart(19, '0')}',$,$,$,(${products.map(p => `#${p}`).join(',')}),#20);`;
const aggregate = (n, whole, parts) => `#${n}=IFCRELAGGREGATES('agg${String(n).padStart(19, '0')}',$,$,$,#${whole},(${parts.map(p => `#${p}`).join(',')}));`;
const group = (n, gid, name, members) => [
  `#${n}=IFCGROUP('${gid}',$,'${name}',$,$);`,
  `#${n + 1}=IFCRELASSIGNSTOGROUP('asg${String(n).padStart(19, '0')}',$,$,$,(${members.map(p => `#${p}`).join(',')}),$,#${n});`,
];

const SHARED = '2iPwJwpPDCSgMheXwk9cBT';   // the roof's GlobalId in both buildingSMART files (the issue's case)
const idOf = (gid) => `imp-${gid.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

describe('importing a second file into the bundle (#327)', () => {
  const A = ifc({ body: [wall(100, SHARED, 'Wall from A'), wall(101, '1aaaaaaaaaaaaaaaaaaaaa', 'Only in A'), contain(110, [100, 101])] });
  const B = ifc({ body: [wall(100, SHARED, 'Wall from B'), wall(101, '1bbbbbbbbbbbbbbbbbbbbb', 'Only in B'), contain(110, [100, 101])] });

  it('keeps the first of a shared GlobalId, does not write the second and reports it', async () => {
    const a = memoryAdapter({ 'model.json': MODEL });
    await importInto(a, A, 'a.ifc');
    const first = a.store.get(`elements/${idOf(SHARED)}.json`);
    const res = await importInto(a, B, 'b.ifc');
    expect(a.store.get(`elements/${idOf(SHARED)}.json`)).toBe(first);
    expect(read(a, `elements/${idOf(SHARED)}.json`)).toMatchObject({ description: 'Wall from A', provenance: { file: 'a.ifc', global_id: SHARED } });
    expect(read(a, `elements/${idOf('1bbbbbbbbbbbbbbbbbbbbb')}.json`).provenance.file).toBe('b.ifc');
    expect(res.elementIds).toEqual([idOf('1bbbbbbbbbbbbbbbbbbbbb')]);
    expect(res.report.duplicates).toEqual([
      { global_id: SHARED, id: idOf(SHARED), ifc_class: 'IfcWall', kept_from: 'a.ifc', dropped_from: 'b.ifc' },
    ]);
    expect(res.report.totals.duplicates).toBe(1);
    expect(res.report.products.find(p => p.global_id === SHARED)).toMatchObject({ outcome: 'skipped', reason: DUPLICATE_REASON, id: idOf(SHARED) });
    expect(res.warnings.some(w => /1 product was already in the bundle/.test(w))).toBe(true);
    // the kept wall is not listed twice in the hierarchy
    const storey = read(a, 'model.json').hierarchy.children.flatMap(function all(n) { return [n, ...(n.children ?? []).filter(c => typeof c === 'object').flatMap(all)]; })
      .find(n => n.type === 'Storey');
    expect(storey.children.filter(c => c === idOf(SHARED))).toHaveLength(1);
  });

  it('shows the duplicate in the report the editor opens', async () => {
    const a = memoryAdapter({ 'model.json': MODEL });
    await importInto(a, A, 'a.ifc');
    const { report, warnings } = await importInto(a, B, 'b.ifc');
    expect(totalsLine(report)).toMatch(/; 1 already in the bundle, first import kept$/);
    expect(reportTable(report, warnings)).toContain(`Already in the bundle (1)\n- IfcWall ${SHARED} kept as ${idOf(SHARED)} from a.ifc (not written again)`);
    // a minimal DOM, as importReportView.test.js: the view only creates elements, sets text and class, and appends
    const el = (tag) => ({ tag, className: '', title: '', text: '', children: [], set textContent(v) { this.text = String(v); },
      append(...n) { this.children.push(...n); } });
    const root = renderImportReport(report, warnings, { createElement: el });
    const list = root.children.find(c => c.className === 'import-report-duplicates');
    expect(list.children.map(li => li.text)).toEqual([`IfcWall ${SHARED} kept as ${idOf(SHARED)} from a.ifc (not written again)`]);
  });

  it('keeps the first when the bundle has no model.json and no listDir (the file at the id is read)', async () => {
    const a = memoryAdapter();
    await importInto(a, A, 'a.ifc');
    const res = await importInto(a, B, 'b.ifc');
    expect(read(a, `elements/${idOf(SHARED)}.json`).description).toBe('Wall from A');
    expect(res.report.duplicates.map(d => d.id)).toEqual([idOf(SHARED)]);
  });

  it('finds the kept entity under another id (a recorded OEBF id) through model.json and listDir', async () => {
    for (const list of [false, true]) {
      const kept = { id: 'w1', type: 'Element', description: 'Authored', provenance: { format: 'ifc', file: 'first.ifc', global_id: SHARED } };
      const a = memoryAdapter({ 'model.json': { ...MODEL, elements: list ? [] : ['w1'] }, 'elements/w1.json': kept }, { list });
      const text = ifc({ body: [wall(100, SHARED, 'Again'), contain(110, [100]), ...group(300, '3ggggggggggggggggggggg', 'Zone', [100])] });
      const res = await importInto(a, text, 'b.ifc');
      expect(res.elementIds).toEqual([]);
      expect(a.store.has(`elements/${idOf(SHARED)}.json`)).toBe(false);
      expect(res.report.duplicates[0]).toMatchObject({ id: 'w1', kept_from: 'first.ifc' });
      // what this import has referring to the product points at the kept entity
      expect(read(a, 'groups/group-3ggggggggggggggggggggg.json').children).toEqual(['w1']);
    }
  });

  it('hosts a new opening of the second file in the kept wall', async () => {
    const text = readFileSync(fileURLToPath(new URL('../../../fixtures/ifc/wall-opening.ifc', import.meta.url)), 'utf8');
    const a = memoryAdapter({ 'model.json': MODEL });
    const first = await importInto(a, text, 'a.ifc');
    const wallDoc = read(a, `elements/${first.elementIds[0]}.json`);
    const res = await importInto(a, text.replace('3c1x3EfT965PaGk$PBxcfw', '0newopeningAAAAAAAAAAA'), 'b.ifc');
    expect(res.elementIds).toEqual([]);
    expect(res.report.duplicates.map(d => d.id)).toEqual([wallDoc.id]);
    expect(res.openingIds).toEqual(['opening-0newopeningaaaaaaaaaaa']);
    expect(read(a, 'openings/opening-0newopeningaaaaaaaaaaa.json')).toMatchObject({
      host_element_id: wallDoc.id, path_id: wallDoc.path_id, provenance: { file: 'b.ifc' },
    });
    expect(read(a, `openings/${first.openingIds[0]}.json`).provenance.file).toBe('a.ifc');
  });

  it('writes nothing again on a second import of the same file', async () => {
    const a = memoryAdapter({ 'model.json': MODEL }, { list: true });
    await importInto(a, A, 'a.ifc');
    const before = new Map(a.store);
    const res = await importInto(a, A, 'a.ifc');
    for (const [k, v] of before) expect(a.store.get(k), k).toBe(v);
    expect([...a.store.keys()].sort()).toEqual([...before.keys()].sort());
    expect(res.report.duplicates).toHaveLength(2);
    expect(res.storeys.map(s => s.id)).toEqual(['storey-level-1']);
  });
});

describe('groups of a shared GlobalId (#327)', () => {
  const ROOF = '2iPwJwpPDCSgMheXwk9cBT';
  const assembly = (parts) => [
    `#200=IFCELEMENTASSEMBLY('${ROOF}',$,'Roof',$,$,$,$,$,$,$);`,
    aggregate(210, 200, parts), contain(110, [200]),
  ];
  const A = ifc({ body: [wall(100, '1aaaaaaaaaaaaaaaaaaaaa', 'A part'), ...assembly([100])] });
  const B = ifc({ body: [wall(100, '1bbbbbbbbbbbbbbbbbbbbb', 'B part'), ...assembly([100])] });

  it('keeps the first assembly and adds the second file\'s parts to it', async () => {
    const a = memoryAdapter({ 'model.json': MODEL });
    await importInto(a, A, 'a.ifc');
    const res = await importInto(a, B, 'b.ifc');
    const g = read(a, `groups/group-${ROOF.toLowerCase()}.json`);
    expect(g.children).toEqual([idOf('1aaaaaaaaaaaaaaaaaaaaa'), idOf('1bbbbbbbbbbbbbbbbbbbbb')]);
    expect(g.provenance.file).toBe('a.ifc');
    expect(res.report.duplicates).toEqual([
      { global_id: ROOF, id: `group-${ROOF.toLowerCase()}`, ifc_class: 'IfcElementAssembly', kept_from: 'a.ifc', dropped_from: 'b.ifc', children_added: 1 },
    ]);
    expect(read(a, 'model.json').groups).toEqual([`group-${ROOF.toLowerCase()}`]);
    expect(res.warnings.some(w => /1 group was already in the bundle/.test(w))).toBe(true);
  });

  it('keeps the first IFC group and adds the second file\'s members to it', async () => {
    const G = '3ggggggggggggggggggggg';
    const a = memoryAdapter({ 'model.json': MODEL });
    await importInto(a, ifc({ body: [wall(100, '1aaaaaaaaaaaaaaaaaaaaa', 'A'), contain(110, [100]), ...group(300, G, 'System', [100])] }), 'a.ifc');
    const res = await importInto(a, ifc({ body: [wall(100, '1bbbbbbbbbbbbbbbbbbbbb', 'B'), contain(110, [100]), ...group(300, G, 'System', [100])] }), 'b.ifc');
    const g = read(a, `groups/group-${G}.json`);
    expect(g.children).toEqual([idOf('1aaaaaaaaaaaaaaaaaaaaa'), idOf('1bbbbbbbbbbbbbbbbbbbbb')]);
    expect(g.provenance.file).toBe('a.ifc');
    expect(res.report.duplicates[0]).toMatchObject({ id: `group-${G}`, ifc_class: 'IfcGroup', children_added: 1 });
  });
});

describe('ids that would replace a different entity (#327)', () => {
  it('gives a product whose GlobalId slugifies to an id the bundle has a suffix, with its path', async () => {
    const a = memoryAdapter({ 'model.json': MODEL });
    // GlobalIds that differ only in case: the same lower-cased id
    await importInto(a, ifc({ body: [wall(100, '1AAAAAAAAAAAAAAAAAAAAA', 'Upper'), contain(110, [100])] }), 'a.ifc');
    const first = a.store.get('elements/imp-1aaaaaaaaaaaaaaaaaaaaa.json');
    const res = await importInto(a, ifc({ body: [wall(100, '1aaaaaaaaaaaaaaaaaaaaa', 'Lower'), contain(110, [100])] }), 'b.ifc');
    expect(a.store.get('elements/imp-1aaaaaaaaaaaaaaaaaaaaa.json')).toBe(first);
    expect(res.elementIds).toEqual(['imp-1aaaaaaaaaaaaaaaaaaaaa-2']);
    const doc = read(a, 'elements/imp-1aaaaaaaaaaaaaaaaaaaaa-2.json');
    expect(doc).toMatchObject({ description: 'Lower', path_id: 'path-imp-1aaaaaaaaaaaaaaaaaaaaa-2', provenance: { global_id: '1aaaaaaaaaaaaaaaaaaaaa', file: 'b.ifc' } });
    expect(a.store.has('paths/path-imp-1aaaaaaaaaaaaaaaaaaaaa-2.json')).toBe(true);
    expect(res.report.duplicates).toEqual([]);
    expect(res.warnings.some(w => w.includes('imported as imp-1aaaaaaaaaaaaaaaaaaaaa-2'))).toBe(true);
  });

  it('never writes over a path, profile or symbol of the bundle', async () => {
    const path = { id: 'path-imp-1aaaaaaaaaaaaaaaaaaaaa', type: 'Path', description: 'Hand drawn', segments: [] };
    const placeholder = { id: 'profile-imported-placeholder', type: 'Profile', description: 'Edited by hand' };
    const a = memoryAdapter({ 'model.json': MODEL, 'paths/path-imp-1aaaaaaaaaaaaaaaaaaaaa.json': path, 'profiles/profile-imported-placeholder.json': placeholder });
    const res = await importInto(a, ifc({ body: [wall(100, '1aaaaaaaaaaaaaaaaaaaaa', 'W'), contain(110, [100])] }), 'a.ifc');
    expect(read(a, 'paths/path-imp-1aaaaaaaaaaaaaaaaaaaaa.json')).toEqual(path);
    expect(read(a, 'profiles/profile-imported-placeholder.json')).toEqual(placeholder);
    expect(read(a, `elements/${res.elementIds[0]}.json`).path_id).toBe('path-imp-1aaaaaaaaaaaaaaaaaaaaa-2');
  });
});

describe('storeys and model.json across imports (#327)', () => {
  it('reuses a storey of the same name and elevation, and one of the same GlobalId', async () => {
    const a = memoryAdapter({ 'model.json': MODEL });
    await importInto(a, ifc({ body: [wall(100, '1aaaaaaaaaaaaaaaaaaaaa', 'A'), contain(110, [100])] }), 'a.ifc');
    const b = await importInto(a, ifc({ storeyGid: '0UYR1Xj9X0DObHhaFtDZ99', body: [wall(100, '1bbbbbbbbbbbbbbbbbbbbb', 'B'), contain(110, [100])] }), 'b.ifc');
    expect(b.storeys.map(s => s.id)).toEqual(['storey-level-1']);
    // renamed in the third file, same GlobalId as the first: the same storey
    const c = await importInto(a, ifc({ storey: 'Ground', body: [wall(100, '1ccccccccccccccccccccc', 'C'), contain(110, [100])] }), 'c.ifc');
    expect(c.storeys.map(s => s.id)).toEqual(['storey-level-1']);
    expect(read(a, `elements/${idOf('1ccccccccccccccccccccc')}.json`).parent_group_id).toBe('storey-level-1');
    expect([...a.store.keys()].filter(k => k.startsWith('groups/storey-'))).toEqual(['groups/storey-level-1.json']);
    expect(read(a, 'model.json').storeys).toEqual(['storey-level-1']);
  });

  it('unions the model.json lists and the hierarchy, keeping what the bundle listed', async () => {
    const a = memoryAdapter({ 'model.json': { ...MODEL, elements: ['authored'], groups: ['group-own'] } });
    await importInto(a, ifc({ body: [wall(100, '1aaaaaaaaaaaaaaaaaaaaa', 'A'), contain(110, [100]), ...group(300, '3aaaaaaaaaaaaaaaaaaaaa', 'GA', [100])] }), 'a.ifc');
    await importInto(a, ifc({ body: [wall(100, '1bbbbbbbbbbbbbbbbbbbbb', 'B'), contain(110, [100]), ...group(300, '3bbbbbbbbbbbbbbbbbbbbb', 'GB', [100])] }), 'b.ifc');
    const m = read(a, 'model.json');
    expect(m.elements).toEqual(['authored', idOf('1aaaaaaaaaaaaaaaaaaaaa'), idOf('1bbbbbbbbbbbbbbbbbbbbb')]);
    expect(m.groups).toEqual(['group-own', 'group-3aaaaaaaaaaaaaaaaaaaaa', 'group-3bbbbbbbbbbbbbbbbbbbbb']);
    const ids = JSON.stringify(m.hierarchy);
    expect(ids).toContain(idOf('1aaaaaaaaaaaaaaaaaaaaa'));
    expect(ids).toContain(idOf('1bbbbbbbbbbbbbbbbbbbbb'));
  });

  it('a first import into an empty bundle reports no duplicates', async () => {
    const res = await importInto(memoryAdapter({ 'model.json': MODEL }), ifc({ body: [wall(100, SHARED, 'W'), contain(110, [100])] }), 'a.ifc');
    expect(res.report.duplicates).toEqual([]);
    expect(res.report.totals.duplicates).toBe(0);
    expect(res.elementIds).toEqual([idOf(SHARED)]);
    expect(res.warnings.filter(w => /already in the bundle/.test(w))).toEqual([]);
  });
});

describe('the buildingSMART Building files imported in turn (#327)', () => {
  for (const schema of ['ifc2x3', 'ifc4', 'ifc4x3']) {
    const files = ['Architecture', 'Structural', 'Hvac'].map(n => `${BSI}${schema}-Building-${n}.ifc`);
    it.runIf(files.every(existsSync))(`${schema}: Architecture, Structural then Hvac overwrite nothing and report the shared products`, async () => {
      const a = memoryAdapter({ 'model.json': MODEL }, { list: true });
      const results = [];
      for (const f of files) {
        const before = new Map(a.store);
        const res = await importInto(a, readFileSync(f, 'utf8'), f.split('/').at(-1));
        results.push(res);
        // only model.json, ifc/mapping.json and a kept group taking new members change
        const changed = [...before].filter(([k, v]) => a.store.get(k) !== v).map(([k]) => k);
        expect(changed.filter(k => k !== 'model.json' && k !== 'ifc/mapping.json' && !k.startsWith('groups/'))).toEqual([]);
        expect(res.warnings.filter(w => /the import kept it/.test(w))).toEqual([]);
      }
      const [, structural, hvac] = results;
      const roof = `group-${SHARED.toLowerCase()}`;
      expect(structural.report.duplicates.find(d => d.id === roof)).toMatchObject({ ifc_class: 'IfcRoof', kept_from: `${schema}-Building-Architecture.ifc`, children_added: 8 });
      expect(read(a, `groups/${roof}.json`).children).toHaveLength(10);
      expect(read(a, `groups/${roof}.json`).provenance.file).toBe(`${schema}-Building-Architecture.ifc`);
      expect(structural.report.duplicates.filter(d => d.children_added === undefined)).toHaveLength(2);
      expect(hvac.report.duplicates).toHaveLength(2);
      const entities = [...a.store.keys()].filter(k => /^(elements|slabs|objects|openings|spaces|groups)\/.*\.json$/.test(k));
      expect(entities).toHaveLength(36);
      expect(read(a, 'model.json').storeys).toEqual(['storey-00-groundfloor']);
    });
  }
});
