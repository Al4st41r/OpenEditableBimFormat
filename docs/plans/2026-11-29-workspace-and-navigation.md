# Workspace and Navigation: Design Note

Date: 2026-11-29. Status: decided 2026-11-29 (grilling session); not started. Milestone: v0.5.

## The Problem

The browser tools are four separate pages: the 3D editor (`editor.html`), the profile editor
(`profile-editor.html`), the detail editor (`detail-editor.html`) and the detail review (`detail-axo.html`).

- Each page opens the next in a new tab and hands the bundle over in a different way: a FileSystem Access handle
  (editor to profile editor), a memory snapshot (review to detail editor), a `localStorage` draft plus a bundle
  message (detail editor to review, #216) or `bundleMessage` / `AXO_READY` (editor to review).
- There are dead ends. The profile editor links to nothing. The review page lists the junctions that use a detail
  but cannot show them in the model. The detail editor can focus a junction in the 3D editor only if that editor
  opened it.
- A page opened from the launch page has no way to reach the others with the same bundle.
- The review page draws the same 2D drawing as the detail editor, read-only, with a 3D axonometric beside it. There
  are two renderers of one drawing, and every change to the detail drawing (eg #221, #222) has to be made in both.

| From / to | Editor | Profile editor | Detail editor | Detail review |
|---|---|---|---|---|
| Editor | – | new tab, FSA handle | new tab | new tab per detail |
| Profile editor | message to opener only | – | none | none |
| Detail editor | `detail-focus` to opener only | new tab | – | new tab, `localStorage` draft |
| Detail review | none | none | named tab | – |

## Decisions

1. **Two windows.** The model editor (the whole building) keeps its own window. Profiles, details and their 3D
   views move into one page, the **workspace**.
2. **Live sync.** The two windows share one bundle state and send each edit to each other on a `BroadcastChannel`
   keyed by the bundle id. Unsaved edits show in both windows.
3. **Workspace layout.** A library sidebar lists every profile and detail in the bundle. The selected item opens in
   one editing area with a 2D/3D split. The tools follow the kind of item selected (profile tools or detail tools).
   The review features (overlays, compare, carbon total, sheet export, DXF) become a mode of the same view.
   Tabs for several open items may follow later.
4. **3D of a detail:** the detail on its own, as `buildAxoModel` draws it now (members swept from their profiles,
   plus the detail's regions, clipped to its extent). The building around a junction is not shown in the workspace;
   "Show in model" (decision 7) covers that check.
5. **3D of a profile:** the profile swept along a straight sample length (default 1.2 m, adjustable), showing layers,
   regions, repeats and the height limit.
6. **Editing in 2D only.** The 3D pane updates live from the unsaved state and shares the selection with the 2D
   drawing in both directions. Editing in 3D is out of scope.
7. **Context jumps.**
   - Model to workspace: Edit profile on a wall or slab; Edit detail on a junction. The workspace opens, or comes
     forward, with that item selected.
   - Workspace to model: Show in model on a profile highlights the elements that use it; on a detail it lists the
     junctions and moves the camera to each one in turn.
   - Inside the workspace: a member in a detail opens its profile, with Back to return.
   - There is one workspace window, reused; it is never opened twice for one bundle.
8. **Entry points.** The launch page has three cards: Viewer (read-only, unchanged), Model editor and Workspace. The
   workspace runs on its own: open a folder, open an `.oebfz`, load an example or start a blank bundle (#216). A
   model editor opened later on the same bundle joins the sync. `profile-editor.html`, `detail-editor.html` and
   `detail-axo.html` redirect to the workspace, keeping `?bundle=` and `?detail=`, for one release, then are removed.
9. **Save.** One shared unsaved state for the bundle. Save in either window writes every unsaved change from both,
   so the files on disk are never half of a consistent edit (eg a junction pointing at a detail not yet written).
   When both windows change the same entity, the last edit wins field by field. There are no locks.
10. **Undo per window.** Ctrl+Z undoes only the edits made in that window; the undo syncs to the other window like
    any edit. In the workspace it is one history for the window, whichever item each edit was on: Ctrl+Z opens that
    item if another is on show, and the toolbar has one Undo, Redo and Save for details and profiles (#233).

## Order of Work

Each step is one issue in milestone v0.5.

1. **Shared bundle store and live sync. (#223)** One store module holding the bundle, the unsaved changes and the
   per-window undo stacks; a sync layer on `BroadcastChannel`; shared Save. The four existing pages adopt it, which
   replaces the four handoff routes with one. Context jumps between the current pages work from this step.
2. **Workspace shell with details and review. (#224)** New `workspace.html`: library sidebar, 2D/3D split, detail tools
   from the detail editor, the axo pane from the review page, review features as a mode, shared selection. #221 and
   #222 are built after this step, in the merged view.
3. **Profiles in the workspace. (#225)** Profile tools in the shell; 3D as a straight sample sweep with adjustable length.
4. **Context jumps. (#226)** Edit profile and Edit detail from the model editor; Show in model from the workspace; member to
   profile with Back; one reused workspace window.
5. **Launch page, redirects and docs. (#227)** Three cards; redirects from the three old pages; README, `docs/roadmap.md`,
   `docs/project-status.md` and the user-facing help updated.

## Risks and Notes

- **FileSystem Access handles across windows.** A handle can be sent to another window of the same origin by
  `postMessage`, but `BroadcastChannel` carries only structured-clone data, which includes handles in Chromium.
  Check this in step 1 before building on it; the fallback is a `postMessage` from the window that holds the handle.
  Checked in step 1 (#223): a `FileSystemDirectoryHandle` posted on a `BroadcastChannel` arrives as a working handle
  in another window of the origin (Chromium build 1234, headless, an origin-private folder; the e2e test
  `shared-bundle.spec.js` reads and writes through it). `store/session.js` still falls back to asking the opener by
  `postMessage` if a browser throws `DataCloneError`.
- **Memory bundles** (`.oebfz`, blank bundles) have no file on disk, so the first window to open one is the owner of
  the bytes until Save writes an `.oebfz`. The other window receives the snapshot when it joins.
- **Tests.** The existing e2e specs for the profile editor, detail editor and review page move to the workspace in
  steps 2 and 3; the redirect pages keep a smoke test until they are removed.
- **#127 (membranes and tapes)**: design its 2D and 3D visibility against the merged view, not the old pages.
