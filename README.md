# OpenEditableBimFormat (OEBF)

[![CI](https://github.com/Al4st41r/OpenEditableBimFormat/actions/workflows/ci.yml/badge.svg)](https://github.com/Al4st41r/OpenEditableBimFormat/actions/workflows/ci.yml)
[![Software Licence: Apache-2.0](https://img.shields.io/badge/code-Apache--2.0-blue.svg)](LICENSE)
[![Schemas Licence: Apache-2.0](https://img.shields.io/badge/schemas-Apache--2.0-blue.svg)](spec/LICENSE.md)
[![Specification Licence: CC BY 4.0](https://img.shields.io/badge/spec%20text-CC%20BY%204.0-lightgrey.svg)](LICENSE-docs)
[![Live Apps](https://img.shields.io/badge/try%20live-architools.drawingtable.net-2a6f97.svg)](https://architools.drawingtable.net/oebf/editor.html?demo=nmb-two-storey)

An open, plain-text BIM bundle format (JSON and SVG) with path-first geometry, first-class construction details and junctions, and direct editing tools for people and language models.

![OEBF workspace showing a 1:5 external wall slab-edge construction detail beside its 3D axonometric view and material schedule](docs/assets/workspace-review.png)

*Workspace (review mode): a 1:5 external wall slab-edge detail beside its synchronised 3D axonometric view, grid locations and material schedule in the 2-storey mass timber reference bundle.*

---

## Try It in Your Browser (No Install)

Every example opens directly in the browser with no download, account or installation.

- **[Open the 2-storey mass timber model in the 3D editor](https://architools.drawingtable.net/oebf/editor.html?demo=nmb-two-storey)** — 59 materials, 31 construction details and 41 placed junctions on a structural grid.
- **[Open the 1-storey terraced house in the 3D editor](https://architools.drawingtable.net/oebf/editor.html?demo=terraced-house)** — compact cavity-wall example with openings, wall ties and corner details.
- **[Inspect a 2D and 3D construction detail in the workspace](https://architools.drawingtable.net/oebf/workspace.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section)** — edit profile layers and detail regions with live 3D feedback.
- **[Open detail review mode](https://architools.drawingtable.net/oebf/workspace.html?bundle=nmb-two-storey.oebf&detail=detail-nmb-ew-slab-edge-section&mode=review)** — analytical overlays for subcontractor packages, waterproofing, fire strategy, embodied carbon (kg CO₂e) and construction sequence.
- **[Inspect a coursed brickwork corner detail](https://architools.drawingtable.net/oebf/workspace.html?bundle=terraced-house.oebf&detail=detail-corner-cavity-butt)** — interlocking brick courses at a right-angle cavity corner.
- **[Overview and all applications](https://architools.drawingtable.net/oebf/)** — viewer, model editor and workspace.

![OEBF 3D model editor showing the 2-storey mass timber building](docs/assets/editor-nmb.png)

*Model editor: the 2-storey mass timber and masonry model with placed junction details, storeys and structural grids.*

---

## Quick Start

### Run the Validator Without Cloning (Requires [uv](https://docs.astral.sh/uv/))

```bash
# Validate any .oebf folder or .oebfz archive against its schemas and cross-references
uvx --from "git+https://github.com/Al4st41r/OpenEditableBimFormat#subdirectory=ifc-tools" oebf validate model.oebf

# Or install the CLI permanently
uv tool install "git+https://github.com/Al4st41r/OpenEditableBimFormat#subdirectory=ifc-tools"
```

### Use With an AI Coding Agent

```bash
npx skills add Al4st41r/OpenEditableBimFormat                       # any agent supporting Agent Skills
/plugin install oebf --marketplace Al4st41r/OpenEditableBimFormat   # Claude Code
```

Web-reading agents can load the format guide directly from [`architools.drawingtable.net/oebf/llms.txt`](https://architools.drawingtable.net/oebf/llms.txt). For tool-driven editing over stdio, run `oebf mcp <bundle>` (see [docs/mcp.md](docs/mcp.md) and [docs/agent-skill.md](docs/agent-skill.md)).

### Run the Browser Apps Locally

```bash
git clone https://github.com/Al4st41r/OpenEditableBimFormat.git
cd OpenEditableBimFormat/viewer && npm install && npm run dev
```

Open the URL Vite prints and choose one of the built-in examples or open `example/terraced-house.oebf/`.

---

## Why OEBF

Existing BIM formats are built for specialist desktop applications, not for inspection in a text editor, version control or direct editing by language models. IFC STEP files tie every wall to dozens of numbered entity references; proprietary binary formats such as `.rvt` and `.pln` cannot be read or diffed at all.

OEBF stores a building as a directory bundle (`.oebf`) or Zstandard archive (`.oebfz`) with one JSON file per entity and one SVG file per profile:

- **Path-first geometry:** every linear element sweeps a 2D cross-section profile (layered bands, polygonal regions and coursed units such as bricks or studs) along a 3D path (polyline, arc, bezier or spline). Coursed layers show in the 2D views and, on request, in 3D; they bond at right-angle, obtuse and acute corners and T junctions, with cut units where the angle is not 90 degrees ([decision record](docs/decisions/2026-12-14-angled-corner-bonds.md)). A wall top can slope or follow the underside of a slab or roof (`top_attach`), and a roof slab can take one slope per edge, which gives its ridges, hips and valleys (`edge_slopes_deg`).
- **Rooms from a seed point:** a space stores a name, a storey and one seed point. Its boundary, net and gross areas and perimeter are derived from the walls each time, so they never go stale.
- **First-class junctions and details:** where elements meet is stored as a named entity with explicit trim rules (butt, mitre or custom geometry) and a reusable 2D and 3D construction detail placed by grid location and level.
- **Readable and self-describing:** human-readable slug IDs (`element-wall-south-gf`, not GUIDs), metres throughout, right-hand Z-up coordinates, embedded JSON Schemas and an embedded `OEBF-GUIDE.md` in every bundle.
- **Deterministic validation and round-trip IFC:** `oebf validate --json` and `oebf check` verify schemas, cross-references and design rules; IFC 4x3 import and export run both in the browser and through the Python CLI (IfcOpenShell). An imported GlobalId is written back on export, and the Python import reports what each IFC class became and keeps the building storeys.
- **Queries and reviewable edits:** `oebf query` runs SQL over a bundle, with derived lengths, areas, volumes and carbon. `oebf diff` compares two bundles. `oebf mcp` undoes a commit byte for byte and keeps its undo history beside the bundle, so it survives a restart ([docs/mcp.md](docs/mcp.md)).

See [docs/bundle-layout.md](docs/bundle-layout.md) for the full bundle directory structure and repository layout.

---

## How OEBF Compares With Other Open Formats

| Aspect | OEBF | IFC (STEP) | BimDown | Speckle | BHoM |
|---|---|---|---|---|---|
| **Storage** | Plain JSON and SVG folder (`.oebf`) or Zstd archive (`.oebfz`) | Monolithic STEP text or XML file | CSV tables and GeoJSON per level, YAML schemas | Object graph synced through a server | In-memory C# object model serialised to JSON |
| **Git diffs** | One file per entity; clean line diffs | Noisy numbered entity references | Clean CSV/GeoJSON diffs | Server-side commits, not git | Possible, though schema is code-first |
| **Modelling scope** | Construction level: walls, slabs, openings, arrays, profiles, junctions and details | Broad whole-building and infrastructure standard | Broad LOD 200: architecture, rooms, stairs, structure, MEP and sheets | Broad cross-tool geometry and data exchange | Structural, environmental and multidisciplinary engineering |
| **Junctions and details** | First-class entities with parametric 2D/3D details and analytical overlays | None (implicit geometry intersections) | Joins derived at build time; not stored | None | None |
| **Materials and carbon** | Project material library with density, conductivity and kg CO₂e | Supported via property sets and material layers | Fixed 15-material enum; no carbon fields | Carried from host authoring tools | Dedicated LifeCycleAssessment toolkit |
| **Direct LLM editing** | Designed for direct file edits, JSON Patch, Agent Skill and MCP server | Verbose numbered references; error-prone for smaller models | Compact CSV/GeoJSON with an Agent Skill | Requires API or connector | Requires C# / scripting environment |
| **Interoperability** | IFC 4x3 import and export (browser and Python CLI); Archicad through IFC; not buildingSMART certified | Industry exchange standard | IFC import/export, glTF, DXF, PDF and Revit add-in | Connectors for Revit, Rhino, Grasshopper, Archicad, Blender, etc | Adapters for Revit, Rhino, ETABS, GSA, SPECKLE, etc |

For a measured side-by-side comparison of OEBF and BimDown on the same building, see [docs/research/bimdown-comparison.md](docs/research/bimdown-comparison.md). For tool-level positioning against Revit, Archicad, Bonsai and FreeCAD, see [docs/competitive-analysis.md](docs/competitive-analysis.md).

---

## LLM Editing Benchmark

We benchmarked Claude Opus 5.5 and Haiku 5.5 on 10 real editing tasks (moving openings, thickening insulation, adding walls and storeys, deleting arrays, querying values) across both OEBF and IFC 4x3.

| Metric (terraced house, 30 runs per column) | OEBF (whole files) | OEBF (JSON Patch) | IFC 4x3 (STEP) |
|---|---|---|---|
| Opus 5.5, correct first time | 30/30 | 30/30 | 30/30 |
| Haiku 5.5, correct first time | 28/30 | 27/30 | 23/30 |
| Haiku 5.5, valid first time | 30/30 | 30/30 | 27/30 |
| Haiku 5.5, mean output tokens per task | 2,687 | 1,951 | 3,734 |
| Haiku 5.5, mean time per task | 11.1 s | 9.0 s | 17.8 s |

With JSON Patch edits, OEBF required roughly half the output tokens and half the generation time for Haiku 5.5, with zero schema errors. Full methodology, NMB 2-storey results and raw logs are in [docs/research/llm-edit-benchmark.md](docs/research/llm-edit-benchmark.md).

---

## Frequently Asked Questions

### Can an LLM edit an OEBF bundle directly?

Yes. Every entity is a small, self-contained JSON file with a descriptive filename and `$schema` field, and every bundle embeds `OEBF-GUIDE.md`. Agents can edit files directly, apply validated batches via `oebf apply`, query the model with `oebf query`, or connect over MCP with `oebf mcp <bundle>`, where an edit can be undone byte for byte. Running `oebf validate --json` and `oebf check --json` gives structured pointers and hints for self-correction.

### Does OEBF replace IFC?

No. IFC is the international exchange standard for whole-building coordination across disciplines. OEBF is an authoring and editing format focused on plain-text clarity, construction build-ups, junctions and AI workflows. Both the browser editor and the Python CLI import from and export to IFC 4x3 so models can round-trip with Revit, FreeCAD, Bonsai and BIMvision, and with Archicad ([docs/archicad.md](docs/archicad.md)).

### Why a directory of files instead of a single file?

Splitting entities into separate files keeps each edit local, produces readable git diffs and lets an agent load only the walls, profiles or junctions relevant to a task rather than the entire model. When you need a single file for sharing or browser upload, `oebf pack` compresses the directory into a deterministic `.oebfz` Zstandard archive.

### What can OEBF model today, and what is out of scope?

OEBF models walls, slabs, doors and windows (CSG openings), structural grids, parametric arrays, layered and coursed cross-section profiles, sloping wall tops, first-class junctions, 2D/3D construction details with analytical overlays and embodied carbon quantities, and rooms (spaces) derived from the walls. Stairs, MEP systems and full architectural drawing sheets are not yet supported (see the [open issue tracker](https://github.com/Al4st41r/OpenEditableBimFormat/issues)).

### Is the IFC import certified?

No. OEBF is not a buildingSMART certified IFC application. The [certification gap report](docs/research/2026-12-14-ifc-import-certification-gaps.md) imported the 30 buildingSMART Simple-Scene files in IFC2X3, IFC4 and IFC4.3. Both importers read all 30 without an error, but neither would be eligible today: of the 13 criteria scored, the Python importer passes one, partly passes five and fails seven, and the browser importer passes one, partly passes three and fails nine. Colours, georeferencing, quantity sets, assemblies and groups are not kept, and all geometry that is not a sweep is approximated. The report lists the gaps and the issues that track them. Until every test file imports and exports successfully, OEBF is not published to PyPI or npm.

### Can I use OEBF in commercial or closed-source software?

Yes. The code and the JSON schemas are licensed under Apache-2.0, which permits commercial and closed-source use and includes an express patent grant. The specification text (the format guide) and the documentation are licensed under CC BY 4.0: you can copy and adapt them if you give attribution. The bundles you author are your own data.

---

## Command-Line Tools

```bash
cd ifc-tools
uv run oebf validate ../example/terraced-house.oebf          # schema and cross-reference validation
uv run oebf validate --json ../example/terraced-house.oebf   # machine-readable output with JSON pointers and hints
uv run oebf check ../example/terraced-house.oebf             # validation plus design-rule checks
uv run oebf apply ../example/terraced-house.oebf cmds.json --dry-run
uv run oebf pack ../example/terraced-house.oebf ./terraced-house.oebfz
uv run oebf unpack ./terraced-house.oebfz ./unpacked.oebf
uv run oebf ifc-import path/to/model.ifc --output ./output.oebf/   # prints a report of what each IFC class became
uv run oebf ifc-import path/to/model.ifc --output ./output.oebf/ --json   # the import report as JSON
uv run oebf ifc-import arch.ifc struct.ifc --output ./output.oebf/   # several files into one bundle; shared GlobalIds keep the first copy
uv run oebf ifc-import mep.ifc --into ./output.oebf/   # merge into an existing bundle
uv run oebf ifc-export ../example/terraced-house.oebf --output ./model.ifc
uv run oebf mcp ../example/terraced-house.oebf               # MCP server on stdio (docs/mcp.md)
uv run oebf query ../example/terraced-house.oebf "SELECT sum(length_m) FROM elements"   # SQL over the model
uv run oebf diff before.oebf after.oebf                                  # what changed between two bundles
```

`oebf apply` validates the result before writing and leaves the bundle untouched if any command introduces an error.

---

## Documentation and Contributing

- [Specification site](https://al4st41r.github.io/OpenEditableBimFormat/) — getting started, the format guide, an entity reference generated from the schemas, and the schemas at stable URLs (`https://al4st41r.github.io/OpenEditableBimFormat/schema/0.1/<name>.schema.json`, catalogue at `schema/catalog.json`) for editor autocompletion.
- [Bundle and repository layout](docs/bundle-layout.md) — entity directories, schemas and codebase map.
- [Agent Skill and llms.txt](docs/agent-skill.md) — installing and updating the AI agent skill.
- [MCP server](docs/mcp.md) — running `oebf mcp` with Claude Code or other MCP clients.
- [Archicad workflow](docs/archicad.md) — IFC exchange with Archicad, Translator settings and limits.
- [Project status](docs/project-status.md) — recent deliveries, known limitations and test counts.
- [Roadmap](docs/roadmap.md) — release history and upcoming milestones.
- [Contributing guide](CONTRIBUTING.md) — local setup, test suites, sync scripts and pull request workflow.

---

## Tech Stack

| Layer | Technology | Notes |
|---|---|---|
| Format | JSON Schema draft-07, SVG | Absolute metre coordinates, right-hand Z-up |
| Compression | Zstandard (`.oebfz`) | `fzstd` WASM for in-browser decompression |
| Browser apps | Three.js 0.170+, Vite 6, Vitest, Playwright | `InstancedMesh` arrays, GPU clipping planes for junctions |
| IFC tools | Python 3.12+, IfcOpenShell, uv; browser STEP reader and writer | Both CLI and in-browser IFC 4x3 import and export |
| CSG | `three-bvh-csg` | Openings cut through wall layers; curved junction trim |
| Desktop | Tauri v2 (`desktop/`) | Rust `notify` crate for live file watching (#10, in progress) |
| Validation | `ajv` (browser), `jsonschema` (`oebf validate`) | Schemas embedded in every bundle |

---

## Status

| Release | Theme | Status |
|---|---|---|
| [v0.1.0](https://github.com/Al4st41r/OpenEditableBimFormat/releases/tag/v0.1.0) | Format, schemas, read-only viewer and IFC CLI | Released |
| v0.2.0-editor-alpha | Browser 3D editor and profile editor | Tagged |
| [v0.4.0](https://github.com/Al4st41r/OpenEditableBimFormat/releases/tag/v0.4.0) | Browser IFC, snapping, junction detail system, detail review and coursed walls | Released |
| v0.5 | Workspace unification, geometry correctness, `oebf check` and `oebf mcp` | In progress on `main` |
| v0.6 | Whole-building quantities and carbon, AI command palette and benchmarks | Planned |
| v1.0 | Desktop app with live file watching (#10) and format freeze | Planned |

---

## Licence

| Part | Licence | File |
|---|---|---|
| Code (`viewer/`, `ifc-tools/`, `live-server/`, `desktop/`, `scripts/`) | [Apache-2.0](LICENSE) | `LICENSE` |
| JSON schemas and vocabularies (`spec/schema/`, `spec/commands.json`, `spec/validation-codes.json`) and example bundles (`example/`) | [Apache-2.0](LICENSE) | `LICENSE` |
| Specification text (`spec/OEBF-GUIDE-template.md` and its copies: `OEBF-GUIDE.md` in each bundle, `skills/oebf/`, `llms.txt`) | [CC BY 4.0](LICENSE-docs) | `LICENSE-docs` |
| Documentation (`docs/`, `README.md`, `CONTRIBUTING.md`) | [CC BY 4.0](LICENSE-docs) | `LICENSE-docs` |

[`spec/LICENSE.md`](spec/LICENSE.md) gives the licence of each file in `spec/`. The schema and guide copies inside a bundle keep these licences; the rest of a bundle is your own data.
