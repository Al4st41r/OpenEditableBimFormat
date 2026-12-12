import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SFB_TABLE_1, sfbTitle } from './sfbTable.js';
import { SFB_PATTERN, checkClassification } from './classification.js';
import { SFB_GROUPS } from './overlays.js';

const lib = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../example/${name}.oebf/materials/library.json`, import.meta.url)), 'utf8'));

describe('CI/SfB Table 1 (#168)', () => {
  test('every key matches the sfb pattern', () => {
    for (const code of Object.keys(SFB_TABLE_1)) expect(SFB_PATTERN.test(code), code).toBe(true);
  });

  test('a group code with a dash is accepted; vacant codes have no title', () => {
    expect(checkClassification({ sfb: '(5-)' })).toEqual([]);
    expect(checkClassification({ sfb: '(-5)' })[0].code).toBe('sfb');
    expect(sfbTitle('(5-)')).toBe('Services, mainly piped and ducted');
    expect(sfbTitle('(12)')).toBeNull();
  });

  test('overlay group labels use the Table 1 group titles', () => {
    for (const [d, [label]] of Object.entries(SFB_GROUPS)) expect(label).toBe(`(${d}-) ${SFB_TABLE_1[`(${d}-)`]}`);
  });

  test('every NMB material carries a titled Table 1 code', () => {
    const mats = lib('nmb-two-storey').materials;
    expect(mats).toHaveLength(59);
    for (const m of mats) expect(sfbTitle(m.classification?.sfb), `${m.id} ${m.classification?.sfb}`).not.toBeNull();
  });
});
