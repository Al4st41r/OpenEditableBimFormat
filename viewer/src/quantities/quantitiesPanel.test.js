import { describe, it, expect, vi } from 'vitest';
import { formatQty, massUnit, quantitiesCsv, QTY_NOTE, roomStatusText } from './quantitiesPanel.js';

vi.mock('../ui/icons.js', () => ({ icon: () => ({}) }));

describe('formatQty', () => {
  it('gives fewer decimals as the number grows, with grouped thousands', () => {
    expect(formatQty(0.01234)).toBe('0.0123');
    expect(formatQty(0.000166)).toBe('0.000166');
    expect(formatQty(3.14159)).toBe('3.14');
    expect(formatQty(42.25)).toBe('42.3');
    expect(formatQty(12345.6)).toBe('12,346');
    expect(formatQty(0)).toBe('0');
  });
  it('keeps the sign of a negative (biogenic) figure and drops a negative zero', () => {
    expect(formatQty(-800)).toBe('-800');
    expect(formatQty(-0.0001)).toBe('-0.0001');
    expect(formatQty(-0.0001, { decimals: 2 })).toBe('0.00');
  });
  it('shows a dash for no value', () => {
    expect(formatQty(null)).toBe('–');
    expect(formatQty(undefined)).toBe('–');
    expect(formatQty(NaN)).toBe('–');
  });
  it('takes fixed decimals', () => {
    expect(formatQty(2, { decimals: 2 })).toBe('2.00');
  });
});

describe('massUnit', () => {
  it('uses tonnes from a tonne of total mass, unless a unit is asked for', () => {
    expect(massUnit({ totals: { massKg: 999 } })).toBe('kg');
    expect(massUnit({ totals: { massKg: 1000 } })).toBe('t');
    expect(massUnit({ totals: { massKg: 5000 } }, 'kg')).toBe('kg');
  });
});

describe('quantitiesCsv', () => {
  it('writes a row per material and a totals row, quoting where needed', () => {
    const csv = quantitiesCsv({
      rows: [
        { materialId: 'mat-a', name: 'Brick, common', volumeM3: 1.5, areaM2: 10, wholeUnits: 1200, cutUnits: 0, notByUnitM3: 0.25, massKg: 2700, carbonKg: 645, biogenicKg: null },
        { materialId: 'mat-b', name: 'Board "B"', volumeM3: 1 / 3, areaM2: null, massKg: null, carbonKg: null, biogenicKg: -2 },
      ],
      totals: { volumeM3: 1.5 + 1 / 3, massKg: 2700, carbonKg: 645, biogenicKg: -2 },
    });
    expect(csv.split('\n')).toEqual([
      'Material id,Material,Volume (m3),Area (m2),Whole units,Cut units,Volume not in units (m3),Mass (kg),A1-A3 (kgCO2e),Biogenic (kgCO2e)',
      'mat-a,"Brick, common",1.5,10,1200,0,0.25,2700,645,',
      'mat-b,"Board ""B""",0.333333,,,,,,,-2',
      ',Total,1.833333,,,,,2700,645,-2',
      '',
    ]);
  });
  it('gives the volume not in units its own column, 0 kept and null left empty (#392)', () => {
    const row = (materialId, notByUnitM3) => ({ materialId, name: materialId, volumeM3: 2, areaM2: 1, wholeUnits: 4, cutUnits: 1, notByUnitM3, massKg: 3, carbonKg: 5, biogenicKg: 6 });
    const lines = quantitiesCsv({ rows: [row('part', 1.2), row('all', 0), row('none', null)], totals: { volumeM3: 6, massKg: 9, carbonKg: 15, biogenicKg: 18 } }).split('\n');
    const col = lines[0].split(',').indexOf('Volume not in units (m3)');
    expect(lines[0].split(',')[col - 1]).toBe('Cut units');
    expect(lines.slice(1, 5).map((l) => l.split(',')[col])).toEqual(['1.2', '0', '', '']);
    expect(new Set(lines.slice(0, 5).map((l) => l.split(',').length)).size).toBe(1);
  });
  it('adds the room schedule after a blank line when the model has spaces (#302)', () => {
    const csv = quantitiesCsv({
      rows: [],
      totals: { volumeM3: 0, massKg: 0, carbonKg: 0, biogenicKg: 0 },
      rooms: {
        rows: [
          { id: 'space-1', name: 'Living Room', number: 'G01', storey: 'Ground Floor', status: 'ok', netAreaM2: 41.953125, grossAreaM2: 45.9, perimeterM: 26.64 },
          { id: 'space-2', name: 'Hall, front', number: null, storey: 'Ground Floor', status: 'not-enclosed', netAreaM2: null, grossAreaM2: null, perimeterM: null },
        ],
        totalNetAreaM2: 41.953125,
      },
    });
    expect(csv.split('\n').slice(2)).toEqual([
      '',
      'Space id,Space,Number,Storey,Net area (m2),Gross area (m2),Net perimeter (m),Status',
      'space-1,Living Room,G01,Ground Floor,41.953125,45.9,26.64,',
      'space-2,"Hall, front",,Ground Floor,,,,not enclosed',
      ',Total net area,,,41.953125,,,',
      '',
    ]);
    expect(quantitiesCsv({ rows: [], totals: { volumeM3: 0, massKg: 0, carbonKg: 0, biogenicKg: 0 }, rooms: { rows: [], totalNetAreaM2: 0 } }).split('\n')).toHaveLength(3);
  });
  it('names the status of a space whose outline was not traced', () => {
    expect([roomStatusText('ok'), roomStatusText('not-enclosed'), roomStatusText('seed-in-wall')]).toEqual(['', 'not enclosed', 'seed in wall']);
  });
  it('states the basis of the figures', () => {
    expect(QTY_NOTE).toMatch(/^A1-A3 \(cradle to gate\). .*openings in walls and slabs, junction overlaps \(CSG included\), walls crossing without a junction and walls passing through slabs are deducted/);
  });
});

describe('openQuantitiesPanel busy state', () => {
  const result = { rows: [], totals: { volumeM3: 0, massKg: 0, carbonKg: 0, biogenicKg: 0 }, missing: { density: [], carbon: [] }, skipped: [] };
  // a minimal DOM stand-in: the tests run in the node environment
  const fakeEl = (tag) => {
    const e = {
      tag, className: '', textContent: '', hidden: false, children: [], attrs: {},
      append(...c) { this.children.push(...c); },
      replaceChildren(...c) { this.children = c; },
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener() {}, remove() {}, contains: () => false,
      get firstChild() { return this.children[0]; },
      querySelector(sel) {
        const cls = sel.slice(1);
        for (const c of this.children) {
          if (c?.className === cls) return c;
          const f = c?.querySelector?.(sel);
          if (f) return f;
        }
        return null;
      },
    };
    return e;
  };
  it('shows Updating… on setBusy(true) and clears it on setBusy(false) or update()', async () => {
    const saved = globalThis.document;
    globalThis.document = { createElement: fakeEl, addEventListener() {}, removeEventListener() {} };
    try {
      const { openQuantitiesPanel } = await import('./quantitiesPanel.js');
      const panel = openQuantitiesPanel({ parent: fakeEl('div'), result });
      const note = panel.element.querySelector('.qp-busy');
      expect(note.hidden).toBe(true);
      panel.setBusy(true);
      expect(note.hidden).toBe(false);
      panel.setBusy(false);
      expect(note.hidden).toBe(true);
      panel.setBusy(true);
      panel.update(result);
      expect(note.hidden).toBe(true);
    } finally { globalThis.document = saved; }
  });
  it('lists the overlaps deducted, and no list when there are none', async () => {
    const saved = globalThis.document;
    globalThis.document = { createElement: fakeEl, addEventListener() {}, removeEventListener() {} };
    const texts = (n, out = []) => { if (n?.textContent) out.push(n.textContent); (n?.children ?? []).forEach((c) => texts(c, out)); return out; };
    try {
      const { openQuantitiesPanel } = await import('./quantitiesPanel.js');
      const overlaps = [
        { from: 'slab-1', by: 'wall-a', kind: 'slab', volumeM3: 0.012 },
        { from: 'wall-b', by: 'wall-a', kind: 'crossing', volumeM3: 0.04 },
        { from: 'wall-b', by: 'wall-a', kind: 'csg', volumeM3: 0.04, junctionId: 'j-1' },
      ];
      const withOv = texts(openQuantitiesPanel({ parent: fakeEl('div'), result: { ...result, overlaps } }).element);
      expect(withOv).toContain('Overlaps deducted (3)');
      expect(withOv.some((t) => /^slab-1: .* m³ where wall-a passes through it$/.test(t))).toBe(true);
      expect(withOv.some((t) => /^wall-b: .* m³ where it crosses wall-a$/.test(t))).toBe(true);
      expect(withOv.some((t) => /^wall-b: .* m³ where it meets wall-a at CSG junction j-1$/.test(t))).toBe(true);
      const without = texts(openQuantitiesPanel({ parent: fakeEl('div'), result: { ...result, overlaps: [] } }).element);
      expect(without.some((t) => t.startsWith('Overlaps deducted'))).toBe(false);
    } finally { globalThis.document = saved; }
  });
  it('shows the unit columns only when some material is counted by unit (#367)', async () => {
    const saved = globalThis.document;
    globalThis.document = { createElement: fakeEl, addEventListener() {}, removeEventListener() {} };
    const find = (n, tag, out = []) => { if (n?.tag === tag) out.push(n); (n?.children ?? []).forEach((c) => find(c, tag, out)); return out; };
    try {
      const { openQuantitiesPanel } = await import('./quantitiesPanel.js');
      const row = (materialId, wholeUnits, cutUnits) => ({ materialId, name: materialId, volumeM3: 1, areaM2: null, massKg: null, carbonKg: null, biogenicKg: null, wholeUnits, cutUnits });
      const open = (rows) => openQuantitiesPanel({ parent: fakeEl('div'), result: { ...result, rows } }).element;
      const cells = (root) => find(root, 'tr').map((tr) => tr.children.map((c) => c.textContent));
      const shown = open([row('brick', 12345, 0), row('board', null, null)]);
      expect(cells(shown)).toEqual([
        ['Material', 'Volume (m³)', 'Area (m²)', 'Whole units', 'Cut units', 'Mass (kg)', 'A1-A3 (kgCO2e)', 'Biogenic (kgCO2e)'],
        ['brick', '1.00', '–', '12,345', '0', '–', '–', '–'],
        ['board', '1.00', '–', '–', '–', '–', '–', '–'],
        ['Total', '0', '', '', '', '0', '0', '0'],
      ]);
      expect(shown.className).toBe('qty-panel qp-units');
      const narrow = open([row('board', null, null)]);
      expect(cells(narrow).map((c) => c.length)).toEqual([6, 6, 6]);
      expect(narrow.className).toBe('qty-panel');
    } finally { globalThis.document = saved; }
  });
  it('marks a material counted by unit only in part, and says how much is not (#392)', async () => {
    const saved = globalThis.document;
    globalThis.document = { createElement: fakeEl, addEventListener() {}, removeEventListener() {} };
    const find = (n, test, out = []) => { if (n && test(n)) out.push(n); (n?.children ?? []).forEach((c) => find(c, test, out)); return out; };
    try {
      const { openQuantitiesPanel } = await import('./quantitiesPanel.js');
      const row = (name, volumeM3, wholeUnits, notByUnitM3) => ({ materialId: name, name, volumeM3, areaM2: null, massKg: null, carbonKg: null, biogenicKg: null, wholeUnits, cutUnits: wholeUnits === null ? null : 0, notByUnitM3 });
      const open = (rows) => openQuantitiesPanel({ parent: fakeEl('div'), result: { ...result, rows } }).element;
      const unitCells = (root) => find(root, (n) => n.tag === 'tbody')[0].children.map((tr) => tr.children.slice(3, 5));
      const notes = (root) => find(root, (n) => n.tag === 'p' && n.className.startsWith('qp-note')).map((n) => n.className);

      const shown = open([row('Brick, common', 5.6, 4324, 1.2), row('Oak', 0.5, 12, 0.3), row('Block', 2, 100, 0), row('Board', 1, null, null)]);
      expect(unitCells(shown).map((c) => c.map((td) => td.textContent))).toEqual([['4,324 *', '0 *'], ['12 *', '0 *'], ['100', '0'], ['–', '–']]);
      expect(unitCells(shown).map((c) => c.map((td) => td.title))).toEqual([
        Array(2).fill('1.20 m³ of 5.60 m³ is not counted by unit'),
        Array(2).fill('0.3 m³ of 0.5 m³ is not counted by unit'),
        [undefined, undefined],
        [undefined, undefined],
      ]);
      expect(notes(shown)).toEqual(['qp-note qp-part-note', 'qp-note']);
      expect(find(shown, (n) => n.className === 'qp-note qp-part-note')[0].textContent)
        .toBe('* Counted by unit only in part. Not counted by unit: Brick, common 1.20 m³ of 5.60 m³; Oak 0.3 m³ of 0.5 m³.');

      // all of it in units, nothing counted by unit, and rows without the field: no mark and no paragraph
      for (const rows of [[row('Block', 2, 100, 0)], [row('Board', 1, null, null)], [row('Block', 2, 100, undefined)]]) {
        const root = open(rows);
        expect(find(root, (n) => String(n.textContent).includes('*'))).toEqual([]);
        expect(notes(root)).toEqual(['qp-note']);
      }
    } finally { globalThis.document = saved; }
  });
  it('shows the room schedule with the total net area, and none without spaces (#302)', async () => {
    const saved = globalThis.document;
    globalThis.document = { createElement: fakeEl, addEventListener() {}, removeEventListener() {} };
    const texts = (n, out = []) => { if (n?.textContent) out.push(n.textContent); (n?.children ?? []).forEach((c) => texts(c, out)); return out; };
    try {
      const { openQuantitiesPanel } = await import('./quantitiesPanel.js');
      const rooms = {
        rows: [
          { id: 'space-1', name: 'Living Room', number: 'G01', storey: 'Ground Floor', status: 'ok', netAreaM2: 41.953125, grossAreaM2: 45.9, perimeterM: 26.64 },
          { id: 'space-2', name: 'Store', number: null, storey: 'Ground Floor', status: 'seed-in-wall', netAreaM2: null, grossAreaM2: null, perimeterM: null },
        ],
        totalNetAreaM2: 41.953125,
      };
      const shown = texts(openQuantitiesPanel({ parent: fakeEl('div'), result: { ...result, rooms } }).element);
      expect(shown).toContain('Room schedule (2)');
      for (const t of ['Living Room', 'G01', 'Ground Floor', '41.95', '45.90', '26.64', 'Store', 'seed in wall', 'Total net area']) expect(shown).toContain(t);
      const none = texts(openQuantitiesPanel({ parent: fakeEl('div'), result: { ...result, rooms: { rows: [], totalNetAreaM2: 0 } } }).element);
      expect(none.some((t) => t.startsWith('Room schedule'))).toBe(false);
    } finally { globalThis.document = saved; }
  });
});
