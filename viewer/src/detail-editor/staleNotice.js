/**
 * staleNotice.js
 *
 * What the detail editor says about a detail that may describe an old build-up (#343): the members and regions whose
 * profile no longer matches the record (drawn_for), and the layer_ends of members without a record that no longer meet
 * the other members' layers. Pure.
 */

import { recordStale, mm } from '../editor/aiRules.js';
import { looseEnds, endDistanceMm } from './detailEnds.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** `was 290 mm wide (102, 75, 100, 13); now 315 mm (102, 100, 100, 13)`, or null when the record still matches. */
function changeText(record, profile) {
  if (!isObj(record) || !isObj(profile)) return null;
  try {
    const stale = recordStale(record, profile);
    if (!stale) return null;
    const { now, wasWidth, wasLayers } = stale;
    const width = typeof wasWidth === 'number' ? `${mm([wasWidth])} mm wide` : 'an unrecorded width';
    const layers = Array.isArray(wasLayers) && wasLayers.every((v) => typeof v === 'number') ? ` (${mm(wasLayers)})` : '';
    return `was ${width}${layers}; now ${mm([now.width_m])} mm (${mm(now.layers)})`;
  } catch { return null; }   // a malformed profile or record: the validator reports it
}

/** @returns {{ lines: string[] } | null} null when nothing is stale. */
export function staleNotice(doc, profiles) {
  if (!doc || !profiles) return null;
  const lines = [];
  for (const m of doc.members ?? []) {
    const change = changeText(m.drawn_for, profiles[m.profile_id]);
    if (change) lines.push(`${m.role}: ${m.profile_id} ${change}`);
  }
  (doc.geometry?.regions ?? []).forEach((r, i) => {
    const stands = r.stands_for;
    const change = isObj(stands) ? changeText(stands.drawn_for, profiles[stands.profile_id]) : null;
    if (change) lines.push(`region ${i} (${r.material_id}), layer ${stands.layer} of ${stands.profile_id}: ${change}`);
  });
  let loose = [];
  try { loose = looseEnds(doc, profiles); } catch { /* a malformed detail: the validator reports it */ }
  loose.forEach((ends, i) => {
    const m = doc.members[i];
    if (!ends.length || isObj(m.drawn_for)) return;
    const said = ends.map((e) => `layer ${e.layer} ${e.end} end is ${endDistanceMm(e.distance_m)} mm from the nearest layer face`).join(', ');
    lines.push(`${m.role}: ${said} (${m.profile_id})`);
  });
  return lines.length ? { lines } : null;
}
