import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SITE = 'https://al4st41r.github.io/OpenEditableBimFormat/';
let out;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
}

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), 'oebf-site-'));
  execFileSync('node', [join(root, 'scripts/build-site.mjs'), out], { stdio: 'pipe' });
}, 60000);
afterAll(() => rmSync(out, { recursive: true, force: true }));

const schemaFiles = readdirSync(join(root, 'spec/schema')).filter((f) => f.endsWith('.schema.json'));

describe('site build', () => {
  test('every schema is published byte-identical at both URLs', () => {
    expect(schemaFiles.length).toBeGreaterThan(10);
    for (const f of schemaFiles) {
      const src = readFileSync(join(root, 'spec/schema', f));
      const json = JSON.parse(src.toString('utf8'));
      const [, version, name] = /^https:\/\/al4st41r\.github\.io\/OpenEditableBimFormat\/schema\/([^/]+)\/(.+)\.schema\.json$/.exec(json.$id);
      expect(readFileSync(join(out, 'schema', version, f)).equals(src)).toBe(true);
      expect(readFileSync(join(out, 'schema', version, name)).equals(src)).toBe(true);
    }
  });

  test('spec vocabularies, llms.txt and .nojekyll are published', () => {
    for (const f of ['spec/commands.json', 'spec/validation-codes.json', 'llms.txt', '.nojekyll', 'site.css']) {
      expect(existsSync(join(out, f)), f).toBe(true);
    }
  });

  test('catalog urls point at emitted files', () => {
    const cat = JSON.parse(readFileSync(join(out, 'schema/catalog.json'), 'utf8'));
    expect(cat.version).toBe(1);
    expect(cat.schemas.length).toBeGreaterThan(5);
    for (const s of cat.schemas) {
      expect(s.url.startsWith(SITE)).toBe(true);
      expect(existsSync(join(out, s.url.slice(SITE.length))), s.url).toBe(true);
      expect(s.fileMatch.length).toBeGreaterThan(0);
    }
  });

  test('entity pages exist for every schema', () => {
    expect(existsSync(join(out, 'entities.html'))).toBe(true);
    for (const f of schemaFiles) {
      const html = join(out, 'entities', f.replace('.schema.json', '.html'));
      expect(existsSync(html), html).toBe(true);
      expect(readFileSync(html, 'utf8')).toContain('<th>Property</th>');
    }
  });

  test('main pages exist and carry the licence footer', () => {
    for (const f of ['index.html', 'guide.html', 'getting-started.html']) {
      const html = readFileSync(join(out, f), 'utf8');
      expect(html).toContain('Specification text and documentation: CC BY 4.0.');
    }
    expect(readFileSync(join(out, 'getting-started.html'), 'utf8')).not.toContain('pip install');
  });

  test('no generated link points at a .md file or a missing page', () => {
    const pages = walk(out).filter((f) => f.endsWith('.html'));
    expect(pages.length).toBeGreaterThan(30);
    const problems = [];
    for (const p of pages) {
      const html = readFileSync(p, 'utf8');
      for (const m of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
        const href = m[1].replace(/&amp;/g, '&');
        if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) continue;
        const path = href.split(/[#?]/)[0];
        if (!path) continue;
        if (/\.md$/i.test(path)) problems.push(`${p}: ${href} is Markdown`);
        const target = resolve(dirname(p), path);
        if (!existsSync(target) || !statSync(target).isFile()) problems.push(`${p}: ${href} not emitted`);
      }
    }
    expect(problems).toEqual([]);
  });
});
