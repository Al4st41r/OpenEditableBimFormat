/**
 * aiCommands.js — run the bundle command language in spec/commands.json in the browser
 * (a port of ifc-tools/src/oebf/commands.py).
 *
 * `store` is { readJson(path), writeJson(path, data), deleteFile(path), listDir(dir) } (a storage adapter will do).
 * Validation, dry runs and rolling back are the caller's job: this module checks the parameters, runs the commands
 * in order through the store and throws on the first bad one.
 */

import CATALOGUE from '../../../spec/commands.json';
import { isNotFound } from './storageAdapter.js';

export const COMMAND_CATALOGUE = CATALOGUE;

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = v => typeof v === 'number' && Number.isFinite(v);

class CommandError extends Error {
  constructor(message) { super(message); this.name = 'CommandError'; }
}

const TYPE_CHECKS = {
  slug: v => typeof v === 'string' && SLUG.test(v),
  string: v => typeof v === 'string',
  boolean: v => typeof v === 'boolean',
  object: isObj,
  points: v => Array.isArray(v) && v.length >= 2
    && v.every(p => Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(isNumber)),
};

function checkParams(cmd, spec, index) {
  const name = cmd.command;
  for (const [key, p] of Object.entries(spec.parameters)) {
    if (p.required && !(key in cmd)) throw new CommandError(`command ${index} (${name}): missing ${key}`);
  }
  for (const key of Object.keys(cmd)) {
    if (key !== 'command' && !(key in spec.parameters)) {
      throw new CommandError(`command ${index} (${name}): unknown parameter ${key}`);
    }
  }
  for (const [key, value] of Object.entries(cmd)) {
    const kind = spec.parameters[key]?.type;
    const ok = kind in TYPE_CHECKS ? TYPE_CHECKS[kind](value) : true;
    if (!ok) throw new CommandError(`command ${index} (${name}): ${key} is not a valid ${kind}`);
  }
}

// ── Store helpers ────────────────────────────────────────────────────────────

async function exists(store, path) {
  try { await store.readJson(path); return true; }
  catch (err) { if (isNotFound(err)) return false; throw err; }
}

async function jsonFiles(store, dir) {
  let entries;
  try { entries = await store.listDir(dir); }
  catch (err) { if (isNotFound(err)) return []; throw err; }
  return (entries ?? []).map(e => (typeof e === 'string' ? e : e?.name))
    .filter(n => typeof n === 'string' && n.endsWith('.json')).sort();
}

// ── The commands ─────────────────────────────────────────────────────────────

async function addPath(store, c) {
  const target = `paths/${c.id}.json`;
  if (await exists(store, target)) throw new CommandError(`path ${c.id} already exists`);
  const pts = c.points.map(p => ({ x: p[0], y: p[1], z: p.length === 3 ? p[2] : 0.0 }));
  const pairs = pts.slice(0, -1).map((a, i) => [a, pts[i + 1]]);
  if (c.closed) pairs.push([pts.at(-1), pts[0]]);
  await store.writeJson(target, {
    $schema: 'oebf://schema/0.1/path', id: c.id, type: 'Path',
    ...('description' in c ? { description: c.description } : {}),
    closed: Boolean(c.closed ?? false),
    segments: pairs.map(([start, end]) => ({ type: 'line', start, end })),
  });
  return `added path ${c.id} (${pairs.length} segment${pairs.length !== 1 ? 's' : ''})`;
}

function firstStorey(node) {
  if (isObj(node)) {
    if (node.type === 'Storey') return node;
    for (const child of node.children ?? []) {
      const found = firstStorey(child);
      if (found) return found;
    }
  }
  return null;
}

/** The children list of a storey (in the model hierarchy) or a group file, and a function that saves it. */
async function parentChildren(store, model, groupId) {
  const walk = node => {
    if (isObj(node)) {
      if (node.id === groupId && Array.isArray(node.children)) return node;
      for (const child of node.children ?? []) {
        if (isObj(child)) { const hit = walk(child); if (hit) return hit; }
      }
    }
    return null;
  };
  const node = walk(model.hierarchy);
  if (node) return { children: node.children, save: () => store.writeJson('model.json', model) };
  const gfile = `groups/${groupId}.json`;
  if (await exists(store, gfile)) {
    const group = await store.readJson(gfile);
    if (!Array.isArray(group.children)) group.children = [];
    return { children: group.children, save: () => store.writeJson(gfile, group) };
  }
  throw new CommandError(`there is no storey or group called ${groupId}`);
}

async function addElement(store, c) {
  for (const [kind, key] of [['paths', 'path_id'], ['profiles', 'profile_id']]) {
    if (!(await exists(store, `${kind}/${c[key]}.json`))) throw new CommandError(`${key} ${c[key]} does not exist`);
  }
  if (await exists(store, `elements/${c.id}.json`)) throw new CommandError(`element ${c.id} already exists`);
  let model = await store.readJson('model.json');
  const parent = c.parent_group_id || firstStorey(model.hierarchy)?.id;
  if (!parent) throw new CommandError('the model has no storey; give parent_group_id');
  const { children, save } = await parentChildren(store, model, parent);
  await store.writeJson(`elements/${c.id}.json`, {
    $schema: 'oebf://schema/0.1/element', id: c.id, type: 'Element', description: c.description,
    ifc_type: c.ifc_type ?? 'IfcWall', path_id: c.path_id, profile_id: c.profile_id,
    sweep_mode: 'perpendicular', cap_start: 'junction', cap_end: 'junction',
    start_offset: 0.0, end_offset: 0.0, parent_group_id: parent,
    ...('properties' in c ? { properties: c.properties } : {}),
  });
  children.push(c.id);
  await save();
  model = await store.readJson('model.json');
  if (!Array.isArray(model.elements)) model.elements = [];
  model.elements.push(c.id);
  await store.writeJson('model.json', model);
  return `added element ${c.id} to ${parent}`;
}

async function setElementProfile(store, c) {
  const f = `elements/${c.element_id}.json`;
  if (!(await exists(store, f))) throw new CommandError(`element ${c.element_id} does not exist`);
  if (!(await exists(store, `profiles/${c.profile_id}.json`))) throw new CommandError(`profile ${c.profile_id} does not exist`);
  const el = await store.readJson(f);
  el.profile_id = c.profile_id;
  await store.writeJson(f, el);
  return `${c.element_id} now uses ${c.profile_id}`;
}

async function removeElement(store, c) {
  const f = `elements/${c.element_id}.json`;
  if (!(await exists(store, f))) throw new CommandError(`element ${c.element_id} does not exist`);
  await store.deleteFile(f);
  const model = await store.readJson('model.json');
  model.elements = (model.elements ?? []).filter(e => e !== c.element_id);
  const strip = node => {
    if (isObj(node) && Array.isArray(node.children)) {
      node.children = node.children.filter(ch => ch !== c.element_id);
      for (const ch of node.children) strip(ch);
    }
  };
  strip(model.hierarchy);
  await store.writeJson('model.json', model);
  for (const name of await jsonFiles(store, 'groups')) {
    const path = `groups/${name}`;
    const group = await store.readJson(path);
    if ((group.children ?? []).includes(c.element_id)) {
      group.children = group.children.filter(ch => ch !== c.element_id);
      await store.writeJson(path, group);
    }
  }
  return `removed element ${c.element_id}`;
}

const HANDLERS = {
  add_path: addPath, add_element: addElement,
  set_element_profile: setElementProfile, remove_element: removeElement,
};

/**
 * Run commands ({ command: 'add_path', ... }) in order through `store`. Accepts an array or { commands: [...] }.
 * Returns { messages } (one line per command). Throws an Error on the first bad command; earlier commands have
 * already written, so the caller rolls back.
 */
export async function applyCommands(store, commands) {
  const list = isObj(commands) ? commands.commands : commands;
  if (!Array.isArray(list) || !list.length) {
    throw new CommandError('expected {"commands": [...]} with at least one command');
  }
  const cat = COMMAND_CATALOGUE.commands;
  list.forEach((cmd, i) => {
    if (!isObj(cmd) || !Object.prototype.hasOwnProperty.call(cat, cmd.command)) {
      const shown = isObj(cmd) ? `'${cmd.command}'` : JSON.stringify(cmd);
      throw new CommandError(`command ${i + 1}: unknown command ${shown} (known: ${Object.keys(cat).join(', ')})`);
    }
    checkParams(cmd, cat[cmd.command], i + 1);
  });
  const messages = [];
  for (let i = 0; i < list.length; i++) {
    const cmd = list[i];
    try {
      messages.push(await HANDLERS[cmd.command](store, cmd));
    } catch (err) {
      if (err instanceof CommandError) throw new CommandError(`command ${i + 1} (${cmd.command}): ${err.message}`);
      throw err;
    }
  }
  return { messages };
}
