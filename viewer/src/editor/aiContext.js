/**
 * aiContext.js — builds the system prompt for the in-editor Claude agent.
 *
 * Pure helpers plus a reader-based builder. A "reader" is any storage adapter (storageAdapter.js) or staging store:
 * it needs readJson, readRaw and listDir. The prompt is deterministic (entities sorted by path) so that prompt
 * caching works between turns.
 */

import { isNotFound } from './storageAdapter.js';

/** Folders that hold one JSON entity per file. */
export const ENTITY_DIRS = [
  'paths', 'profiles', 'symbols', 'groups', 'elements', 'slabs',
  'junctions', 'arrays', 'grids', 'openings', 'objects', 'details', 'spaces',
];

/** Headings (matched case-insensitively against the heading text) of the guide sections that define the format. */
const KEEP_HEADINGS = [
  /entity quick reference/, /bundle layout/, /\bid rules\b/, /schema declaration/, /^coordinates\b/,
  /winding convention/, /registration in model\.json/, /^commands\b/, /^validation\b/,
];

/** A kept section longer than this many lines is cut to its first lines. */
const MAX_SECTION_LINES = 60;

/**
 * Lines in a kept section are not cut by default. The long lines are the notes under the quick reference and the
 * command and validation rules (#246): cut to 200 characters they lost the rule each one states, and keeping them
 * whole costs about 2,000 tokens that later turns read from the prompt cache. `maxLineChars` cuts them for comparison.
 */
const MAX_LINE_CHARS = Infinity;

/**
 * A compact version of OEBF-GUIDE.md: the title, the sections that define the format, and a one-line list of the
 * sections left out. Sections are split on level-2 headings; level-3 headings belong to their parent section.
 *
 * @param {string} markdown
 * @param {{ maxLineChars?: number }} [opts] - cut longer lines to their first characters (default: no cut)
 * @returns {string}
 */
export function condenseGuide(markdown, { maxLineChars = MAX_LINE_CHARS } = {}) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];   // { heading, lines }
  let current = { heading: null, lines: [] };
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && /^##\s+(.*\S)\s*$/.exec(line);
    if (m && !line.startsWith('###')) {
      sections.push(current);
      current = { heading: m[1], lines: [line] };
    } else current.lines.push(line);
  }
  sections.push(current);

  const out = [];
  const dropped = [];
  for (const s of sections) {
    if (s.heading === null) {
      const title = s.lines.find((l) => /^#\s/.test(l));
      if (title) out.push(title);
      continue;
    }
    if (KEEP_HEADINGS.some((re) => re.test(s.heading.toLowerCase()))) {
      let body = s.lines.map((l) => (l.length > maxLineChars ? `${l.slice(0, maxLineChars - 3).trimEnd()}...` : l));
      while (body.length && /^(---|\s*)$/.test(body.at(-1))) body = body.slice(0, -1);
      if (body.length > MAX_SECTION_LINES) body = [...body.slice(0, MAX_SECTION_LINES), '[...cut; read OEBF-GUIDE.md for the rest]'];
      out.push('', ...body);
    } else dropped.push(s.heading);
  }
  if (dropped.length) {
    out.push('', `Not included here: ${dropped.join('; ')}; read OEBF-GUIDE.md with read_entity for these.`);
  }
  return out.join('\n').trim();
}

/**
 * A conservative token estimate for JSON-heavy English text: 3.5 characters per token (ordinary English is nearer
 * 4, JSON with short keys and numbers is nearer 3).
 */
export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 3.5);
}

/**
 * Every `*.json` in the entity folders, with its type and a description cut to 60 characters. Missing folders are
 * skipped. Sorted by path.
 *
 * @returns {Promise<{path: string, id: string, type: string, description: string}[]>}
 */
export async function listBundleEntities(reader) {
  const out = [];
  for (const dir of ENTITY_DIRS) {
    let names;
    try { names = await reader.listDir(dir); }
    catch (err) { if (isNotFound(err)) continue; throw err; }
    for (const entry of names ?? []) {
      const name = typeof entry === 'string' ? entry : entry?.name;
      if (!name || !name.endsWith('.json')) continue;
      const path = `${dir}/${name}`;
      let data = null;
      try { data = await reader.readJson(path); }
      catch (err) { if (!isNotFound(err) && !(err instanceof SyntaxError)) throw err; }
      const description = String(data?.description ?? '');
      out.push({
        path,
        id: data?.id ?? name.slice(0, -'.json'.length),
        type: data?.type ?? '?',
        description: description.length > 60 ? `${description.slice(0, 57)}...` : description,
      });
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const ROLE = `You are an assistant that edits an OEBF (Open Editable BIM Format) bundle open in the OEBF editor, through tools.
- Read before you write: use list_entities and read_entity to see the current files before changing them.
- Write whole entities: write_entity takes the complete JSON file, not a patch.
- Every write is validated against spec/schema and the bundle cross-references. A write that fails is not staged, and the error says why.
- Nothing is saved until the user confirms the diff of your changes.
- To add or remove elements use apply with the command language where it fits: it keeps model.json in step.
- Register every new entity in model.json (write_entity does not do this for you).
- Units are metres; the coordinate system is right-handed, Z up.
- Keep answers short and say what changed.`;

/**
 * The system prompt. Deterministic for the same inputs.
 *
 * @param {{ guide: string, manifest: object, entities: {path:string,type:string,description:string}[],
 *           focus?: {path:string, data:any}[] }} parts
 */
export function buildSystemPrompt({ guide, manifest, entities, focus = [] }) {
  const sorted = [...(entities ?? [])].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const parts = [
    ROLE,
    `# Format guide (condensed)\n\n${condenseGuide(guide)}`,
    `# Manifest\n\n${JSON.stringify(manifest ?? {})}`,
    `# Entities (path  type  description)\n\n${sorted.map((e) => `${e.path}  ${e.type}  ${e.description ?? ''}`.trimEnd()).join('\n') || '(none)'}`,
  ];
  if (focus.length) {
    parts.push(`# Focused entities\n\nThe user has these selected.\n\n${focus.map((f) => `${f.path}\n${JSON.stringify(f.data)}`).join('\n\n')}`);
  }
  return parts.join('\n\n');
}

/**
 * Read the guide, manifest, entity list and focus entities from a bundle, and build the prompt.
 *
 * @param {object} reader
 * @param {{ guideFallback?: string, focusPaths?: string[] }} [opts]
 * @returns {Promise<{ system: string, tokens: number }>}
 */
export async function buildContext(reader, { guideFallback = '', focusPaths = [] } = {}) {
  let guide = guideFallback;
  try { guide = await reader.readRaw('OEBF-GUIDE.md'); }
  catch (err) { if (!isNotFound(err)) throw err; }
  let manifest = {};
  try { manifest = await reader.readJson('manifest.json'); }
  catch (err) { if (!isNotFound(err)) throw err; }
  const entities = await listBundleEntities(reader);
  const focus = [];
  for (const path of focusPaths) {
    try { focus.push({ path, data: await reader.readJson(path) }); }
    catch (err) { if (!isNotFound(err)) throw err; }
  }
  const system = buildSystemPrompt({ guide, manifest, entities, focus });
  return { system, tokens: estimateTokens(system) };
}
