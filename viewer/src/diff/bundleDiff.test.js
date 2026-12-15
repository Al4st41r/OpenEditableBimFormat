import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffFiles, formatDiffText, summariseStaged } from './bundleDiff.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { cases } = JSON.parse(fs.readFileSync(path.join(REPO, 'spec/diff-cases.json'), 'utf8'));

describe('diff conformance cases (spec/diff-cases.json)', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThanOrEqual(8));
  for (const c of cases) {
    it(c.name, () => {
      const result = diffFiles(c.a, c.b);
      expect(result).toEqual(c.expected);
      expect(formatDiffText(result)).toBe(c.text);
    });
  }
});

const ent = (o) => JSON.stringify(o);

describe('diffFiles edge cases', () => {
  it('accepts Maps and treats null as absent', () => {
    const r = diffFiles(new Map([['a.svg', null]]), new Map([['a.svg', '<svg/>\n']]));
    expect(r.entities).toEqual([{ status: 'added', type: 'SVG', id: 'a.svg', path: 'a.svg' }]);
  });

  it('does not treat booleans as numbers and ignores differences under 1e-9', () => {
    const a = { 'x/e.json': ent({ id: 'e', n: 1, f: true }) };
    const b = { 'x/e.json': ent({ id: 'e', n: 1 + 1e-10, f: 1 }) };
    expect(diffFiles(a, b).entities[0].changes).toEqual([{ op: 'replace', pointer: '/f', old: true, new: 1 }]);
  });

  it('sorts keys by code point and escapes pointers', () => {
    const a = { 'e.json': ent({ id: 'e', b: 1, B: 1, 'a/b': 1 }) };
    const b = { 'e.json': ent({ id: 'e', b: 2, B: 2, 'a/b': 2 }) };
    expect(diffFiles(a, b).entities[0].changes.map((c) => c.pointer)).toEqual(['/B', '/a~1b', '/b']);
  });

  it('compares id arrays as sets', () => {
    const a = { 'm.json': ent({ id: 'm', type: 'Model', list: ['x', 'y'] }) };
    expect(diffFiles(a, { 'm.json': ent({ id: 'm', type: 'Model', list: ['y', 'x'] }) }).identical).toBe(true);
  });

  it('falls back to a path key for a repeated entity id', () => {
    const f = { 'a/one.json': ent({ id: 'dup' }), 'a/two.json': ent({ id: 'dup' }) };
    const r = diffFiles({}, f);
    expect(r.entities.map((e) => [e.id, e.type])).toEqual([['dup', 'a'], ['dup', 'a']]);
  });

  it('compares unparseable JSON as text', () => {
    const r = diffFiles({ 'bad.json': '{\n' }, { 'bad.json': '{\n}\n' });
    expect(r.entities[0].lines).toEqual({ added: 1, removed: 0 });
  });

  it('counts lines as a multiset and ignores CR and the final newline', () => {
    const r = diffFiles({ 'n.txt': 'a\r\na\nb\n' }, { 'n.txt': 'a\nc\n' });
    expect(r.entities[0].lines).toEqual({ added: 1, removed: 2 });
  });

  it('reports a mixed move, a point-count change and a reshape', () => {
    const seg = (x2) => [{ type: 'line', start: { x: 0, y: 0 }, end: { x: x2, y: 0 } }];
    const p = (segments) => ({ 'p.json': ent({ id: 'p', type: 'Path', segments }) });
    const moved = diffFiles(p(seg(5)), p([{ type: 'line', start: { x: 0, y: 0.25 }, end: { x: 5, y: 0.25 } }]));
    expect(moved.entities[0].geometry).toEqual(['moved 0.25 m north']);
    expect(diffFiles(p(seg(5)), p(seg(5).concat(seg(1)))).entities[0].geometry[0]).toBe('points 2 → 4');
  });
});

describe('formatDiffText', () => {
  it('formats numbers like Python .10g and other values as compact JSON', () => {
    const a = { 'e.json': ent({ id: 'e', v: 6, w: 0.1, x: 1e-5, y: 12345678901, o: { k: 'é' } }) };
    const b = { 'e.json': ent({ id: 'e', v: 0.6, w: 2.25, x: 1.5e-7, y: 1.5e12, o: { k: 'è' } }) };
    const text = formatDiffText(diffFiles(a, b));
    expect(text).toContain('/o/k: "é" → "è"');
    expect(text).toContain('/v: 6 → 0.6');
    expect(text).toContain('/w: 0.1 → 2.25');
    expect(text).toContain('/x: 1e-05 → 1.5e-07');
    expect(text).toContain('/y: 1.23456789e+10 → 1.5e+12');
    expect(text.endsWith('\n')).toBe(true);
  });
});

describe('summariseStaged', () => {
  const path0 = (x) => ent({ id: 'path-w', type: 'Path', segments: [{ type: 'line', start: { x, y: 0, z: 0 }, end: { x: x + 5, y: 0, z: 0 } }] });
  it('gives one line per entity with geometry and the field count', () => {
    const lines = summariseStaged([
      { path: 'paths/path-w.json', before: path0(0), after: path0(0.6) },
      { path: 'elements/e-new.json', before: null, after: ent({ id: 'e-new', type: 'Element' }) },
      { path: 'elements/e-old.json', before: ent({ id: 'e-old', type: 'Element' }), after: null },
      { path: 'profiles/p.svg', before: 'a\n', after: 'a\nb\n' },
    ]);
    expect(lines).toEqual([
      '+ Element e-new',
      '- Element e-old',
      '~ Path path-w: moved 0.6 m east (2 fields)',
      '~ SVG profiles/p.svg (+1 −0 lines)',
    ]);
  });
  it('is empty when nothing differs', () => {
    expect(summariseStaged([{ path: 'a.json', before: '{"id":"a"}', after: '{ "id": "a" }' }])).toEqual([]);
  });
});
