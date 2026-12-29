/**
 * assemblyModel.js — pure helpers for showing, creating, editing and dissolving assembly groups in the editor (#357).
 *
 * An assembly is a Group file that stands for an IFC element made of parts (#324,
 * docs/plans/2026-12-19-ifc-assemblies.md). `groups` is always a Map id -> group doc, in model.json `groups` order.
 * Nothing here changes its inputs: the `with…` functions return new docs, only for the group files that differ.
 * No DOM, so it is unit-testable.
 */
import { isGroupFamily } from '../ifc/ifcGroups.js';
import { isContainerIfcType } from '../ifc/ifcSpatial.js';

const SCHEMA = 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/group.schema.json';

const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const childrenOf = (doc) => (Array.isArray(doc?.children) ? doc.children : []);
const unique = (list) => [...new Set(list)];

/** True for a Group that is an assembly: not a storey, IFC group or system, site, building or facility. */
export function isAssembly(doc, containerIds = new Set()) {
  return doc?.type === 'Group' && doc.ifc_type !== 'IfcBuildingStorey' && !isGroupFamily(doc.ifc_type)
    && !isContainerIfcType(doc.ifc_type) && !containerIds.has(doc.id);
}

/** Only the assemblies of `groups`, in order. */
export function assembliesOf(groups, containerIds) {
  return new Map([...groups].filter(([, doc]) => isAssembly(doc, containerIds)));
}

/** child id -> id of the first assembly listing it. */
function parentIndex(assemblies) {
  const index = new Map();
  for (const [gid, doc] of assemblies) {
    for (const child of childrenOf(doc)) if (child !== gid && !index.has(child)) index.set(child, gid);
  }
  return index;
}

/** The id of the first assembly listing `id`, or null. */
export function parentAssembly(assemblies, id) {
  for (const [gid, doc] of assemblies) if (gid !== id && childrenOf(doc).includes(id)) return gid;
  return null;
}

/**
 * The assemblies as trees. A child belongs to the first group that lists it; every id appears once.
 * @returns {{ id: string, children: { id: string, assembly: boolean, children?: object[] }[] }[]}
 */
export function assemblyTree(assemblies) {
  const parents = parentIndex(assemblies);
  const seen = new Set();
  const childNodes = (gid) => {
    const out = [];
    for (const id of childrenOf(assemblies.get(gid))) {
      if (parents.get(id) !== gid || seen.has(id)) continue;
      seen.add(id);
      out.push(assemblies.has(id) ? { id, assembly: true, children: childNodes(id) } : { id, assembly: false });
    }
    return out;
  };
  const roots = [];
  const addRoot = (id) => { seen.add(id); roots.push({ id, children: childNodes(id) }); };
  for (const id of assemblies.keys()) if (!parents.has(id)) addRoot(id);
  // What is left is in a cycle or below one: climb until an id repeats (it is in the cycle) and root the tree there.
  for (let id of assemblies.keys()) {
    if (seen.has(id)) continue;
    const path = new Set();
    while (!path.has(id)) { path.add(id); id = parents.get(id); }
    addRoot(id);
  }
  return roots;
}

/** `id` and every id below it through `groups`' children, depth first; cycle-safe. */
function descendants(groups, id) {
  const out = new Set();
  const stack = [id];
  while (stack.length) {
    const next = stack.pop();
    if (out.has(next)) continue;
    out.add(next);
    const children = childrenOf(groups.get(next));
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}

/** Ids of all the parts (not assemblies) of assembly `id`, however deeply nested. */
export function leafParts(assemblies, id) {
  return [...descendants(assemblies, id)].filter((part) => part !== id && !assemblies.has(part));
}

/** Why an assembly cannot be made of `ids`, or null when it can. */
export function createProblem(assemblies, ids) {
  const list = [...ids];
  if (!list.length) return 'Select the parts for the assembly first.';
  const parents = parentIndex(assemblies);
  if (new Set(list.map((id) => parents.get(id) ?? null)).size > 1) {
    return 'The selected parts must all be in the same assembly, or all be in none.';
  }
  return null;
}

/** Why `ids` cannot be added to assembly `groupId`, or null when they can. */
export function addProblem(assemblies, groupId, ids) {
  const list = [...ids];
  if (list.includes(groupId)) return 'An assembly cannot be added to itself.';
  if (list.some((id) => assemblies.has(id) && descendants(assemblies, id).has(groupId))) {
    return 'An assembly cannot be added to one nested inside it.';
  }
  const present = new Set(childrenOf(assemblies.get(groupId)));
  if (list.every((id) => present.has(id))) return 'There is nothing to add: the assembly already holds these parts.';
  return null;
}

/** A new assembly Group doc. */
export function newAssembly({ id, name, ifcType, predefinedType, storeyId, children = [] }) {
  const doc = { $schema: SCHEMA, id, type: 'Group', description: name, ifc_type: ifcType, name };
  if (predefinedType) doc.ifc_predefined_type = predefinedType;
  if (storeyId) doc.parent_group_id = storeyId;
  return { ...doc, children: [...children], properties: {} };
}

/** A free `group-<name>[-n]` id. */
export function nextAssemblyId(existingIds, name) {
  const base = `group-${slug(name) || 'assembly'}`;
  const taken = new Set(existingIds ?? []);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** `order` with assembly `childId`, and those nested in it, moved after `parentId` where they came before it. */
function nestAfter(order, groups, parentId, childId) {
  const at = order.indexOf(parentId);
  if (at < 0) return order;
  const nested = descendants(groups, childId);
  nested.delete(parentId);
  const early = order.slice(0, at).filter((id) => nested.has(id));
  const moved = new Set(early);
  const out = order.filter((id) => !moved.has(id));
  out.splice(out.indexOf(parentId) + 1, 0, ...early);
  return out;
}

/** A changed Map of the docs that list any of `ids` and pass `match`, with those ids taken out. */
function unlisted(groups, ids, match = () => true) {
  const gone = new Set(ids);
  const changed = new Map();
  for (const [gid, doc] of groups) {
    if (!match(doc, gid) || !childrenOf(doc).some((c) => gone.has(c))) continue;
    changed.set(gid, { ...doc, children: doc.children.filter((c) => !gone.has(c)) });
  }
  return changed;
}

/**
 * Add the new assembly `doc`. When its children share a parent assembly, it takes their place there.
 * @returns {{ model: object, changed: Map<string, object> }} `changed`: every group file to write
 */
export function withAssemblyCreated(model, groups, doc) {
  const assemblies = assembliesOf(groups);
  assemblies.delete(doc.id);
  const parents = parentIndex(assemblies);
  const children = childrenOf(doc);
  const shared = unique(children.map((id) => parents.get(id) ?? null));
  const parentId = shared.length === 1 ? shared[0] : null;
  const changed = new Map([[doc.id, doc]]);
  if (parentId) {
    const taken = new Set(children);
    const old = groups.get(parentId).children;
    const first = old.findIndex((c) => taken.has(c));
    const kept = old.filter((c) => !taken.has(c) && c !== doc.id);
    kept.splice(old.slice(0, first).filter((c) => !taken.has(c) && c !== doc.id).length, 0, doc.id);
    changed.set(parentId, { ...groups.get(parentId), children: kept });
  }
  let order = (model.groups ?? []).filter((id) => id !== doc.id);
  const childAt = order.findIndex((id) => children.includes(id));
  order.splice(childAt < 0 ? order.length : childAt, 0, doc.id);
  if (parentId) order = nestAfter(order, new Map([...groups, ...changed]), parentId, doc.id);
  return { model: { ...model, groups: order }, changed };
}

/** Move `ids` into assembly `groupId`, out of any other assembly (check addProblem first). */
export function withPartsAdded(model, groups, groupId, ids) {
  const target = groups.get(groupId);
  const moved = unique(ids).filter((id) => id !== groupId);
  if (!target) return { model, changed: new Map() };
  const changed = unlisted(groups, moved, (doc, gid) => gid !== groupId && isAssembly(doc));
  const present = new Set(childrenOf(target));
  const added = moved.filter((id) => !present.has(id));
  if (added.length) changed.set(groupId, { ...target, children: [...childrenOf(target), ...added] });
  const merged = new Map([...groups, ...changed]);
  let order = [...(model.groups ?? [])];
  for (const id of moved) if (isAssembly(groups.get(id))) order = nestAfter(order, merged, groupId, id);
  return { model: { ...model, groups: order }, changed };
}

/** Take `id` out of every assembly listing it (IFC groups keep it). */
export function withPartRemoved(groups, id) {
  return unlisted(groups, [id], (doc) => isAssembly(doc));
}

/** Take `id` out of every group listing it, IFC groups included: for a deleted entity. */
export function withIdUnlisted(groups, id) {
  return unlisted(groups, [id]);
}

/** A hierarchy node without `id` among its string children; the same node when it is not there. */
function withoutChild(node, id) {
  if (!Array.isArray(node?.children)) return node;
  const children = node.children.filter((c) => c !== id).map((c) => (typeof c === 'string' ? c : withoutChild(c, id)));
  const same = children.length === node.children.length && children.every((c, i) => c === node.children[i]);
  return same ? node : { ...node, children };
}

/**
 * Remove assembly `id`: its parts take its place in every group listing it. The caller deletes the file.
 * @returns {{ model: object, changed: Map<string, object> }}
 */
export function withAssemblyDissolved(model, groups, id) {
  const parts = childrenOf(groups.get(id));
  const changed = new Map();
  for (const [gid, doc] of groups) {
    if (gid === id || !childrenOf(doc).includes(id)) continue;
    const own = parts.filter((p) => p !== id && p !== gid);
    changed.set(gid, { ...doc, children: unique(doc.children.flatMap((c) => (c === id ? own : [c]))) });
  }
  const out = { ...model, groups: (model.groups ?? []).filter((g) => g !== id) };
  if (model.hierarchy) out.hierarchy = withoutChild(model.hierarchy, id);
  return { model: out, changed };
}

/**
 * A copy of `doc` with one property-panel field set.
 * @param {'name'|'description'|'ifc_type'|'ifc_predefined_type'|'parent_group_id'} key
 * @param {string[]} [allowedPredefined] - for 'ifc_type': the predefined types of the new class
 */
export function withAssemblyField(doc, key, value, allowedPredefined = []) {
  const out = { ...doc };
  if (key === 'name') {
    const name = String(value ?? '').trim();
    if (!name) return out;
    if (!doc.description || doc.description === doc.name) out.description = name;
    out.name = name;
  } else if (key === 'description') {
    out.description = String(value ?? '');
  } else if (key === 'ifc_type') {
    out.ifc_type = value;
    if (!allowedPredefined.includes(out.ifc_predefined_type)) delete out.ifc_predefined_type;
  } else if (key === 'ifc_predefined_type' || key === 'parent_group_id') {
    if (value) out[key] = value; else delete out[key];
  }
  return out;
}
