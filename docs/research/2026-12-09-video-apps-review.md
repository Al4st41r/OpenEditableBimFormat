# Review of the Applications in Five Shared Videos

**Date:** 2026-12-09
**Scope:** The five YouTube Shorts the project owner shared, the tools they show, and what OEBF can learn from them.
**Method:** Each video was downloaded and its frames read; the descriptions are empty and the auto-captions could not be fetched (HTTP 429), so every tool was identified from the name and the GitHub or product URL that the video shows on screen. Facts about each tool come from its README, repository metadata (GitHub API, 2026-12-09) or official site. Statements marked **Inference** are this review's judgement, not sourced fact.

---

## 1. Summary

- All five videos come from one channel, LandSpace Architecture, and each is a slideshow of five tools: 25 tools in all. Four videos cover AEC tools on GitHub or the web; the first covers general office tools and has little bearing on OEBF.
- The dominant pattern, in 10 of the 20 AEC tools, is an AI agent that drives an application through the Model Context Protocol (MCP): three for Revit, three for Rhino or Grasshopper, two for SketchUp, one for AutoCAD and one for the Pascal editor. The best of them share the same safety features: a dry run before a write, one undo step per agent action, a read-only switch, and a read-back after the commit.
- Pascal Editor (`pascalorg/editor`, MIT, 26,114 stars) is the closest project to OEBF: a browser-first, open-source building editor with a JSON scene graph, IFC import and export, an MCP server, a CLI and agent skills. Its data model is room-and-wall based, not path-first, and it has no equivalent of OEBF's junctions or construction details.
- The Architectural Concept Design agent skill (`Mhrnqaruni/ai-agent-skill-architectural-concept-design`) is the closest in method: the agent writes one JSON design model, and a deterministic engine checks it against design rules before it builds drawings and a 3D model. This is the same split as OEBF's palette and `oebf validate`, taken one step further into design rules.
- The commercial tools (Snaptrude Agent, Synaps, xFigura, D5 AI, Veras) sell AI generation of massing, plans or images on closed cloud platforms. They do not compete with OEBF's format, and OEBF should not follow them into image generation.
- **Recommendation 1:** ship an OEBF MCP server (`oebf mcp`) that exposes the palette's existing tools, `validate` and `apply`, with staged writes and a confirm step. Most of the code exists already (`viewer/src/editor/aiTools.js`, `viewer/scripts/ai-eval/mcpServer.js`).
- **Recommendation 2:** package `OEBF-GUIDE.md` as an Agent Skill and publish an `llms.txt`. Then list both on the MCP Registry and skills.sh as part of #261.
- **Recommendation 3:** give `oebf validate` a `--json` output with a JSON pointer and a hint per problem, and add a second tier of design-rule checks (errors and warnings) on top of the schema and cross-reference checks.

---

## 2. The Applications

### 2.1 The Videos

| # | Video | Title (oEmbed) | Published | Tools shown, in order 5 to 1 |
|---|---|---|---|---|
| 1 | [tgnZL2IxFbg](https://www.youtube.com/shorts/tgnZL2IxFbg) | AI tools for office work on GitHub | 2026-11-30 | Presenton, GenOffice, PDFMathTranslate, Humanizer, Open Design |
| 2 | [UYBRNCx5qVg](https://www.youtube.com/shorts/UYBRNCx5qVg) | November 20, 2026 (card: 5 AI tools for architecture on GitHub) | 2026-11-20 | FloorPlan-3dPlus, Interior Design Skills, AI Archi-Tec for Rhino, build-3d-briefing, SketchUp MCP |
| 3 | [9vn-T9b-o6Q](https://www.youtube.com/shorts/9vn-T9b-o6Q) | 5 AI tools for architecture on GitHub this week | 2026-11-09 | Model MCP for Revit, Architectural Concept Design, BIMwright rvt-mcp, OpenConstructionERP, Pascal Editor |
| 4 | [6Hkn2kag8XA](https://www.youtube.com/shorts/6Hkn2kag8XA) | 5 AI tools for architecture this week | 2026-11-12 (card: Nov 7) | xFigura, Synaps, D5 AI, Veras, Snaptrude Agent |
| 5 | [xqfNacgsUxg](https://www.youtube.com/shorts/xqfNacgsUxg) | 5 AI tools for architects on GitHub this week | 2026-11-03 | AutoCAD MCP Pro, Cordyceps, Horizun Revit MCP, Plomada, RhinoMCP |

Each video shows a card per tool with its name, its repository or site URL, a one-line claim, tags and demo footage taken from the repository README or the vendor's site. The videos make no claims beyond those in the tools' own material. The channel ends each video with a call to comment for its newsletter.

Star counts below are from the GitHub API on 2026-12-09.

### 2.2 Pascal Editor (video 3, number 1)

- **Shown:** "3D architecture software in your browser. Walls, roofs, rooms and scans, and an AI agent edits with you." Footage of a furnished house with exploded, cut and walkthrough views.
- **What it does:** a browser-first building editor for sites, buildings, levels, walls, slabs, roofs, openings, rooms and furniture, with 3D scans as reference layers for scan-to-BIM. Agents read, edit, validate and save the same scenes through MCP ([README](https://github.com/pascalorg/editor)).
- **Data model and format:** nodes in a flat dictionary (`Record<id, Node>`) with `parentId` and `children`, typed IDs such as `wall_abc123`, and a fixed hierarchy Site, Building, Level, then Wall, Slab, Ceiling, Roof, Zone, Scan and Guide. Schemas are Zod objects in `packages/core/src/schema/` ([architecture](https://github.com/pascalorg/editor/blob/main/docs/architecture.md)). Scenes persist to IndexedDB in the browser and to SQLite (`~/.pascal/data/pascal.db`) locally. The MCP server can load a scene from a JSON file and has `export-json` and `export-glb` tools ([MCP README](https://github.com/pascalorg/editor/tree/main/packages/mcp)). Roof and ceiling layers are typed product choices, eg roofing kind, panel kind and nominal lumber size (`build-up.ts`). Nodes carry a `provenance` field that records the source elements they reproduce, eg an IFC file (`provenance.ts`).
- **Editing paradigm:** direct modelling in the editor; agents edit through about 40 MCP tools, including `apply-patch`, `check-collisions`, `measure`, `undo` and `redo`; scripted geometry, including Blender scripts, is opt-in.
- **AI features:** a local MCP server (`pascal mcp connect`) with no account, a hosted MCP endpoint with OAuth or an API key, two agent skills (`pascal-3d`, `architect`) installable through skills.sh, Claude Code and Cursor plugins, an `llms.txt`, and a listing on the official MCP Registry. A hosted "Architect" generative designer uses paid credits.
- **Collaboration and version control:** local edits stream to an open editor tab through server-sent events; the SQLite store uses version checks so separate processes can save the same scene. Undo keeps 50 steps (Zundo). The scene lives in a database, not in diffable files.
- **Interoperability:** IFC import through `@pascal-app/ifc-converter`; sites, levels, walls, doors, windows, slabs, columns and spaces become native nodes when their parameters can be recovered, and the rest stay as meshes. The repository also has an IFC export (`packages/ifc-converter/src/export/scene-to-ifc.ts`), and glTF export.
- **Platform and stack:** TypeScript, React Three Fiber, WebGPU, Next.js, Zustand, Turborepo; npm packages (`@pascal-app/core`, `viewer`, `editor`, `cli`, `mcp`), a Docker image and a self-hosting guide.
- **Licence and business model:** MIT for the editor, packages, CLI and MCP server; hosted services at editor.pascal.app have their own terms and credits.
- **Maturity:** created 2025-10, active daily, 26,114 stars, a plugin system for new node kinds.
- **Strengths:** distribution (npm, container, MCP Registry, plugins, skills), local-first with no account, one set of scene mutations shared by the UI and the agents.
- **Weaknesses:** **Inference:** the scene is not a set of files a person or a version control system can diff; the model is residential and room-based, with no construction details, junction rules or profiles swept along paths; one active agent client per local service ([README](https://github.com/pascalorg/editor)).

### 2.3 Architectural Concept Design Agent Skill (video 3, number 4)

- **Shown:** "Brief in, checked concept out. Catches a bathroom with no door, fixes it, then builds drawings and 3D." Footage of a before-and-after plan and `check: 0 errors, 0 warnings`.
- **What it does:** an agent skill that turns a brief into a checked concept design. The agent writes one `design.json`; a Python engine checks it, then generates a DXF, PDF and PNG drawing set, a furnished three.js model in one offline HTML file, and an area schedule ([README](https://github.com/Mhrnqaruni/ai-agent-skill-architectural-concept-design)).
- **Data model:** one JSON file with a JSON Schema; axis-aligned rectangles in metres for footprints, walls, rooms, stairs and furniture. Areas are measured, never typed in.
- **Editing paradigm:** the agent writes JSON; the engine runs `check` (exit 1 on errors), `build` and `schedule`. `build` writes nothing while an error remains.
- **Rules:** errors for reachability (flood fill on a 5 cm grid), door swings, furniture clashes, area limits and setbacks; warnings for daylight, stairs, door widths, room sizes and labels. `check --json` returns machine-readable findings, and the messages point at the field to fix.
- **Workflow:** eight steps in `SKILL.md` (requirement matrix, decision questions, constraints, specification, design model, check loop, build and review, present), with five reference files loaded only when needed.
- **Interoperability:** DXF R2018 on AIA and NCS layers, audited on write; no IFC.
- **Licence and maturity:** MIT; 122 stars; created 2026-11-07; 48 engine tests in CI.
- **Strengths:** one source of truth; rules stop a bad build; progressive disclosure of references.
- **Weaknesses:** rectangles only; concept stage only; no IFC.

### 2.4 Revit MCP Servers (video 3, numbers 5 and 3; video 5, number 3)

Three Windows add-ins that let an MCP client drive a live Revit 2022 to 2027 model.

| | Model MCP for Revit | BIMwright rvt-mcp | Horizun Revit MCP |
|---|---|---|---|
| Repository | [sharafutdinovdi/revit-model-mcp](https://github.com/sharafutdinovdi/revit-model-mcp) | [bimwright/rvt-mcp](https://github.com/bimwright/rvt-mcp) | [HorizunGroup/horizun-revit-mcp](https://github.com/HorizunGroup/horizun-revit-mcp) |
| Video claim | Talk to a live Revit model; one undo step per edit | Tags every untagged door on four floors, then reports back | PDF plans in, Revit model out; 125+ tools |
| Licence, stars | MIT, 34 | Apache-2.0, 195 | Apache-2.0 (Community), 114; paid Pro edition |
| Safety | One named undo entry per transactional edit; read-only lock; `dry_run` on edits | `--read-only` (105 tools); rollback on warning; atomic batches; token-authenticated local transport | Every write is rehearsed first, committed only with a confirmation token, and read back after the commit |
| Other | Shareable tool packs of reviewed C# procedures | 257 typed tools in 24 toolsets; exports PDF, DWG, IFC, gbXML etc; C# scripting | Pro adds MEP, DWG and IFC-to-BIM tools; Pro checks a licence online |

**Common facts:** the data stays in the closed `.rvt` format; the agent works through Revit's API on a desktop that holds a Revit licence.

### 2.5 Rhino and Grasshopper Agents (video 2, number 3; video 5, numbers 4 and 1)

- **RhinoMCP** ([jingcheng-chen/rhinomcp](https://github.com/jingcheng-chen/rhinomcp), MIT, 1,276 stars, Python and a Rhino 8 plug-in): an MCP bridge to Rhino 8 that reads the document, creates and edits geometry, and captures the viewport so the agent "works from what is actually on screen". It warns when the plug-in and server versions differ, and documents how to make a multi-step change one undo step.
- **Cordyceps** ([brookstalley/cordyceps](https://github.com/brookstalley/cordyceps), MIT, 118 stars, C#): an MCP server inside Grasshopper; the agent adds components, wires them, sets values, bakes to Rhino, applies PBR materials and renders. It can also be scripted without an AI.
- **AI Archi-Tec for Rhino** ([MrHs6/ai-architec-rhino](https://github.com/MrHs6/ai-architec-rhino), custom licence, five stars, C#): a Rhino 8 and 9 plug-in with Generate, Analyze and Model Assist workspaces, a preview-then-apply step and native undo, a local MCP bridge, and editable Grasshopper definitions. The user brings their own API key. The README reports that one release was withdrawn after Microsoft Defender flagged its bridge executable.

**Common facts:** NURBS geometry in the closed `.3dm` format; a desktop Rhino licence; no IFC.

### 2.6 SketchUp Agents (video 2, number 1; video 5, number 2)

- **SketchUp MCP** ([2ez4gcx/sketchup-mcp](https://github.com/2ez4gcx/sketchup-mcp), MIT, 31 stars): 38 tools in millimetres; every edit is one named undo step (`MCP: ...`); `run_ruby` rolls back on error; a screenshot tool restores the user's view afterwards; `check_model` and `check_design` (ceiling heights, door swings, clashes, passages); quantity take-off by tag, material or room; finish tags in a schedule format such as `FL-01 Engineered oak floor 12mm`; listed on the MCP Registry.
- **Plomada** ([Mats2208/sketchup-mcp-plomada](https://github.com/Mats2208/sketchup-mcp-plomada), MIT, seven stars): builds a SketchUp model from a plan. It reads DXF drawn on a `PLOMADA-*` layer standard exactly, turns an ordinary DXF into a draft plan with a report of what it was unsure of, or builds from a plan JSON that the agent writes and `preview_plan` checks. One undo step per call.

### 2.7 AutoCAD MCP Pro (video 5, number 5)

- **Repository:** [U-C4N/Autocad-MCP](https://github.com/U-C4N/Autocad-MCP), MIT, 525 stars, Python.
- **What it does:** 240+ tools to draw, edit and read DWG and DXF, through live AutoCAD over COM on Windows or headless through ezdxf with no AutoCAD. The video shows a floor plan with room areas and door, window and room schedules.
- **Agent design:** a search discovery mode lists six tools (`search_tools`, `describe_tool`, `call_tool` and three pinned tools) for 1,026 prompt tokens instead of the full catalogue; one error envelope on every route (`{ok: false, kind, category, retryable, hint, operation_id}`); a durable operation journal in SQLite; QA results that say what was `checked` and what was `not_checked` with a reason; `entity_modify_where` with a dry run.

### 2.8 Browser and Agent-Skill Tools for Plans and Interiors (video 2, numbers 5, 4 and 2)

- **FloorPlan-3dPlus** ([lcbkmm/FloorPlan-3dPlus](https://github.com/lcbkmm/FloorPlan-3dPlus), MIT, 11 stars, JavaScript): a front-end-only floor plan tool with no build step; draw walls in 2D, import DXF or trace a plan image, furnish, then switch to a Three.js bird's-eye or first-person view. Plans save locally. It extends [wy51ai/floorplan-3d](https://github.com/wy51ai/floorplan-3d).
- **Interior Design Skills** ([liuqing0224/interior-design-skills](https://github.com/liuqing0224/interior-design-skills), no licence, 30 stars, Python): 15 agent skills for Codex and Claude, from brief and survey to layout, finishes, MEP, drawings, budget, checking and handover, all sharing one project model. An installer refuses to overwrite skills it does not recognise.
- **build-3d-briefing** ([kou1584423647/build-3d-briefing](https://github.com/kou1584423647/build-3d-briefing), Apache-2.0, four stars): an agent skill that turns a floor plan or equipment list, described in `scene-config.json`, into a single offline HTML file with Three.js, fonts and textures inlined; WASD walk-through, chapter tours and doors that open; a static check that the file has no network dependencies.

### 2.9 OpenConstructionERP (video 3, number 2)

- **Repository:** [datadrivenconstruction/OpenConstructionERP](https://github.com/datadrivenconstruction/OpenConstructionERP), AGPL-3.0, 1,613 stars, TypeScript and Python.
- **What it does:** a self-hosted construction ERP: bills of quantities, take-off from IFC, RVT, DWG and PDF with each quantity linked to its source element, 4D scheduling, 5D cost, tendering, and 120,000+ cost items for 40+ markets. Rule sets (DIN 276, NRM, MasterFormat) check each estimate. Any LLM provider can generate a bill of quantities from text, a photo or a PDF.
- **Relevance:** **Inference:** a consumer of models, not an authoring format. It is a possible destination for OEBF quantities (#117), through IFC.

### 2.10 Commercial AI Design Platforms (video 4)

| Tool | What the video claims | Sourced facts | Format and interoperability | Licence and price |
|---|---|---|---|---|
| **Snaptrude Agent** | Site and brief in, massing to LoD 400 BIM with MEP and drawing sets | The agent proposes a plan for approval, then generates massing options and converts massing to LoD 400 models with structure and MEP; drawing sets to a firm's standards; imports from Revit, Rhino and SketchUp; transfers to Revit with families kept ([AEC Magazine, 2026-10-29](https://aecmag.com/ai/snaptrude-agent-launches-for-bim-workflows)). Construction readiness is unproven in independent coverage ([Magica](https://magica.com/news/snaptrude-agent-construction-ready-bim)) | Browser BIM, closed cloud format; `.rvt` export | Proprietary; free plan with no exports; paid plans ([pricing](https://www.snaptrude.com/pricing)) |
| **Synaps** | Describe a building, pick a site: editable plans, sections, elevations and 3D; IFC and DWG | Browser 2D CAD with AI plan generation (model Vecy-2); sections, elevations and 3D derived from one building frame and kept in sync with plans; shared canvas ([synaps.app](https://synaps.app)) | IFC, DWG, DXF and PDF export | Proprietary; no prices published |
| **xFigura** | Mood image to massing to camera views, 90+ AI models on one canvas | Web canvas with an agentic chat and 90+ image, video and 3D models; imports from Revit, Rhino, SketchUp and Speckle ([xfigura.ai](https://xfigura.ai)) | Images and generated meshes; no export formats listed | From $16 a month, credit based |
| **D5 AI** | An AI agent, material snap from a photo, style transfer and AI model generation in your scene | AI PBR Material Snap makes an editable material from a reference image ([D5 docs](https://docs.d5render.com/user-guide/ai/how-to-use-ai-material-snap)) | D5 scene; plug-ins for host modellers | Proprietary renderer; free AI features per the video |
| **Veras by Chaos** | Sketch or model in, renders and video out; now in Enscape | Veras is now in every version of Enscape, V-Ray and Corona, on credits ([Chaos, 2026-05-27](https://www.chaos.com/press/veras-ai-architecture-enscape-vray-corona)) | Images and video from a host model | Proprietary; 14-day trial |

### 2.11 Office Tools (video 1)

These are general productivity tools, listed for completeness. None handles building data.

| Tool | Repository | Licence, stars | What it does |
|---|---|---|---|
| Presenton | [presenton/presenton](https://github.com/presenton/presenton) | Apache-2.0, 12,238 | AI slide deck generator with PPTX and PDF export |
| GenOffice | [genspark-ai/genoffice](https://github.com/genspark-ai/genoffice) | Apache-2.0, 13,765 | Office suite with an AI agent, a CLI and an agent skill that edit real .docx, .xlsx and .pptx files |
| PDFMathTranslate | [PDFMathTranslate/PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate) | AGPL-3.0, 38,944 | Translates PDFs and keeps the layout; CLI, GUI and MCP |
| Humanizer | [blader/humanizer](https://github.com/blader/humanizer) | MIT, 78,794 | Agent skill that removes signs of AI-generated writing |
| Open Design | [nexu-io/open-design](https://github.com/nexu-io/open-design) | Apache-2.0, 111,701 | Local-first workspace where a team and AI agents make decks, prototypes and sites |

**Inference:** the one transferable idea is GenOffice's: a CLI and an agent skill that let coding agents edit the real file format, which is OEBF's own premise.

---

## 3. Comparison Table

The AEC tools are grouped where they share a pattern. "Diffable" means a version control system can show a meaningful line diff of the source.

| | OEBF | Pascal Editor | Concept Design skill | Revit MCPs (3) | Rhino and Grasshopper MCPs (3) | SketchUp MCPs (2) | AutoCAD MCP Pro | Snaptrude Agent | Synaps | xFigura, D5, Veras |
|---|---|---|---|---|---|---|---|---|---|---|
| **What it does** | Author and exchange building models with construction details | Author building scenes in a browser | Concept design from a brief | Drive live Revit | Drive live Rhino or Grasshopper | Drive live SketchUp | Draw DWG and DXF | AI BIM authoring from brief to LoD 400 | AI 2D CAD and plan generation | AI images, video and massing |
| **Native format** | Directory of JSON + SVG; `.oebfz` archive | JSON node graph in SQLite or IndexedDB | One `design.json` | `.rvt` | `.3dm`, `.gh` | `.skp` | DWG, DXF | Cloud | Cloud | Cloud |
| **Open, text, diffable** | Open, text, yes | Open, text, not as files | Open, text, yes | Closed, binary, no | Closed, binary, no | Closed, binary, no | DXF text but not diffable in practice | Closed | Closed | Closed |
| **Editing paradigm** | Path and profile sweeps, direct editing, JSON edits, commands | Direct modelling, MCP patches | Agent writes JSON, engine checks | Host UI plus agent tools | Host UI, NURBS, node graph | Host UI plus agent tools | Agent tools, COM or ezdxf | Agent plans, user approves | 2D drafting plus generation | Prompt and image |
| **AI features** | Ctrl+K palette with staged writes, diff and validation; `OEBF-GUIDE.md` | Local and hosted MCP, skills, plugins, `llms.txt`, generative designer | Skill with check loop | MCP, dry run, read-back | MCP, viewport capture | MCP, design checks, screenshots | MCP, search mode, error envelope | Agent | Vecy-2 model | Generative models |
| **Safety on agent writes** | Staging store, schema and bundle validation, one undo step | Undo, patch guards, version checks | `build` refuses on errors | Undo entry, read-only, dry run, confirm token | Preview, native undo | One undo per call, rollback | Dry run, journal | Approval of the plan | Not documented | Not applicable |
| **Collaboration, version control** | Git on the files; undo journal | Live sync between agent and editor; 50-step undo | Git on the JSON | Revit worksharing | Host | Host | Journal | Cloud multi-user | Shared canvas | Shared canvas |
| **IFC** | Import and export (browser and CLI) | Import and export | None | Export through Revit | None | None | None | Not stated; `.rvt` export | Export | None |
| **Platform, stack** | Browser (Vite, Three.js), Python CLI, Tauri desktop | Browser (React Three Fiber, WebGPU), Node CLI, Docker | Python, three.js | Windows, C# | Windows or macOS, C# or Python | Ruby bridge, JS or Python | Python | Browser | Browser | Browser and plug-ins |
| **Licence, model** | No licence yet (#261) | MIT plus hosted credits | MIT | MIT or Apache-2.0; Horizun Pro paid | MIT; Archi-Tec custom | MIT | MIT | Proprietary subscription | Proprietary | Proprietary credits |
| **Maturity** | v0.4.0, 4,000+ tests | High: 26k stars, npm, Docker | New (Nov 2026) | 34 to 195 stars | 5 to 1,276 stars | 7 to 31 stars | 525 stars | Launched Oct 2026 | Commercial | Commercial |
| **Distinct strength** | Junctions and details as entities; profiles swept along paths | Distribution and agent tooling | Rules before drawings | Live BIM with safe writes | Free-form geometry | Interior take-off and checks | Token-frugal tool discovery | End-to-end automation | Plans synced to sections | Visual quality |

---

## 4. Similarities and Differences with OEBF

### 4.1 Similarities

- **Agents edit a structured model, and a deterministic layer checks them.** OEBF's palette stages writes, validates against `spec/schema/` and the bundle cross-references, and commits as one undo step ([`docs/ai-integration-plan.md`](../ai-integration-plan.md), section 7). The Concept Design skill, Model MCP, Horizun, SketchUp MCP and Plomada all use the same pattern: preview or rehearse, check, commit as one undo step.
- **JSON as the agent's working surface.** Pascal's MCP `apply-patch`, the Concept Design `design.json`, Plomada's plan JSON and build-3d-briefing's `scene-config.json` all give the agent a JSON document to write. OEBF already benchmarks JSON Patch edits ([`docs/research/llm-edit-benchmark.md`](llm-edit-benchmark.md)).
- **Browser-first, local-first.** Pascal, FloorPlan-3dPlus and OEBF run in the browser with local storage and no account.
- **IFC as the bridge.** Pascal and OEBF both import and export IFC, and keep what they cannot map as meshes or as their own records.

### 4.2 Differences

- **Files, not a database.** OEBF is the only tool reviewed whose native model is a directory of small text files that git can diff, one entity per file. Pascal keeps JSON nodes in SQLite; the Concept Design skill uses one file. **Inference:** this is OEBF's clearest difference, and it matters most for review and for agents that edit files directly (Claude Code, Codex) without an MCP server.
- **Construction, not concept.** None of the 20 AEC tools models junctions, construction details or layered profiles swept along paths. Pascal has typed roof and ceiling build-ups; SketchUp MCP has finish tags; nothing reviewed has an equivalent of OEBF's detail system (#81), detail review overlays (#119) or coursed walls.
- **No MCP server or skill package.** Of the 15 open-source AEC tools in the videos, 13 ship an MCP server, an agent skill or both, most with one-command installation. OEBF has an MCP server only inside its evaluation harness (`viewer/scripts/ai-eval/mcpServer.js`) and a guide that is embedded in each bundle but not installable as a skill.
- **Distribution.** Pascal publishes npm packages, a container, plugins, skills and a Registry entry. OEBF publishes none of these and has no licence (#261).
- **No visual feedback for agents.** RhinoMCP and SketchUp MCP give the agent a viewport image. OEBF's palette sees only JSON and validation results.
- **Generation.** The commercial tools generate plans, massing or images. OEBF does not generate designs; it records them precisely.

---

## 5. What OEBF Can Learn

1. **Meet agents where they already are.** The MCP tools in the videos win attention because a user can say "install this and ask Claude". OEBF's tools for this already exist: `aiTools.js` defines `list_entities`, `read_entity`, `write_entity`, `delete_entity` and `apply`; `aiValidate.js` and `aiCommands.js` port `oebf validate` and `oebf apply`; and the eval harness wraps them as an MCP server. An `oebf mcp` command, working on a bundle folder, would make them available to any MCP client.
2. **Rehearse, confirm, read back.** Horizun commits only with a confirmation token from a rehearsal and reads the result back; BIMwright rolls back on a warning. OEBF's staging store already plays the rehearsal role in the palette. The MCP server should keep it: writes go to staging, a `commit` tool writes them as one journal step, and the reply lists the files written and the problems found. `oebf apply --dry-run` is the CLI equivalent and could return the same summary.
3. **Messages an agent can act on.** The Concept Design skill points each message at the field to fix; AutoCAD MCP returns one typed error envelope with a hint and a retry flag. `validate.py` already returns `Problem(code, path, message)` and names the schema location in the message. A `--json` output with a JSON pointer and a hint field is a small change with a large effect on agent loops.
4. **Rules beyond the schema.** The Concept Design skill separates errors (stop the build) from warnings (review), and its rules are geometric: reachability, door swings, clashes. OEBF's checks are structural (schema, references, array size). OEBF-specific rules could include: an opening wider than its host wall, a membrane layer that does not continue across a junction (#127), a junction whose detail does not fit the members it joins (#276), or a region that overlaps another (#279). The detail review overlays (#119) already compute some of this for display.
5. **Progressive disclosure for the guide.** The Concept Design skill keeps `SKILL.md` short and loads five references on demand. `spec/OEBF-GUIDE-template.md` is 1,016 lines, with worked examples that a task may not need. The benchmark already found that the OEBF prompt is larger than IFC's on the NMB bundle ([roadmap](../roadmap.md), v0.6). Splitting the guide into a short core and per-topic references, and listing them in an `llms.txt`, would cut tokens without losing content.
6. **Token-frugal tools.** AutoCAD MCP lists six tools for about 1,000 tokens and lets the agent search for the rest. **Inference:** OEBF's five tools are already small; this matters only if the MCP server grows to many typed commands (eg one per `spec/commands.json` verb).
7. **Let the agent see the result.** RhinoMCP's viewport capture and SketchUp MCP's screenshot that restores the user's view close the loop. OEBF's viewer and the Playwright set-up in `viewer/tests/e2e/` could render a bundle headlessly to PNG for an agent, with WebGL enabled through SwiftShader.
8. **Provenance on import.** Pascal records which IFC elements each node reproduces. OEBF's browser importer does not restore OEBF IDs or properties from property sets (#281), and the browser exporter writes none (#248). A provenance field (IFC GlobalId and file) on imported entities would make a round trip traceable and help #129 (details mapped onto an imported IFC).
9. **One file to share.** The Concept Design skill and build-3d-briefing both deliver a single offline HTML file. **Inference:** a client or a contractor would open an OEBF model this way more readily than a folder or an `.oebfz` archive that needs the web app.
10. **A layer standard as an import contract.** Plomada reads DXF exactly when it is drawn on its `PLOMADA-*` layers, and treats any other DXF as a draft with a report of what was uncertain. OEBF's detail editor already imports DXF; the same idea could turn a plan DXF into paths and elements.

---

## 6. Recommendations

Effort: S is up to two days, M is up to two weeks, L is longer. Milestones are the open GitHub milestones: v0.5 (detail workflow and geometry correctness), v0.6 (quantities and AI-assisted editing), v1.0 (desktop and live editing).

### 6.1 Should Implement

| # | Recommendation | Effort | Milestone | Related issues |
|---|---|---|---|---|
| 1 | **`oebf mcp`: an MCP server over a bundle folder.** Stdio first. Tools: the palette's five, plus `validate` and `commit`; writes staged until `commit`, which writes one undo-journal step and reads back what changed. Reuse `aiTools.js`, `aiValidate.js`, `aiCommands.js` and the harness server in Node, or wrap the Python `validate` and `apply`. With the Tauri file watcher (#10, closed), edits from an agent redraw live. | M | v0.6 (or v1.0 for the live-editing pairing) | #217, #10, #261 |
| 2 | **`OEBF-GUIDE.md` as an Agent Skill, and an `llms.txt`.** A short `SKILL.md` (entity reference, ID rules, coordinates, the edit, validate and fix loop) with the worked examples as reference files loaded on demand; installable through skills.sh and as a Claude Code plugin. Keep `spec/OEBF-GUIDE-template.md` and the bundle copy identical, as the guide test requires. | S | v0.6 | #261, #128 |
| 3 | **Machine-readable validation.** `oebf validate --json` returning `code`, `path`, `pointer`, `message`, `hint` and `severity`; the same shape from `aiValidate.js`, so the palette, the MCP server and CI read one format. | S | v0.6 | #217 |
| 4 | **Design-rule checks as a second tier.** `oebf check`, or a `--rules` flag, with errors and warnings: openings wider than their host, membranes broken at a junction, details that do not fit their junction, overlapping regions. Start with rules whose answers the code already computes. | M | v0.6 for the framework; rules added as their issues are fixed | #127, #276, #278, #279 |
| 5 | **Provenance on IFC import.** Record the IFC GlobalId and source file on each imported entity; read OEBF IDs back from property sets when present. | S to M | v0.5 | #281, #248, #282, #129 |

### 6.2 Could Implement

| # | Recommendation | Effort | Milestone | Related issues |
|---|---|---|---|---|
| 6 | **Headless snapshot for agents.** A tool or CLI command that renders a bundle, a storey or one junction to PNG, for the MCP server and the palette. | M | v1.0 | #10 |
| 7 | **Single-file offline viewer export.** Write one HTML file with the viewer and the `.oebfz` inlined, for clients and reviewers. | M | Backlog, or v0.6 under #261 | #261, #150 |
| 8 | **Publish packages.** `oebf` on PyPI and the viewer or validator on npm, then a listing on the MCP Registry once #1 exists. The licence decision in #261 comes first. | M | v0.6 | #261 |
| 9 | **Split the guide into core and references** (lesson 5), measured with the existing benchmark before and after. | S to M | v0.6 | #128 (closed; benchmark in `ifc-tools/bench/`) |
| 10 | **Plan DXF import on a layer standard**, with a draft-and-report mode for ordinary drawings, writing paths, elements and openings. | L | Backlog | #129, #132 |
| 11 | **Quantities by tag or room**, after SketchUp MCP's take-off: group the #117 quantities by storey, space or finish tag and export CSV for a cost tool such as OpenConstructionERP. | S to M | v0.6 | #117 (closed), #258 |

### 6.3 Do Not Implement

- **AI image, video or massing generation** (xFigura, D5 AI, Veras). It is a different product, it depends on paid third-party models, and it adds nothing to the format. **Inference:** a glTF export would let OEBF models reach these renderers instead.
- **Generative floor plans or brief-to-LoD 400 automation** (Snaptrude Agent, Synaps). It needs proprietary trained models, and independent coverage has not confirmed the LoD 400 claim. OEBF's value is in the precise record the agent edits, not in generating the design.
- **Plug-ins or MCP servers for Revit, Rhino, SketchUp or AutoCAD.** Each needs a licensed desktop host and the field is crowded already (nine such tools in these videos alone). IFC, and DXF for details, remain the bridges.
- **A hosted, account-based workspace.** It works against OEBF's local, file-based model; the live copy (#150) covers sharing.
- **A cost database or ERP** (OpenConstructionERP). Export quantities to such tools instead (recommendation 11).
- **The office tools in video 1.** Out of scope.

---

## 7. Sources

### Videos

- LandSpace Architecture, YouTube Shorts: [tgnZL2IxFbg](https://www.youtube.com/shorts/tgnZL2IxFbg), [UYBRNCx5qVg](https://www.youtube.com/shorts/UYBRNCx5qVg), [9vn-T9b-o6Q](https://www.youtube.com/shorts/9vn-T9b-o6Q), [6Hkn2kag8XA](https://www.youtube.com/shorts/6Hkn2kag8XA), [xqfNacgsUxg](https://www.youtube.com/shorts/xqfNacgsUxg). Titles and authors from the YouTube oEmbed endpoint; tool names and URLs read from the video frames.

### Repositories (README and GitHub API metadata, 2026-12-09)

- [pascalorg/editor](https://github.com/pascalorg/editor), including [docs/architecture.md](https://github.com/pascalorg/editor/blob/main/docs/architecture.md), [packages/mcp](https://github.com/pascalorg/editor/tree/main/packages/mcp), `packages/core/src/schema/build-up.ts`, `provenance.ts` and `packages/ifc-converter/src/export/scene-to-ifc.ts`.
- [Mhrnqaruni/ai-agent-skill-architectural-concept-design](https://github.com/Mhrnqaruni/ai-agent-skill-architectural-concept-design).
- [sharafutdinovdi/revit-model-mcp](https://github.com/sharafutdinovdi/revit-model-mcp), [bimwright/rvt-mcp](https://github.com/bimwright/rvt-mcp), [HorizunGroup/horizun-revit-mcp](https://github.com/HorizunGroup/horizun-revit-mcp).
- [jingcheng-chen/rhinomcp](https://github.com/jingcheng-chen/rhinomcp), [brookstalley/cordyceps](https://github.com/brookstalley/cordyceps), [MrHs6/ai-architec-rhino](https://github.com/MrHs6/ai-architec-rhino).
- [2ez4gcx/sketchup-mcp](https://github.com/2ez4gcx/sketchup-mcp), [Mats2208/sketchup-mcp-plomada](https://github.com/Mats2208/sketchup-mcp-plomada).
- [U-C4N/Autocad-MCP](https://github.com/U-C4N/Autocad-MCP).
- [lcbkmm/FloorPlan-3dPlus](https://github.com/lcbkmm/FloorPlan-3dPlus), [liuqing0224/interior-design-skills](https://github.com/liuqing0224/interior-design-skills), [kou1584423647/build-3d-briefing](https://github.com/kou1584423647/build-3d-briefing).
- [datadrivenconstruction/OpenConstructionERP](https://github.com/datadrivenconstruction/OpenConstructionERP).
- [presenton/presenton](https://github.com/presenton/presenton), [genspark-ai/genoffice](https://github.com/genspark-ai/genoffice), [PDFMathTranslate/PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate), [blader/humanizer](https://github.com/blader/humanizer), [nexu-io/open-design](https://github.com/nexu-io/open-design).

### Commercial Tools

- Snaptrude: [AEC Magazine, Snaptrude Agent launches for BIM workflows](https://aecmag.com/ai/snaptrude-agent-launches-for-bim-workflows); [Magica, construction readiness remains unproven](https://magica.com/news/snaptrude-agent-construction-ready-bim); [Snaptrude pricing](https://www.snaptrude.com/pricing).
- Synaps: [synaps.app](https://synaps.app).
- xFigura: [xfigura.ai](https://xfigura.ai).
- D5 Render: [AI Material Snap documentation](https://docs.d5render.com/user-guide/ai/how-to-use-ai-material-snap).
- Veras: [Chaos press release, Veras included with Enscape, V-Ray and Corona](https://www.chaos.com/press/veras-ai-architecture-enscape-vray-corona).

### OEBF

- [`README.md`](../../README.md), [`docs/roadmap.md`](../roadmap.md), [`docs/project-status.md`](../project-status.md), [`docs/ai-integration-plan.md`](../ai-integration-plan.md), [`docs/competitive-analysis.md`](../competitive-analysis.md), [`docs/research/llm-edit-benchmark.md`](llm-edit-benchmark.md), [`spec/OEBF-GUIDE-template.md`](../../spec/OEBF-GUIDE-template.md), `ifc-tools/src/oebf/validate.py`, `viewer/src/editor/aiTools.js`, `viewer/scripts/ai-eval/mcpServer.js`; open issues and milestones from the GitHub API, 2026-12-09.
