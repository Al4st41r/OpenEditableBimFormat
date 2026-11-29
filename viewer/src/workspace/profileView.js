/**
 * profileView.js — A profile selected in the workspace's library, described (#224). Pure: returns HTML.
 *
 * This step lists profiles and describes them; the profile tools and a 3D sample sweep come to the workspace with
 * #225. Until then the view offers the profile editor, opened on the same bundle.
 */

import { esc } from '../detail-review/reviewInfo.js';

const lookup = (m, id) => (m instanceof Map ? m.get(id) : m?.[id]);
const mm = (m) => (Number.isFinite(m) ? `${Math.round(m * 1000 * 10) / 10} mm` : '');

/**
 * @param {string} id
 * @param {object|undefined} profile
 * @param {{ materials?: object|Map, usedBy?: string[] }} [ctx]   usedBy: the details whose members use it
 */
export function profileViewHtml(id, profile, { materials, usedBy = [] } = {}) {
  if (!profile) return `<h2>${esc(id)}</h2><div class="note warn">This profile could not be read.</div>`;
  const layers = profile.assembly ?? [];
  const rows = layers.map((l) => {
    const m = lookup(materials, l.material_id);
    return `<tr><td>${esc(l.name ?? `Layer ${l.layer ?? ''}`)}</td><td>${esc(l.function ?? '')}</td>` +
      `<td><span class="swatch" style="background:${esc(m?.colour_hex ?? '#999')}"></span>${esc(m?.name ?? l.material_id ?? '')}</td>` +
      `<td>${esc(mm(l.thickness))}</td></tr>`;
  }).join('');
  return `<h2>${esc(id)}</h2>` +
    (profile.description ? `<div class="note">${esc(profile.description)}</div>` : '') +
    `<div class="note">Width ${esc(mm(profile.width) || 'not set')}${Number.isFinite(profile.height_limit_m) ? ` · height limit ${esc(mm(profile.height_limit_m))}` : ''}` +
    ` · ${layers.length} layer${layers.length === 1 ? '' : 's'}</div>` +
    (rows ? `<table><thead><tr><th>Layer</th><th>Function</th><th>Material</th><th>Thickness</th></tr></thead><tbody>${rows}</tbody></table>` : '') +
    `<h3>Used by</h3>` +
    (usedBy.length ? usedBy.map((d) => `<div class="use"><code>${esc(d)}</code></div>`).join('') : '<div class="note">No detail in this bundle uses this profile.</div>') +
    `<div class="note">Profile editing comes to the workspace in a later step. Until then, edit it in the profile editor: its changes show here and in every detail that uses it at once.</div>` +
    `<button id="open-profile-editor-btn" class="edit-profile-btn" data-profile="${esc(id)}">Edit profile</button>`;
}

/** The ids of the details whose members use a profile. */
export function detailsUsingProfile(profileId, details = []) {
  return details.filter((d) => (d.members ?? []).some((m) => m.profile_id === profileId)).map((d) => d.id).sort();
}
