/**
 * layerRemap.js
 *
 * A member's per-layer settings (insertion layer, layer ends, starts, units and corner bonds) are keyed by layer
 * number, as is the layer a region stands for (stands_for, #343). When the profile is edited and a layer is added, removed or moved, the numbers shift. This works out where each old layer went,
 * by name, so the settings follow their layer. Pure.
 */

/**
 * Old layer number -> new layer number (both from 1), or null for a layer that no longer exists. Covers every assembly
 * layer, region layers included. Layers are matched in order by name and kind, so two layers with the same name keep
 * their order, and a band and a region with the same name are never matched to each other.
 * @returns {Map<number, number|null>}
 */
export function layerMap(oldProfile, newProfile) {
  const before = oldProfile?.assembly ?? [], after = newProfile?.assembly ?? [];
  const taken = new Set();
  const map = new Map();
  before.forEach((l, i) => {
    const at = after.findIndex((n, j) => !taken.has(j) && n.name === l.name && (n.type === 'region') === (l.type === 'region'));
    if (at >= 0) taken.add(at);
    map.set(l.layer ?? i + 1, at >= 0 ? (after[at].layer ?? at + 1) : null);
  });
  return map;
}

/**
 * The document with every member that uses the profile, and every region that stands for one of its layers, re-keyed
 * to the new layer numbers. Settings for a removed layer are dropped. Returns the same document when nothing changes.
 * @returns {{ doc: object, changed: boolean, dropped: number }}
 */
export function remapDocLayers(doc, profileId, oldProfile, newProfile) {
  const map = layerMap(oldProfile, newProfile);
  const standing = (d) => (d.geometry?.regions ?? []).filter((r) => r.stands_for?.profile_id === profileId);
  if ([...map].every(([a, b]) => a === b)) return { doc, changed: false, dropped: 0 };
  const d = structuredClone(doc);
  let dropped = 0;
  for (const m of d.members ?? []) {
    if (m.profile_id !== profileId) continue;
    for (const key of ['layer_ends', 'layer_units', 'layer_bonds', 'layer_starts']) {
      if (!m[key]) continue;
      m[key] = m[key].flatMap((e) => {
        const to = map.get(e.layer);
        if (to == null) { dropped++; return []; }
        return [{ ...e, layer: to }];
      }).sort((a, b) => a.layer - b.layer);
      if (!m[key].length) delete m[key];
    }
    if (m.insertion?.layer !== undefined) {
      const to = map.get(m.insertion.layer);
      if (to == null) { delete m.insertion; dropped++; } else m.insertion = { ...m.insertion, layer: to };
    }
  }
  for (const r of standing(d)) {
    // a number the profile did not have before is left for the check to report
    if (!map.has(r.stands_for.layer)) continue;
    const to = map.get(r.stands_for.layer);
    if (to == null) { delete r.stands_for; dropped++; } else r.stands_for = { ...r.stands_for, layer: to };
  }
  return { doc: d, changed: true, dropped };
}
