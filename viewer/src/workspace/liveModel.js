/**
 * liveModel.js — The 3D model of the detail on screen, rebuilt from its unsaved state as it is edited (#224).
 * Pure: no DOM, no Three.js.
 *
 * update() builds the model (buildAxoModel) only when the detail or a profile it uses has changed since the last
 * call, and says whether the detail is the one shown before, so the 3D pane keeps its camera through an edit and
 * fits a newly opened detail.
 */

import { buildAxoModel } from '../detail-axo/detailAxo.js';

const get = (src, id) => (src instanceof Map ? src.get(id) : src?.[id]);

/** A key that changes when the detail, or any profile its members use, changes. */
export function modelKey(doc, profiles) {
  if (!doc) return '';
  const used = [...new Set((doc.members ?? []).map((m) => m.profile_id))].sort();
  return JSON.stringify([doc, used.map((id) => get(profiles, id) ?? null)]);
}

export function createLiveModel({ build = buildAxoModel } = {}) {
  let key = null;
  let model = null;
  let detailId = null;
  return {
    /** The last model built (null before the first, or with no detail). */
    current: () => model,
    /**
     * @param {object|null} doc - the detail as it is on screen, saved or not
     * @param {object|Map} profiles
     * @returns {{ model: object|null, changed: boolean, sameDetail: boolean, error: string|null }}
     */
    update(doc, profiles) {
      const next = modelKey(doc, profiles);
      const sameDetail = !!doc && doc.id === detailId;
      if (next === key) return { model, changed: false, sameDetail, error: null };
      key = next;
      detailId = doc?.id ?? null;
      if (!doc) { model = null; return { model, changed: true, sameDetail: false, error: null }; }
      try {
        model = build(doc, { profiles });
        return { model, changed: true, sameDetail, error: null };
      } catch (err) {
        // a half-made edit can fail to build; the pane keeps the last model it could draw
        return { model, changed: false, sameDetail, error: err.message };
      }
    },
    /** Forget the last model, so the next update builds afresh (eg another bundle was opened). */
    reset() { key = null; model = null; detailId = null; },
  };
}
