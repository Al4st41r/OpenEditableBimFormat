/**
 * schemaId.js — the form of an OEBF schema id. Schemas are named by the URL they are published at; bundles written
 * before that name them `oebf://schema/<version>/<name>`, in entity files and in their schema/ copies, and both
 * forms stay valid (also mixed in one bundle). Compare and look up ids through canonicalSchemaId.
 */

export const SCHEMA_BASE = 'https://al4st41r.github.io/OpenEditableBimFormat/schema/';
export const SCHEMA_PREFIX = `${SCHEMA_BASE}0.1/`;

/** The id of a schema of this format version, eg schemaId('path'). */
export const schemaId = name => `${SCHEMA_PREFIX}${name}.schema.json`;

/** A legacy `oebf://` id as the https id of the same schema; anything else is returned unchanged. */
export function canonicalSchemaId(id) {
  const m = typeof id === 'string' ? /^oebf:\/\/schema\/([^/]+)\/([^/]+)$/.exec(id) : null;
  return m ? `${SCHEMA_BASE}${m[1]}/${m[2]}.schema.json` : id;
}

/** True when `id` is an OEBF schema id in either form (the schema it names may still be unknown). */
export const isOebfSchemaId = id => typeof id === 'string' && canonicalSchemaId(id).startsWith(SCHEMA_BASE);
