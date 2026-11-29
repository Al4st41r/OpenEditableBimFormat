/** redirectPage.js — Entry of the three old pages (#227): send the visitor to the workspace, keeping the item asked for. */
import { redirectToWorkspace, REDIRECT_PAGES } from './redirectParams.js';

const page = document.documentElement.dataset.redirect;
if (REDIRECT_PAGES.includes(page)) redirectToWorkspace(page);
