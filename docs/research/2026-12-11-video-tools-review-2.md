# Review of the Tools in Two Further Shared Videos

**Date:** 2026-12-11
**Scope:** Two YouTube videos the project owner shared, the tools they show, and what OEBF can learn from them. This follows [`2026-12-09-video-apps-review.md`](2026-12-09-video-apps-review.md) (the earlier review), and uses its method and format.
**Method:** Each video's metadata and description were fetched with yt-dlp (2026.12.06). Neither video's captions could be fetched: HTTP 429 at first, then "no subtitles". The Short's description is empty, so its five tools were identified from frames, which show each tool's name and GitHub URL. The full-length video's description lists every repository by URL. Frames sampled at each chapter showed what the presenter demonstrated. Media was kept in a temporary directory and deleted after use. Facts about each tool come from its README, files in its repository, or GitHub API metadata, all read on 2026-12-11. Statements marked **Inference** are this review's judgement, not sourced fact.

---

## 1. Summary

- The two videos show 13 tools. Two were covered in the earlier review: Pascal Editor and Humanizer. The other 11 are new, although OpenConstructionDesign comes from the organisation behind OpenConstructionERP, which the earlier review covered.
- **Video 1** (LandSpace Architecture, the channel of the earlier review) shows five BIM tools. Four of them are new BIM authoring or checking tools, each with an MCP server: OpenConstructionDesign, BIMCraft, IFC-Lite and Massing. The fifth, AEC Model Bridge, is an MCP bridge to Revit.
- **Video 2** (Tim Fairley, a construction estimator) shows seven free repositories and a bonus agent, chosen for contractors: take-off, PDF markup, PDF-to-Markdown, agent skills, a skill security scanner and an always-on agent. Only Pascal Editor handles building models.
- What is new since the earlier review:
  - Approval by a person is now the norm, not just a rehearsal by the agent. In OpenConstructionDesign and AEC Model Bridge, the agent cannot approve its own change. Only a person's Apply, in the application's own window, writes the change.
  - A read-only mode appears in three of the five tools in video 1, and AEC Model Bridge also marks each tool with a read-only hint.
  - IDS (buildingSMART's Information Delivery Specification) checking is offered by three of them: AEC Model Bridge, Massing and IFC-Lite.
  - Skills are now an attack surface. NVIDIA's SkillSpector scans skills and MCP servers before installation, and the presenter of video 2 asks Claude to scan each repository for malware before he installs it.
- None of the 13 tools stores the model as a folder of small, schema-validated text files, and none models construction details as entities. BIMCraft and OpenConstructionDesign have layered walls with mitred joins, but no detail library. OEBF's two main differences from the earlier review still hold.
- All five of the earlier review's "should implement" recommendations shipped on 2026-12-11 (#283, #284 and #261, #285, #286, #287). OEBF also now has an Apache-2.0 licence.
- **New recommendation 1:** give `oebf mcp` a `--read-only` mode, and add MCP tool annotations (`readOnlyHint`, `destructiveHint`) to its tools.
- **New recommendation 2:** add an approval mode, in which an agent's `commit` does not write. Instead, it hands the staged change to the open editor or to `oebf approve`, and a person applies it.
- **New recommendation 3:** scan `skills/oebf` and the MCP server with SkillSpector in CI. Do this before OEBF lists them on skills.sh and the MCP Registry, the step that #261 has left to do.

---

## 2. Video 1: "BIM AI Tools GitHub" (LandSpace Architecture)

### 2.1 The Video

| Video | Title (yt-dlp) | Channel | Published | Length | Tools shown, in order 5 to 1 |
|---|---|---|---|---|---|
| [lcb-XDOcLpA](https://www.youtube.com/shorts/lcb-XDOcLpA) | BIM AI Tools GitHub (card: 5 AI tools for ... GitHub this week) | LandSpace Architecture | 2026-12-09 | 70 s | OpenConstructionDesign, AEC Model Bridge, Massing, IFC-Lite, BIMCraft |

The format is the same as in the earlier review. Each tool gets a card with its name, repository URL, star count, a one-line claim and two tags, over footage from its README. The video ends with the usual call to comment for the channel's newsletter. Star counts shown on screen (71, 128, 140, 474 to 492, 1.2k) are lower than the GitHub API's on 2026-12-11, which are given below.

### 2.2 BIMCraft (number 1)

- **Shown:** "An open-source take on Revit, written from scratch in Rust and built for AI agents." Tags: "1.2k stars in 6 weeks", "Built for AI agents". Footage of a brick house, a dimensioned plan, a section and a drawing sheet.
- **Repository:** [IPedrax/BIMCraft](https://github.com/IPedrax/BIMCraft). The GitHub API reports Apache-2.0; the README states "MIT OR Apache-2.0", and Apache-2.0 alone for a build with the `.rvt` reader. 1,379 stars, created 2026-10-15.
- **What it does:** a desktop modeller in the manner of Revit, for architecture, structure, rebar, plumbing, electrical, lightning protection and data cabling. It produces plans, sections, elevations, schedules and PDF sheets. It reads the metadata of `.rvt` files, and offers peer-to-peer co-editing.
- **Data model and format:** `.bimc` is a zip of `project.json` and `pieces.json` (`crates/core/src/bimc.rs`). The JSON inside can be read, but the file is one compressed archive, and no schema language is named.
- **Editing paradigm:** every edit is a command (`id {json params}`, lengths in mm). The desktop UI, the CLI, scripts and MCP all run the same commands, with validation after each command and an undo step for each. Scripts can name their results (`@walls = wall {...}`).
- **AI features:**
  - `bimcraft-cli mcp` runs on stdio with a small tool set: `execute`, `script`, `list_commands`, `inspect_model`, `query_elements`, `schedule`, `render`, `new_model`, `open`, `save`, and Python add-in tools.
  - `script {atomic, dry_run}` is all or nothing, as one undo step. A dry run lists what would be made, changed or removed, then rolls back.
  - `mcp --connect` drives the open window through a local port with a token, so the user sees each agent edit as an undo step.
  - A `--read-only` flag, and a project setting, "Allow agents to edit this project".
  - One Claude Code skill (`skills/bimcraft-pyaddins/SKILL.md`), installed with `bimcraft-cli skill install`. No `llms.txt` was found.
- **Walls:** compound walls with layers ordered from the exterior (structure, substrate, thermal, membrane, finish), six location lines, mitred joins at any angle, nodes of three or more walls, and wall tops attached to roofs or floors (`crates/core/src/walls.rs`). Walls are chains of points, not profiles swept along paths. There is no library of construction details.
- **IFC:** IFC2x3 and IFC4 import; IFC4 export, with compound walls exported as material layer sets. `ci/validate_ifc.py` checks the output.
- **Maturity:** v1.0.0-pre.1 on 2026-12-09, after 14 releases. Release binaries are offered for Windows, macOS and Linux; no crates.io, npm or PyPI package was found. Recent CI runs were mostly cancelled, so the CI status is unclear.
- **Inference:** BIMCraft is the closest tool in this review to OEBF's construction concerns, because of its layered walls and multi-wall joins. Its star count rests on the "open-source Revit" claim, not on its file format.

### 2.3 IFC-Lite (number 2)

- **Shown:** "Open, query, edit and validate IFC models right in your browser, and let AI query the model data." Tags: "WebGPU viewer", "MCP server". Footage of a house, a model-placement panel and a section view.
- **Repository:** [LTplus-AG/ifc-lite](https://github.com/LTplus-AG/ifc-lite). MPL-2.0, 517 stars, created 2026-01-10. Latest release v16.0.0, on 2026-12-07.
- **What it does:** an IFC toolkit written in Rust, compiled to WebAssembly, with about 80 TypeScript packages. It parses, views (WebGPU), queries, edits, validates and exports IFC, and ships a CLI, a server and an MCP server. It can author simple elements (`@ifc-lite/create`: walls, slabs, beams, columns, stairs, roofs) and host openings in walls.
- **Data model and format:** IFC itself, held in memory as columns. It also reads IFC5 (IFCX JSON) and writes Parquet, glTF, JSON-LD and CSV. Rule sets have their own `.rules.json` format.
- **AI features:**
  - `@ifc-lite/mcp` (v0.38.0), on stdio or Streamable HTTP, with more than 100 tools filtered by scope.
  - `--read-only` hides the mutation tools. Bearer tokens (`--token`, `--read-only-token`) and `--allow` path limits are supported.
  - Draft layers with a dry-run merge and a review request (`create_draft_layer`, `dry_run_merge`, `request_review`). Mutations can be listed as a diff and undone.
  - IDS authoring and checking (`ids_*`, `ids_validate` with a pass rate per specification), `check_rules`, and `ifc-lite check`, all with JSON output. BCF export.
  - A skill (`.claude/skills/use-ifclite/`, with separate CLI and MCP references) and a Claude Code plugin marketplace manifest. The MCP Registry manifest is generated by a release script (`mcpName` `io.github.LTplus-AG/ifc-lite`); this review did not confirm that it is published.
  - `packages/provenance`: a node-hash specification and certificates for "proof-carrying model changes".
- **IFC:** reads IFC2X3, IFC4, IFC4X3 and IFC5; exports STEP. The README claims full coverage of the IFC4 and IFC4X3 schemas.
- **Distribution and maturity:** npm, crates.io, PyPI (`ifclite-geom`), Docker and standalone server binaries. About 4,100 TypeScript test files, and about 60 CI workflows, including parity checks against IfcOpenShell, fuzzing and determinism checks. This is the most mature of the five tools in video 1.
- **Inference:** IFC-Lite is a possible engine for OEBF's browser IFC import and export (#282). It is also a model for how to publish (npm, crates.io, PyPI, Docker, Registry), but it does not compete with OEBF as a format.

### 2.4 Massing (number 3)

- **Shown:** "A self-hosted, IFC-native platform: web BIM viewer, modelling and a contractor portal for RFIs and schedules." Tags: "IFC-native", "Self-hosted". Footage runs "from zoning to a deal", with structural plans and sections.
- **Repository:** [ibuilder/massing](https://github.com/ibuilder/massing). MIT, 148 stars, created 2026-06-14. The last release, v0.3.1133, was on 2026-09-01.
- **What it does:** one platform keyed to an IFC model. It covers authoring in the browser, construction documents, a building-code pre-check, a contractor portal of 139 modules (RFIs, payment applications), development appraisals and operations.
- **Data model and format:** IFC is the source of truth. The `.mass` project file is a ZIP of `manifest.json`, `project.json`, one JSON array per table, `geometry/*.ifc` and blobs, with rows keyed on IFC GlobalId (`docs/mass-format.md`).
- **Editing paradigm:** server-side recipes in IfcOpenShell that keep each element's GUID (`add_wall`, `set_pset`). Edits are versioned with undo. A CAD command line (`WALL 0,0 5,0 3`) and an AI command bar drive them, and `guards.py::precheck` rejects broken edits. `wall_joins.py` resolves L and T butt joins.
- **AI features:** an MCP stdio server with 14 tools, two of which write (`create_rfi`, `run_recipe`). The writers are gated by role, but are not staged and have no dry run. A skill pack is in `docs/mcp-skills/`.
- **Checks:** `standards_check` (ISO 19650, COBie, IDS, Uniclass) returns findings with clause references and a score from 0 to 100. It also runs IDS through ifctester, a permit-readiness check and a model health scorecard. A detail-rule engine attaches keynotes and details to elements.
- **Inference:** Massing shows what a model-first contractor platform looks like. It is not a format peer.

### 2.5 AEC Model Bridge (number 4)

- **Shown:** "Connects AI to Revit to inspect your model and run QA checks. Every change waits for your approval." Tags: "Revit add-in + MCP", "Human approval".
- **Repository:** [Sam-AEC/aec-model-bridge](https://github.com/Sam-AEC/aec-model-bridge). GPL-3.0 with a Revit linking exception, plus a commercial licence (`LICENSING.md`). 140 stars, created 2026-01-06.
- **What it does:** a Python MCP hub and a C# Revit add-in (Revit 2024 to 2027), with further connectors for Rhino, Navisworks, Speckle and IFC. It inspects the model, runs QA and makes changes once a person has approved them.
- **Approval model:**
  - Three modes: `look_only`, `ask_first` (the default) and `auto`.
  - The assistant drafts a plan with `plan_actions`. A person approves it in the Revit panel or with `aec-model-bridge-approve`, and only then does `execute_plan` run.
  - The approve, reject and rollback tools are not offered to AI clients.
  - Each applied plan leaves a proof file in `proofs/`, from which `plan_revert` drafts a revert.
  - Each tool carries MCP annotations such as `readOnlyHint`.
- **QA:** modules for model health, naming, parameter completeness, warnings, clashes, IDS (`ids_validator`, through ifctester, with failing GlobalIds and a JSON or HTML report), schedules and BCF.
- **Agent packaging:** `llms.txt`, `llms-full.txt`, `AGENTS.md`, a skill, a reviewer sub-agent, a Claude plugin, an `.mcpb` bundle for Claude Desktop, and a `server.json` with a workflow to publish to the MCP Registry. The README says the PyPI release does not exist yet.
- **Maturity:** v1.6.3, released 2026-11-27, and labelled pre-release. A coverage floor of 80%, CodeQL and OpenSSF Scorecard. The README states that writes and rollback have not been verified on a live Revit.
- **Earlier review:** this is the fourth Revit MCP server reviewed, after Model MCP, BIMwright and Horizun. It adds the rule that the agent cannot approve its own change, and the proof file.

### 2.6 OpenConstructionDesign (number 5)

- **Shown:** "A free CAD-BIM editor your AI can drive. It drafts the model, you check it, then hit apply." Tags: "IFC in / out", "MCP · AI drafts". Footage of a prompt that generates a project, an apartment block, and a properties panel.
- **Repository:** [datadrivenconstruction/OpenConstructionDesign](https://github.com/datadrivenconstruction/OpenConstructionDesign). AGPL-3.0 with a CLA, 222 stars, created 2026-11-19. Latest release v1.7.6, on 2026-12-10.
- **Earlier review:** the earlier review covered this organisation's OpenConstructionERP (section 2.9). OpenConstructionDesign is new. It links to the ERP through `ddc publish`, which sends stable element keys and quantities.
- **What it does:** a CAD and BIM editor in Rust with its own geometry kernel, wgpu rendering and structural FEM, which runs on the desktop or in the browser (WASM). It covers layered walls with joins, slabs, roofs, stairs, curtain walls, structure, rebar, MEP, sheets and schedules.
- **Data model and format:** a `.ddc` project is one SQLite file holding elements, types, parameters, views, sheets and a journal. Edits are written in a versioned JSON envelope of operations, specified by a schema at `docs/schema/ops.v1.json`. Each edit is a journalled transaction that records its inverse and its actor (user, script, assistant or agent), which allows three-way merges and version comparison (`docs/ARCHITECTURE.md`).
- **AI features:**
  - One catalogue of 144 tools serves the person and the AI, through the desktop, the browser, the CLI (`ddc tool`, `ddc ai`) and MCP (HTTP on localhost with a bearer token, or stdio).
  - Eleven session tools, among them `changeset_begin`, `ops_dry_run`, `draft_status` and `request_apply`.
  - An agent's draft is built on a scratch copy and shown as a diff, row by row. Only a person's Apply writes it to the live model, as one undo step.
  - Integrity, clash and rule checks (including DIN rules) run after each Apply, and report only the problems that a plan introduces.
- **IFC:** IFC2X3, IFC4 and IFC4.3 in and out, `.ifczip`, BCF 2.1 and 3.0, and DWG and DXF read.
- **Maturity:** more than 30 releases in less than a month, about 846 test files and 11 CI workflows, including IFC validation. The README warns that the format can still change.
- **Inference:** of the five tools in video 1, this one has the agent workflow closest to OEBF's palette: a staged draft, a diff, validation that reports only new problems, and one undo step. It goes further in two respects: the actor is recorded in a persistent journal, and only a person can apply a draft.

### 2.7 Comparison with OEBF

"Diffable" means a version control system can show a meaningful line diff of the source.

| | OEBF | BIMCraft | IFC-Lite | Massing | AEC Model Bridge | OpenConstructionDesign |
|---|---|---|---|---|---|---|
| **Native format** | Folder of JSON and SVG; `.oebfz` archive | `.bimc` (zip of JSON) | IFC (STEP, IFCX) | IFC plus `.mass` (ZIP of JSON tables) | `.rvt` (Revit's) | `.ddc` (SQLite) |
| **Open, text, diffable** | Open, text, yes | Open, text inside a zip, no | Open, text, poorly | Open, partly text, no | Closed, binary, no | Open, binary, no |
| **Schema** | JSON Schema per entity | None named | IFC schema | None named | Not applicable | JSON Schema for the edit operations only |
| **Editing** | Profiles swept along paths; direct editing; JSON; commands | Commands | Property edits; simple creation | IfcOpenShell recipes | Revit | Tools and journalled operations |
| **Walls and junctions** | Junctions and details are entities; layered profiles; coursed walls | Layered walls, mitred joins, nodes of three or more walls | Material layer sets | L and T butt joins | Revit's | Layered walls with joins |
| **MCP** | `oebf mcp` (10 tools), stdio | Stdio, about 14 tools | Stdio or HTTP, 100+ tools | Stdio, 14 tools | 331 tools | 144 plus 11 tools, stdio or HTTP |
| **Agent writes** | Staged; validated; agent calls `commit`; one undo step; conflict check | Atomic script, dry run, one undo step | Draft layers, dry-run merge, review | Role gate | Person approves; proof file | Draft, diff, person applies |
| **Read-only mode** | No | Yes | Yes | No | Yes (`look_only`) | No (all writes wait for Apply) |
| **Checks** | Schema, references, design rules; JSON output | Code rules after each command | IDS, rules, JSON output | ISO 19650, COBie, IDS; score | IDS, QA modules | Integrity, clash, rules |
| **IFC** | Import and export, browser and CLI | IFC2x3 and IFC4 in, IFC4 out | All versions, IFC5 | IFC4 | Read only | IFC2X3 to IFC4.3 in and out |
| **Skill, `llms.txt`** | Skill, plugin, `llms.txt` | Skill | Skill, plugin | Skill pack | Skill, plugin, `llms.txt` | Skills module |
| **Licence** | Apache-2.0 | Apache-2.0 or MIT | MPL-2.0 | MIT | GPL-3.0 with exception | AGPL-3.0 |

---

## 3. Video 2: "7 Free Open-Source Tools for Construction" (Tim Fairley)

### 3.1 The Video

| Video | Title (yt-dlp) | Channel | Published | Length |
|---|---|---|---|---|
| [I2uez7jMDqs](https://www.youtube.com/watch?v=I2uez7jMDqs) | 7 Free Open-Source Tools for Construction | Tim Fairley | 2026-12-05 | 10 min 40 s |

The presenter is a construction estimator who teaches contractors to use AI. The video opens with advice on staying safe on GitHub: check the star count, paste the link into Claude to scan for malware, and check the licence before any commercial use. He then runs most of the tools locally. Frames show OpenTakeoff on a structural drawing set, Pascal Editor drawing rooms, and Docling converting a 15-page pricing schedule to Markdown. His two picks are Open PDF Studio and Matt Pocock's skills library. He says that Docling is overkill inside Claude Code, because Claude Code already reads PDFs.

| # | Tool | Repository | Licence, stars (2026-12-11) | In the earlier review? |
|---|---|---|---|---|
| 1 | OpenTakeoff | [Kentucky-ai/opentakeoff](https://github.com/Kentucky-ai/opentakeoff) | AGPL-3.0, 1,121 | No |
| 2 | Open PDF Studio | [OpenAEC-Foundation/open-pdf-studio](https://github.com/OpenAEC-Foundation/open-pdf-studio) | LGPL-3.0, 1,512 | No |
| 3 | Pascal Editor | [pascalorg/editor](https://github.com/pascalorg/editor) | MIT, 26,155 | Yes (section 2.2) |
| 4 | Docling | [docling-project/docling](https://github.com/docling-project/docling) | MIT, 71,844 | No |
| 5 | Matt Pocock's skills | [mattpocock/skills](https://github.com/mattpocock/skills) | MIT, 344,962 | No |
| 6 | Humanizer | [blader/humanizer](https://github.com/blader/humanizer) | MIT, 79,531 | Yes (section 2.11) |
| 7 | SkillSpector | [NVIDIA/SkillSpector](https://github.com/NVIDIA/SkillSpector) | Apache-2.0, 29,473 | No |
| Bonus | Hermes Agent | [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | MIT (API: NOASSERTION), 270,647 | No |

### 3.2 Tools Already Covered

- **Pascal Editor:** the earlier review's analysis stands. Since 2026-12-09, stars rose from 26,114 to 26,155. There were two commits: the Build tab shows the floor it places on (#1353), and comment capture plus findings for duplicate floor slabs (#1354). There has been no release since `@pascal-app/cli` 1.1.6, on 2026-11-17. The video shows it running locally with no account. **Inference:** the duplicate-slab finding suggests that Pascal is adding model checks, as OEBF did with `oebf check` (#286).
- **Humanizer:** no change since the earlier review (last push 2026-11-19). Stars rose from 78,794 to 79,531. It is still out of scope.

### 3.3 OpenTakeoff (number 1)

- **What it does:** a desktop app for construction take-off, estimating and bidding. It has a FastAPI backend, a React front end, a Tauri shell and an MCP server, and keeps each project as JSON files in a local workspace. Inputs are plan PDFs, images, DXF, price lists and quotes. Outputs are bid sheets (XLSX, PDF), proposals, CSV, DXF and accounting exports.
- **Quantity lines:** `backend/takeoff_export.py` defines the measures `area_sf`, `perimeter_lf`, `wall_sf`, `count`, `joint_lf`, `seam_lf`, `steps` and `volume_cy`, and line fields that include `trade`, `item`, `unit`, `base_qty`, `qty`, `waste_pct` and `cost_code`.
- **Agent design:** `npx -y opentakeoff-mcp` gives 188 tools, the same as the in-app assistant, and is listed on the MCP Registry. Agent-drawn shapes land as "pencil" marks for a person to review. A scale confirmed by the agent is recorded as the agent's. Changes to an estimate wait for approval (`awaiting_approval`). There is a CI benchmark of MCP workflows (`mcp-bench.yml`) and an issue template for reports from agents.
- **Business model:** the core is free. The marketplace AI models, the plan indexer, the hosted assistant and team sharing are paid per use.
- **Inference:** OpenTakeoff is a consumer of quantities, not a format peer. Its line fields are a concrete target for an OEBF quantities export (earlier recommendation 11). Its "pencil" status for agent-drawn shapes is another form of approval by a person.

### 3.4 Open PDF Studio (number 2)

- **What it does:** a PDF editor for drawings, for the desktop, Android and the browser. It handles markup, measurement to scale, quantities, floor plans (walls, doors, windows), review and approval, revision comparison, symbols, and DWG and DXF import and export. Annotations travel as XFDF and BCF; quantities export as CSV with an ID per markup; and an IFCX (IFC5 JSON) export is in beta (`docs/ifcx-export.md`). It has issued 103 releases since 2026-01-22.
- **Agent design:** a built-in MCP server with 96 tools listed in one manifest (`mcp-stdio/tools.json`), from which a Python library is generated (`python/scripts/generate-tools.mjs`). The README warns that an online model can send page text and screenshots to its provider.
- **Organisation:** the OpenAEC Foundation hosts several building-model projects:
  - `ifccad`, an experimental CAD drawing profile built on IFCX (Rust, MPL-2.0, alpha).
  - `ifcx-rs`, a toolkit to parse, edit and validate IFCX.
  - `open-bim-studio`, a modeller in its own language.
  - `OpenAEC-BIM-validator`, which checks IFC against IDS in the browser.
- **Inference:** the foundation's format work is built on IFC5 (IFCX), which is JSON, as OEBF is. IFCX is a closer comparison for OEBF than any tool in either video, and the earlier review did not cover it.

### 3.5 Docling (number 4)

- **What it does:** converts PDF, Office files, HTML, images and audio into one document model (`DoclingDocument`, specified by a JSON Schema in `docling-core`). It recovers layout, reading order, tables, formulas and figures, and exports Markdown, HTML, lossless JSON or chunks for retrieval. Each item keeps its page and bounding box. It is an LF AI & Data project.
- **Agent design:** a separate MCP server ([docling-project/docling-mcp](https://github.com/docling-project/docling-mcp), MIT, listed on the MCP Registry).
- **Inference:** Docling extracts text and tables, not drawing geometry. An agent could use it to read a door schedule or a specification into JSON before writing OEBF entities, but the agent can install Docling for itself; OEBF does not need it.

### 3.6 Matt Pocock's Skills (number 5)

- **What it is:** a library of agent skills, of which the video features `grill-me`. `skills/productivity/grill-me/SKILL.md` is seven lines long: frontmatter with `disable-model-invocation: true`, and one line that calls the `grilling` skill. The `grilling` skill is about 20 lines of prose with no references.
- **Layout:** one folder per skill, with `SKILL.md`, optional sibling references, optional `scripts/` and `agents/openai.yaml` for display names. A CI job (`check.yml`) checks every skill's frontmatter.
- **Installation:** one repository serves five clients:
  - Claude Code, through the official plugin marketplace.
  - Codex: `codex plugin marketplace add`.
  - Copilot: `copilot plugin marketplace add`.
  - Gemini CLI: `gemini skills install`.
  - Any other agent: `npx skills@latest add`, which also lists the skills on skills.sh.
- **Comparison:** OEBF's skill already follows the same layout: a short `SKILL.md` with references loaded on demand, a Claude Code plugin and marketplace manifest, and `npx skills add`. CI already checks it (`test_skill.py`, `build-skill.mjs --check`). OEBF documents only the Claude Code and `npx` routes.

### 3.7 SkillSpector (number 7)

- **What it does:** scans a skill folder, a `SKILL.md`, a Git URL, an archive or an MCP Registry entry for security risks. It applies 71 patterns in 17 categories, statically, with an optional LLM stage (`--no-llm` skips it). The categories include:
  - prompt injection, including hidden instructions and padding.
  - data exfiltration and harvesting of environment variables.
  - privilege escalation.
  - supply chain risks, such as unpinned dependencies, `curl | bash` and known CVEs looked up live.
  - excessive agency and dangerous code.
  - poisoning of MCP tool descriptions, and MCP servers given more privilege than they need.
- **Output:** terminal, JSON, Markdown or SARIF, with a risk score from 0 to 100 and a `safe_to_install` verdict. A baseline file (`.skillspector-baseline.yaml`) suppresses accepted findings. `skillspector mcp` offers the scan as an MCP tool.
- **Inference:** a skill or MCP server that is listed publicly will be scanned by people like the presenter, with Claude, SkillSpector or both. OEBF's skill tells the agent to run `uvx --from git+...`, and its MCP server writes files; both are patterns that a scanner examines. Scanning them first, and keeping a reviewed baseline, costs little.

### 3.8 Hermes Agent (Bonus)

- **What it is:** a self-hosted agent that is always on. It has a terminal UI, gateways for Telegram, Slack, WhatsApp and others, a scheduler, sub-agents and memory. It loads skills in the agentskills.io format, can import skills from Claude Code, Codex and Cursor, and acts as both an MCP client and an MCP server.
- **Skill rules:** its own skills must have a one-sentence description of 60 characters or fewer, enforced by `tests/skills/test_authoring_standards.py`.
- **Inference:** Hermes is a further client for OEBF's skill and MCP server, not a tool to copy. OEBF's skill description is about 380 characters long. That suits Claude Code, which matches skills on the description, and Hermes's 60-character limit applies only to its own skills. No change is needed.

### 3.9 Comparison with OEBF

| | OEBF | OpenTakeoff | Open PDF Studio | Docling | Matt Pocock's skills | SkillSpector | Hermes Agent |
|---|---|---|---|---|---|---|---|
| **Role** | Building model format and editor | Take-off and estimating | Drawing PDF markup | Document conversion | Skill library | Skill security scanner | General agent |
| **Relation to OEBF** | Not applicable | A destination for quantities | A neighbour (IFCX export, CSV quantities) | An input aid for agents | A model for distribution | A check before publishing | A client for the skill and MCP server |
| **MCP** | `oebf mcp`, 10 tools | 188 tools, on the Registry | 96 tools from one manifest | Separate server, on the Registry | Not applicable | `scan_skill` | Client and server |
| **Agent approval** | Agent commits | Pencil marks; awaiting approval | Not documented | Not applicable | Not applicable | Not applicable | Not applicable |

---

## 4. Similarities and Differences with OEBF

### 4.1 Similarities

- **One set of operations for people and agents.** OpenConstructionDesign (144 tools), BIMCraft (commands) and OpenTakeoff (188 tools) let the UI, the CLI and MCP share one catalogue. OEBF does the same: `spec/commands.json` is shared by `oebf apply`, the palette's `apply` tool and `oebf mcp`.
- **Staged writes and one undo step.** OpenConstructionDesign's draft and diff, BIMCraft's atomic script and IFC-Lite's draft layers match OEBF's staging store, which validates each write and commits as one undo-journal step (`docs/mcp.md`).
- **Validation that reports only new problems.** OpenConstructionDesign reports the problems a plan introduces. OEBF's `write_entity` refuses a write that adds an error, and `validate` separates problems that the changes add or fix from those the bundle already had.
- **Skills, plugins and `llms.txt`.** IFC-Lite, AEC Model Bridge, BIMCraft and Massing ship skills; IFC-Lite and AEC Model Bridge ship plugin manifests; AEC Model Bridge ships `llms.txt`. OEBF has all three since 2026-12-11.

### 4.2 Differences

- **Files, not a database or an archive.** The native stores are SQLite (OpenConstructionDesign), a zip (BIMCraft, Massing), IFC (IFC-Lite) and `.rvt`. OEBF remains the only tool in either review whose model a person can review as a line diff in git, one entity per file.
- **Details and junctions.** BIMCraft has layered walls, mitred joins and multi-wall nodes; Massing resolves L and T joins; OpenConstructionDesign has wall joins. None of them records a construction detail as an entity that is drawn once and placed at many junctions, as OEBF does (#81).
- **Who approves.** In OEBF the agent calls `commit` itself. OpenConstructionDesign, AEC Model Bridge and OpenTakeoff keep that step for a person, in the application's own window.
- **Read-only mode.** BIMCraft, IFC-Lite and AEC Model Bridge can start with no write tools, and AEC Model Bridge marks each tool with MCP annotations. `oebf mcp` offers neither (`viewer/src/mcp/bundleMcp.js`).
- **Persistent history with an actor.** OpenConstructionDesign journals every edit with its actor and inverse, and AEC Model Bridge writes a proof file per plan. The history of `oebf mcp` ends when the process stops, and records no actor (#291).
- **IDS.** Three tools check IFC against IDS. OEBF's checks are its own schema and design rules (#286), with no IDS route.
- **Distribution.** OpenTakeoff runs with `npx -y opentakeoff-mcp`, and IFC-Lite publishes to npm, crates.io, PyPI and Docker. `oebf mcp` needs a clone and `npm install`, and is not on the MCP Registry (`docs/agent-skill.md`, "Not Yet Done").

---

## 5. Recommendations

Effort: S is up to two days, M is up to two weeks, L is longer. Milestones are the open GitHub milestones: v0.5 (detail workflow and geometry correctness), v0.6 (quantities and AI-assisted editing), v1.0 (desktop and live editing).

### 5.1 Status of the Earlier Review's Recommendations

Checked against `docs/project-status.md` (2026-12-11) and the open issues.

| # | Earlier recommendation | Status |
|---|---|---|
| 1 | `oebf mcp` | Done (#283). Follow-up open: #291 (byte-exact undo, persistent history). |
| 2 | Agent Skill and `llms.txt` | Done (part of #261, #284). skills.sh and MCP Registry listings still to do. |
| 3 | `oebf validate --json` | Done (#285). |
| 4 | Design-rule checks | Done (#286). Follow-ups open: #292 (browser port), #293, #294. |
| 5 | Provenance on IFC import | Done (#287). Follow-up open: #295. |
| 6 | Headless snapshot for agents | Open, no issue. Raised to "should" below (new recommendation 5). |
| 7 | Single-file offline viewer | Open, no issue. Unchanged. |
| 8 | Publish packages | Open, part of #261. The licence decision is made (Apache-2.0). Raised to "should" below (new recommendation 3). |
| 9 | Split the guide into core and references | Done through the skill build (`skills/oebf/references/`). |
| 10 | Plan DXF import | Open, no issue. Unchanged. |
| 11 | Quantities by tag or room | Open. `quantitiesCsv` exports one row per material only. Refined below (new recommendation 8). |

### 5.2 Should Implement

Ranked by effect for the effort. "New" means the earlier review did not recommend it.

| # | Recommendation | Source | Effort | Milestone | Related issues | New? |
|---|---|---|---|---|---|---|
| 1 | **Read-only mode and tool annotations for `oebf mcp`.** Add a `--read-only` flag that offers only `list_entities`, `read_entity` and `validate`. Mark each tool with MCP annotations (`readOnlyHint` on the readers, `destructiveHint` on `delete_entity`, `commit` and `undo`), so clients can ask before calling a tool that writes. | BIMCraft, IFC-Lite, AEC Model Bridge; BIMwright in the earlier review | S | v0.6 | #283, #291 | New |
| 2 | **An approval mode: the agent proposes, a person applies.** With `--require-approval`, `commit` replaces nothing on disk. It writes the staged change set (files, diff, problems) to a pending folder beside the bundle, eg `.oebf-pending/<id>.json`, and replies with its id. A person applies it in the open editor, which already shows the palette's diff, or with `oebf approve <bundle> <id>`. The approve tool is not offered to the agent. | OpenConstructionDesign, AEC Model Bridge, OpenTakeoff | M | v1.0 (live editing, with the Tauri watcher #10) | #283, #10, #150 | New |
| 3 | **`oebf mcp` by `npx`, then the MCP Registry and skills.sh.** Publish a small npm package (eg `oebf-mcp`) that runs with `npx -y oebf-mcp <bundle>` with no clone. Add a `server.json` and a publish workflow, then list it on the Registry and list the skill on skills.sh. | OpenTakeoff, AEC Model Bridge, IFC-Lite | M | v0.6 | #261 | Updates earlier 8 |
| 4 | **Scan the skill and MCP server with SkillSpector in CI.** Run `skillspector scan skills/oebf --no-llm --format sarif` and a scan of the MCP server in CI. Keep a reviewed `.skillspector-baseline.yaml`, and send SARIF to GitHub code scanning. Do this before recommendation 3's listings. | SkillSpector; the presenter's habit of scanning before installing | S | v0.6 | #261 | New |
| 5 | **A render tool for agents.** A `render` tool in `oebf mcp`, and an `oebf render` command, that write a PNG of the bundle, a storey or one junction through the viewer in headless Chromium with SwiftShader. | BIMCraft `render`; IFC-Lite's tab bridge; RhinoMCP and SketchUp MCP in the earlier review | M | v0.6 | #10 | Updates earlier 6 (from "could") |
| 6 | **A persistent journal of commits, with the actor.** Fold this into #291: keep the `oebf mcp` history beside the bundle, record raw text for byte-exact undo, and record per commit the actor (`agent` or `user`), the client name, a summary and the files. Use the same journal for the editor's saves, so a reviewer can see what an agent changed. | OpenConstructionDesign's journal; AEC Model Bridge's proof files | S to M | v0.6 | #291 | New (extends #291) |

### 5.3 Could Implement

| # | Recommendation | Source | Effort | Milestone | Related issues | New? |
|---|---|---|---|---|---|---|
| 7 | **IDS checks through the IFC export.** `oebf check --ids <file.ids>` exports to IFC in memory, runs ifctester (part of IfcOpenShell, already a dependency) and maps each failure back to the OEBF entity through `OEBF_Element.OebfId`, in the `validate --json` format. It lets a project check an OEBF model against an employer's information requirements. | AEC Model Bridge, Massing, IFC-Lite, OpenAEC BIM validator | M | v0.6 or later | #286, #294 | New |
| 8 | **Quantity lines that take-off tools can read.** Extend `quantitiesCsv` with grouping by storey, element and classification tag, and with columns that match common take-off lines: item, unit, quantity, waste % and cost code (cf OpenTakeoff's `LINE_FIELDS`). Keep SI units. | OpenTakeoff; OpenConstructionDesign's `ddc publish` | S to M | v0.6 | #117 (closed), #258 | Refines earlier 11 |
| 9 | **SARIF output from `oebf validate` and `oebf check`.** Add a `--format sarif` that reuses the JSON pointer, so a pull request that edits a bundle shows the problems on the lines that cause them. Add a reusable GitHub Action for this. | SkillSpector's report formats | S | v0.6 | #285, #261 | New |
| 10 | **Install lines for other agents.** Document, and test where a CLI is available, installation of the skill in Codex, Copilot and Gemini CLI, as Matt Pocock's library does. Add `agents/openai.yaml` if Codex needs it. | Matt Pocock's skills | S | v0.6 | #261 | New |
| 11 | **Research: IFC5 (IFCX) and OpenAEC's `ifccad` against OEBF.** A review, like #260 for BimDown, of the JSON format that IFC itself is moving to. It would ask what OEBF should map to, what IFCX lacks (junctions, details, swept profiles), and whether an IFCX export is cheaper than STEP for the browser. | Open PDF Studio's IFCX export; IFC-Lite; OpenAEC Foundation | S | v0.6 | #260, #282 | New |
| 12 | **The earlier "could" items 7 (single-file offline viewer) and 10 (plan DXF import on a layer standard)** stand as written. Nothing in these videos changes them. | Earlier review | M, L | Backlog | #261, #129 | No |

### 5.4 Do Not Implement

- **A rewrite of the editor in Rust or a move to a database file** (BIMCraft, OpenConstructionDesign). OEBF's folder of text files is its main difference from these tools. Their speed and native builds do not outweigh that.
- **A contractor portal, ERP or estimating module** (Massing, OpenConstructionDesign's ERP link, OpenTakeoff). Export quantities to such tools instead (recommendation 8).
- **Take-off from PDFs, or a PDF markup tool** (OpenTakeoff, Open PDF Studio). Both are mature, free products outside OEBF's scope.
- **A Revit bridge** (AEC Model Bridge). The earlier review's reasoning stands: each bridge needs a licensed desktop host, and IFC is OEBF's bridge.
- **Built-in PDF-to-Markdown conversion** (Docling). An agent can use Docling's own MCP server; the presenter himself calls it overkill inside Claude Code.
- **An always-on agent, or more general-purpose skills** (Hermes Agent, Matt Pocock's skills, Humanizer). These are clients and neighbours, not parts of a building format.
- **Proof-carrying model changes with hashes and certificates** (IFC-Lite's `packages/provenance`). **Inference:** git already gives a file-based bundle a verifiable history, and the actor journal (recommendation 6) covers who changed what.

---

## 6. Sources

### Videos

- LandSpace Architecture, [BIM AI Tools GitHub](https://www.youtube.com/shorts/lcb-XDOcLpA), YouTube Short, 2026-12-09. Title, channel, date and length from yt-dlp; tool names, URLs, claims and tags read from the video frames. The description is empty; the captions could not be fetched.
- Tim Fairley, [7 Free Open-Source Tools for Construction](https://www.youtube.com/watch?v=I2uez7jMDqs), YouTube, 2026-12-05. Title, date, length, chapters, repository list and the presenter's comments from the description (yt-dlp); demonstrations read from frames sampled at each chapter. The captions could not be fetched.

### Repositories (README, repository files and GitHub API metadata, 2026-12-11)

- [IPedrax/BIMCraft](https://github.com/IPedrax/BIMCraft), including `crates/core/src/bimc.rs`, `crates/core/src/walls.rs`, `crates/core/src/ifc.rs`, `docs/status.md` and `skills/bimcraft-pyaddins/SKILL.md`.
- [LTplus-AG/ifc-lite](https://github.com/LTplus-AG/ifc-lite), including `packages/mcp`, `packages/provenance`, `packages/param-runtime` and `.claude/skills/use-ifclite/`.
- [ibuilder/massing](https://github.com/ibuilder/massing), including `docs/mass-format.md`, `services/api/mcp_server.py`, `services/data/src/aec_data/wall_joins.py` and `docs/mcp-skills/`.
- [Sam-AEC/aec-model-bridge](https://github.com/Sam-AEC/aec-model-bridge), including `LICENSING.md`, `contracts/bridge-commands.json`, `server.json` and `llms.txt`.
- [datadrivenconstruction/OpenConstructionDesign](https://github.com/datadrivenconstruction/OpenConstructionDesign), including `docs/ARCHITECTURE.md`, `docs/schema/ops.v1.json`, `crates/ai/src/bin/ddc-mcp-stdio.rs` and `crates/model/src/checks/`.
- [Kentucky-ai/opentakeoff](https://github.com/Kentucky-ai/opentakeoff), including `backend/takeoff_export.py` and `.github/workflows/mcp-bench.yml`.
- [OpenAEC-Foundation/open-pdf-studio](https://github.com/OpenAEC-Foundation/open-pdf-studio), including `mcp-stdio/tools.json` and `docs/ifcx-export.md`; the [OpenAEC-Foundation](https://github.com/OpenAEC-Foundation) repository list (`ifccad`, `ifcx-rs`, `open-bim-studio`, `OpenAEC-BIM-validator`).
- [docling-project/docling](https://github.com/docling-project/docling) and [docling-project/docling-mcp](https://github.com/docling-project/docling-mcp).
- [mattpocock/skills](https://github.com/mattpocock/skills), including `skills/productivity/grill-me/SKILL.md`, `skills/productivity/grilling/SKILL.md` and `.claude-plugin/`.
- [NVIDIA/SkillSpector](https://github.com/NVIDIA/SkillSpector).
- [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent), including `skills/AGENTS.md` and `tests/skills/test_authoring_standards.py`.
- [pascalorg/editor](https://github.com/pascalorg/editor) (commits since 2026-12-09, releases) and [blader/humanizer](https://github.com/blader/humanizer) (metadata only).

### OEBF

- [`docs/research/2026-12-09-video-apps-review.md`](2026-12-09-video-apps-review.md), [`docs/project-status.md`](../project-status.md), [`docs/mcp.md`](../mcp.md), [`docs/agent-skill.md`](../agent-skill.md), [`llms.txt`](../../llms.txt), `skills/oebf/SKILL.md`, `viewer/src/mcp/bundleMcp.js`, `viewer/src/quantities/quantitiesPanel.js`, `spec/schema/element.schema.json`, `LICENSE`; open issues and milestones from the GitHub API, 2026-12-11.
