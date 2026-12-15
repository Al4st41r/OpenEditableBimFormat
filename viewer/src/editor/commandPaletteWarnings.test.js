import { describe, test, expect } from 'vitest';
import { introducedWarnings } from './commandPalette.js';

describe('introducedWarnings (#292)', () => {
  test('is empty when a write introduces no warning', () => {
    expect(introducedWarnings('Staged elements/e.json (new). Not saved until the user confirms.')).toBe('');
  });

  test('gives the warnings section as one line, at most four problems', () => {
    const items = Array.from({ length: 6 }, (_, i) => `- membrane-discontinuous  junctions/j${i}.json#/elements/0: stops (warning; fix: x)`);
    const text = `Staged junctions/j.json (changed).\nWarnings it introduces (6):\n${items.join('\n')}`;
    const line = introducedWarnings(text);
    expect(line.startsWith('Warnings it introduces (6): - membrane-discontinuous  junctions/j0.json')).toBe(true);
    expect(line).toContain('j3.json');
    expect(line).not.toContain('j4.json');
    expect(line.endsWith('(and 2 more)')).toBe(true);
  });
});
