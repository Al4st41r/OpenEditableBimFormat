import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { condenseGuide, estimateTokens, listBundleEntities, buildSystemPrompt, buildContext } from './aiContext.js';
import { NotFoundError } from './storageAdapter.js';

const ROOT = path.resolve(__dirname, '../../..');
const BUNDLE = path.join(ROOT, 'example/terraced-house.oebf');
const GUIDE = fs.readFileSync(path.join(ROOT, 'spec/OEBF-GUIDE-template.md'), 'utf8');

/** A reader over the example bundle on disk plus extra in-memory files. */
function makeReader(extra = {}) {
  const abs = (p) => path.join(BUNDLE, p);
  return {
    async readRaw(p) {
      if (p in extra) return extra[p];
      if (!fs.existsSync(abs(p))) throw new NotFoundError(p);
      return fs.readFileSync(abs(p), 'utf8');
    },
    async readJson(p) { return JSON.parse(await this.readRaw(p)); },
    async listDir(d) {
      const names = new Set();
      if (fs.existsSync(abs(d))) for (const n of fs.readdirSync(abs(d))) names.add(n);
      for (const k of Object.keys(extra)) if (k.startsWith(`${d}/`) && !k.slice(d.length + 1).includes('/')) names.add(k.slice(d.length + 1));
      return [...names];
    },
  };
}

function extraElements(n) {
  const out = {};
  for (let i = 0; i < n; i++) {
    const id = `element-extra-${String(i).padStart(2, '0')}`;
    out[`elements/${id}.json`] = JSON.stringify({
      $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/element.schema.json', id, type: 'Element', description: `Extra partition wall number ${i} on the ground floor`,
      ifc_type: 'IfcWall', path_id: 'path-wall-south-gf', profile_id: 'profile-cavity-250', sweep_mode: 'perpendicular',
      cap_start: 'junction', cap_end: 'junction', parent_group_id: 'storey-gf', properties: { fire_rating: 'REI 60', load_bearing: false },
    }, null, 2);
  }
  return out;
}

describe('condenseGuide', () => {
  const c = condenseGuide(GUIDE);
  test('keeps the title and the defining sections', () => {
    expect(c).toContain('# OEBF Format Guide');
    for (const h of ['Entity quick reference', 'Bundle layout', 'ID rules', 'Schema declaration', 'Coordinates', 'Path winding convention', 'Registration in model.json', 'Commands', 'Validation']) {
      expect(c).toContain(`## ${h}`);
    }
  });
  test('drops worked examples and IFC sections but lists them', () => {
    expect(c).not.toMatch(/^## Worked example/m);
    expect(c).not.toMatch(/^## IFC export/m);
    expect(c).toMatch(/Not included here: .*Worked example: add an internal wall.*read OEBF-GUIDE\.md with read_entity/);
  });
  test('is short', () => { expect(estimateTokens(c)).toBeLessThan(5600); });
  test('keeps long rule lines whole by default and cuts them on request (#246)', () => {
    expect(c.split('\n').filter((l) => l.length > 200 && !l.startsWith('Not included here')).length).toBeGreaterThan(0);
    expect(c).not.toMatch(/\.\.\.$/m);
    const cut = condenseGuide(GUIDE, { maxLineChars: 200 });
    expect(cut.split('\n').every((l) => l.length <= 200 || l.startsWith('Not included here'))).toBe(true);
    expect(estimateTokens(cut)).toBeLessThan(estimateTokens(c));
  });
  test('is pure and handles empty input', () => {
    expect(condenseGuide(GUIDE)).toBe(c);
    expect(condenseGuide('')).toBe('');
  });
});

test('estimateTokens is length / 3.5 rounded up', () => {
  expect(estimateTokens('a'.repeat(7))).toBe(2);
  expect(estimateTokens('a'.repeat(8))).toBe(3);
});

describe('buildContext', () => {
  const extra = extraElements(20);
  test('lists entities, skipping missing folders, truncating descriptions', async () => {
    const list = await listBundleEntities(makeReader(extra));
    expect(list.filter((e) => e.type === 'Element').length).toBeGreaterThanOrEqual(20);
    expect(list.every((e) => e.description.length <= 60)).toBe(true);
    expect(list.map((e) => e.path)).toEqual([...list.map((e) => e.path)].sort());
  });

  test('stays under 8,000 tokens for a 20-element bundle, with and without focus', async () => {
    const r = makeReader(extra);
    const plain = await buildContext(r);
    expect(plain.tokens).toBeLessThan(8000);
    const focused = await buildContext(r, { focusPaths: ['elements/element-wall-south-gf.json'] });
    expect(focused.tokens).toBeLessThan(8000);
    expect(focused.system).toContain('# Focused entities');
    expect(focused.system).toContain('"path_id":"path-wall-south-gf"');
    expect(plain.system).not.toContain('# Focused entities');
  });

  test('is deterministic and uses the fallback guide when the bundle has none', async () => {
    const r = makeReader(extra);
    expect((await buildContext(r)).system).toBe((await buildContext(r)).system);
    const noGuide = { ...r, readRaw: async (p) => { if (p === 'OEBF-GUIDE.md') throw new NotFoundError(p); return r.readRaw(p); } };
    const { system } = await buildContext(noGuide, { guideFallback: GUIDE });
    expect(system).toContain('## ID rules');
  });

  test('buildSystemPrompt sorts entities by path', () => {
    const s = buildSystemPrompt({ guide: '', manifest: {}, entities: [{ path: 'b.json', type: 'X', description: '' }, { path: 'a.json', type: 'X', description: '' }] });
    expect(s.indexOf('a.json')).toBeLessThan(s.indexOf('b.json'));
  });
});
