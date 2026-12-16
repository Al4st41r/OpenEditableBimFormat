/**
 * handoff.js: send a detail from the workspace to the detail game (#131 follow-up). The workspace writes the detail,
 * the profiles its members use and the materials to localStorage; game.html?handoff=1 reads them once and removes them.
 */
export const HANDOFF_KEY = 'oebf-game-handoff';

const entries = (m) => (m instanceof Map ? [...m.entries()] : Object.entries(m ?? {}));

/**
 * @param {object} detail
 * @param {{ profiles: Map|object, materials: Map|object }} ctx
 * @param {string} [name] bundle name for the page heading
 * @returns {{ name: string, detail: object, profiles: Array<[string, object]>, materials: Array<[string, object]> }}
 */
export function buildHandoff(detail, ctx, name = 'Workspace') {
  const used = new Set((detail.members ?? []).map((m) => m.profile_id));
  return {
    name, detail,
    profiles: entries(ctx.profiles).filter(([id]) => used.has(id)),
    materials: entries(ctx.materials),
  };
}

/** Store the handoff and open the game on it. Returns false when the browser refuses the storage. */
export function playDetail(detail, ctx, name, open = (url) => window.open(url, '_blank')) {
  try { localStorage.setItem(HANDOFF_KEY, JSON.stringify(buildHandoff(detail, ctx, name))); } catch { return false; }
  open(`game.html?handoff=1&detail=${encodeURIComponent(detail.id)}`);
  return true;
}
