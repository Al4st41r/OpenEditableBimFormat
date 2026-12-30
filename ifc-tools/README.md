# OEBF IFC Tools

Python CLI for converting between IFC 4x3 and OEBF bundles, using [IfcOpenShell](https://ifcopenshell.org/).

## Quick Start (No Clone Required)

Run directly with [uv](https://docs.astral.sh/uv/) (Python 3.12+):

```bash
# Run once without cloning
uvx --from "git+https://github.com/Al4st41r/OpenEditableBimFormat#subdirectory=ifc-tools" oebf validate my-model.oebf

# Or install the CLI permanently
uv tool install "git+https://github.com/Al4st41r/OpenEditableBimFormat#subdirectory=ifc-tools"
```

## Local Development Setup

```bash
cd ifc-tools
uv sync
```

## Usage

### Import IFC → OEBF

```bash
uv run oebf ifc-import model.ifc --output my-model.oebf
```

Converts an IFC file (IFC2X3, IFC4 or IFC4X3) to an OEBF bundle directory, then prints what each IFC class became: the count found, how many were imported and as what (element, slab, object or opening), how many were folded into something else, and how many were skipped and why (#298). Every `IfcProduct` in the file is accounted for, and each skipped product gets a warning.

- Walls, beams, columns and roofs become elements; slabs with a flat outline become slabs.
- Coverings become slabs (`function` `finish`, or `membrane` for a MEMBRANE covering) when they are a flat outline, else elements with `ifc_type` `IfcCovering`.
- Every other element with a body of its own (footings, stair flights, railings, members, plates, furniture, proxies, terminals) becomes an element swept from its shape, often its plan bounding box, with its IFC class as `ifc_type`.
- Doors and windows become objects in the openings they fill; openings become openings.
- An aggregate with no body of its own (`IfcStair`, `IfcCurtainWall`, `IfcElementAssembly`, a roof made of slabs) is folded into its parts, which are imported. Site and building are folded into the bundle's hierarchy. Each storey becomes a storey group (`groups/storey-<name>.json`, with its name and elevation, listed in order in `model.json` `storeys`), and each element goes in the storey that contains it; elements in no storey (for example, ones placed in the IfcSite) go in the first storey an OEBF export recorded in the file, else in `storey-imported` (#299). The browser importer follows the same rule (#339).
- Spatial zones, reinforcement, ports, annotation and products with no shape are skipped, with a reason.

Each imported entity records its source in `provenance` (file, GlobalId, IFC class, authoring application).

```bash
uv run oebf ifc-import model.ifc --output my-model.oebf --json > report.json
```

`--json` prints the report as JSON instead of the table (warnings go to stderr): `totals`, one row per class in `classes`, and one entry per product in `products` with its `global_id`, `outcome` (`imported`, `folded` or `skipped`) and the OEBF id, what it was folded into, or the reason it was skipped.

### Import several IFC files into one bundle

```bash
uv run oebf ifc-import architecture.ifc structure.ifc services.ifc --output building.oebf
uv run oebf ifc-import services.ifc --into building.oebf          # merge into an existing bundle
```

With several files, the first is imported into `--output` and each further file is imported into a temporary directory and merged in; `--into` merges every file into an existing bundle (one with a `model.json`). `--output` and `--into` are one or the other (#327). Nothing already in the bundle is overwritten:

- A product, space, opening or group whose GlobalId is already in the bundle keeps its first copy; the later one is dropped and listed as a duplicate (GlobalId, id, IFC class, kept from, dropped from), with references to it pointing to the kept id. Paths and profiles used only by dropped products are dropped too. An assembly or group keeps its first doc and takes the children of the dropped copy (the Simple-Scene roof holds the architecture's two slabs and the structure's beams and beam shoes).
- Storeys match by GlobalId, else by name and elevation (within 1 mm); sites, buildings and facilities by GlobalId, else by IFC class and name.
- Any other id already in the bundle with different content (a profile, a path, a storey at another height) gets a fresh id (`<id>-2`, `-3`, ...; a profile's SVG and `svg_file` follow), and every reference to it in the merged file is rewritten. The same id with identical content is shared.
- `model.json` lists and hierarchy are unioned (first file first). The first file's georeference is kept. `materials/library.json` and `ifc/mapping.json` are merged by key (first file wins).
- A later file with a different `IfcMapConversion` is moved into the first file's frame before it is merged (#360): shift, height, turn and scale. Positions are scaled; sizes (thickness, width, height) are not. A file is not moved when its CRS differs, a map conversion is missing or unusable, or its scale is more than 1% away from the first file's; a warning says why. Rules: `docs/plans/2026-12-29-ifc-merge-map-conversion.md`.
- A new opening, door or window in a wall kept from the first file is measured again along the kept wall's path (#388), so it stays where the later file puts it when the two versions of the wall start at different points or run in opposite directions. A warning names one that lies beyond the end of the kept wall or cannot be measured.
- Each entity keeps `provenance.file`, naming the file it came from.

The text output is each file's report table, then the duplicates kept first and the renamed ids. With `--json`, several files or `--into` print `{"output", "imports": [one import report per file], "merge": {"duplicates", "renamed", "georeference_differs"}}`, where each `georeference_differs` entry has `file`, `georeference`, `moved`, `reason` and `move` (`dx_m`, `dy_m`, `dz_m`, `turn_deg`, `scale`); one file with `--output` prints the single report as before.

### Export OEBF → IFC

```bash
uv run oebf ifc-export my-model.oebf --output model-out.ifc
```

Converts an OEBF bundle directory back to IFC. The output opens in Revit, FreeCAD, BIMvision, or any IFC-compatible viewer.

Add `--target archicad` to prepare the file for Archicad's IFC import. It writes one `IfcPresentationLayerAssignment` per layer (an element's `properties.layer`, else a default such as `OEBF - Walls`) and an `ARCHICAD Classification` item per element that has none in its `classifications` (`properties.archicad_classification`, else `Wall`, `Slab` and so on), so Archicad creates the layers and classifies each element on import. Everything the generic export writes is kept, so a round trip still works. Both targets name each layer set after its profile, which Archicad matches to its composites. The default tables are in `src/oebf/archicad.py`.

A wall on a path of several pieces (legs, curves, or the runs of a sloping wall) is written as one `IfcWall` with a body of several items. Add `--parts-per-piece` to write it as an `IfcWall` that holds the path (its Axis) and the layer set, with one `IfcBuildingElementPart` per piece aggregated under it. The model editor's IFC menu has the same choice: Export IFC (parts per piece).

### Validate a bundle

```bash
uv run oebf validate my-model.oebf
```

Checks every file against the schemas in the bundle's `schema/` folder and the cross-references JSON Schema cannot express: ids that must exist, junction detail links, grid locations, parameter overrides inside their range. Prints one line per problem and exits 1 if there are any. Run it after editing a bundle by hand or with an LLM.

```bash
uv run oebf check my-model.oebf
```

`check` (the same as `validate --rules`) validates, then runs design rules: an opening longer than its host path or outside it (errors), and warnings for an opening on another path than its host, a junction whose detail has no member of an element's kind, a profile or rule that differs from the detail's, a membrane that stops at a junction, and overlapping detail regions. It takes `--json` and exits 1 only on an error.

`validate` also accepts a saved archive (`.oebfz`, or the `.oebf.zip` older editor versions saved) and reports paths relative to the bundle.

### Pack and unpack archives

```bash
uv run oebf unpack my-model.oebfz [my-model.oebf]
uv run oebf pack my-model.oebf [my-model.oebfz]
```

`unpack` writes the bundle folder (by default `NAME.oebf` beside the archive; the destination must be absent or empty). `pack` writes a Zstd-compressed tar with the folder's name as its leading component, the same layout the editor's Save produces, and the same bytes every time for the same folder. Unpacking refuses absolute paths, `..`, backslashes, links and special files, and an archive that holds more than 200 MB once decompressed (the viewer's limit); nothing is left behind when it refuses. `tools/pack_oebfz.py` is a thin wrapper around `oebf pack`.

### Query a bundle with SQL

```bash
uv run oebf query my-model.oebf "SELECT ..." [--json] [--limit N]
uv run oebf query my-model.oebf --schema [--json]
```

`query` loads a bundle (a folder or a `.oebfz` archive) into an in-memory SQLite database and runs one read-only SQL statement on it (#303). There is one table per entity type (`elements`, `slabs`, `openings`, `objects`, `arrays`, `paths`, `profiles`, `symbols`, `materials`, `junctions`, `spaces`, `grids`, `details`, `groups`), plus `storeys` and `quantities` (one row per entity and material layer). Each entity's JSON is flattened into columns (`properties.fire_rating` becomes `properties_fire_rating`; lists are JSON text) and kept whole in a `json` column for `json_extract`. Derived columns give lengths, face and opening areas, volumes, mass and kg CO2e, and each entity's `storey_id`. `--schema` lists every table and column.

The figures are a gross take-off: each wall is measured on its own along its path and not trimmed at its junctions, so the volume at a corner counts in both walls.

Net figures equal the viewer's Quantities panel (#340): trimmed at junctions, overlaps counted once, slab openings clipped to the slab outline and taken out of its region pieces. They are in the `net_quantities` table (one row per entity, layer and material; the mortar of a coursed layer is its own row, with `joint` = 1; `whole_units` and `cut_units` count the bricks, blocks and studs of coursed wall layers: whole is laid and left at full size, cut is each piece shortened by a corner, T, cross, wall end, opening or sloping top; each region piece of a slab profile, such as a joist, is one unit, cut where a slab opening takes part of it; they are pieces in the model, not units to buy, and NULL where nothing is counted by unit, so a material with NULL rows beside counted ones is counted only in part) and in `net_volume_m3`, `net_mass_kg`, `net_carbon_kgco2e` and `net_biogenic_kgco2e` on `elements`, `slabs`, `objects` and `arrays`, with `net_area_m2` on `slabs`. The viewer's own code works them out, run through Node by `viewer/scripts/quantities.mjs`, so they need Node 20 or later and `viewer/node_modules`. Node starts only when the statement reads one of these columns. Without it they are NULL and a note says why. `OEBF_NODE` names the Node to use, if not the one on the path.

```bash
uv run oebf query m.oebf "SELECT round(sum(length_m), 2) FROM elements WHERE ifc_type LIKE 'IfcWall%'"
uv run oebf query m.oebf "SELECT profile_id, round(sum(net_face_area_m2), 2) AS m2 FROM elements GROUP BY 1"
uv run oebf query m.oebf "SELECT storey_id, count(*) FROM openings WHERE ifc_type = 'IfcDoor' GROUP BY 1"
uv run oebf query m.oebf "SELECT material_name, round(sum(carbon_kgco2e)) AS kg FROM quantities GROUP BY 1 ORDER BY 2 DESC"
uv run oebf query m.oebf "SELECT material_name, round(sum(volume_m3), 3) AS net_m3 FROM net_quantities GROUP BY 1"
uv run oebf query m.oebf "SELECT name, round(net_area_m2, 2) FROM spaces ORDER BY 2 DESC"
```

The text output is an aligned table, with notes on stderr. `--json` prints one document, `{"columns", "rows", "row_count", "notes"}`, or `{"error"}` with exit code 1. `--limit` (default 1000) caps the rows returned. Statements that write, `ATTACH` or change a `PRAGMA` are refused, as is more than one statement.

### Compare two bundles

```bash
uv run oebf diff before.oebf after.oebf [--json]
```

`diff` compares two bundles (folders or `.oebfz` archives) and lists the entities added, removed and changed (#304). Files are matched by entity `id`, so a renamed or moved file is still the same entity. A changed entity lists its field changes as RFC 6901 pointers, and gets a plain sentence where one applies: a path that moved or was reshaped, a changed length, profile layers and thickness, `*_m` dimensions, an opening's `path_position`. Formatting-only changes are not reported. Dotfiles and the `schema/` folder are ignored. SVG and other text files report added and removed line counts.

Exit codes: 0 when the bundles are identical, 1 when they differ, 2 when a bundle cannot be read (the message goes to stderr; with `--json` it is `{"error": ...}`). `--json` prints one document: `a` and `b` (the arguments), then `identical`, `summary` and `entities`.

```
~ Path path-wall-south-gf  paths/path-wall-south-gf.json
    moved 0.6 m east
    /segments/0/end/x: 5.4 → 6
    /segments/0/start/x: 0 → 0.6
+ Element element-x  elements/element-x.json
- Opening opening-y  openings/opening-y.json
~ SVG profiles/p.svg  +2 −1 lines
2 changed, 1 added, 1 removed
```

The algorithm is specified in `docs/plans/2026-12-15-oebf-diff.md`. The JavaScript port and the Python code share the conformance cases in `spec/diff-cases.json`.

### Survey junctions and assign details

```bash
uv run oebf junctions my-model.oebf [--json] [--write] [--assign KEY=DETAIL_ID ...] [--overwrite]
```

After an IFC import a bundle has walls but few junctions. `junctions` surveys the junctions that exist and finds elements that meet without one, then groups them by type: topology, element kinds, profiles and angle. Plan junctions are walls at the same level meeting in L corners, T junctions, crossings and straight joints; section junctions are a wall or column stacked on another (`S`), a wall on a slab (`ON`), a slab or roof bearing on a wall (`UNDER`) and a slab edge along a wall (`EDGE`). Section junctions may list a slab among their elements. Slabs that share a boundary path and stack without a gap are one floor build-up: a wall has one junction with it, which lists every layer. It prints one line per type with the number of junctions, how many already have a detail, and the type key. `--write` saves the junctions found to `junctions/` and lists them in `model.json`. `--assign KEY=DETAIL_ID` (repeatable; the key is split from the detail id at the last `=`) gives that detail to every junction of the type; junctions that already have a detail are kept unless `--overwrite` is set. The detail must be listed in `model.json`. The rules are pinned by `fixtures/junction-survey/` and shared with the viewer.

### Junction details in IFC

IFC has no junction or detail concept, so OEBF carries them in property sets that other IFC tools ignore and an OEBF import restores: `OEBF_Element` (the OEBF id), `OEBF_Junction_<id>` on each member element (rule, `DetailId`, grid location, mirror flag, parameter overrides) and `OEBF_Bundle` on the project (details, grids, levels, and the element, slab, path, profile and material files, with the free-standing objects and their symbols, as JSON). The import restores a complete bundle that passes `oebf validate`; IFC from other tools is rebuilt from what it holds: wall axes and footprints (straight, multi-leg, L-shaped or curved), beam and column sections as region profiles, layer and constituent sets, openings (including boxes cut by a boolean), and doors and windows; mapped items and boolean results are read through, and other bodies fall back to their bounding box, with a warning. What cannot be read gets placeholder profiles and materials. See `spec/OEBF-GUIDE-template.md`.

## Tests

```bash
cd ifc-tools
uv run pytest
```

## Entity Mapping

| OEBF entity | IFC type |
|-------------|----------|
| Element (wall) | `IfcWall` |
| Element (slab) | `IfcSlab` |
| Storey | `IfcBuildingStorey` |
| Space | `IfcSpace` |
| Profile layers | `IfcMaterialLayerSet` |

For browser-based IFC 4x3 import and export with no local Python install, open the [Model Editor](https://architools.drawingtable.net/oebf/editor.html).
