/**
 * library.js — What the workspace's library sidebar lists (#224): every profile and every detail in the bundle,
 * narrowed by a filter. Pure: no DOM.
 */

import { usagesOf } from '../detail-axo/detailAxo.js';

/** The kinds of item the workspace opens; each has its own tools (see workspaceState.js). */
export const ITEM_KINDS = ['profile', 'detail'];

const shortId = (id, prefix) => (id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : id);
const matches = (q, ...texts) => !q || texts.some((t) => String(t ?? '').toLowerCase().includes(q));

/**
 * @param {object} ctx
 * @param {Object<string, object>} [ctx.profiles] - profile id -> profile
 * @param {string[]} [ctx.profileIds]
 * @param {object[]} [ctx.details] - the details in the bundle
 * @param {object[]} [ctx.junctions]
 * @param {object|null} [ctx.open] - the detail open for editing ({ id, dirty }); a new one not yet saved is listed too
 * @param {string[]} [ctx.unsavedPaths] - the bundle's unsaved files (every window's, #223)
 * @param {string} [query]
 * @returns {{ profiles: object[], details: object[], total: { profiles: number, details: number } }}
 *   each item: { kind, id, label, meta, title, unsaved }
 */
export function buildLibrary(ctx = {}, query = '') {
  const q = query.trim().toLowerCase();
  const unsaved = new Set(ctx.unsavedPaths ?? []);
  const profileIds = ctx.profileIds ?? Object.keys(ctx.profiles ?? {});
  const profiles = [...profileIds].sort().map((id) => {
    const p = ctx.profiles?.[id] ?? {};
    const layers = p.assembly?.length ?? 0;
    const width = Number.isFinite(p.width) ? `${Math.round(p.width * 1000)} mm` : '';
    return {
      kind: 'profile', id, label: shortId(id, 'profile-'),
      meta: [width, layers ? `${layers} layer${layers === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · '),
      title: p.description ? `${id}: ${p.description}` : id,
      unsaved: unsaved.has(`profiles/${id}.json`) || unsaved.has(`profiles/${id}.svg`),
      search: [id, p.description],
    };
  });

  const details = [...(ctx.details ?? [])];
  const open = ctx.open;
  if (open?.id && !details.some((d) => d.id === open.id)) details.push({ id: open.id, plane: open.plane, description: open.description, isNew: true });
  const detailItems = details.sort((a, b) => a.id.localeCompare(b.id)).map((d) => {
    const uses = usagesOf(d.id, ctx.junctions ?? []).length;
    return {
      kind: 'detail', id: d.id, label: shortId(shortId(d.id, 'detail-'), 'nmb-'),
      meta: `${d.plane ?? 'section'}${uses ? ` · ${uses}` : ''}`,
      title: d.description ? `${d.id}: ${d.description}` : d.id,
      unsaved: Boolean(d.isNew) || unsaved.has(`details/${d.id}.json`) || (open?.id === d.id && open.dirty),
      search: [d.id, d.description, d.plane],
    };
  });

  const keep = (it) => matches(q, ...it.search);
  const strip = ({ search, ...rest }) => rest;
  return {
    profiles: profiles.filter(keep).map(strip),
    details: detailItems.filter(keep).map(strip),
    total: { profiles: profiles.length, details: detailItems.length },
  };
}
