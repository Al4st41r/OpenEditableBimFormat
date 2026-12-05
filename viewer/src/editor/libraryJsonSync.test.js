// library.json is generated from docs/plans/materials-database.csv by
// scripts/build-library.mjs. This guards against hand edits that the next
// regeneration would silently drop (eg the Air material, issue #265).
import { describe, test, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('materials library.json', () => {
  test('matches the output of scripts/build-library.mjs', () => {
    expect(() => execFileSync(process.execPath,
      [resolve(root, 'scripts/build-library.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
  });

  test('keeps Air with its opacity', () => {
    const lib = JSON.parse(readFileSync(resolve(root, 'viewer/public/library/materials/library.json'), 'utf8'));
    const air = lib.materials.find(m => m.id === 'air');
    expect(air?.opacity).toBe(0.15);
    expect(lib.materials.filter(m => 'opacity' in m).map(m => m.id)).toEqual(['air']);
  });
});
