/**
 * materialForm.js — Pure helpers for the "Add material" dialog (issue #95).
 */

const squash = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** An id for a new material that is not already in the library: mat-<slug>, then -2, -3 and so on. */
export function materialIdFor(name, existing = []) {
  const slug = squash(name).replace(/ /g, '-') || 'material';
  const taken = new Set(existing.map((m) => m.id));
  let id = `mat-${slug}`;
  for (let n = 2; taken.has(id); n++) id = `mat-${slug}-${n}`;
  return id;
}

/** Existing materials a new name might duplicate: same name, one inside the other, or the same id. */
export function findSimilar(existing, name) {
  const q = squash(name);
  if (!q) return [];
  return existing.filter((m) => {
    const n = squash(m.name ?? m.id);
    return n === q || n.includes(q) || q.includes(n) || squash(m.id) === q;
  });
}

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Is this #rgb or #rrggbb (hash optional)? */
export const isHexColour = (value) => HEX.test(String(value ?? '').trim());

/** #rgb or #rrggbb (hash optional) as upper-case #RRGGBB; anything else is grey. */
export function normaliseColour(value) {
  const m = HEX.exec(String(value ?? '').trim());
  if (!m) return '#888888';
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${hex.toUpperCase()}`;
}

/**
 * Specification properties from one `key: value` per line (a line with no colon is ignored). Keys keep their case;
 * a later line for the same key wins. Returns null when there are none, so the field is left off the material.
 */
export function parseProperties(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim();
    if (key && value) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** Properties back to the text the dialog edits. */
export function propertiesText(properties) {
  return Object.entries(properties ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
}

/**
 * A material's opacity (0 to 1, materials.schema.json) from a percentage typed in a form (#269). 100, or a blank, is
 * undefined: an opaque material has no `opacity` field. 0 is a value (an invisible solid, outline only). Kept to 0.1 %.
 * @returns {number|undefined|null} null when the text is not a number from 0 to 100
 */
export function opacityFromPercent(value) {
  const raw = String(value ?? '').trim().replace(/%$/, '').trim();
  if (raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  const pct = Math.round(n * 10) / 10;
  return pct >= 100 ? undefined : pct / 100;
}

/** A material's opacity as the percentage a form shows: 100 when it has none. */
export function opacityPercent(material) {
  const o = material?.opacity;
  return typeof o === 'number' && Number.isFinite(o) ? Math.round(Math.min(1, Math.max(0, o)) * 1000) / 10 : 100;
}

/** A form's check of an opacity percentage. */
export const opacityProblem = (value) => (opacityFromPercent(value) === null ? 'Use a number from 0 to 100.' : null);

/**
 * A material with its opacity set from a percentage: the field is left out at 100 (#269). Returns a new object.
 * Throws on a value that is not a number from 0 to 100.
 */
export function withOpacityPercent(material, percent) {
  const opacity = opacityFromPercent(percent);
  if (opacity === null) throw new Error('Opacity must be a number from 0 to 100');
  const { opacity: _old, ...rest } = material;
  if (opacity === undefined) return rest;
  // keep the field where the schema lists it, after the colour
  const out = {};
  for (const [k, v] of Object.entries(rest)) { out[k] = v; if (k === 'colour_hex') out.opacity = opacity; }
  if (!('opacity' in out)) out.opacity = opacity;
  return out;
}

/**
 * A new material entity, with a unique id.
 * @param {{ id?: string, category?: string, opacity?: string|number, ifcMaterialName?: string, properties?: string }} [extra] -
 *   optional specification; an id given here is used as it is (the caller has checked it is free), otherwise one is made
 *   from the name. `opacity` is a percentage, 0 to 100 (#269); left out, an air material is 15 % and any other 100 %.
 */
export function buildMaterial(name, colour, existing = [], extra = {}) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('A material needs a name');
  const properties = parseProperties(extra.properties);
  const ifcName = String(extra.ifcMaterialName ?? '').trim();
  const category = String(extra.category ?? '').trim() || 'custom';
  const given = extra.opacity !== undefined && extra.opacity !== null;
  const opacity = given ? opacityFromPercent(extra.opacity) : (category === 'air' ? 0.15 : undefined);   // air: see-through in 3D, like the library's
  if (opacity === null) throw new Error('Opacity must be a number from 0 to 100');
  return {
    id: String(extra.id ?? '').trim() || materialIdFor(clean, existing), type: 'Material', name: clean,
    category,
    colour_hex: normaliseColour(colour),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(ifcName ? { ifc_material_name: ifcName } : {}),
    ...(properties ? { properties } : {}),
    interactions: {},
  };
}

export const UNSET_MATERIAL_ID = 'mat-unset';

/**
 * The library with the placeholder material added when it is missing. Defaults the editor writes (the first wall
 * profile, a stub detail profile, a new slab) name it until a real material is chosen, so it has to exist or the
 * bundle fails validation as soon as it has a library.
 */
export function withUnsetMaterial(lib) {
  const materials = Array.isArray(lib?.materials) ? lib.materials : [];
  if (materials.some((m) => m.id === UNSET_MATERIAL_ID)) return { ...lib, materials };
  return {
    ...(lib ?? {}), $schema: lib?.$schema ?? 'https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/materials.schema.json',
    materials: [...materials, { id: UNSET_MATERIAL_ID, type: 'Material', name: 'Unassigned', category: 'placeholder', colour_hex: '#888888', interactions: {} }],
  };
}
