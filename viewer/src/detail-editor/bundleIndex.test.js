import { describe, test, expect } from 'vitest';
import { fileURLToPath } from 'url';
import { join } from 'path';
import { bundleIndex, servedBundles } from '../../build/bundleIndex.mjs';

const pub = fileURLToPath(new URL('../../public', import.meta.url));

describe('served bundle index (#244)', () => {
  test('each served bundle in public/ is found', () => {
    expect(servedBundles(pub)).toEqual(expect.arrayContaining(['membrane-trial.oebf', 'nmb-two-storey.oebf', 'terraced-house.oebf']));
  });
  test('the index lists a profile that no detail or element uses (profile-flat-roof in the membrane trial)', () => {
    const { dirs } = bundleIndex(join(pub, 'membrane-trial.oebf'));
    expect(dirs.profiles).toContain('profile-flat-roof.json');
    expect(dirs.profiles.every((f) => f.endsWith('.json'))).toBe(true);
    expect(dirs.symbols).toEqual([]);
  });
  test('the symbols folder is listed too', () => {
    expect(bundleIndex(join(pub, 'terraced-house.oebf')).dirs.symbols.length).toBeGreaterThan(0);
  });
});
