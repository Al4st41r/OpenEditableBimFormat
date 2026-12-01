# OEBF Project Status

**Date:** 2026-12-01
**Branch:** main
**Tests:** 2758 JS (Vitest, 178 test files) + 656 Python (641 ifc-tools, 15 live-server) + 97 Playwright e2e

**One undo per workspace window (2026-11-30, #233).** The workspace had two undo stacks, the detail editor's and the profile editor's, with a pair of Undo buttons each. It now has one history per window (`viewer/src/workspace/windowHistory.js`): each editor keeps its own undo, and the window's history records which editor and item each step was made in and hands Undo and Redo to that editor, opening the item first when another is on show. So Ctrl+Z undoes the last edit made in the window, to a detail or a profile, and never an edit from another window. The toolbar has one Save (labelled for both kinds), one Undo, one Redo and one unsaved marker; Save checks and writes the detail, then the profile, and each writes every window's changes. Both editors take a `hostHistory` hook (and report `onStep` and `onHistoryReset`); on their own pages nothing changes. A profile edit that moves a detail's layer settings (`remapDocLayers`) is no longer a step of the detail's undo: it is applied to the detail's whole history (`pageState.rewrite`). Each editor still holds the history of one item, so opening another detail (or another profile) discards the undo steps of the one before.

**Model editor: Save on a served example, and undo of an add (2026-11-30, #229, #230).** What Save does with a bundle is decided once for every window: `saveTarget` and `saveNote` in `viewer/src/store/session.js` (a folder or the live copy is written, a bundle in memory becomes an `.oebfz`, a served example is never written). The model editor's Save on a served example now says "Saved in the open windows only." as the workspace does, leaves the bundle unsaved in both windows, and its status line no longer says "Folder open" without a folder. Undo of an add now covers every file the add touched, `model.json` included: the model editor's writes to `model.json` go through one queue, each add is tracked by the undo journal (`journal.track`, so a click while it is still writing does not split its step), and the ids a wall, slab, grid or guide registers after its writes are synced into the same step. Before, a wall's path and element reached `model.json` only with the next edit, so undoing that edit dropped the wall from the index. This covers storeys, walls, slabs and floors, grids and grid axes (from the tree and from the toolbar's Grid button), guides, junctions, openings, objects and IFC import. `tests/e2e/editor-undo-add.spec.js` checks both, with a wall, a storey, a grid, a grid axis and a height guide through undo and redo.

**A window opened by a jump: join retry and fewer frames (2026-11-30, #240).** A joining window (`joinSession`, `requestSnapshot` in `viewer/src/store/bundleSync.js`) now asks the other windows for the bundle again when no answer comes: three attempts, waits of 2, 4 and 8 s, then a message that no window has the bundle open, with the status showing each new attempt. A window opened from another shares its event loop, so a long task in either (the page loading, a frame drawn with software WebGL) held back the answer past the old single 5 s timeout, which then failed the join: a wait whose timer fires more than 1 s late is now not counted, and the whole join stops after 60 s. Timed on the Pi (headless Chromium, SwiftShader), the snapshot itself is quick (NMB: about 470 kB from a memory bundle, 320 kB from a served one, answered within about 50 ms once the thread is free); most of the time is the opening window's frames (about 2.5 s each on software GL, two after each click) and the joining page's module load and first build. The model editor no longer draws a frame for a pointer moving or a wheel turning over its panels, and it says "Loading <name>…" after it has joined instead of "Joining the bundle…" until the model is built.

**Membranes and tapes, round 2 (2026-11-30, #127).** The trial moves into the workspace. Its 3D pane (`AxoViewer`) now follows round 1's rules: faces are pushed back by polygon offset (members +4, regions +2) and membranes stay at their true depth (0). So a membrane wins over any solid it shares a plane with, and its own outline, drawn in the membrane ink and shown even with edges turned off, is never hidden behind its faces (`membrane.js`: `axoMaterialParams`, `isMembranePrism`). The trial bundle gains a section at the base of the cavity wall (an L-shaped DPM lapped up to the DPC), a flat roof section and profile with a 3 mm bituminous membrane, and a breather membrane run round the timber frame corner. It is packed as `membrane-trial.oebfz` and opened from the workspace's File menu (Open membrane trial). A second live copy, `editor.html?live=membrane-trial` (`oebf-live-trial.service`), holds the user's edits on the Pi so the next round can read them. Questions for the user are at the end of `docs/plans/2026-11-12-membranes-design.md`. Found on the way: #243 (section 3D places profile region layers off the 2D drawing) and #244 (a served bundle lists only the profiles that something uses).

**Quantities and embodied carbon (2026-11-30, #117).** Materials gain optional `properties.density_kg_m3`, `properties.embodied_carbon_kgco2e_m3` (a hand-entered A1-A3 factor) and a typed `properties.carbon` snapshot in the schema and guide. Basis: modules A1-A3 only (cradle to gate); biogenic carbon is reported separately and never netted off. The 3D editor's Quantities button opens a read-only panel (`viewer/src/quantities/`) listing volume, area, mass, A1-A3 and biogenic carbon per material from elements, slabs, arrays and objects, with a CSV download. Quantities are gross: openings and junction overlaps are not deducted. The grid frame generator (#104) work in progress is committed alongside.

---

## Summary

v0.1.0, `v0.2.0-editor-alpha` and v0.4.0 are tagged. v0.4.0 (2026-11-20) covers the work planned for v0.3 (IFC in the editor, snapping, the full properties panel) and v0.4 (the junction detail system) and Phase 8. Since then the project has added the detail review page with seven overlays, the New Model Building example bundle, `oebf validate` and `oebf apply`, openings cut through walls, and editor undo and redo. Phase 8 (editor polish and spec conformance) is in progress. The build is deployed at `architools.drawingtable.net/oebf/`.

**Current: two windows, a launch page with three cards, and redirects (#227, 2026-11-29).** Step 5 of the workspace plan, which closes it. The tools are now two windows on one bundle: the model editor (`editor.html`, the whole building) and the workspace (`workspace.html`, profiles, details and their 3D, with review as a mode). They share one bundle state and show each other's edits live before Save; Save in either window writes every unsaved change; Ctrl+Z undoes only that window's edits; and context jumps link them (Edit profile and Edit detail from the model editor, Show in model and Back from the workspace). The launch page has three cards: Viewer (unchanged), Model editor and Workspace; the workspace runs on its own (a folder, an `.oebfz`, an example or a blank bundle). `profile-editor.html`, `detail-editor.html` and `detail-axo.html` are small redirect pages to `workspace.html` for one release, keeping `?session=`, `?bundle=`, `?detail=` and `?profile=` (the review page adds `mode=review`; `?demo` and `?blank` pass through the detail editor's URL); the mapping is in `viewer/src/workspace/redirectParams.js`. Their page entry code is removed; the modules they mounted remain. The model editor's New detail starts the workspace's New detail dialog (`workspace-open` with `action: 'new'`, or `?new=detail`). The viewer's View profiles opens the workspace. The e2e specs for the old pages now load the workspace, and `tests/e2e/redirects.spec.js` is a smoke test of each redirect until the pages are removed (follow-on issue filed).

**Workspace: context jumps between the model editor and the workspace (#226, 2026-11-29).** Step 4 of the workspace plan. In the model editor, Edit profile (properties panel and the element menu), the Details tree (edit, and the cube button for review), the Sub-assemblies tree and a junction's Edit detail open the workspace on the session with that item selected, in place of the profile editor, detail editor and review pages. There is one workspace per session: each window names itself after the session (`oebf-workspace-<session>`, `oebf-model-<session>`), so `window.open('', name)` finds the open workspace without reloading it, and a `workspace-open` message on the session switches it to the item; a window the name cannot reach (opened by hand on the URL) is still switched by the message (`viewer/src/store/windowLinks.js`, with presence messages telling each window which roles are on the session). The workspace's Show in model highlights, frames and lists every element that uses a profile in the model editor (`model-show`, answered by `model-shown` with the count); on a detail it lists every junction that uses it (the review page's usage list) and moves the model editor's camera to each in turn with Previous and Next (`focus-junction`). With no model editor on the session it says so and offers to open one on the same session (`editor.html?session=…&profile=` or `&junction=`), so the jumps work with either window opened first. A member's Edit profile inside the workspace stays in the page, and Back returns to the item opened before, in the mode it was in (a history in `workspaceState.js`). `tests/e2e/workspace-jumps.spec.js` covers each jump in both directions, the reuse of the workspace window and Back.

**Workspace: profiles, with a sample sweep in 3D (#225, 2026-11-29).** Step 3 of the workspace plan. A profile picked in the library opens in the workspace with every tool of the profile editor: layers, rectangle and polygon regions, guides, FFL, height limit, type and alignment, line weights, materials (including a new one), new, duplicate, rename, delete, units, undo and redo. The editor is mounted, not copied: `profile-editor/editor.js` exports `startProfileEditor({ ids, hooks })` and `profile-editor.html` calls it from `page.js`; in the workspace it works on the detail editor's session and its Save, Undo and status sit beside the detail's. The 3D pane shows the profile swept along a straight sample, 1.2 m by default and adjustable in the pane (`workspace/sampleSweep.js`), built with the model editor's own `buildProfileShape` and `sweepProfile`, so the bands rise to the height limit (outlined, with the FFL) and a coursed region is laid in courses; a slab aligned to a face is laid flat, its bands stacked as the detail drawings stack them. The sample follows the unsaved state a moment after each edit, and a layer picked in either pane is selected in the other. Each profile edit goes into the shared store, so the details open in the workspace and every other window on the bundle follow it before Save; Edit profile on a detail member now opens the profile in the workspace. `tests/e2e/workspace-profile.spec.js` runs the profile editor's flows in the workspace.

**Workspace: details and their review in one page (#224, 2026-11-29).** Step 2 of the workspace plan. `viewer/workspace.html` has a library sidebar listing every profile and detail in the bundle (with a filter) and one editing area with a 2D pane and a 3D pane side by side (resizable, either can be closed). The tools follow the kind of item picked (`viewer/src/workspace/workspaceState.js`): a detail has the detail editor's tools, now mounted rather than copied (`detail-editor/editor.js` exports `startDetailEditor(hooks)`; `detail-editor.html` calls it from `page.js`, and both pages share `detailEditor.css`); a profile is described and opens in the profile editor until #225. The 3D pane draws the detail on its own (`buildAxoModel`), rebuilt from the unsaved state a moment after each 2D edit (`liveModel.js`); a pick in 3D selects the member or region in 2D and a 2D selection lights its solids in 3D (`sharedSelection.js`). Review is a mode of the same view (`reviewPane.js`): the 2D pane shows the drawing as it prints (`detailSvg.js`), with the overlays on both panes, compare with the detail in the bundle's files, the carbon total, SVG and PDF sheets with or without the axonometric, DXF and PNG. The review page's panel and 2D zoom are shared modules (`detail-review/reviewInfo.js`, `zoomPane.js`, `ui/splitPane.js`). The workspace opens a folder, an `.oebfz`, either example or a blank bundle, or joins a session (`?session=`); `?detail=`, `?profile=` and `?mode=review` pick what it shows. `tests/e2e/workspace.spec.js` runs the detail editor's in-page checks and the review checks in the workspace. The old pages still work and are redirected in step 5 (#227).

**One bundle shared by every window (#223, 2026-11-29).** Step 1 of the workspace plan (`docs/plans/2026-11-29-workspace-and-navigation.md`). A bundle opened in any of the four pages is a session: a store in front of the storage adapter (`viewer/src/store/bundleStore.js`) holds the edits since it was opened, merged field by field with a Lamport clock per field so that two windows converge, last edit winning; `bundleSync.js` sends each edit to the other windows on a `BroadcastChannel` named after the session, and `session.js` hosts or joins one (`?session=<id>`). A window that joins gets the state from a peer, which is how an archive or a blank bundle (no file on disk) reaches it; a folder handle travels on the channel (checked in Chromium). The four handoffs (folder handle by message, bundle snapshot, `localStorage` draft, `axo-bundle`) are replaced by this one route: the model editor, the profile editor, the detail editor and the review page each open the others with the session. Edits show in the other windows before Save (a profile edited in the profile editor redraws the walls in the model editor). Save in any window writes every window's changes; a folder is now written on Save rather than as each edit is made, and the live copy still saves as it goes. Undo stays per window and syncs like any edit; the model editor's undo puts back only the fields its own step changed. `tests/e2e/shared-bundle.spec.js` drives two windows on a folder.

**Sloping wall tops and slab regions (#187, #195, 2026-11-22).** An element may carry `top`: one plane, or a list where the lowest wins (a gable). The editor and the guide use the start/end form (`height_at_start_m`, `height_at_end_m`, above the path's ends); import and hand editing may give a point and normal. When present it sets the wall's height, above the profile's `height_limit_m` if need be. The 3D sweep makes the bands tall enough, adds a path point at a ridge and cuts every layer down to the top (`viewer/src/geometry/wallTop.js`, `ifc-tools/src/oebf/wall_top.py`). Both exporters write each plane as a half-space clip, and both importers read an unbounded sloping clip back as `top` instead of dropping it. The properties panel has Top at start and Top at end fields. On a slab profile aligned to a face, a region's y now runs from that face into the slab (down from a top face, up from a bottom face): the profile editor draws and saves such regions, and the bottom-face canvas is now y-up. Follow-ups: #221 (slab regions in 3D and the detail drawings), #222 (sloping tops in the detail views, coursed gables, bounded clips).

**Milestones, geometry and the detail workflow (2026-11-19).** The roadmap now runs by GitHub milestones (v0.5 detail workflow and geometry correctness, v0.6 quantities and AI-assisted editing, v1.0 desktop and live editing) with a `decision-needed` label; see `docs/roadmap.md`. A path with `closed: true` is a loop in the viewer as in both IFC exporters, an implied straight segment closing it if needed; fixed-mode and untwisted closed paths are rings (#214). The junction trimmer caps a cut whose plane passes through mesh vertices (#211), and walls clipped by a junction's trim planes get cap faces, so they are closed and their outline stops at the cut (#213). The detail editor starts a detail with no building (**File, New detail, no building**: a bundle in memory with the library's wall and slab profiles), and its 3D button works for any bundle, handing it to the review page as the 3D editor does (#216). Sheets can carry the axonometric beside the 2D drawing, as vector SVG painted through a BSP tree (`viewer/src/detail-review/axoSvg.js`), from the review page's current 3D view or a preset in the detail editor (#215).

**Cavity wall corners: each layer meets its own layer (#206, 2026-11-15).** At a butt or mitre corner each layer of the two walls is now cut on its own (`viewer/src/geometry/cornerLayers.js`, applied in `sweep.js`): on a butt the wall that runs through carries layer i on to the outer face of the same layer of the other wall, which stops at the inner face of the first (nested L shapes); on a mitre each pair of layers is cut on the diagonal of its own corner square. When the junction's plan detail has `layer_ends` that fit the walls, the ends come from the detail, so the 3D view agrees with the drawing. A cut layer has no trim plane at that end (`cutEnds`); a layer with no matching layer in the other wall keeps the trim plane and the #199 outer-corner fill, and coursed layers bonded at a corner keep their bond. The PIR no longer shows through the brick at the terraced house corners.

**Toolbar widths and phones (#158, #160, #175, 2026-11-13).** Every app's toolbar is one row at 1400 px and 1920 px, even with every conditional control shown: secondary commands show only their icon below 1800 px (2400 px in detail review), and a long status shortens with an ellipsis instead of wrapping. Below 700 px each toolbar is one row that scrolls sideways inside itself, side panels become drawers over the canvas, detail review stacks its 2D and 3D panes, the profile editor puts its form below the drawing, and the two editors say once that they are made for a larger screen (`viewer/src/ui/smallScreen.js`). Pages link public files as `/fonts/...` and `/icons/...`, so Barlow and the editor's 3D and Plan icons load on the dev server too. `tests/e2e/layout.spec.js` checks all of this.

**Editor consistency and safety (#136, 2026-11-11).** The three editors share one toolbar order (see `docs/ui-conventions.md`). Every browser `prompt`, `alert` and `confirm` is replaced by an in-app dialog that checks its fields as you type (`viewer/src/ui/dialog.js`). The profile editor has undo and redo, an unsaved marker and a leave warning (`profileHistory.js`). The detail editor's open, import, export and publish actions are in one File menu, and its toolbar fits one row at 1400 px. In the 3D editor, undo names its step ("Undo: edit path-wall-south-gf"), and undoing a path edit redraws only the elements on that path. A veil with a spinner shows while a bundle loads, errors stay on screen until dismissed, the scene tree works from the keyboard, low-contrast text is raised to at least 4.5:1, the Edit tool has its own icon, and a separator never starts or ends a wrapped toolbar row. End-to-end tests answer the dialogs through `tests/e2e/dialogAnswers.js`.

**Live copy, Save to folder and detail review (2026-11-11).** `editor.html?live` opens a private, password-protected copy of the terraced house on the Pi that is saved as it is edited (`live-server/`, `oebf-live.service`). A bundle in memory has a Save to folder button that writes it into a folder and carries on there. Each detail in the scene tree has a button that opens it in the detail review page on the editor's bundle. Saving a profile on a bundle in memory now redraws the walls on it. Air is in the default material library: see-through in 3D, unfilled in 2D. See `docs/live-copy.md`.

**Lucide icons (2026-11-11).** Generic commands in the editors, the viewer and the launch page use Lucide icons (pinned at 1.72.0), drawn inline from `viewer/src/ui/icons.js` so they follow the button's colour and state. Undo, Redo and Help are icon-only. The building-specific icons (layer functions, planes, storey, arcs, logo) remain our own. The mapping is in `docs/ui-conventions.md`.

The sections below record delivery in the order it happened; the earlier tables are kept as a history.

---

## What Is Working

### Format specification

- 17 JSON schemas in `spec/schema/`, copied into both example bundles by `scripts/sync-schemas.mjs` (CI checks they match)
- Schemas: `manifest`, `model`, `path`, `profile`, `element`, `slab`, `junction`, `junction-geometry`, `detail`, `opening`, `object`, `symbol`, `array`, `grid`, `group`, `materials`, `ifc-mapping`
- `spec/commands.json`: the command vocabulary for `oebf apply`
- `model.json` now supports `units` field (`"mm"` or `"m"`, default `"mm"`)

### Example bundle — `terraced-house.oebf`

- Ground-floor walls: 4 elements, 4 paths, 1 cavity-wall profile
- Junctions: 4 corner junctions + 1 custom rule junction with JSON polygon-mesh geometry
- Arrays: 1 array (`array-front-fence-posts`) — InstancedMesh
- Materials library, structural grid entity, symbol entity, `OEBF-GUIDE.md`

### Viewer — complete

| Module | File | Status |
|---|---|---|
| Path arc-length sampler | `viewer/src/path/pathSampler.js` | Done, 11 tests |
| Sweep geometry engine | `viewer/src/geometry/sweepGeometry.js` | Done |
| Junction trim algorithm | `viewer/src/junction-trimmer.js` | Done, 50+ tests |
| Array distributor + renderer | `viewer/src/array/` | Done — InstancedMesh |
| Grid renderer | `viewer/src/grid/gridRenderer.js` | Done |
| .oebf + .oebfz loaders | `viewer/src/loader/` | Done |
| Profile SVG editor | `viewer/profile-editor.html` | Done — 2D canvas editor + guidelines + FFL + material picker + draw tools (#66) |

### Editor — v0.2 alpha + review batch 1

| Feature | File | Status |
|---|---|---|
| Homepage, layout, Three.js viewport | `viewer/editor.html`, `viewer/src/editor/editorScene.js` | Done |
| Bundle open/save (FSA API) | `viewer/src/editor/editor.js` | Done |
| Storey management | `viewer/src/editor/storeyManager.js` | Done |
| Reference grid overlay | `viewer/src/editor/gridOverlayManager.js` | Done |
| Guide lines (vertical + Z-axis horizontal) | `viewer/src/editor/guideManager.js` | Done — #59 #60 |
| Wall drawing tool | `viewer/src/editor/wallTool.js` | Done |
| Floor/slab drawing tool | `viewer/src/editor/floorTool.js` | Done |
| Junction rule editor | `viewer/src/editor/junctionEditor.js` | Done |
| Detail sub-assembly profiles | `viewer/src/editor/editor.js` | Done |
| Bundle writer/reader | `viewer/src/editor/bundleWriter.js` | Done |
| **User-configurable units (mm/m)** | `viewer/src/editor/units.js` | Done — #62 |
| **Drawing tool coordinate HUD + keyboard entry** | `viewer/src/editor/drawingTool.js` | Done — #63 |
| **Material + profile library browser** | `viewer/src/editor/libraryBrowser.js` | Done — #61 |
| **Default material/profile library** | `viewer/public/library/` | Done — 46 materials, 3 profiles |
| **Path node editing (move, insert, delete)** | `viewer/src/editor/pathEditTool.js` | Done — #64 |
| **Properties panel — node position (X/Y/Z)** | `viewer/src/editor/editor.js` | Done — #65 |
| **Profile editor — type, FFL, height limit, guidelines, material picker, draw tools** | `viewer/src/profile-editor/` | Done — #66 |

### IFC tools — `ifc-tools/`

| Module | Status |
|---|---|
| IFC importer CLI (`oebf ifc-import`) | Done — walls (axis, footprint, clipped, mapped, BREP bounding box), slabs, roofs, columns and beams (sections as region profiles), doors and windows (in or out of openings), layer and constituent sets, junction details (#133) |
| IFC exporter (`oebf ifc-export`) | Done — OEBF sweep → `IfcExtrudedAreaSolid`, junction details round trip |
| Bundle checker (`oebf validate`) | Done — schemas and cross-references |
| Command batches (`oebf apply`) | Done — validated, all or nothing, `--dry-run` |
| Browser IFC import and export | Done — `viewer/src/ifc/` (STEP reader and writer), used by the 3D editor |

### CI / tooling

- GitHub Actions: Vitest + Playwright (viewer) and pytest (ifc-tools); passing on push to main
- Library build script: `scripts/build-library.mjs` — CSV → `library.json`

---

## Scope Conformance (updated 2026-11-11)

Two suites check the repository against the original design (`docs/plans/2026-02-22-oebf-format-design.md`): `viewer/src/scope-conformance.test.js` and `ifc-tools/tests/test_scope_conformance.py`. The gaps they once documented (bezier and spline paths #97, sweep mode, caps and offsets #98, library dialect #100, undelivered spec items #101) are all fixed and the issues closed; no `test.fails` or `xfail` markers remain.

---

## Junction Detail System (#81) - Phases 1 and 2 and all five phases complete (2026-10-08)

Plan: `docs/plans/2026-10-08-junction-detail-system.md`. Delivered: `detail.schema.json`; optional `detail_id`, `location` and `detail_overrides` on junctions; `details` list in the model schema; example detail used by the four wall corners; pure resolvers in `viewer/src/detail/` (grid, level, location, parameters, usage); schema, integrity and geometry-consistency tests. Phase 2 loads details in all three bundle loaders and renders them: the four example corners are drawn from one shared detail (the SE corner uses a parameter override) in both the viewer and the editor. The demo archive `viewer/public/terraced-house.oebfz` was re-packed and a test now fails if it drifts from the example. Phase 3 slice 3a (2026-10-08) added the editor's pure logic in `viewer/src/detail-editor/`: document operations, validation, serialisation, reference-safe rename and delete, the `bottom` datum, and mirrored use of a detail. Slice 3b added the canvas logic and slice 3c the page itself: `viewer/detail-editor.html` opens a bundle (folder, `.oebfz` or `?demo`), draws a detail in plan or section, edits members, regions and parameters with undo and redo, previews parameter values, and saves. Slice 3d links it to the main editor: the Details tree opens it, a junction's properties open its detail, and a save refreshes only the affected 3D groups. Junction markers now sit at their real positions. Slice 3e adds assignment from the page: candidates and other junctions with a suggested grid location, a location picker, per-junction parameter overrides, the mirror flag, relocate and unassign, with the 3D view following each change. Phase 3 is complete. Phase 4 adds the building reference: a plan thumbnail on the detail page showing every junction coloured by the detail it uses, with a legend, a level filter, highlighting, Show in 3D editor, and an Also used at list in the main editor's junction properties. Phase 5 adds `oebf validate` (a bundle checker for people and LLMs), the guide section for details, and the IFC round trip of junction details; along the way it fixed level resolution for editor-made bundles and several files the editor wrote without a schema. Known gaps in imported bundles are tracked in #106. Design: `docs/plans/2026-10-08-detail-editor-design.md`.

**Detail editor test links (2026-11-09).** `detail-editor.html?bundle=<name>.oebf&detail=<id>` opens a served example bundle on a detail, for repeatable iteration: `?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section` and `?bundle=terraced-house.oebf&detail=detail-corner-cavity-butt` (`viewer/src/detail-editor/httpAdapter.js`). Saves stay in the page; Export, Detail JSON keeps an edit. The editor also has layers, annotations (lines, arcs, circles, dimensions, notes), fillet and chamfer, clipboard, select-under, DXF export and import, reference lines and a clip box (also in 3D), members measured from reference lines, per-member layer starts, profile layers drawn as repeating units (brick, block) with running or stack bond in 3D, insertion points on a layer's face or centre, staggered layer ends, and a tabbed right panel with a shortcut help (?); the review page exports an SVG or print-to-PDF sheet and a DXF. Tracked in #120.

**Detail review view, phase 1 and 2 (2026-11-08, issue #119).** `viewer/detail-axo.html` now shows a 2D drawing beside the 3D axonometric. The drawing (`viewer/src/detail-review/detailSvg.js`) is in sheet millimetres at a chosen scale (1:1 to 1:10), with tinted fills, category hatches (`hatches.js`), cut outlines at a pen weight and a datum line and scale bar. Weights come from `viewer/src/lineweights.js` (the pen series, defaults, profile `lineweights` and layer `outline_mm`). A Thin button draws every line as a hairline. Clicking an item in either pane selects it in both (`selection.js`; 3D pick prefers the smallest overlapping solid) and the right panel describes it. Prisms from `buildAxoModel` now carry a stable `id`, plus `profileId`, `layer` and `function` for members. Cut weights follow the layer function (structure 0.5 down to membrane 0.18); regions infer a function from the material category. Phase 3 (depth and repeat) is delivered: a detail region draws one unit and may repeat it (`repeat_x_m`, `repeat_y_m`, `count_x`, `count_y`, `stagger_x_m`, `depth_m`; `viewer/src/detail/regionRepeat.js`), in the 2D drawing, the axo 3D view and the main editor's junction geometry, with overlap and depth checks in the JS and Python validators. Phase 4 (overlays) is delivered: a colour overlay select recolours the 2D and 3D panes by subcontractor package, waterproofing and air barriers, or fire strategy, with a legend and no-data hatching (`viewer/src/detail-review/overlays.js`, `classification.js`). Materials carry `classification` and layers and regions carry `tags` (schemas, guide, `oebf validate`); all 59 NMB materials are tagged as a first pass. `scripts/sync-schemas.mjs` now also syncs the NMB bundle schemas. Phase 5 has started with the carbon overlay: per kg or per m3 bins from CarbonBench factors (`carbonbench_id` on a material, `scripts/sync-carbonbench.mjs` copies the factors into `properties.carbon`; 37 of the 59 NMB materials linked, 22 are no data). The construction sequence overlay is also delivered (`sequence` 1 to 99 on a material, layer or region; dark first to light last by rank; NMB materials given steps 1 to 12). The shearing layers overlay is delivered too (`shearing_layer`: site, structure, skin, services, space-plan, stuff; NMB materials tagged by judgement). The SfB overlay is delivered (2026-11-10): `sfb` in `classification` and `tags`, a CI/SfB code in brackets such as `(21)`, coloured by its first digit; the 59 NMB materials are tagged by judgement from their names (the `nmb_item` numbers are the book's own item numbers, not SfB). Leftovers delivered (2026-11-12, #134): a detail carbon total in the side panel, from overlap-aware volumes (`viewer/src/detail-review/visibleArea.js`, a scanline subtraction in paint order, so the solid drawn on top owns an overlap; `carbonTotal.js`); seen lines (a solid wholly beyond the cut is drawn as an outline at the seen weight, `drawRole` in `detailSvg.js`); `outline_mm` on a detail region (schema, validator, detail editor picker, drawing); and repeat on profile region layers (`depth_m` and `repeat_x_m` along the run, `repeat_y_m` rows up the profile, `offset_x_m` bond, `offset_y_m` first row; `layerRepeat` in `memberShapes.js`). `tests/e2e/detail-review.spec.js` now runs and passes locally. Still open: the SfB codes on the 59 NMB materials need a check against a real CI/SfB table. Plan: `docs/plans/2026-11-08-detail-review-view.md`.

**Detail axonometrics and the NMB example (2026-10-19, extended 2026-10-20).** `viewer/detail-axo.html` shows any detail in a bundle as an axonometric (isometric, military, plan and front presets, PNG export): members swept from their profiles plus the detail's own regions, with a list of the junctions that use it. Pure logic is in `viewer/src/detail-axo/detailAxo.js` and `loadDetailData.js`. `example/nmb-two-storey.oebf` is a two-storey building on a 3 m by 6 m grid using New Model Building (Waugh Thistleton, 2023) build-ups: 59 materials, wall, floor and roof types, 31 details traced from the book's drawings (about +/-10 mm, indicative), and 41 junctions placing 28 of the 31 details (`grid-secondary` adds mid-bay and mid-depth lines). The model has masonry upstands, glulam columns, a balcony, parapets, a riser and a roof storey so that the details have somewhere to go (plan: `docs/plans/2026-10-20-nmb-detail-coverage.md`). Three details have no junction because a 9 m by 6 m rectangle cannot hold them: the internal corner with a column, the roof against an external wall, and the core wall through the roof. The editor review of the same bundle (2026-10-20, section 4 of the plan) fixed multi-grid data loss, hierarchy storeys, slab thickness and elevation, openings, manual junctions and a default profile that failed validation; `tests/e2e/nmb-editor.spec.js` and `nmb-author.spec.js` cover it.

---

## Open Issues (2026-11-22)

GitHub milestones are the plan: `gh issue list --state open --milestone "<title>"`. Issues awaiting the user's choice carry the `decision-needed` label.

| # | Title | Milestone |
|---|---|---|
| #127 | Membranes and tapes: round 2 delivered (workspace 3D, live trial copy); awaiting the user's edits and answers (decision needed) | v0.5 |
| #168 | CI/SfB codes on the NMB materials need a check against a real CI/SfB table (decision needed) | v0.5 |
| #221 | Slab profiles aligned to a face: region layers in 3D and the detail drawings (#195 phase 2) | v0.5 |
| #222 | Sloping wall tops: follow-ups after #187 (detail views, coursed gables, bounded clips) | v0.5 |
| #218, #219, #220 | IFC export: one storey per bundle storey in the browser; slab property sets; start and end offsets in the Python exporter | v0.5 / - |
| #201 | Coursed walls: tooth T junctions; decide whether an example uses coursed walls (decision needed) | v0.5 |
| #202 | IFC export: parts per piece as an option; a foreign multi-piece wall with no Axis (the angled-end item could not be reproduced) | v0.5 |
| #117 | Quantities and embodied carbon panel | v0.6 |
| #217 | AI-assisted editing: command palette with an agent loop | v0.6 |
| #128 | Research: compare OEBF with IFC (tokens, readability, schema and CLI completeness) | v0.6 |
| #10 | Desktop wrapper: file watching for live LLM editing sessions (Tauri v2) | v1.0 |
| #150 | Live copy on its own subdomain | v1.0 |
| #129, #131, #132 | Junction-based IFC workflow; detail game; Archicad | Backlog |
| #104 | Parametric grid frame generator | Future |

---

## Known Limitations

| Limitation | Notes |
|---|---|
| Undo in the 3D editor redraws only for path edits; other steps (and the first edit after opening, which normalises `model.json`) reload the scene | Correct but slower on a large model |
| Playwright's pinned Chromium is not installed on the Pi; run with `PW_CHROMIUM=<headless_shell> npx playwright test -c playwright.local.config.js` | |

---

## Phase Completion

| Phase | Tasks | Status |
|---|---|---|
| Phase 1 — Format foundation | Tasks 1–6 | Complete |
| Phase 2 — Three.js viewer | Tasks 7–11 | Complete |
| Phase 3 — IFC tools | Tasks 12–13 | Complete |
| Phase 4 — Extended features | Tasks 14–20 | Complete |
| Phase 5 — Scene completeness & release | Tasks 21–29 | Complete — v0.1.0 tagged |
| Phase 6 — Browser editor (v0.2 alpha) | Tasks 30–42 | Complete — v0.2.0-editor-alpha |
| Phase 7 — Editor review batch 1 | PR #68 | Complete — #59 #60 #61 #62 #63 #64 #65 |
| Junction detail system | #81 and follow-ons | Complete — detail editor, building reference, `oebf validate`, detail review (#119, #120) |
| Phase 8 — Editor polish and spec conformance | #66, #69–#77, #91–#101, #133–#136 | Scope gaps closed; editor polish in progress (see Open Issues) |
