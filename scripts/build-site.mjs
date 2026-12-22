#!/usr/bin/env node
/**
 * build-site.mjs — Build the GitHub Pages specification site from spec/ and docs/.
 *
 * Usage: node scripts/build-site.mjs [outDir]      (default _site/)
 *
 * Output: index, getting started, the editing guide, an entity reference generated from
 * spec/schema/*.schema.json, one page per top-level docs/*.md and docs/decisions/*.md, the
 * schemas at stable URLs (schema/<version>/<name>[.schema.json]), a SchemaStore-style catalogue
 * and llms.txt. Markdown is rendered with `marked`, resolved from viewer/node_modules.
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, rmSync, existsSync } from 'fs';
import { resolve, dirname, join, relative, posix } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] || join(root, '_site'));
const require = createRequire(join(root, 'viewer', 'package.json'));
const { Marked } = require('marked');

const SITE = 'https://al4st41r.github.io/OpenEditableBimFormat/';
const REPO = 'https://github.com/Al4st41r/OpenEditableBimFormat';
const BLOB = `${REPO}/blob/main/`;
const APP = 'https://architools.drawingtable.net/oebf/';
const LICENCE = 'Code and JSON schemas: Apache-2.0. Specification text and documentation: CC BY 4.0.';

// Bundle folder for each schema, from the entity table in the guide and docs/bundle-layout.md.
// fileMatch globs follow the bundle layout; a schema with no clear folder is left out of the catalogue.
const BUNDLE = '**/*.oebf/';
const FILE_MATCH = {
  path: [`${BUNDLE}paths/path-*.json`],
  profile: [`${BUNDLE}profiles/profile-*.json`],
  element: [`${BUNDLE}elements/element-*.json`],
  object: [`${BUNDLE}objects/object-*.json`],
  opening: [`${BUNDLE}openings/opening-*.json`],
  space: [`${BUNDLE}spaces/space-*.json`],
  junction: [`${BUNDLE}junctions/junction-*.json`, `!${BUNDLE}junctions/junction-*-geometry.json`],
  'junction-geometry': [`${BUNDLE}junctions/junction-*-geometry.json`],
  array: [`${BUNDLE}arrays/array-*.json`],
  symbol: [`${BUNDLE}symbols/symbol-*.json`],
  group: [`${BUNDLE}groups/group-*.json`],
  slab: [`${BUNDLE}slabs/slab-*.json`],
  grid: [`${BUNDLE}grids/grid-*.json`],
  detail: [`${BUNDLE}details/detail-*.json`],
  materials: [`${BUNDLE}materials/library.json`],
  manifest: [`${BUNDLE}manifest.json`],
  model: [`${BUNDLE}model.json`],
  'ifc-mapping': [`${BUNDLE}ifc/mapping.json`],
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slug = (s) => String(s).toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

function write(rel, data) {
  const p = join(out, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
}
function copy(srcRel, destRel) {
  const p = join(out, destRel);
  mkdirSync(dirname(p), { recursive: true });
  copyFileSync(join(root, srcRel), p);
}

// ---- Page registry: repo source path -> published page (for link rewriting) ------------------

const published = new Map(); // repo-relative .md path -> site-relative .html path

const docFiles = readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).sort()
  .map((f) => `docs/${f}`);
const decisionFiles = readdirSync(join(root, 'docs/decisions')).filter((f) => f.endsWith('.md')).sort()
  .map((f) => `docs/decisions/${f}`);
for (const f of [...docFiles, ...decisionFiles]) published.set(f, f.replace(/\.md$/, '.html'));
published.set('spec/OEBF-GUIDE-template.md', 'guide.html');
published.set('docs/getting-started.md', 'getting-started.html');
if (!docFiles.includes('docs/getting-started.md')) docFiles.push('docs/getting-started.md');
published.set('README.md', null); // README stays on GitHub

// ---- Markdown ---------------------------------------------------------------------------------

function makeMarked(srcRel, pageRel) {
  const srcDir = posix.dirname(srcRel);
  const toRelative = (target) => posix.relative(posix.dirname(pageRel), target) || posix.basename(target);

  function rewrite(href) {
    if (!href || /^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href)) return href;
    const [pathPart, ...rest] = href.split(/(?=[#?])/);
    const tail = rest.join('');
    // A guide is copied into each bundle, so its links are relative to the repo root.
    const candidates = [posix.normalize(posix.join(srcDir, pathPart))];
    if (srcRel.startsWith('spec/')) candidates.push(posix.normalize(pathPart));
    const target = candidates.find((c) => existsSync(join(root, c))) ?? candidates[0];
    if (published.get(target)) return toRelative(published.get(target)) + tail;
    if (target.startsWith('docs/assets/') && existsSync(join(root, target))) {
      assets.add(target);
      return toRelative(target) + tail;
    }
    return BLOB + target + tail;
  }

  return new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens);
        return `<h${depth} id="${slug(text)}">${text}</h${depth}>\n`;
      },
    },
    walkTokens(token) {
      if (token.type === 'link' || token.type === 'image') token.href = rewrite(token.href);
    },
  });
}

const assets = new Set();

function renderMarkdown(src, srcRel, pageRel) {
  return makeMarked(srcRel, pageRel).parse(src);
}

function firstHeading(md, fallback) {
  const m = md.match(/^#\s+(.+)$/m);
  return m ? m[1].replace(/[`*_]/g, '').trim() : fallback;
}

// ---- Page template ----------------------------------------------------------------------------

function page({ rel, title, body, description }) {
  const base = posix.relative(posix.dirname(rel), '.') || '.';
  const href = (p) => `${base}/${p}`;
  const nav = [
    ['Getting started', 'getting-started.html'],
    ['Guide', 'guide.html'],
    ['Entities', 'entities.html'],
    ['Documentation', 'index.html#documentation'],
    ['Schemas', 'index.html#schemas'],
  ].map(([t, p]) => `<a href="${href(p)}">${t}</a>`).join('\n      ');
  const html = `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}${rel === 'index.html' ? '' : ' | OEBF'}</title>
${description ? `<meta name="description" content="${esc(description)}">\n` : ''}<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;600;700&amp;display=swap">
<link rel="stylesheet" href="${href('site.css')}">
</head>
<body>
<header class="site-header">
  <div class="wrap">
    <a class="brand" href="${href('index.html')}">OEBF</a>
    <nav>
      ${nav}
      <a href="${APP}">Live apps</a>
      <a href="${REPO}">GitHub</a>
    </nav>
  </div>
</header>
<main class="wrap">
${body}
</main>
<footer class="site-footer">
  <div class="wrap"><p>${LICENCE}</p></div>
</footer>
</body>
</html>
`;
  write(rel, html);
}

const CSS = `:root { --ink: #222; --muted: #666; --line: #d8d8d8; --accent: #2a6f97; --bg: #fff; --code: #f4f5f6; }
* { box-sizing: border-box; }
body { margin: 0; font: 400 17px/1.55 Barlow, system-ui, sans-serif; color: var(--ink); background: var(--bg); }
.wrap { max-width: 62rem; margin: 0 auto; padding: 0 1.25rem; }
.site-header { border-bottom: 1px solid var(--line); }
.site-header .wrap { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 1.5rem; padding-top: 0.8rem; padding-bottom: 0.8rem; }
.brand { font-weight: 700; font-size: 1.3rem; color: var(--ink); text-decoration: none; }
nav { display: flex; flex-wrap: wrap; gap: 0.25rem 1.1rem; }
nav a { color: var(--ink); text-decoration: none; }
nav a:hover, a:hover { text-decoration: underline; }
a { color: var(--accent); }
main { padding-top: 1.5rem; padding-bottom: 3rem; }
h1, h2, h3, h4 { line-height: 1.25; font-weight: 700; }
h1 { font-size: 2rem; margin-top: 0.5rem; }
h2 { font-size: 1.5rem; margin-top: 2.2rem; border-bottom: 1px solid var(--line); padding-bottom: 0.2rem; }
h3 { font-size: 1.2rem; margin-top: 1.6rem; }
code, pre { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.88em; }
code { background: var(--code); padding: 0.1em 0.3em; border-radius: 3px; }
pre { background: var(--code); padding: 0.8rem 1rem; overflow-x: auto; border-radius: 4px; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: 0.95rem; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--line); padding: 0.35rem 0.6rem; text-align: left; vertical-align: top; }
th { background: var(--code); }
img { max-width: 100%; }
blockquote { margin-left: 0; padding-left: 1rem; border-left: 3px solid var(--line); color: var(--muted); }
.muted { color: var(--muted); }
.lead { font-size: 1.25rem; color: var(--muted); }
.cols { columns: 2 16rem; column-gap: 2rem; }
.cols ul { margin-top: 0; }
.site-footer { border-top: 1px solid var(--line); color: var(--muted); font-size: 0.9rem; }
`;

// ---- Schemas ----------------------------------------------------------------------------------

const schemaDir = join(root, 'spec/schema');
const schemaFiles = readdirSync(schemaDir).filter((f) => f.endsWith('.schema.json')).sort();
const schemas = schemaFiles.map((file) => {
  const text = readFileSync(join(schemaDir, file));
  const json = JSON.parse(text.toString('utf8'));
  const name = file.replace(/\.schema\.json$/, '');
  const version = /\/schema\/([^/]+)\/[^/]+$/.exec(json.$id || '')?.[1];
  if (json.$id !== `${SITE}schema/${version}/${file}`) throw new Error(`${file}: $id "${json.$id}" does not match ${SITE}schema/<version>/${file}`);
  return { file, name, json, version };
});
const schemaUrl = (s) => s.json.$id;

function emitSchemas() {
  for (const s of schemas) {
    copy(`spec/schema/${s.file}`, `schema/${s.version}/${s.file}`);
    copy(`spec/schema/${s.file}`, `schema/${s.version}/${s.name}`);
  }
  copy('spec/commands.json', 'spec/commands.json');
  copy('spec/validation-codes.json', 'spec/validation-codes.json');
  const catalog = {
    $schema: 'https://json.schemastore.org/schema-catalog.json',
    version: 1,
    schemas: schemas.filter((s) => FILE_MATCH[s.name]).map((s) => ({
      name: s.json.title || `OEBF ${s.name}`,
      description: s.json.description || `${s.json.title || s.name} (OEBF schema ${s.version})`,
      fileMatch: FILE_MATCH[s.name],
      url: schemaUrl(s),
    })),
  };
  write('schema/catalog.json', JSON.stringify(catalog, null, 2) + '\n');
}

// Type description and table rows for the entity reference.
function typeText(def, page) {
  if (!def || typeof def !== 'object') return '';
  if (def.$ref) {
    const name = def.$ref.replace(/^#\/(definitions|\$defs)\//, '');
    return `<a href="#def-${esc(slug(name))}">${esc(name)}</a>`;
  }
  const alts = def.oneOf || def.anyOf;
  if (alts) return 'one of: ' + alts.map((a) => typeText(a, page) || 'any').join(' | ');
  if ('const' in def) return `<code>${esc(JSON.stringify(def.const))}</code>`;
  let t = Array.isArray(def.type) ? def.type.join(' | ') : (def.type || '');
  if (def.type === 'array' || (Array.isArray(def.type) && def.type.includes('array'))) {
    const item = def.items ? (Array.isArray(def.items) ? def.items.map((i) => typeText(i, page)).join(', ') : typeText(def.items, page)) : '';
    t = item ? `array of ${item}` : 'array';
  }
  if (def.enum) t += (t ? ' ' : '') + 'enum: ' + def.enum.map((v) => `<code>${esc(JSON.stringify(v))}</code>`).join(', ');
  const bits = [];
  if (def.format) bits.push(`format ${esc(def.format)}`);
  if (def.pattern) bits.push(`pattern <code>${esc(def.pattern)}</code>`);
  for (const k of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems', 'minLength', 'maxLength']) {
    if (def[k] !== undefined) bits.push(`${k} ${def[k]}`);
  }
  if ('default' in def) bits.push(`default <code>${esc(JSON.stringify(def.default))}</code>`);
  return t + (bits.length ? ` <span class="muted">(${bits.join(', ')})</span>` : '');
}

function rowsFor(def, prefix, rows, requiredOverride) {
  if (!def || typeof def !== 'object') return;
  const props = def.properties || {};
  const required = new Set(def.required || []);
  for (const [name, p] of Object.entries(props)) {
    const full = prefix ? `${prefix}.${name}` : name;
    rows.push({ name: full, type: typeText(p), required: required.has(name), description: p.description || '' });
    descend(p, full, rows);
  }
  for (const key of ['oneOf', 'anyOf']) {
    (def[key] || []).forEach((alt, i) => {
      if (alt.properties) rowsFor(alt, prefix ? `${prefix} (variant ${i + 1})` : `(variant ${i + 1})`, rows);
    });
  }
}
function descend(p, full, rows) {
  if (p.properties) rowsFor(p, full, rows);
  if (p.items && !Array.isArray(p.items) && p.items.properties) rowsFor(p.items, `${full}[]`, rows);
  for (const key of ['oneOf', 'anyOf']) {
    (p[key] || []).forEach((alt, i) => {
      if (alt.properties) rowsFor(alt, `${full} (variant ${i + 1})`, rows);
    });
  }
}

function table(rows) {
  if (!rows.length) return '<p>No named properties.</p>\n';
  return `<table>
<thead><tr><th>Property</th><th>Type</th><th>Required</th><th>Description</th></tr></thead>
<tbody>
${rows.map((r) => `<tr><td><code>${esc(r.name)}</code></td><td>${r.type}</td><td>${r.required ? 'yes' : 'no'}</td><td>${inlineMd(r.description)}</td></tr>`).join('\n')}
</tbody>
</table>
`;
}
const inlineMd = (s) => (s ? new Marked().parseInline(esc(s).replace(/&quot;/g, '"').replace(/&gt;/g, '>')) : '');

function emitEntityPages() {
  for (const s of schemas) {
    const j = s.json;
    const rows = [];
    rowsFor(j, '', rows);
    let body = `<p><a href="../entities.html">Entity reference</a></p>\n<h1>${esc(j.title || s.name)}</h1>\n`;
    if (j.description) body += `<p class="lead">${inlineMd(j.description)}</p>\n`;
    body += `<p><code>$id</code>: <a href="../schema/${s.version}/${s.file}"><code>${esc(j.$id)}</code></a></p>\n`;
    if (FILE_MATCH[s.name]) body += `<p>Bundle files: ${FILE_MATCH[s.name].filter((g) => !g.startsWith('!')).map((g) => `<code>${esc(g.replace(BUNDLE, ''))}</code>`).join(', ')}</p>\n`;
    body += `<h2 id="properties">Properties</h2>\n${table(rows)}`;
    const alts = j.oneOf || j.anyOf;
    if (alts) body += `<p>The schema also allows alternatives at the top level; see the <a href="../schema/${s.version}/${s.file}">raw schema</a>.</p>\n`;
    const defs = j.definitions || j.$defs || {};
    const names = Object.keys(defs);
    if (names.length) {
      body += `<h2 id="definitions">Definitions</h2>\n`;
      for (const n of names) {
        const d = defs[n];
        const dr = [];
        rowsFor(d, '', dr);
        body += `<h3 id="def-${esc(slug(n))}"><code>${esc(n)}</code></h3>\n`;
        if (d.description) body += `<p>${inlineMd(d.description)}</p>\n`;
        body += `<p>Type: ${typeText(d) || 'any'}</p>\n`;
        if (dr.length) body += table(dr);
        else if (d.items && d.items.properties) { const ir = []; rowsFor(d.items, '[]', ir); body += table(ir); }
      }
    }
    page({ rel: `entities/${s.name}.html`, title: j.title || s.name, body, description: j.description });
  }
  const list = schemas.map((s) => `<tr><td><a href="entities/${s.name}.html">${esc(s.json.title || s.name)}</a></td><td><code>${esc(s.json.$id)}</code></td><td>${inlineMd((s.json.description || '').split(/(?<=\.)\s/)[0])}</td></tr>`).join('\n');
  page({
    rel: 'entities.html', title: 'Entity reference',
    body: `<h1>Entity reference</h1>
<p class="lead">Generated from the JSON schemas in <code>spec/schema/</code>. For worked examples and editing rules, read the <a href="guide.html">guide</a>.</p>
<table><thead><tr><th>Entity</th><th>Schema <code>$id</code></th><th>Summary</th></tr></thead><tbody>
${list}
</tbody></table>`,
  });
}

// ---- Markdown pages ---------------------------------------------------------------------------

function emitMarkdownPage(srcRel, destRel, { stripComment = false, title } = {}) {
  let md = read(srcRel);
  if (stripComment) md = md.replace(/^\s*<!--[\s\S]*?-->\s*/, '');
  const t = title || firstHeading(md, posix.basename(srcRel, '.md'));
  const body = renderMarkdown(md, srcRel, destRel);
  page({ rel: destRel, title: t, body: `<article>\n${body}</article>` });
  return t;
}

// ---- Main -------------------------------------------------------------------------------------

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

write('site.css', CSS);
write('.nojekyll', '');
emitSchemas();
emitEntityPages();

const titles = new Map();
titles.set('guide', emitMarkdownPage('spec/OEBF-GUIDE-template.md', 'guide.html', { stripComment: true }));
for (const f of [...docFiles, ...decisionFiles]) titles.set(f, emitMarkdownPage(f, published.get(f)));
for (const a of assets) copy(a, a);
copy('llms.txt', 'llms.txt');

const li = (items) => `<ul>\n${items.join('\n')}\n</ul>`;
const docList = li(docFiles.filter((f) => f !== 'docs/getting-started.md')
  .map((f) => `<li><a href="${published.get(f)}">${esc(titles.get(f))}</a></li>`));
const decisionList = li(decisionFiles.map((f) => `<li><a href="${published.get(f)}">${esc(titles.get(f))}</a></li>`));
const schemaList = li(schemas.map((s) => `<li><a href="entities/${s.name}.html">${esc(s.name)}</a>: <a href="schema/${s.version}/${s.file}"><code>${esc(schemaUrl(s))}</code></a></li>`));

page({
  rel: 'index.html', title: 'Open Editable BIM Format',
  description: 'A path-first building model format that people and language models can read and edit.',
  body: `<h1>Open Editable BIM Format</h1>
<p class="lead">Open Editable BIM Format: a path-first building model format that people and language models can read and edit.</p>
<ul>
<li><a href="getting-started.html">Getting started</a>: open an example, validate a bundle, set up schema checking in your editor.</li>
<li><a href="guide.html">Editing guide</a>: the rules for writing and changing a bundle, with worked examples.</li>
<li><a href="entities.html">Entity reference</a>: every entity and property, generated from the schemas.</li>
<li><a href="${APP}">Live apps</a>: viewer, model editor and detail workspace in the browser.</li>
<li><a href="${REPO}">GitHub repository</a>: source, issues and examples.</li>
<li><a href="llms.txt">llms.txt</a>: an index for language-model tools.</li>
</ul>
<h2 id="documentation">Documentation</h2>
<div class="cols">
${docList}
</div>
<h3>Design decisions</h3>
${decisionList}
<h2 id="schemas">Schemas</h2>
<p>Each schema's <code>$id</code> is its URL on this site, for example <code>${SITE}schema/0.1/element.schema.json</code>. The same file is also served without the <code>.schema.json</code> suffix. Bundles that use the older <code>oebf://schema/0.1/&lt;name&gt;</code> form remain valid. The catalogue for editors is <a href="schema/catalog.json"><code>schema/catalog.json</code></a>. The command vocabulary and problem codes are <a href="spec/commands.json"><code>spec/commands.json</code></a> and <a href="spec/validation-codes.json"><code>spec/validation-codes.json</code></a>.</p>
${schemaList}`,
});

console.log(`Site written to ${relative(process.cwd(), out) || '.'}: ${schemas.length} schemas, ${docFiles.length + decisionFiles.length} documents.`);
