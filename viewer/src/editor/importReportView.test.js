import { describe, test, expect } from 'vitest';
import { renderImportReport, reportTable, totalsLine } from './importReportView.js';

// A minimal DOM: the module only creates elements, sets text, class, title and appends children.
class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.className = ''; this.title = ''; this._text = ''; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  append(...n) { this.children.push(...n); return this; }
  find(tag, out = []) { for (const c of this.children) { if (c.tagName === tag.toUpperCase()) out.push(c); c.find(tag, out); } return out; }
}
const doc = { createElement: (t) => new El(t) };

const report = {
  source: 'a.ifc', schema: 'IFC4',
  totals: { found: 20, imported: 13, folded: 5, skipped: 2 },
  classes: [
    { ifc_class: 'IfcRoof', found: 1, imported: {}, folded: 1, folded_into: { 'its 2 parts': 1 }, skipped: 0, reasons: {} },
    { ifc_class: 'IfcWall', found: 5, imported: { element: 4, slab: 1 }, folded: 0, folded_into: {}, skipped: 0, reasons: {} },
    { ifc_class: 'IfcSpatialZone', found: 2, imported: {}, folded: 0, folded_into: {}, skipped: 2, reasons: { 'no zone entity': 2 } },
  ],
  products: [],
};

describe('renderImportReport', () => {
  const root = renderImportReport(report, [], doc);
  const rows = root.find('tbody')[0].children;

  test('totals line', () => {
    expect(totalsLine(report)).toBe('20 products: 13 imported, 5 folded in, 2 skipped');
    expect(root.textContent).toContain('20 products: 13 imported, 5 folded in, 2 skipped');
  });

  test('a row per class with cells', () => {
    expect(rows).toHaveLength(3);
    const cells = (r) => r.children.map((c) => c.textContent);
    expect(cells(rows[1])).toEqual(['IfcWall', '5', '4 element, 1 slab', '', '', '']);
    expect(cells(rows[2])).toEqual(['IfcSpatialZone', '2', '', '', '2', 'no zone entity (2)']);
    expect(rows[0].children[3].title).toBe('1 into its 2 parts');
  });

  test('rows with skipped products are marked', () => {
    expect(rows.map((r) => r.className)).toEqual(['', '', 'has-skipped']);
  });

  test('no warnings section without warnings', () => {
    expect(root.find('ul')).toHaveLength(0);
  });

  test('warnings are cut at 50 with an "and N more" line', () => {
    const many = Array.from({ length: 1203 }, (_, i) => `warning ${i}`);
    const r = renderImportReport(report, many, doc);
    const items = r.find('li');
    expect(items).toHaveLength(51);
    expect(items[50].textContent).toBe('and 1153 more');
    expect(r.textContent).toContain('Warnings (1203)');
  });

  test('untrusted strings stay text', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const r = renderImportReport({ ...report, classes: [{ ...report.classes[2], ifc_class: evil, reasons: { [evil]: 1 } }] }, [evil], doc);
    expect(r.find('img')).toHaveLength(0);
    expect(r.textContent).toContain(evil);
  });
});

describe('reportTable', () => {
  test('layout', () => {
    const text = reportTable(report);
    expect(text.split('\n')).toEqual([
      'IFC class       Found  Imported as        Folded  Skipped  Why skipped',
      '--------------  -----  -----------------  ------  -------',
      'IfcRoof             1                          1',
      'IfcWall             5  4 element, 1 slab',
      'IfcSpatialZone      2                                   2  no zone entity',
      '20 products: 13 imported, 5 folded in, 2 skipped',
    ]);
  });

  test('warnings follow', () => {
    const text = reportTable(report, ['a', 'b']);
    expect(text).toContain('\n\nWarnings (2)\n- a\n- b');
  });
});
