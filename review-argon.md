# Project Review: Open Editable BIM Format (OEBF)

**Date:** 2026-11-10
**Model:** Gemini 4 Argon (Medium)

---

## 1. Project Overview

**OpenEditableBimFormat** is an open, plain-text Building Information Modelling (BIM) format and browser-based authoring suite designed for direct inspection, version control, and editing by humans and Large Language Models (LLMs). Deployed at `https://architools.drawingtable.net/oebf/`, the project replaces monolithic binary or deeply nested STEP files with a directory bundle (`.oebf`) or Zstandard-compressed archive (`.oebfz`) where each building entity is a self-contained, human-readable JSON file validated by JSON Schema draft-07.

### Architecture and Components

- **Format Specification and Schemas (`spec/`):**
  - Defines 17 JSON Schemas in `spec/schema/`, covering `manifest`, `model`, `path`, `profile`, `element`, `slab`, `junction`, `detail`, `opening`, `object`, `symbol`, `array`, `grid`, `group`, `materials`, `ifc-mapping`, and `junction-geometry`.
  - Embeds `OEBF-GUIDE-template.md` and schemas inside every bundle for zero-dependency LLM context and offline validation.
  - Provides `spec/commands.json` for transactional, validated batch mutations via the CLI.
- **Browser Applications (`viewer/`):**
  - **3D Viewer (`viewer.html`, `viewer/src/main.js`):** Read-only Three.js inspection of `.oebf` folders and `.oebfz` archives.
  - **3D Authoring Editor (`editor.html`, `viewer/src/editor/editor.js`):** Full browser editor supporting the File System Access API and in-memory zip archives, wall and slab drawing, storey and grid management, path node editing, CSG wall openings (`three-bvh-csg`), instanced object arrays, undo/redo journalling (`editJournal.js`), snapping (`snapEngine.js`), and browser-side IFC import/export (`ifcImporter.js`, `ifcExporter.js`).
  - **Profile Editor (`profile-editor.html`, `viewer/src/profile-editor/editor.js`):** 2D cross-section assembly editor with layer bands, polygonal regions, lineweights, finished floor level (FFL) markers, and classification tags.
  - **Detail Editor (`detail-editor.html`, `viewer/src/detail-editor/main.js`):** 2D plan and section junction editor with multi-profile members, repeating brick/block/tile units, parametric constraints, SVG/DXF import and export, and a building reference thumbnail map.
  - **Detail Review and Axonometrics (`detail-axo.html`, `viewer/src/detail-axo/main.js`):** Synchronised 2D scale drawing (`detailSvg.js`) and 3D axonometric view (`detailAxo.js`) with seven analytical overlays (`overlays.js`): subcontractor packages, waterproofing/air barriers, fire strategy, embodied carbon (kg CO₂e/kg and kg CO₂e/m³ via CarbonBench), construction sequence, CI/SfB codes, and shearing layers.
- **Python CLI and IFC Tools (`ifc-tools/`):**
  - Provides `ifc-tools/src/oebf/cli.py` (`oebf ifc-import`, `oebf ifc-export`, `oebf validate`, `oebf apply`) backed by IfcOpenShell and `jsonschema`.
- **Reference Bundles (`example/`):**
  - `terraced-house.oebf`: Compact reference model (four walls, slab, door, 24 wall ties, five junctions, corner detail) measuring 8,300 tokens vs 18,600 tokens in plain IFC4.
  - `nmb-two-storey.oebf`: 2-storey mass timber and masonry reference model based on the Waugh Thistleton *New Model Building* (2023), with 59 classified materials, 31 traced construction details, and 41 placed junctions.

---

## 2. Current Health and Verification

- **Test Suites:** All 2,044 JavaScript unit tests across 126 Vitest files and all 420 Python `pytest` tests pass with zero failures and zero remaining `xfail` or `test.fails` scope-conformance markers in `viewer/src/scope-conformance.test.js` and `ifc-tools/tests/test_scope_conformance.py`.
- **Bundle and Schema Integrity:** `scripts/sync-schemas.mjs` confirms all schemas are synchronised across `spec/schema/` and the reference bundles, and `oebf validate` reports zero problems on both `terraced-house.oebf` and `nmb-two-storey.oebf`.
- **Strengths:**
  - Clear separation between pure domain/geometry modules and DOM/Three.js orchestration, enabling fast Node-based unit testing.
  - First-class treatment of architectural junctions and 2D/3D construction details, which sets OEBF apart from both proprietary BIM tools and IFCJSON.
  - Strict referential and schema validation (`additionalProperties: false` on core schemas, cross-reference checks in `ifc-tools/src/oebf/validate.py`).

---

## 3. Findings and Gaps Identified

1. **Documentation Drift Across Project Files:**
   - `README.md`, `docs/roadmap.md`, `docs/competitive-analysis.md`, and `docs/project-status.md` have not kept pace with recent delivery.
   - `README.md` lists outdated CLI syntax (`oebf ifc import` instead of `oebf ifc-import`) and omits `detail-editor.html`, `detail-axo.html`, `oebf validate`, `oebf apply`, and the `nmb-two-storey.oebf` bundle.
   - `docs/project-status.md` still lists closed issues (`#81`, `#82`, `#83`, `#91`, `#95`, `#96`, `#97`, `#98`, `#100`, `#101`, `#106`, `#118`) and claims six scope-conformance test failures that have since been fixed.
   - `docs/roadmap.md` dates from March 2026 (399 tests vs 2,464 today) and lists v0.3 and v0.4 features (snapping, inline properties, junction detail editor, openings) as unbuilt when they are already shipped.
2. **Monolithic Orchestrator Files and Dual IFC Implementations:**
   - `viewer/src/editor/editor.js` has grown to 2,726 lines, combining DOM bindings, modal dialogs, property form rendering, keyboard shortcuts, storage orchestration, and tool state.
   - IFC import/export now exists in two separate implementations: Python (`IfcOpenShell` in `ifc-tools/src/oebf/`) and browser JavaScript (`viewer/src/ifc/`). Keeping their supported entity coverage and round-trip behaviour aligned requires shared conformance fixtures.
3. **UI Consistency and Safety Across the Three Editors (Issue #136):**
   - The main 3D editor, detail editor, and profile editor use different toolbar layouts, file-opening conventions, and safety mechanisms.
   - `viewer/src/profile-editor/editor.js` lacks undo/redo and an unsaved-changes leave warning.
   - Native browser `window.prompt()` and `window.alert()` calls remain in use for creating storeys, guides, grid axes, and project names.
   - Undo in `viewer/src/editor/editor.js` triggers a full scene reload rather than a targeted entity refresh.
4. **Detail Review and Membrane Representation Gaps (Issues #117, #127, #134, #135):**
   - Detail review (`detailSvg.js`) does not yet calculate an overlap-aware embodied carbon total (kg CO₂e) per detail because detail regions overlap profile members.
   - Repeat parameters (`repeat_x_m`, `depth_m`) render on detail regions (`regionRepeat.js`) but not yet on profile assembly layers.
   - Membranes and tapes (Issue #127) need a dedicated drawing convention so they remain visible in 2D and free of z-fighting in 3D.
5. **AI Integration and Live File-Watching Workflow (Issues #10, #128):**
   - While OEBF is built for LLM editing and includes `OEBF-GUIDE-template.md` and `commands.json`, the in-browser AI command palette (`docs/ai-integration-plan.md`), empirical LLM edit-accuracy benchmarks (Issue #128), and live file-watch reloading (Issue #10) are not yet implemented.
6. **Tooling Hygiene:**
   - `ifc-tools/pyproject.toml` still has the placeholder description `Add your description here`.
   - Playwright end-to-end tests in `viewer/tests/e2e/` (including `detail-review.spec.js`) are not all exercised locally.

---

## 4. Recommendations

### Immediate Priorities (Documentation and UI Polish)
- **Consolidate and update documentation:** Refresh `README.md`, `docs/project-status.md`, `docs/roadmap.md`, and `docs/competitive-analysis.md` to reflect the current 2,464-test baseline, the shipped detail editor and detail review suite, the NMB two-storey bundle, and the 13 active GitHub issues.
- **Unify the three editors (Issue #136):**
  - Extract a shared toolbar and modal component library to replace all `window.prompt()` and `window.alert()` calls with validated inline modals.
  - Add `editJournal.js` undo/redo and `beforeunload` dirty-state protection to the profile editor (`viewer/src/profile-editor/editor.js`).
  - Refactor `viewer/src/editor/editor.js` into smaller domain controllers (eg property panel controller, toolbar controller, modal manager) and scope undo/redo to reload only modified entity groups.

### Short-Term Technical Delivery (Details, Carbon, and CAD Precision)
- **Complete detail review and embodied carbon calculations (Issues #117, #134):**
  - Implement 2D polygon boolean clipping (or priority subtraction where detail regions overlap member layers) to compute accurate net material areas and embodied carbon totals (kg CO₂e/m run) in the detail review view and a building-wide quantities and embodied carbon panel.
  - Extend `regionRepeat.js` to render repeating units defined on profile assembly layers, and add projection of seen lines beyond the cut plane.
- **Resolve membranes and tapes (Issue #127) and detail CAD tools (Issue #135):**
  - Define membrane layers as zero-thickness or fixed-pen-weight path offsets that render above adjacent fills in 2D SVG and with deterministic polygon offset in 3D.
  - Extend detail editor trim/extend operations (`canvasEdit.js`) from rectangular regions to lines and arcs, and add canvas base-point picking for move, rotate, and mirror tools.

### Medium-Term Strategic Priorities (IFC, AI Workflow, and Parametric Frame)
- **Expand and align IFC interoperability (Issues #128, #129, #133):**
  - Extend IFC import to handle non-rectangular column/beam profiles (`IfcIShapeProfileDef`, `IfcCircleProfileDef`, arbitrary polygons), `IfcMaterialConstituentSet`, and boolean-clipped wall bodies.
  - Create a shared cross-test suite that verifies parity between the browser JS IFC importer/exporter (`viewer/src/ifc/`) and the Python IfcOpenShell CLI (`ifc-tools/src/oebf/`).
  - Build the empirical LLM editing benchmark on top of `tools/compare_ifc_tokens.py` and `test_llm_harness.py` to measure edit accuracy and token cost across multi-step tasks.
- **Deliver live external LLM file-watching before full Tauri packaging (Issue #10):**
  - Before building the full Tauri v2 desktop wrapper, add a lightweight Vite dev-server SSE/WebSocket file-watch endpoint (or File System Observer polling in Chromium) so external CLI agents (such as Claude Code or Gemini) editing `.oebf` files trigger immediate partial scene reloads in the browser editor.
- **Build the parametric grid frame generator (Issue #104):**
  - Use `oebf apply` command batches (`spec/commands.json`) as the output target of the parametric grid frame generator so generated grids, storeys, columns, beams, slabs, and grid-located junctions are written as standard, diffable OEBF entities.
