import { describe, it, expect } from 'vitest';
import { diffLines, unifiedDiff, diffStats } from './aiDiff.js';

const json = (o) => JSON.stringify(o, null, 2);

describe('diffLines', () => {
  it('keeps common lines and marks the rest', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { kind: ' ', text: 'a' }, { kind: '-', text: 'b' }, { kind: '+', text: 'x' }, { kind: ' ', text: 'c' },
    ]);
  });
});

describe('unifiedDiff', () => {
  it('is empty when nothing changed', () => {
    expect(unifiedDiff('{}', '{}')).toEqual([]);
  });

  it('shows a changed field with a hunk header and context', () => {
    const before = json({ id: 'element-a', height_m: 2.7, description: 'Wall' });
    const after = json({ id: 'element-a', height_m: 3.2, description: 'Wall' });
    const lines = unifiedDiff(before, after);
    expect(lines[0]).toEqual({ kind: '@', text: '@@ -1,5 +1,5 @@' });
    expect(lines.filter((l) => l.kind === '-').map((l) => l.text)).toEqual(['  "height_m": 2.7,']);
    expect(lines.filter((l) => l.kind === '+').map((l) => l.text)).toEqual(['  "height_m": 3.2,']);
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 });
  });

  it('shows a new file as all added and a deleted file as all removed', () => {
    const text = json({ id: 'path-a', closed: false });
    expect(diffStats(unifiedDiff(null, text))).toEqual({ added: 4, removed: 0 });
    expect(unifiedDiff(null, text)[0].text).toBe('@@ -0,0 +1,4 @@');
    expect(diffStats(unifiedDiff(text, null))).toEqual({ added: 0, removed: 4 });
  });

  it('splits distant changes into separate hunks', () => {
    const a = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const b = [...a]; b[2] = 'changed 2'; b[25] = 'changed 25';
    const hunks = unifiedDiff(a.join('\n'), b.join('\n')).filter((l) => l.kind === '@');
    expect(hunks.map((h) => h.text)).toEqual(['@@ -1,6 +1,6 @@', '@@ -23,7 +23,7 @@']);
  });
});
