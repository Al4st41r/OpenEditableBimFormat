# oebf mcp: an MCP Server Over a Bundle Folder

`oebf mcp` lets any MCP client, eg Claude Code, read and edit an OEBF bundle folder on disk (#283). It uses the stdio transport. It offers the same tools as the in-editor AI palette, so an agent works on the bundle as the palette does: every change is validated and staged, and nothing reaches the disk until `commit`.

## Starting the Server

The server is JavaScript and needs `viewer/node_modules` (`cd viewer && npm install`). Start it in either of these ways:

```bash
# through the Python CLI
cd ifc-tools && uv run oebf mcp ../example/terraced-house.oebf

# or directly with node
node viewer/scripts/mcp/oebf-mcp.mjs example/terraced-house.oebf
```

To register it with Claude Code:

```bash
claude mcp add oebf -- node /path/to/OpenEditableBimFormat/viewer/scripts/mcp/oebf-mcp.mjs /path/to/project.oebf
```

Stdout carries only protocol messages. Warnings, eg ajv's note about the `date` format, go to stderr.

## Tools

| Tool | What it does |
|---|---|
| `list_entities` | Lists the files in one folder, staged files included. |
| `read_entity` | Reads one file (`.json`, `.md` or `.svg`), staged changes included. |
| `write_entity` | Stages a whole JSON file. Refused if it is invalid or would add an error the bundle did not have; new warnings are listed in the reply. |
| `delete_entity` | Stages a deletion, on the same terms. |
| `apply` | Runs commands from `spec/commands.json` and keeps `model.json` in step. All commands stage, or none do. |
| `validate` | Without `path`: lists the staged files, problems the changes add or fix, and problems the bundle already had. With `path`: checks one staged file. |
| `diff` | Shows the staged changes in model terms: added, removed and changed entities by id and type, the changed fields as JSON pointers with old and new values, and geometry summaries (eg `moved 0.6 m east`). Replies `Nothing is staged.` when there are none. Same output as `oebf diff`. |
| `commit` | Writes every staged change to disk as one undo step and replies with the files written and the problems found on disk afterwards. |
| `undo`, `redo` | Undo or redo the last commit made through the server, in this run or an earlier one. |
| `discard` | Drops every staged change. |
| `query` | Runs one read-only SQL `SELECT` (SQLite) over tables built from the bundle, staged changes included, eg `elements`, `slabs`, `spaces`, `materials`, with derived columns such as `length_m`, `net_face_area_m2`, `volume_m3`, `net_volume_m3` and `carbon_kgco2e`. `schema: true` lists the tables and columns. Optional `limit` (default 200, most 5000). |

### The query tool

`query` answers quantity and schedule questions without reading every file, eg "What is the net wall area on each storey?" (`SELECT storey_id, SUM(net_face_area_m2) FROM elements GROUP BY storey_id`) or "Which materials carry the most embodied carbon?" (`SELECT material_id, SUM(carbon_kgco2e) AS c FROM net_quantities GROUP BY material_id ORDER BY c DESC`). Call it with `schema: true` first to see the exact tables and columns.

- It includes staged changes, and a note in the reply says how many. The query then runs on a temporary copy of the bundle with the changes applied; the bundle itself is not written until `commit`.
- `volume_m3`, `mass_kg` and `carbon_kgco2e` (on `elements`, `slabs` and `quantities`) are gross: walls are not trimmed at junctions, so the volume at a corner counts in both walls.
- Net figures are trimmed at junctions and equal the viewer's Quantities panel. They are the columns `net_volume_m3`, `net_mass_kg`, `net_carbon_kgco2e` and `net_biogenic_kgco2e` on `elements`, `slabs`, `objects` and `arrays`, `net_area_m2` on `slabs`, and the table `net_quantities` (one row per entity, layer and material, with `whole_units` and `cut_units` for the bricks, blocks and studs of coursed wall layers: whole is laid and left at full size, cut is each piece shortened by a corner, T, cross, wall end, opening or sloping top; each region piece of a slab profile, such as a joist, is one unit, cut where a slab opening takes part of it; pieces, not units to buy, and NULL where not counted, so a material with NULL rows beside counted ones is counted only in part). They need Node and `viewer/node_modules`; without them the columns are NULL and a note says so.
- It runs the Python tool `oebf query`, so it is offered only with the Python tools: start the server through `oebf mcp`, or have `uv` on the path (the server then runs `uv run oebf query` in `ifc-tools/`). Set `OEBF_PYTHON` to use a given Python that has `oebf` installed instead.

The first five are the palette's tools (`viewer/src/editor/aiTools.js`). The descriptions differ only where the palette says the user confirms a diff.

## Behaviour

- **Staging.** Writes go to the palette's staging store (`createStagingStore`). Reads see them, the disk does not.
- **Conflicts.** Before writing, `commit` reads each staged file again from disk. If a file has changed since the server read it, eg it was saved in the editor, nothing is written and the reply names the files. `undo` and `redo` make the same check.
- **One step.** A commit is recorded in the editor's undo journal (`editJournal.js`) as one step. If a write fails partway through, the files already written are put back and the changes stay staged.
- **Outside edits.** With nothing staged, the server reads the bundle afresh on each call, so edits made elsewhere are seen.
- **Byte-exact undo.** The journal records the text each file held before and after a commit, not its parsed JSON. Undo puts a file back exactly as it was, so a file laid out in another way, eg the example's `model.json`, is not reformatted. Redo writes the files as the commit left them.
- **Undo history.** The history is kept in `.oebf-history/<name>.undo.json` beside the bundle folder, so it survives a server restart. The `.oebf-history` folder holds a `.gitignore` of `*`, so the history is never committed. It is outside the bundle, so it is not packed or validated. The file names the bundle folder it belongs to; a history for another folder is ignored, and a file that cannot be read starts an empty history. The conflict check still applies: undo refuses if a file has changed on disk since the commit. Undoing everything removes the file.

## Command Line Equivalent

`oebf apply <bundle> <commands.json> --dry-run` checks a batch of commands and lists the files it would write (`Would write:`) and any problems, without writing. Without `--dry-run` it lists the files it wrote (`Wrote:`).

## Code

| Part | Where |
|---|---|
| Stdio entry | `viewer/scripts/mcp/oebf-mcp.mjs` (loads the modules through Vite, as `aiValidate.js` uses `import.meta.glob`) |
| Tools, staging, commit and journal | `viewer/src/mcp/bundleMcp.js` |
| JSON-RPC handling | `viewer/src/mcp/mcpProtocol.js`, shared with the AI evaluation server `viewer/scripts/ai-eval/mcpServer.js` |
| Folder adapter | `viewer/src/mcp/nodeFolderAdapter.js` |
| Copy with staged changes, for `query` | `viewer/src/mcp/stagedCopy.js` |
| Undo history file | `viewer/src/mcp/nodeHistoryStore.js` |
| Python launcher | `oebf mcp` in `ifc-tools/src/oebf/cli.py` |
| Tests | `viewer/src/mcp/*.test.js`, `ifc-tools/tests/test_cli.py` |

## Problem format

Each problem is listed as `- code  path#pointer: message (fix: hint)`, with `warning; ` before the hint for a warning. The fields are those of `oebf validate --json`: `code`, `path`, `pointer` (JSON pointer to the faulty field), `message`, `hint` and `severity`. The codes are listed in `spec/validation-codes.json`. The `validate` tool and the checks on each write run the design rules of `oebf check` too (`viewer/src/editor/aiRules.js`, a port of `ifc-tools/src/oebf/rules.py`): a staged change that adds a rule error, such as an opening wider than its wall, is refused; rule warnings, such as a membrane that stops at a junction, are listed.
