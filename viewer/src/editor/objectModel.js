/**
 * objectModel.js — pure helpers for placing Objects (a symbol on a wall, alone or in a grid) in the editor.
 *
 * An Object stands at `path_position` metres along its host wall's path, `base_height_m` above it, and may repeat
 * in a grid: `count_along` across the wall's length at `spacing_along_m`, `count_up` rows at `spacing_up_m`.
 * A free-standing Object (#316) has no host: it stands at `position` {x, y, z}, turned `rotation_deg` about Z, and
 * its grid runs along the turned width.
 * No DOM, so it is unit-testable.
 */

export const MAX_INSTANCES = 500;

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const round = (v) => Math.round(v * 1e6) / 1e6;

/** A free `object-<symbol>-<host>[-n]` id. */
export function nextObjectId(existingIds, hostId, symbolId) {
  const base = `object-${slug(symbolId).replace(/^symbol-/, '')}-${slug(hostId).replace(/^element-/, '')}`;
  const taken = new Set(existingIds ?? []);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** How many instances an array makes (1 when there is none). */
export function instanceCount(array) {
  return Math.max(1, array?.count_along ?? 1) * Math.max(1, array?.count_up ?? 1);
}

/** The array as stored: only what differs from one instance, or undefined for a single object. */
export function normaliseArray({ count_along = 1, spacing_along_m = 0, count_up = 1, spacing_up_m = 0 } = {}) {
  const a = { count_along: Math.max(1, Math.floor(count_along)), spacing_along_m: round(Math.max(0, spacing_along_m)), count_up: Math.max(1, Math.floor(count_up)), spacing_up_m: round(Math.max(0, spacing_up_m)) };
  return a.count_along * a.count_up > 1 ? a : undefined;
}

/**
 * Problems with a placement against the host path length; empty when fine. The last instance must stay on the wall.
 * @returns {string[]}
 */
export function placementProblems({ position, array, pathLength }) {
  const out = [];
  const n = instanceCount(array);
  if (n > MAX_INSTANCES) out.push(`${n} instances is too many (most is ${MAX_INSTANCES}). Use fewer, or space them wider.`);
  if (array && array.count_along > 1 && !(array.spacing_along_m > 0)) out.push('Set a spacing along the wall for more than one in a row.');
  if (array && array.count_up > 1 && !(array.spacing_up_m > 0)) out.push('Set a spacing up the wall for more than one row.');
  if (!(position >= 0)) out.push('Position cannot be before the start of the wall.');
  if (pathLength !== undefined && array) {
    const last = position + (array.count_along - 1) * array.spacing_along_m;
    if (last > pathLength + 1e-9) out.push(`The last one is ${round(last - pathLength)} m past the end of the wall.`);
  }
  return out;
}

/**
 * A new Object entity.
 * @param {{ id: string, symbolId: string, symbol: object, hostId: string, pathId: string, parentGroupId: string,
 *   position: number, baseHeight?: number, array?: object }} args
 */
export function newObject({ id, symbolId, symbol, hostId, pathId, parentGroupId, position, baseHeight = 0, array }) {
  const entity = {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json', id, type: 'Object',
    description: (symbol?.description ?? symbolId).split(/[:.]/)[0].trim().slice(0, 80) || symbolId,
    ifc_type: symbol?.ifc_type ?? 'IfcBuildingElementProxy',
    symbol_id: symbolId, host_element_id: hostId, path_id: pathId,
    path_position: round(position), base_height_m: round(baseHeight),
    parameter_overrides: {}, parent_group_id: parentGroupId, properties: {},
  };
  const grid = normaliseArray(array);
  if (grid) entity.array = grid;
  return entity;
}

/** A free `object-<symbol>[-n]` id for a free-standing object. */
export function nextFreeObjectId(existingIds, symbolId) {
  const base = `object-${slug(symbolId).replace(/^symbol-/, '')}`;
  const taken = new Set(existingIds ?? []);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * A new free-standing Object entity (#316): a position instead of a host wall, path and path_position.
 * @param {{ id: string, symbolId: string, symbol: object, parentGroupId: string,
 *   position: { x: number, y: number, z: number }, rotationDeg?: number, array?: object }} args
 */
export function newFreeObject({ id, symbolId, symbol, parentGroupId, position, rotationDeg = 0, array }) {
  const entity = {
    $schema: 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/object.schema.json', id, type: 'Object',
    description: (symbol?.description ?? symbolId).split(/[:.]/)[0].trim().slice(0, 80) || symbolId,
    ifc_type: symbol?.ifc_type ?? 'IfcBuildingElementProxy',
    symbol_id: symbolId,
    position: { x: round(position.x), y: round(position.y), z: round(position.z) },
    parameter_overrides: {}, parent_group_id: parentGroupId, properties: {},
  };
  if (rotationDeg) entity.rotation_deg = round(rotationDeg);
  const grid = normaliseArray(array);
  if (grid) entity.array = grid;
  return entity;
}

/**
 * The fields of a free-standing object in the properties panel: its position, turn and storey (#350).
 * @param {Array<{ id: string, name?: string }>} storeys - the storeys offered
 */
export function freeObjectFieldSpecs(storeys = []) {
  return [
    { key: 'description', label: 'Description', kind: 'text' },
    { key: 'position_x', label: 'X', kind: 'length', hint: 'Centre of the bottom of the symbol, model coordinates' },
    { key: 'position_y', label: 'Y', kind: 'length', hint: 'Centre of the bottom of the symbol, model coordinates' },
    { key: 'position_z', label: 'Z', kind: 'length', hint: 'Height of the bottom of the symbol (absolute, not above a storey)' },
    { key: 'rotation_deg', label: 'Rotation (°)', kind: 'number', hint: 'About Z, anticlockwise seen from above; 0 runs the width along +X' },
    { key: 'parent_group_id', label: 'Storey', kind: 'enum', options: storeys.map((s) => s.id), labels: Object.fromEntries(storeys.map((s) => [s.id, s.name ?? s.id])), hint: 'The position is absolute, so changing the storey does not move the object' },
  ];
}

/** The flat values those fields show. */
export function freeObjectFieldView(object) {
  return {
    description: object?.description ?? '',
    position_x: object?.position?.x ?? 0,
    position_y: object?.position?.y ?? 0,
    position_z: object?.position?.z ?? 0,
    rotation_deg: object?.rotation_deg ?? 0,
    parent_group_id: object?.parent_group_id ?? '',
  };
}

/** A copy of a free-standing object with one field set; a rotation of 0 is left out (the default). */
export function applyFreeObjectField(object, key, value) {
  const axis = { position_x: 'x', position_y: 'y', position_z: 'z' }[key];
  if (axis) {
    const position = { x: object.position?.x ?? 0, y: object.position?.y ?? 0, z: object.position?.z ?? 0 };
    position[axis] = round(value);
    return { ...object, position };
  }
  if (key === 'rotation_deg') {
    const { rotation_deg: _old, ...rest } = object;
    const deg = round(((value % 360) + 360) % 360) % 360;
    return deg ? { ...rest, rotation_deg: deg } : rest;
  }
  return { ...object, [key]: value };
}

/** A copy of a free-standing object moved or turned (#350), rounded as the panel's fields are. */
export function withFreePlacement(object, { position, rotation_deg }) {
  let out = object;
  for (const axis of ['x', 'y', 'z']) out = applyFreeObjectField(out, `position_${axis}`, position[axis]);
  return applyFreeObjectField(out, 'rotation_deg', rotation_deg);
}

const withChild = (node, groupId, id) => {
  if (!node || typeof node !== 'object') return node;
  const children = Array.isArray(node.children) ? node.children.map((c) => withChild(c, groupId, id)) : node.children;
  if (node.id === groupId && Array.isArray(children) && !children.includes(id)) return { ...node, children: [...children, id] };
  return children === node.children ? node : { ...node, children };
};
const withoutChild = (node, id) => {
  if (!node || typeof node !== 'object' || !Array.isArray(node.children)) return node;
  return { ...node, children: node.children.filter((c) => c !== id).map((c) => withoutChild(c, id)) };
};

/** Whether a hierarchy has a node with this id (#350). */
export function hierarchyHasNode(node, id) {
  if (!node || typeof node !== 'object') return false;
  return node.id === id || (Array.isArray(node.children) && node.children.some((c) => hierarchyHasNode(c, id)));
}

const movedTo = (node, groupId, id) => {
  if (!node || typeof node !== 'object') return node;
  const children = Array.isArray(node.children) ? node.children.filter((c) => c !== id).map((c) => movedTo(c, groupId, id)) : node.children;
  if (node.id === groupId) return { ...node, children: [...(children ?? []), id] };
  return Array.isArray(children) ? { ...node, children } : node;
};

/**
 * model.json with the object listed under `groupId` in the hierarchy and nowhere else in it (#350). A group the
 * hierarchy does not hold (a storey kept only in groups/) just loses the old listing: the caller lists it in the file.
 */
export function withObjectReparented(model, id, groupId) {
  return model.hierarchy ? { ...model, hierarchy: movedTo(model.hierarchy, groupId, id) } : model;
}

/** model.json with the object listed in `objects` and under its storey (once). */
export function withObjectRegistered(model, id, groupId) {
  return {
    ...model,
    objects: [...new Set([...(model.objects ?? []), id])],
    ...(model.hierarchy && { hierarchy: withChild(model.hierarchy, groupId, id) }),
  };
}

export function withObjectUnregistered(model, id) {
  return {
    ...model,
    objects: (model.objects ?? []).filter((x) => x !== id),
    ...(model.hierarchy && { hierarchy: withoutChild(model.hierarchy, id) }),
  };
}
