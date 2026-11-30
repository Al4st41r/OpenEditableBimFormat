/**
 * redirectParams.js — Where the three old pages send a visitor (#227).
 *
 * profile-editor.html, detail-editor.html and detail-axo.html are now small redirect pages to workspace.html, kept for
 * one release so old links and bookmarks still open the right item. Pure: takes the old page and its query string,
 * returns the workspace URL (relative, so the base path of the deployment is kept).
 *
 * Mapping (everything else is dropped):
 *   all pages           ?session= ?bundle= ?detail= ?profile=  kept as they are
 *   detail-editor.html  ?demo ?blank                           kept: the workspace opens the served example or a blank bundle
 *   detail-axo.html     (any)                                  adds mode=review; bundle=nmb-two-storey.oebf when no bundle or
 *                                                              session is given (the old page's default, #231)
 *   profile-editor.html ?profile=<id>                          kept: the workspace selects that profile
 */
export const REDIRECT_PAGES = Object.freeze(['profile-editor.html', 'detail-editor.html', 'detail-axo.html']);

const KEPT = ['session', 'bundle', 'detail', 'profile'];
/** The bundle the old review page opened when the link named none. The other two old pages had no default. */
export const AXO_DEFAULT_BUNDLE = 'nmb-two-storey.oebf';
const FLAGS = ['demo', 'blank'];

/**
 * @param {string} page - 'profile-editor.html', 'detail-editor.html' or 'detail-axo.html'
 * @param {string} [search] - the old page's location.search
 * @param {string} [hash] - the old page's location.hash
 * @returns {string} eg 'workspace.html?bundle=nmb-two-storey.oebf&detail=d1&mode=review'
 */
export function workspaceUrlFor(page, search = '', hash = '') {
  const from = new URLSearchParams(search);
  const to = new URLSearchParams();
  for (const k of KEPT) if (from.get(k)) to.set(k, from.get(k));
  if (page === 'detail-editor.html') for (const k of FLAGS) if (from.has(k)) to.set(k, from.get(k));
  if (page === 'detail-axo.html' && !to.has('bundle') && !to.has('session')) to.set('bundle', AXO_DEFAULT_BUNDLE);
  if (page === 'detail-axo.html' && to.has('detail')) to.set('mode', 'review');
  const q = to.toString();
  return `workspace.html${q ? `?${q}` : ''}${hash ?? ''}`;
}

/** Send this page to the workspace. `loc` is window.location. */
export function redirectToWorkspace(page, loc = window.location) {
  loc.replace(workspaceUrlFor(page, loc.search, loc.hash));
}
