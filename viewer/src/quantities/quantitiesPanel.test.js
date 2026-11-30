import { describe, it, expect } from 'vitest';
import { formatQty, massUnit, quantitiesCsv, QTY_NOTE } from './quantitiesPanel.js';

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
        { materialId: 'mat-a', name: 'Brick, common', volumeM3: 1.5, areaM2: 10, massKg: 2700, carbonKg: 645, biogenicKg: null },
        { materialId: 'mat-b', name: 'Board "B"', volumeM3: 1 / 3, areaM2: null, massKg: null, carbonKg: null, biogenicKg: -2 },
      ],
      totals: { volumeM3: 1.5 + 1 / 3, massKg: 2700, carbonKg: 645, biogenicKg: -2 },
    });
    expect(csv.split('\n')).toEqual([
      'Material id,Material,Volume (m3),Area (m2),Mass (kg),A1-A3 (kgCO2e),Biogenic (kgCO2e)',
      'mat-a,"Brick, common",1.5,10,2700,645,',
      'mat-b,"Board ""B""",0.333333,,,,-2',
      ',Total,1.833333,,2700,645,-2',
      '',
    ]);
  });
  it('states the basis of the figures', () => {
    expect(QTY_NOTE).toBe('A1-A3 (cradle to gate). Gross quantities: openings and junction overlaps not deducted.');
  });
});
