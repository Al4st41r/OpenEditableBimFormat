# Bundle and Repository Layout

This document describes the file layout of an OEBF `.oebf` bundle and the structure of this repository.

## Bundle Directory Layout

An OEBF model is a directory with a `.oebf` extension (or a Zstandard-compressed tar archive with a `.oebfz` extension). Every entity lives in its own JSON file with a human-readable slug ID, a `$schema` pointer and a `description` field.

```text
project.oebf/
  manifest.json            # format version, project metadata, coordinate system
  model.json               # ordered lists of entity IDs by type
  OEBF-GUIDE.md            # LLM editing guide embedded in every bundle
  paths/                   # path-*.json — polyline, arc, bezier and spline paths
  profiles/                # profile-*.json + *.svg — cross-section assemblies
  elements/                # element-*.json — path and profile bindings
  junctions/               # junction-*.json — trim rules and custom geometry
  details/                 # detail-*.json — reusable 2D/3D construction details
  openings/                # opening-*.json — door and window cuts in walls
  objects/                 # object-*.json — placed doors, windows and fittings
  spaces/                  # space-*.json — rooms as a seed point; boundary and areas derived from the walls
  arrays/                  # array-*.json — parametric instance distributions
  slabs/                   # slab-*.json — horizontal planar elements
  grids/                   # grid-*.json — structural coordination grids
  symbols/                 # symbol-*.json — reusable parametric components
  groups/                  # group-*.json — logical groupings of entities
  materials/library.json   # project material library (all materials in one file)
  ifc/mapping.json         # optional OEBF-to-IFC class and property-set mapping
  schema/                  # embedded JSON Schemas for offline validation
```

## Repository Layout

```text
spec/
  schema/                  # JSON Schema draft-07 definitions (source of truth)
  commands.json            # command vocabulary for `oebf apply`
  validation-codes.json    # machine-readable problem codes, severities and hints
  OEBF-GUIDE-template.md   # editing guide copied into every bundle
example/
  terraced-house.oebf/     # compact 1-storey cavity-wall reference bundle
  nmb-two-storey.oebf/     # 2-storey mass timber and masonry bundle with 31 details
  membrane-trial.oebf/     # trial bundle for membranes and tapes
viewer/                    # Three.js + Vite browser applications
  index.html               # overview page with example gallery
  launch.html              # applications launcher (viewer, model editor, workspace)
  viewer.html              # read-only 3D viewer
  editor.html              # 3D authoring editor
  workspace.html           # 2D/3D profile and detail editor, plus review mode
  src/                     # loaders, geometry, editor, detail, IFC and snapping modules
  tests/e2e/               # Playwright end-to-end tests
ifc-tools/                 # Python CLI: validate, check, apply, pack, unpack, ifc-import, ifc-export, mcp
  src/oebf/
  tests/                   # pytest test suite
  bench/                   # LLM edit benchmark harness and results (#128)
desktop/                   # Tauri v2 desktop wrapper with Rust file-watching crate
live-server/               # server backend for private live-edited bundles
scripts/                   # schema sync, material library build, skill and llms.txt build
skills/oebf/               # OEBF guide packaged as an Agent Skill (generated)
.claude-plugin/            # Claude Code plugin and marketplace manifests
llms.txt                   # OEBF guide index for web-reading agents (generated)
docs/
  decisions/               # architecture decision records
  plans/                   # implementation plans
  research/                # benchmarks and format comparisons
  agent-skill.md           # Agent Skill and llms.txt documentation
  mcp.md                   # MCP server documentation
  project-status.md        # delivered work and current test counts
  roadmap.md               # milestones and version history
```
