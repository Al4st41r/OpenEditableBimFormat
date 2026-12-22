/**
 * spaceModel.js — pure helpers for authoring Space entities in the editor (#302).
 *
 * A space stores only its id, name, storey, seed point and optional properties (properties.number is the room
 * number). Its boundary and areas are derived from the walls each time (bundleSpaces.js) and never stored.
 * No DOM, so it is unit-testable.
 */

export const SPACE_SCHEMA = 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/space.schema.json';

const round = (v) => Math.round(v * 1e4) / 1e4;   // a seed to 0.1 mm: no float noise from the raycast in the file

/** A free id of the form `space-<n>`, the lowest n not taken. */
export function nextSpaceId(existingIds) {
  const taken = new Set(existingIds ?? []);
  let n = 1;
  while (taken.has(`space-${n}`)) n++;
  return `space-${n}`;
}

/** The default name of a new space: "Space <n>", one more than the highest "Space <n>" already used. */
export function nextSpaceName(spaces) {
  let max = 0;
  for (const s of spaces ?? []) {
    const m = /^Space (\d+)$/.exec(String(s?.name ?? '').trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `Space ${max + 1}`;
}

/**
 * A new Space entity.
 * @param {{ id: string, name: string, storeyId: string, seed: { x: number, y: number } }} args
 */
export function newSpace({ id, name, storeyId, seed }) {
  return {
    $schema: SPACE_SCHEMA, id, type: 'Space', name, storey_id: storeyId,
    seed: { x: round(seed.x), y: round(seed.y) },
  };
}

/** model.json with the space listed in spaces[] (once). */
export function withSpaceRegistered(model, id) {
  const spaces = Array.isArray(model?.spaces) ? model.spaces : [];
  return spaces.includes(id) ? model : { ...model, spaces: [...spaces, id] };
}

/** model.json without the space in spaces[]; the key is dropped when the list empties. */
export function withSpaceUnregistered(model, id) {
  if (!Array.isArray(model?.spaces)) return model;
  const spaces = model.spaces.filter((s) => s !== id);
  const { spaces: _drop, ...rest } = model;
  return spaces.length ? { ...rest, spaces } : rest;
}

/**
 * The editable fields of a space, in the form the properties panel takes (entityFields.js specs). The values are read
 * from spaceFieldView() and written back with applySpaceField().
 *
 * @param {Array<{ id: string, name: string }>} storeys - the storeys offered
 */
export function spaceFieldSpecs(storeys = []) {
  return [
    { key: 'name', label: 'Name', kind: 'name' },
    { key: 'number', label: 'Number', kind: 'text', hint: 'The room number (properties.number), eg G01; empty for none' },
    { key: 'storey_id', label: 'Storey', kind: 'enum', options: storeys.map((s) => s.id), labels: Object.fromEntries(storeys.map((s) => [s.id, s.name ?? s.id])) },
    { key: 'seed_x', label: 'Seed X', kind: 'length', hint: 'A plan point inside the room; the boundary is traced round it from the walls' },
    { key: 'seed_y', label: 'Seed Y', kind: 'length', hint: 'A plan point inside the room; the boundary is traced round it from the walls' },
  ];
}

/** The flat values the fields show: { name, number, storey_id, seed_x, seed_y }. */
export function spaceFieldView(space) {
  const n = space?.properties?.number;
  return {
    name: space?.name ?? '',
    number: n === undefined || n === null ? '' : String(n),
    storey_id: space?.storey_id ?? '',
    seed_x: space?.seed?.x ?? 0,
    seed_y: space?.seed?.y ?? 0,
  };
}

/** A copy of the space with one field set. An empty number removes properties.number (and an empty properties). */
export function applySpaceField(space, key, value) {
  if (key === 'seed_x' || key === 'seed_y') {
    const seed = { x: space.seed?.x ?? 0, y: space.seed?.y ?? 0 };
    seed[key === 'seed_x' ? 'x' : 'y'] = round(value);
    return { ...space, seed };
  }
  if (key === 'number') {
    const text = String(value ?? '').trim();
    const { number: _old, ...others } = space.properties ?? {};
    const properties = text ? { ...others, number: text } : others;
    const { properties: _p, ...rest } = space;
    return Object.keys(properties).length ? { ...rest, properties } : rest;
  }
  return { ...space, [key]: value };
}
